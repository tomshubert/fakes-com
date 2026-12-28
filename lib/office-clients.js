// Office plan clients: who may use the "Check with Fakes" Outlook button and what they are charged.
// Kept in KV (office:clients) and edited from the console at inbox.fakes.com/office/admin, so client
// names never go into the repository. The older OFFICE_TENANTS setting still works for any tenant it lists.
import { verifyMsIdToken } from "./msauth.js";
import { accessEmail } from "./access.js";

const KEY = "office:clients";
export const DEFAULT_RATE = 1.5;
export const MIN_USERS = 5;   // every office is billed for at least this many users

export async function loadClients(env) {
  let kv = {};
  try { kv = JSON.parse((await env.LIMITS.get(KEY)) || "{}"); } catch {}
  let legacy = {};
  try { legacy = JSON.parse(env.OFFICE_TENANTS || "{}"); } catch {}
  for (const [tid, name] of Object.entries(legacy)) {
    if (!kv[tid]) kv[tid] = { name, users: 0, rate: DEFAULT_RATE, start: "", active: true, legacy: true };
  }
  return kv;
}

export async function saveClients(env, clients) {
  const clean = {};
  for (const [tid, c] of Object.entries(clients)) { const { legacy, ...rest } = c; clean[tid] = rest; }
  await env.LIMITS.put(KEY, JSON.stringify(clean));
}

// The organization's name if it may use the button right now, otherwise null.
export async function enrolledOrg(env, tid) {
  const c = (await loadClients(env))[tid];
  return c && c.active ? c.name : null;
}
// Personal plan inside a Microsoft 365 organization (1-4 mailboxes, $25 per person per year): only the
// people the organization paid for are covered. Returns the org name, "notcovered", or null.
export async function enrolledFor(env, tid, email) {
  const c = (await loadClients(env))[tid];
  if (!c || !c.active) return null;
  if (c.plan === "personal") return (c.covered || []).includes(String(email || "").toLowerCase()) ? c.name : "notcovered";
  return c.name;
}
export const PERSONAL_ORG_MAX = 4;  // mailboxes; at 5 or more only Enterprise is offered

const REPORT_PATHS = /^\/api\/office\/(usage|costs|detail|personals|gmaildiag)\/?$/;
function sameString(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
// Tom only: his Cloudflare Access sign-in on console.fakes.com, a Microsoft sign-in from the Fakes.com
// tenant (OFFICE_ADMIN_TENANTS), or the report key.
export async function isAdmin(request, env) {
  const url = new URL(request.url);
  const viaAccess = await accessEmail(request, env);
  if (viaAccess) return viaAccess;
  // The report key (Monday report) is read-only: GET requests to the report endpoints only, never changes
  // (security review, Dec 28, 2026). Compared in constant time.
  const key = request.headers.get("x-report-key") || url.searchParams.get("key") || "";
  if (key && request.method === "GET" && REPORT_PATHS.test(url.pathname) && env.OFFICE_REPORT_KEY && key.length >= 24 && sameString(key, env.OFFICE_REPORT_KEY)) return "report";
  const auth = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!auth) return null;
  try {
    const c = await verifyMsIdToken(auth, env.OFFICE_CLIENT_ID);
    const admins = String(env.OFFICE_ADMIN_TENANTS || "").split(",").map((s) => s.trim()).filter(Boolean);
    return admins.includes(c.tid) ? c.name || "admin" : null;
  } catch { return null; }
}

