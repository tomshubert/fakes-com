// /api/office/clients: the office plan client list, for Tom's console at console.fakes.com.
// GET lists clients and this month's charges; POST adds, edits or removes one. Fakes.com admin sign-in only.
import { appToken, appReady } from "../../../lib/apptoken.js";
import { uninstallForEveryone } from "../../../lib/exchange.js";
import { sendEnded, newFlow } from "../../../lib/flow.js";
import { isGoogleWorkspace } from "../../../lib/gworkspace.js";
import { tenantOf } from "../../../lib/tenant.js";
import { changeStripeUsers, cancelAtPeriodEnd, endNow } from "../../../lib/office-signup.js";
import { stripeMode } from "../../../lib/stripe.js";
import { sendMail } from "../../../lib/mail.js";
import { brandedEmail, esc } from "../../../lib/email-template.js";
import { loadClients, saveClients, isAdmin, pacificToday, nextMonth, DEFAULT_RATE, MIN_USERS } from "../../../lib/office-clients.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
// A Microsoft 365 tenant ID, or "g:<domain>" for a Google Workspace office (Gmail add-on).
const GUID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|g:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})$/i;

async function view(env) {
  const clients = await loadClients(env);
  const month = pacificToday().slice(0, 7);
  const paying = Object.values(clients).filter((c) => c.billing === "stripe" && c.active);
  // Enterprise is billed monthly; a Personal plan is billed once a year, so it's counted separately.
  const ent = paying.filter((c) => c.plan !== "personal"), pers = paying.filter((c) => c.plan === "personal");
  const monthly = Math.round(ent.reduce((a, c) => a + Math.max(Number(c.users) || 0, MIN_USERS) * Number(c.rate || DEFAULT_RATE), 0) * 100) / 100;
  const yearly = pers.reduce((a, c) => a + (Number(c.users) || 0) * 25, 0);
  return {
    month, stripeMode: stripeMode(env), defaultRate: DEFAULT_RATE, minUsers: MIN_USERS, nextBill: nextMonth(month) + "-01",
    summary: { paying: ent.length, monthly, personalOrgs: pers.length, personalPeople: pers.reduce((a, c) => a + (Number(c.users) || 0), 0), yearly, canceling: paying.filter((c) => c.stripe && c.stripe.cancelAt).length, total: Object.keys(clients).length },
    clients: Object.entries(clients).map(([tid, c]) => ({ tid, ...c })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export async function onRequestGet({ request, env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  if (!(await isAdmin(request, env))) return json({ error: "Sign in with the Fakes.com admin account." }, 401);
  return json(await view(env));
}

export async function onRequestPost({ request, env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  if (!(await isAdmin(request, env))) return json({ error: "Sign in with the Fakes.com admin account." }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  if (b.testFlow) {
    // Silent test sign-up for a real client tenant: no email to the client, button for one mailbox only.
    const everyone = b.everyone === true;
    const email = String(b.email || "").trim().toLowerCase(), showTo = everyone ? "" : String(b.showTo || "").trim().toLowerCase();
    const re = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
    if (!re.test(email) || (!everyone && !re.test(showTo))) return json({ error: everyone ? "Enter the employee's email address." : "Enter both email addresses." }, 400);
    if (await isGoogleWorkspace(email.split("@")[1])) {
      // Google Workspace: straight to the price step (no app approval); emails go to hello@ only.
      const d = email.split("@")[1];
      const rec = await newFlow(env, { email, domain: d, tid: "g:" + d, kind: "google", stage: "approved", verifiedAt: new Date().toISOString(), newsletter: false, test: { showTo } });
      return json({ link: "https://inbox.fakes.com/start?t=" + rec.requesterToken, tid: "g:" + d });
    }
    const t1 = await tenantOf(email.split("@")[1]);
    if (!t1) return json({ error: `${email.split("@")[1]} isn't a Microsoft 365 organization.` }, 400);
    if (everyone) {
      // Everyone installs only on our own test tenant: never on a tenant that is (or was) a real client.
      const existing = (await loadClients(env))[t1];
      if (existing && !existing.test) return json({ error: "That tenant is a real client. Everyone installs are only for our own test tenant." }, 400);
    } else if ((await tenantOf(showTo.split("@")[1])) !== t1) return json({ error: "The button mailbox must be in the same Microsoft 365 organization." }, 400);
    const rec = await newFlow(env, { email, domain: email.split("@")[1], tid: t1, stage: "verified", verifiedAt: new Date().toISOString(), newsletter: false, test: { showTo, ...(everyone ? { everyone: true } : {}) } });
    return json({ link: "https://inbox.fakes.com/start?t=" + rec.requesterToken, tid: t1 });
  }
  const tid = String(b.tid || "").trim().toLowerCase();
  if (!GUID.test(tid)) return json({ error: "Use a Microsoft tenant ID like 1a2b3c4d-1234-5678-9abc-1234567890ab, or g:yourdomain.com for a Google Workspace office." }, 400);
  const clients = await loadClients(env);
  if (b.endNow) {
    const c = clients[tid];
    if (!c) return json({ error: "No such client." }, 404);
    let out = { status: "canceled", refunded: null };
    if (c.billing === "stripe" && c.stripe && c.stripe.subscription) {
      try { out = await endNow(env, c, !!b.refund); } catch (e) { return json({ error: "Stripe: " + e.message }, 502); }
    }
    let removed = null;
    if (c.appApproved && appReady(env)) { try { removed = await uninstallForEveryone(await appToken(env, tid), tid); } catch (e) { removed = "failed: " + e.message.slice(0, 80); } }
    if (!b.block && !c.test) await sendEnded(env, c);
    clients[tid] = { ...c, active: false, installed: removed === "removed" ? false : c.installed, endedNotified: new Date().toISOString(), endedAt: new Date().toISOString(), blocked: !!b.block || !!c.blocked,
      stripe: c.stripe ? { ...c.stripe, status: out.status, cancelAt: null } : c.stripe, lastRefund: out.refunded || c.lastRefund || null };
    await saveClients(env, clients);
    return json({ ...(await view(env)), ended: out });
  }
  if (b.unblock) {
    const c = clients[tid];
    if (!c) return json({ error: "No such client." }, 404);
    clients[tid] = { ...c, blocked: false, endedAt: null };
    await saveClients(env, clients);
    const to = c.lastRequest && c.lastRequest.admin;
    let notified = null;
    if (to) {
      try {
        await sendMail(env, { to, fromName: "Check with Fakes", subject: "You're approved to sign up for Check with Fakes",
          text: `Hello,\n\nThanks for your patience. ${c.name} can now sign up for Check with Fakes: https://inbox.fakes.com/signup\n\nQuestions: reply to this email.\n\nFakes.com\nFAKES.COM, PO Box 8922, Calabasas, CA 91372-8922`,
          html: brandedEmail({ kicker: "Review complete", title: "You're approved to sign up",
            paras: ["Hello,", `Thanks for your patience. <b>${esc(c.name)}</b> can now sign up for the <b>Check with Fakes</b> button in Outlook.`],
            button: { label: "Sign up now", url: "https://inbox.fakes.com/signup" }, note: "Questions? Just reply to this email." }) });
        notified = to;
      } catch (e) { console.error("unblock notice", e.message); }
    }
    return json({ ...(await view(env)), notified });
  }
  if (b.cancelStripe) {
    const c = clients[tid];
    if (!c || c.billing !== "stripe") return json({ error: "That client isn't billed through Stripe." }, 400);
    try { const sub = await cancelAtPeriodEnd(env, c); clients[tid] = { ...c, stripe: { ...c.stripe, cancelAt: sub && sub.cancel_at } }; }
    catch (e) { return json({ error: "Stripe: " + e.message }, 502); }
    await saveClients(env, clients);
    return json(await view(env));
  }
  if (b.remove) {
    if (clients[tid] && clients[tid].billing === "stripe" && clients[tid].active)
      return json({ error: "This office pays through Stripe. Cancel its subscription first; the button turns off when the paid month ends." }, 400);
    delete clients[tid];
    await saveClients(env, clients);
    return json(await view(env));
  }
  const name = String(b.name || "").trim().slice(0, 80);
  const users = Number(b.users), rate = Number(b.rate ?? DEFAULT_RATE);
  const start = String(b.start || "");
  if (!name) return json({ error: "Enter the client's name." }, 400);
  if (!Number.isInteger(users) || users < 0 || users > 10000) return json({ error: "Users should be a whole number." }, 400);
  if (!(rate >= 0 && rate <= 100)) return json({ error: "Check the price per user." }, 400);
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) return json({ error: "Check the billing start date." }, 400);
  const prev = clients[tid];
  const history = (prev && prev.history) ? [...prev.history] : [];
  const today = pacificToday();
  if (!prev) history.push({ date: start && start < today ? start : today, users });
  else if (Number(prev.users) !== users) {
    // Keep one entry per day: the count at the end of the day is what counts for billing.
    const i = history.findIndex((h) => h.date === today);
    if (!history.length) history.push({ date: prev.start || (prev.added || today).slice(0, 10), users: Number(prev.users) });
    if (i >= 0) history[i].users = users; else history.push({ date: today, users });
  }
  if (prev && prev.billing === "stripe" && Number(prev.users) !== users) {
    try { await changeStripeUsers(env, prev, users); } catch (e) { return json({ error: "Stripe didn't take the new count: " + e.message }, 502); }
  }
  clients[tid] = { ...(prev || {}), name, users, rate, start, active: !!b.active, history: history.slice(-60), updated: new Date().toISOString() };
  if (!clients[tid].added) clients[tid].added = clients[tid].updated;
  await saveClients(env, clients);
  return json(await view(env));
}
