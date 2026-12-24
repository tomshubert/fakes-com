// GET /api/office/usage?month=YYYY-MM : office plan usage per client organization (users and checks),
// for billing. Only for Tom: a Microsoft sign-in from an organization in OFFICE_ADMIN_TENANTS
// (the Fakes.com tenant), or the report key used by the Monday report (OFFICE_REPORT_KEY).
import { allowanceFor, poolUsed } from "../../../lib/fairuse.js";
import { loadClients, isAdmin } from "../../../lib/office-clients.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });


async function listAll(kv, prefix) {
  const out = []; let cursor;
  do { const r = await kv.list({ prefix, cursor }); out.push(...r.keys.map(k => k.name)); cursor = r.list_complete ? null : r.cursor; } while (cursor);
  return out;
}

// Keys look like office:<kind>:<tid>:<month>:<user>, and tid itself can contain ":" (g:<domain> for Gmail
// offices, p:<email> for Personal plans), so read month and user from the right.
function splitUseKey(k) { const parts = k.split(":").slice(2); const user = parts.pop(); const m = parts.pop(); return { tid: parts.join(":"), m, user }; }

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  if (!(await isAdmin(request, env))) return json({ error: "Sign in with the Fakes.com admin account." }, 401);
  const month = /^\d{4}-\d{2}$/.test(url.searchParams.get("month") || "") ? url.searchParams.get("month") : new Date().toISOString().slice(0, 7);
  const names = Object.fromEntries(Object.entries(await loadClients(env)).map(([tid, c]) => [tid, c.name]));
  const orgs = {};
  for (const tid of Object.keys(names)) orgs[tid] = { org: names[tid], users: 0, checks: 0, people: [] };
  const keys = await listAll(env.LIMITS, "office:use:");
  for (const k of keys) {
    const { tid, m, user } = splitUseKey(k);
    if (m !== month) continue;
    const n = Number((await env.LIMITS.get(k)) || 0);
    const who = (await env.LIMITS.get(`office:name:${tid}:${user}`)) || user;
    const o = orgs[tid] || (orgs[tid] = { org: names[tid] || (tid.startsWith("p:") ? "Personal plan: " + tid.slice(2) : tid.startsWith("t:") ? "Gmail free trial: " + tid.slice(2) : "(no longer enrolled)"), users: 0, checks: 0, people: [] });
    o.users += 1; o.checks += n; o.people.push({ who, checks: n });
  }
  const list = Object.entries(orgs).map(([tenantId, o]) => ({ tenantId, ...o, people: o.people.sort((a, b) => b.checks - a.checks) }))
    .sort((a, b) => a.org.localeCompare(b.org));
  // Fair use (lib/fairuse.js): this month's pool for each subscriber, how much is used and the month-end pace.
  const now = new Date(), day = now.getUTCDate(), dim = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  for (const o of list) {
    const a = await allowanceFor(env, o.tenantId).catch(() => null);
    if (!a) continue;
    const used = await poolUsed(env, o.tenantId, month);
    const pace = month === now.toISOString().slice(0, 7) ? Math.round((used / day) * dim) : used;
    o.fairUse = { used, allowance: a.allowance, pct: Math.round((used / a.allowance) * 100), pace, watch: pace >= a.allowance || used >= a.allowance * 0.75 };
  }
  return json({ month, organizations: list, total_users: list.reduce((a, o) => a + o.users, 0), total_checks: list.reduce((a, o) => a + o.checks, 0) });
}
