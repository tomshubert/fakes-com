// GET /api/office/costs?month=YYYY-MM : what the checker cost to run that month, for Tom's console.
// AI cost of the free checker on fakes.com and of each office client (lib/costs.js, recorded per check),
// next to what each client was charged. Fakes.com admin sign-in only.
import { loadClients, isAdmin } from "../../../lib/office-clients.js";
import { PRICES } from "../../../lib/costs.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const dollars = (micros) => Math.round(micros / 1e4) / 100;
export const MONTHLY_CREDIT = 100;        // Max plan's monthly API credit (linked Nov 22, 2026)
export const TRACKING_SINCE = "2026-12-19";

async function listAll(kv, prefix) {
  const out = []; let cursor;
  do { const r = await kv.list({ prefix, cursor }); out.push(...r.keys.map((k) => k.name)); cursor = r.list_complete ? null : r.cursor; } while (cursor);
  return out;
}

export async function onRequestGet({ request, env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  if (!(await isAdmin(request, env))) return json({ error: "Sign in with the Fakes.com admin account." }, 401);
  const url = new URL(request.url);
  const month = /^\d{4}-\d{2}$/.test(url.searchParams.get("month") || "") ? url.searchParams.get("month") : new Date().toISOString().slice(0, 7);
  const kv = env.LIMITS;

  // Free checker on fakes.com: checks from the daily stats, AI cost from the cost log.
  let webChecks = 0;
  for (const name of ["checks", "factchecks"]) {
    for (const k of await listAll(kv, `stats:${name}:${month}`)) webChecks += Number((await kv.get(k)) || 0);
  }
  const webMicros = Number((await kv.get(`cost:web:${month}`)) || 0);

  // Office clients.
  const clients = await loadClients(env);
  const useKeys = await listAll(kv, "office:use:");
  const checksBy = {};
  for (const k of useKeys) {
    const parts = k.split(":").slice(2); parts.pop(); const m = parts.pop(), tid = parts.join(":");
    if (m === month) checksBy[tid] = (checksBy[tid] || 0) + Number((await kv.get(k)) || 0);
  }
  const tids = new Set([...Object.keys(clients), ...Object.keys(checksBy)]);
  const office = [];
  for (const tid of tids) {
    const micros = Number((await kv.get(`cost:office:${tid}:${month}`)) || 0);
    const billed = await kv.get(`office:billed:${month}:${tid}`);
    let revenue = 0;
    if (billed) { try { const b = JSON.parse(billed); revenue = Math.round((b.billedUsers || b.users) * b.rate * 100) / 100; } catch {} }
    else if (c && c.billing === "stripe" && c.active) revenue = Math.round(Math.max(Number(c.users) || 0, 5) * Number(c.rate || 1.5) * 100) / 100;
    const c = clients[tid];
    office.push({ tid, name: c ? c.name : "(no longer a client)", checks: checksBy[tid] || 0, aiCost: dollars(micros), revenue, billed: !!billed || (c && c.billing === "stripe") });
  }
  office.sort((a, b) => a.name.localeCompare(b.name));

  const officeMicros = office.reduce((a, o) => a + Math.round(o.aiCost * 1e6), 0);
  const totalAi = dollars(webMicros + officeMicros);
  const revenue = Math.round(office.reduce((a, o) => a + o.revenue, 0) * 100) / 100;
  return json({
    month, trackingSince: TRACKING_SINCE, prices: PRICES, monthlyCredit: MONTHLY_CREDIT,
    web: { checks: webChecks, aiCost: dollars(webMicros), perCheck: webChecks ? Math.round(webMicros / webChecks / 1e4) / 100 : null },
    office,
    totals: { aiCost: totalAi, creditUsedPct: Math.round((totalAi / MONTHLY_CREDIT) * 1000) / 10, officeRevenue: revenue },
    other: [
      { name: "Cloudflare (hosting, checker, database)", cost: "Free plan" },
      { name: "Brevo (newsletter, alerts, charge emails)", cost: "Free plan, 300 emails a day" },
      { name: "Google Web Risk (link safety checks)", cost: "Free tier" },
      { name: "Daily alerts and guides (Claude scheduled tasks)", cost: "Included in your Max plan, not API credit" },
      { name: "Domain fakes.com", cost: "Yearly renewal, in the Money Ledger" },
    ],
  });
}
