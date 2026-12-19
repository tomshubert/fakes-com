// Office plan clients: who may use the "Check with Fakes" Outlook button and what they are charged.
// Kept in KV (office:clients) and edited from the console at office.fakes.com/office/admin, so client
// names never go into the repository. The older OFFICE_TENANTS setting still works for any tenant it lists.
import { verifyMsIdToken } from "./msauth.js";

const KEY = "office:clients";
export const DEFAULT_RATE = 1.5;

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

// Tom only: a Microsoft sign-in from the Fakes.com tenant (OFFICE_ADMIN_TENANTS), or the report key.
export async function isAdmin(request, env) {
  const url = new URL(request.url);
  const key = url.searchParams.get("key") || request.headers.get("x-report-key") || "";
  if (env.OFFICE_REPORT_KEY && key.length >= 24 && key === env.OFFICE_REPORT_KEY) return "report";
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

// billed(tid, month) -> true if that service month was already charged for that client.
// runMonth is the month whose last day the charges go out (normally the current month).
export function chargesFor(clients, runMonth, billed = () => false) {
  const ahead = nextMonth(runMonth);
  const [ay, am] = ahead.split("-").map(Number);
  const [ry, rm] = runMonth.split("-").map(Number);
  const runEnd = lastDayOf(runMonth), aheadEnd = lastDayOf(ahead);
  const dim = Number(runEnd.slice(8));
  const out = [];
  for (const [tid, c] of Object.entries(clients)) {
    const users = Number(c.users), rate = Number(c.rate || DEFAULT_RATE);
    if (!c.active || !(users > 0)) continue;
    const start = c.start || `${runMonth}-01`;
    const lines = [], months = [];
    // Catch-up for this month: only if it was never billed (a client that started this month).
    if (start <= runEnd && !billed(tid, runMonth)) {
      const from = start < `${runMonth}-01` ? 1 : Number(start.slice(8));
      const days = dim - from + 1;
      if (days === dim) {
        const total = cents(users * rate);
        lines.push({ total, text: `${users} @ ${money(rate)} = ${money(total)} - ${PRODUCT} - ${MONTHS[rm - 1]} 1 thru ${MONTHS[rm - 1]} ${dim}, ${ry}` });
      } else {
        const total = cents(users * rate * days / dim);
        lines.push({ total, text: `${users} @ ${money(rate)} x ${days}/${dim} days = ${money(total)} - ${PRODUCT} - prorated ${MONTHS[rm - 1]} ${from} thru ${MONTHS[rm - 1]} ${dim}, ${ry}` });
      }
      months.push(runMonth);
    }
    // Next month in advance.
    if (start <= aheadEnd && !billed(tid, ahead)) {
      const total = cents(users * rate);
      lines.push({ total, text: `${users} @ ${money(rate)} = ${money(total)} - ${PRODUCT} - ${MONTHS[am - 1]} 1 thru ${MONTHS[am - 1]} ${Number(aheadEnd.slice(8))}, ${ay} (in advance)` });
      months.push(ahead);
    }
    if (!lines.length) continue;
    const total = cents(lines.reduce((a, l) => a + l.total, 0));
    out.push({
      tid, name: c.name, users, rate, total, months,
      subject: `Charges to ${c.name} for the Fakes.com Outlook add-in, ${MONTHS[am - 1]} ${ay}`,
      text: lines.map((l) => l.text).join("\n") + `\nTotal ${money(total)}\n`,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function billedLookup(env, clients, runMonth) {
  const seen = new Set();
  for (const tid of Object.keys(clients)) for (const m of [runMonth, nextMonth(runMonth)]) {
    if (await env.LIMITS.get(`office:billed:${m}:${tid}`)) seen.add(`${m}:${tid}`);
  }
  return (tid, m) => seen.has(`${m}:${tid}`);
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
      for (const m of ch.months) await env.LIMITS.put(`office:billed:${m}:${ch.tid}`, JSON.stringify({ users: ch.users, rate: ch.rate, sent: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 800 });
      results.push({ name: ch.name, status: "sent", total: ch.total });
    } else {
      console.error("office charge failed", r.status, (await r.text()).slice(0, 200));
      results.push({ name: ch.name, status: `failed (${r.status})` });
    }
  }
  return { month: runMonth, results };
}
