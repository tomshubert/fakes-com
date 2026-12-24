// Fair use for Check with Fakes (Tom, Dec 24, 2026; terms section "Fair use", TERMS_VERSION in lib/terms.js).
// Each plan includes a monthly pool of AI checks, shared by everyone on it:
//   Enterprise (Outlook or Gmail): 40 per billed user (5-user minimum), so at least 200 a month.
//   Personal: 50 per covered person.
// A check costs about 2.5 cents of AI (measured Dec 23, 2026), so a full pool costs about $1.00 per Enterprise
// user ($1.50 price) and $1.25 per Personal person ($25 a year = $2.08 a month): never a loss.
// Repeat checks of the same email answered from the saved verdict are free and don't count. The 25-a-day
// per-person cap in the check functions stays as a safety net.
//
// Watching (Tom asked to know early when a subscriber uses checks at a worrying rate): after each counted check,
// hello@fakes.com gets one "[Fakes usage]" email per subscriber per month for each of these, the first time it
// happens: on pace to use the whole pool before the month ends (from day 5, at 25%+ used), 75% used, pool used
// up. When the pool is used up, the subscriber (and the office's admin) gets one email too. Counts only; nothing
// about any email is kept. KV: office:pool:<key>:<month> (count), office:usealert:<key>:<month>:<kind>.
import { loadClients } from "./office-clients.js";
import { sendMail } from "./mail.js";
import { brandedEmail, esc } from "./email-template.js";

export const FAIR_USE = { enterprisePerUser: 40, personalPerPerson: 50, minUsers: 5, perPersonPerDay: 25 };
const KEEP = 60 * 60 * 24 * 400;
const monthOf = (d = new Date()) => d.toISOString().slice(0, 7);
const monthName = (m) => new Date(m + "-15T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric" });

// key: office tenant id, "g:<domain>" (Gmail office) or "p:<email>" (personal). Free-trial keys ("t:") have
// their own 3-check limit and no pool.
export async function allowanceFor(env, key) {
  if (key.startsWith("t:")) return null;
  if (key.startsWith("p:")) {
    const email = key.slice(2);
    return { allowance: FAIR_USE.personalPerPerson, name: email, plan: "personal", contacts: [email] };
  }
  const c = (await loadClients(env))[key];
  if (!c) return null;
  const contacts = [c.contacts && c.contacts.subscriber && c.contacts.subscriber.email,
    (c.contacts && c.contacts.admin && c.contacts.admin.email) || c.adminEmail].filter(Boolean).map((x) => String(x).toLowerCase());
  if (c.plan === "personal") {
    const n = Math.max(1, (c.people || []).length || Number(c.users) || 1);
    return { allowance: n * FAIR_USE.personalPerPerson, name: c.name, plan: "personal", contacts: [...new Set(contacts)] };
  }
  const billed = Math.max(Number(c.users) || 0, FAIR_USE.minUsers);
  return { allowance: billed * FAIR_USE.enterprisePerUser, name: c.name, plan: "enterprise", contacts: [...new Set(contacts)] };
}

export async function poolUsed(env, key, month = monthOf()) {
  return Number((await env.LIMITS.get(`office:pool:${key}:${month}`)) || 0);
}

// Before a check: is there room left in this month's pool?
export async function poolCheck(env, key) {
  const a = await allowanceFor(env, key);
  if (!a) return { ok: true };
  const used = await poolUsed(env, key);
  return { ok: used < a.allowance, used, allowance: a.allowance, plan: a.plan, month: monthName(monthOf()) };
}

// The message a person sees when the pool is used up.
export function poolFullMessage(p) {
  return p.plan === "personal"
    ? `You've used this month's ${p.allowance} checks (fair use on your plan). Checks start again on the 1st. Until then you can check emails for free at fakes.com/check. Questions: hello@fakes.com.`
    : `Your organization has used its ${p.allowance} checks for ${p.month} (fair use on your plan, shared by everyone). Checks start again on the 1st, and your subscriber has been told. Until then you can check emails for free at fakes.com/check.`;
}

