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
// Dates are Pacific time, Tom's time zone. A client is charged for a month when it is active, has a
// user count, and its billing start date falls on or before the month's last day.
export function pacificToday(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function lastDayOf(month) { // "2026-12" -> "2026-12-31"
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const money = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function chargesFor(clients, month) {
  const end = lastDayOf(month);
  const [y, m] = month.split("-").map(Number);
  const label = `${MONTHS[m - 1]} ${y}`, span = `${MONTHS[m - 1]} 1 thru ${MONTHS[m - 1]} ${Number(end.slice(8))}, ${y}`;
  return Object.entries(clients)
    .filter(([, c]) => c.active && Number(c.users) > 0 && (!c.start || c.start <= end))
    .map(([tid, c]) => {
      const users = Number(c.users), rate = Number(c.rate || DEFAULT_RATE), total = Math.round(users * rate * 100) / 100;
      return {
        tid, name: c.name, users, rate, total,
        subject: `Charges to ${c.name} for the Fakes.com Outlook add-in, ${label}`,
        text: `${users} @ ${money(rate)} = ${money(total)} - "Check with Fakes" Outlook add-in, per licensed Microsoft 365 mailbox user - ${span}\nTotal ${money(total)}\n`,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Sends each client's charge for the month once (a KV marker per client and month prevents repeats).
export async function sendCharges(env, month, { force = false } = {}) {
  const to = env.OFFICE_BILLING_EMAIL;
  if (!to || !env.BREVO_API_KEY) return { error: "Billing email isn't set up (OFFICE_BILLING_EMAIL / BREVO_API_KEY)." };
  const charges = chargesFor(await loadClients(env), month);
  const results = [];
  for (const ch of charges) {
    const mark = `office:billed:${month}:${ch.tid}`;
    if (!force && (await env.LIMITS.get(mark))) { results.push({ name: ch.name, status: "already sent" }); continue; }
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { name: "Fakes.com Office", email: "hello@fakes.com" }, to: [{ email: to }], subject: ch.subject, textContent: ch.text }),
    });
    if (r.ok) {
      await env.LIMITS.put(mark, JSON.stringify({ users: ch.users, rate: ch.rate, total: ch.total, sent: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 800 });
      results.push({ name: ch.name, status: "sent", total: ch.total });
    } else {
      const err = (await r.text()).slice(0, 200);
      console.error("office charge failed", r.status, err);
      results.push({ name: ch.name, status: `failed (${r.status})` });
    }
  }
  return { month, results };
}
