// Renewal reminders for the Personal plan (a 1-year subscription that renews automatically), as California's
// Automatic Renewal Law asks for yearly plans: one email 15 to 45 days before each renewal saying what renews,
// when, for how much, and how to cancel. Run by the billing check (functions/api/office/billing.js); each
// renewal is reminded once (KV renewremind:<subscription>:<renewal date>).
import { loadClients } from "./office-clients.js";
import { newToken, PERSONAL_URL } from "./personal.js";
import { sendMail } from "./mail.js";
import { brandedEmail, esc } from "./email-template.js";

const DAY = 86400;
const PRICE = 25;
const day = (sec) => new Date(sec * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
const due = (periodEnd, now) => { const d = (periodEnd - now) / DAY; return d <= 30 && d > 1; };

async function listAll(kv, prefix) {
  const out = []; let cursor;
  do { const r = await kv.list({ prefix, cursor }); out.push(...r.keys.map((k) => k.name)); cursor = r.list_complete ? null : r.cursor; } while (cursor);
  return out;
}

async function once(env, sub, periodEnd) {
  const k = `renewremind:${sub}:${periodEnd}`;
  if (await env.LIMITS.get(k)) return false;
  await env.LIMITS.put(k, new Date().toISOString(), { expirationTtl: 60 * DAY });
  return true;
}

function reminder({ who, people, amount, when, cancelHow, button }) {
  const text = `Hi,\n\nA reminder that your Check with Fakes Personal plan${who ? ` for ${who}` : ""} renews automatically on ${when}. It's a 1-year subscription, and on that date your card will be charged ${amount} plus any sales tax for another year${people > 1 ? ` (${people} people at $${PRICE} each)` : ""}.\n\nNothing to do if you'd like to keep it. To stop it renewing, cancel before ${when}: ${cancelHow}. The button keeps working until ${when}, and you won't be charged again.\n\nQuestions? Reply to hello@fakes.com.`;
  const html = brandedEmail({ preheader: `Your Personal plan renews on ${when}.`, kicker: "Renewal reminder", title: `Your plan renews on ${when}`,
    paras: ["Hi,", `Your <b>Check with Fakes Personal</b> plan${who ? ` for ${esc(who)}` : ""} renews automatically on <b>${esc(when)}</b>. It's a 1-year subscription, and on that date your card will be charged <b>${esc(amount)}</b> plus any sales tax for another year${people > 1 ? ` (${people} people at $${PRICE} each)` : ""}.`,
      `Nothing to do if you'd like to keep it. To stop it renewing, cancel before ${esc(when)}: ${esc(cancelHow)}. The button keeps working until ${esc(when)}, and you won't be charged again.`],
    button, label: "Renewal reminder" });
  return { text, html };
}

export async function sendRenewalReminders(env) {
  const now = Date.now() / 1000;
  let sent = 0;
  // One person with their own address.
  for (const k of await listAll(env.LIMITS, "personal:")) {
    if (!/^personal:[^:]+@[^:]+$/.test(k)) continue;
    let r; try { r = JSON.parse((await env.LIMITS.get(k)) || "null"); } catch { r = null; }
    const s = r && r.stripe;
    if (!r || !r.active || (r.comp && !r.comp.ended) || !s || !s.periodEnd || s.cancelAt || s.cancelAtPeriodEnd || s.status !== "active") continue;
    if (!due(s.periodEnd, now) || !(await once(env, s.subscription, s.periodEnd))) continue;
    const url = `${PERSONAL_URL}?t=${await newToken(env, r.email)}`;
    const m = reminder({ who: r.email, people: 1, amount: `$${PRICE}.00`, when: day(s.periodEnd), cancelHow: "open your account page with the button below and click Cancel", button: { label: "My account", url } });
    try { await sendMail(env, { to: r.email, subject: `Your Check with Fakes plan renews on ${day(s.periodEnd)}`, fromName: "Check with Fakes", ...m }); sent++; } catch (e) { console.error("renewal reminder", e.message); }
  }
  // Named people in a Microsoft 365 organization (billed to the subscriber's card).
  const clients = await loadClients(env);
  for (const c of Object.values(clients)) {
    const s = c.stripe;
    if (c.plan !== "personal" || c.billing !== "stripe" || !c.active || !s || !s.periodEnd || s.cancelAt || s.status !== "active") continue;
    const to = (c.contacts && c.contacts.subscriber && c.contacts.subscriber.email) || c.adminEmail;
    if (!to || !due(s.periodEnd, now) || !(await once(env, s.subscription, s.periodEnd))) continue;
    const people = Math.max(1, Number(c.users) || (c.people || []).length || 1);
    const m = reminder({ who: c.name, people, amount: `$${(people * PRICE).toFixed(2)}`, when: day(s.periodEnd),
      cancelHow: "your Microsoft 365 Global Administrator can sign in at inbox.fakes.com/account and click Cancel, or email hello@fakes.com", button: { label: "Account page", url: "https://inbox.fakes.com/account" } });
    try { await sendMail(env, { to, subject: `Your Check with Fakes plan renews on ${day(s.periodEnd)}`, fromName: "Check with Fakes", ...m }); sent++; } catch (e) { console.error("renewal reminder", e.message); }
  }
  return { sent };
}