async function once(env, key, month, kind) {
  const k = `office:usealert:${key}:${month}:${kind}`;
  if (await env.LIMITS.get(k)) return false;
  await env.LIMITS.put(k, new Date().toISOString(), { expirationTtl: KEEP });
  return true;
}

// After a counted check: add it to the pool and send any early warnings. Returns a promise (use waitUntil).
export async function poolCount(env, key) {
  const a = await allowanceFor(env, key);
  if (!a) return;
  const month = monthOf(), k = `office:pool:${key}:${month}`;
  const used = Number((await env.LIMITS.get(k)) || 0) + 1;
  await env.LIMITS.put(k, String(used), { expirationTtl: KEEP });

  const now = new Date(), day = now.getUTCDate();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const projected = Math.round((used / day) * daysInMonth);
  const pct = Math.round((used / a.allowance) * 100);
  const facts = `${a.name} (${a.plan === "personal" ? "Personal" : "Enterprise"}): ${used} of ${a.allowance} checks used in ${monthName(month)} (${pct}%), day ${day} of ${daysInMonth}; at this pace about ${projected} by month end. Estimated AI cost so far about $${(used * 0.025).toFixed(2)}.`;
  const tell = (subject, note) => sendMail(env, { to: "hello@fakes.com", fromName: "Check with Fakes", subject: `[Fakes usage] ${subject}: ${a.name}`.slice(0, 180),
    text: `${facts}\n\n${note}\n\nConsole: https://console.fakes.com/#office=${encodeURIComponent(key)}` }).catch(() => {});

  const jobs = [];
  if (used >= a.allowance && (await once(env, key, month, "full"))) {
    jobs.push(tell("Fair-use pool used up", "Checks are paused for this subscriber until the 1st. They've been emailed. If this keeps happening, consider contacting them about a custom plan."));
    for (const to of a.contacts) {
      jobs.push(sendMail(env, { to, fromName: "Check with Fakes", subject: "Check with Fakes: this month's checks are used up",
        text: `Hello,\n\n${a.name} has used all ${a.allowance} checks included for ${monthName(month)} under the fair-use part of our terms. The button will start checking again on the 1st. Until then, anyone can check an email for free at fakes.com/check.\n\nIf you need more checks, reply to this email or write to hello@fakes.com and we'll work out a plan that fits.`,
        html: brandedEmail({ kicker: "Fair use", title: "This month's checks are used up",
          paras: ["Hello,", `<b>${esc(a.name)}</b> has used all <b>${a.allowance}</b> checks included for ${esc(monthName(month))} under the fair-use part of our terms.`,
            "The button will start checking again on the 1st. Until then, anyone can check an email for free at <b>fakes.com/check</b>.",
            "If you need more checks, reply to this email or write to <b>hello@fakes.com</b> and we'll work out a plan that fits."] }) }).catch(() => {}));
    }
  } else if (pct >= 75 && (await once(env, key, month, "75"))) {
    await once(env, key, month, "pace"); // the 75% email already covers the early warning
    jobs.push(tell("75% of fair-use pool used", "No action taken yet; they'll be paused if they reach 100% before the 1st."));
  } else if (day >= 5 && pct >= 25 && projected >= a.allowance && (await once(env, key, month, "pace"))) {
    jobs.push(tell("On pace to exceed fair use", "Early warning only. Nothing has been limited."));
  }
  await Promise.allSettled(jobs);
}

// A person reached the 25-a-day cap: tell Tom once per person per month.
export async function dailyCapHit(env, key, who) {
  const month = monthOf();
  const a = await allowanceFor(env, key);
  if (!(await once(env, key, month, "daycap:" + String(who).slice(0, 80)))) return;
  await sendMail(env, { to: "hello@fakes.com", fromName: "Check with Fakes", subject: `[Fakes usage] Daily cap reached: ${a ? a.name : key}`.slice(0, 180),
    text: `${who} at ${a ? a.name : key} reached the ${FAIR_USE.perPersonPerDay}-checks-a-day cap today. That's unusual (maybe a script or someone checking every email). Console: https://console.fakes.com/#office=${encodeURIComponent(key)}` }).catch(() => {});
}