// ---- Monthly charges -------------------------------------------------------------------------------
// Charged in advance. On the last day of each month (Pacific, Tom's time zone) every active client gets one
// email covering NEXT month in full, plus, for a client who started this month, a prorated line for the rest
// of this month (from its billing start date). Each service month is marked as billed per client
// (office:billed:<YYYY-MM>:<tid>), so a month is never charged twice.
export function pacificToday(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function lastDayOf(month) { // "2026-12" -> "2026-12-31"
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}
export function nextMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const money = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cents = (n) => Math.round(n * 100 + 1e-9) / 100;
const PRODUCT = `"Check with Fakes" Outlook add-in, per licensed Microsoft 365 mailbox user`;

// How many users the client had on a given day: the last change on or before that day (c.history holds
// {date, users} entries written by the console whenever the count changes).
export function usersOn(c, date) {
  const h = (c.history || []).filter((x) => x.date <= date).sort((a, b) => a.date.localeCompare(b.date));
  return h.length ? Number(h[h.length - 1].users) : Number(c.users);
}
const billable = (n) => Math.max(Number(n) || 0, MIN_USERS);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// billed(tid, month) -> the record saved when that service month was charged ({users, rate, ...}) or null.
// runMonth is the month whose last day the charges go out (normally the current month).
export function chargesFor(clients, runMonth, billed = () => null) {
  const ahead = nextMonth(runMonth);
  const [ay, am] = ahead.split("-").map(Number);
  const [ry, rm] = runMonth.split("-").map(Number);
  const runEnd = lastDayOf(runMonth), aheadEnd = lastDayOf(ahead);
  const dim = Number(runEnd.slice(8));
  const M = MONTHS[rm - 1];
  const day = (d) => `${runMonth}-${String(d).padStart(2, "0")}`;
  const minNote = (actual) => (actual < MIN_USERS ? ` (${MIN_USERS}-user minimum; ${plural(actual, "user")})` : "");
  const out = [];
  for (const [tid, c] of Object.entries(clients)) {
    const rate = Number(c.rate || DEFAULT_RATE);
    if (!c.active || !(Number(c.users) > 0)) continue;
    if (c.billing === "stripe") continue;   // billed automatically by Stripe, not by charge email
    const start = c.start || `${runMonth}-01`;
    const lines = [], months = [];
    const done = billed(tid, runMonth);

    if (start <= runEnd && !done) {
      // This month was never billed (the client started this month): charge from its start day,
      // following any user-count changes day by day.
      const from = start < `${runMonth}-01` ? 1 : Number(start.slice(8));
      const counts = [];
      for (let d = from; d <= dim; d++) counts.push(billable(usersOn(c, day(d))));
      const days = counts.length, userDays = counts.reduce((a, n) => a + n, 0);
      const total = cents(rate * userDays / dim);
      const steady = counts.every((n) => n === counts[0]);
      const actual = usersOn(c, runEnd);
      let text;
      if (steady && days === dim) text = `${counts[0]} @ ${money(rate)} = ${money(total)} - ${PRODUCT} - ${M} 1 thru ${M} ${dim}, ${ry}${minNote(actual)}`;
      else if (steady) text = `${counts[0]} @ ${money(rate)} x ${days}/${dim} days = ${money(total)} - ${PRODUCT} - prorated ${M} ${from} thru ${M} ${dim}, ${ry}${minNote(actual)}`;
      else text = `${userDays} user-days @ ${money(rate)}/${dim} days = ${money(total)} - ${PRODUCT} - prorated ${M} ${from} thru ${M} ${dim}, ${ry} (user count changed during the month)`;
      lines.push({ total, text });
      months.push(runMonth);
    } else if (done && !done.addOn && start <= runEnd) {
      // This month was billed in advance; charge for users added since, from the day they were added.
      // Users removed mid-month get no credit: the lower count applies from next month.
      const paid = Number(done.billedUsers || billable(done.users));
      let extraDays = 0; const adds = [];
      let prev = paid;
      for (let d = 1; d <= dim; d++) {
        const n = billable(usersOn(c, day(d)));
        if (n > paid) extraDays += n - paid;
        if (n > prev) adds.push(`${M} ${d}: ${prev} to ${n}`);
        prev = n;
      }
      if (extraDays > 0) {
        const total = cents(rate * extraDays / dim);
        lines.push({ total, addOn: true, text: `${extraDays} added user-days @ ${money(rate)}/${dim} days = ${money(total)} - ${PRODUCT} - users added during ${M} ${ry} (${adds.join("; ")})` });
        months.push(`${runMonth}+`);
      }
    }

    // Next month in advance, at the count on the last day of this month.
    if (start <= aheadEnd && !billed(tid, ahead)) {
      const actual = usersOn(c, runEnd), n = billable(actual);
      const total = cents(n * rate);
      lines.push({ total, text: `${n} @ ${money(rate)} = ${money(total)} - ${PRODUCT} - ${MONTHS[am - 1]} 1 thru ${MONTHS[am - 1]} ${Number(aheadEnd.slice(8))}, ${ay} (in advance${actual < MIN_USERS ? `; ${MIN_USERS}-user minimum, ${plural(actual, "user")}` : ""})` });
      months.push(ahead);
    }
    if (!lines.length) continue;
    const total = cents(lines.reduce((a, l) => a + l.total, 0));
    out.push({
      tid, name: c.name, users: billable(usersOn(c, runEnd)), rate, total, months,
      subject: `Charges to ${c.name} for the Fakes.com Outlook add-in, ${MONTHS[am - 1]} ${ay}`,
      text: lines.map((l) => l.text).join("\n") + `\nTotal ${money(total)}\n`,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function billedLookup(env, clients, runMonth) {
  const seen = new Map();
  for (const tid of Object.keys(clients)) for (const m of [runMonth, nextMonth(runMonth)]) {
    const v = await env.LIMITS.get(`office:billed:${m}:${tid}`);
    if (v) { try { seen.set(`${m}:${tid}`, JSON.parse(v)); } catch { seen.set(`${m}:${tid}`, {}); } }
  }
  return (tid, m) => seen.get(`${m}:${tid}`) || null;
}

// Sends the charges due on runMonth's last day. Months already billed are skipped, so it is safe to repeat.
export async function sendCharges(env, runMonth) {
  const to = env.OFFICE_BILLING_EMAIL;
  if (!to || !env.BREVO_API_KEY) return { error: "Billing email isn't set up (OFFICE_BILLING_EMAIL / BREVO_API_KEY)." };
  const clients = await loadClients(env);
  const charges = chargesFor(clients, runMonth, await billedLookup(env, clients, runMonth));
  const results = [];
  for (const ch of charges) {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { name: "Fakes.com Office", email: "hello@fakes.com" }, to: [{ email: to }], subject: ch.subject, textContent: ch.text }),
    });
    if (r.ok) {
      const ttl = { expirationTtl: 60 * 60 * 24 * 800 }, sent = new Date().toISOString();
      for (const m of ch.months) {
        if (m.endsWith("+")) { // added-users charge for a month already billed: note it on that month's record
          const key = `office:billed:${m.slice(0, -1)}:${ch.tid}`;
          let rec = {}; try { rec = JSON.parse((await env.LIMITS.get(key)) || "{}"); } catch {}
          await env.LIMITS.put(key, JSON.stringify({ ...rec, addOn: sent }), ttl);
        } else {
          await env.LIMITS.put(`office:billed:${m}:${ch.tid}`, JSON.stringify({ users: ch.users, billedUsers: ch.users, rate: ch.rate, sent }), ttl);
        }
      }
      results.push({ name: ch.name, status: "sent", total: ch.total });
    } else {
      console.error("office charge failed", r.status, (await r.text()).slice(0, 200));
      results.push({ name: ch.name, status: `failed (${r.status})` });
    }
  }
  return { month: runMonth, results };
}
