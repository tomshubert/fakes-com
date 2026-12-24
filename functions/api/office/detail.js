// GET /api/office/detail?tid=... (console only): everything about one office for its detail page:
// contacts, billing, button, people and their activity, what the button found, cost vs. income by month,
// referrals and the sign-up timeline. Counts only; no email content is ever stored.
import { allowanceFor, poolUsed } from "../../../lib/fairuse.js";
import { loadClients, isAdmin, MIN_USERS, DEFAULT_RATE } from "../../../lib/office-clients.js";
import { stripeMode } from "../../../lib/stripe.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
async function listAll(kv, prefix) {
  const out = []; let cursor;
  do { const r = await kv.list({ prefix, cursor }); out.push(...r.keys.map((k) => k.name)); cursor = r.list_complete ? null : r.cursor; } while (cursor);
  return out;
}
const num = async (kv, k) => Number((await kv.get(k)) || 0);
function lastMonths(n) {
  const out = [], d = new Date(); d.setUTCDate(1);
  for (let i = 0; i < n; i++) { out.unshift(d.toISOString().slice(0, 7)); d.setUTCMonth(d.getUTCMonth() - 1); }
  return out;
}
// Billed users at the end of a month, from the dated history of user counts.
function usersAt(c, month) {
  const end = month + "-31";
  const h = (c.history || []).filter((x) => x.date <= end).sort((a, b) => a.date.localeCompare(b.date));
  return h.length ? h[h.length - 1].users : null;
}

// Keys look like office:<kind>:<tid>:<month>:<user>, and tid itself can contain ":" (g:<domain> for Gmail
// offices, p:<email> for Personal plans), so read month and user from the right.
function splitUseKey(k) { const parts = k.split(":").slice(2); const user = parts.pop(); const m = parts.pop(); return { tid: parts.join(":"), m, user }; }

export async function onRequestGet({ request, env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  const tid = (new URL(request.url).searchParams.get("tid") || "").toLowerCase().trim();
  const clients = await loadClients(env), c = clients[tid];
  if (!c) return json({ error: "No such office." }, 404);
  const kv = env.LIMITS, months = lastMonths(6), cur = months[months.length - 1];

  // People: every user who has used the button, with checks per month, flagged emails and last use.
  const people = {};
  for (const k of await listAll(kv, `office:use:${tid}:`)) {
    const { m, user } = splitUseKey(k);
    const p = people[user] || (people[user] = { user, months: {}, total: 0, flagged: 0 });
    const n = await num(kv, k); p.months[m] = n; p.total += n;
  }
  for (const k of await listAll(kv, `office:uf:${tid}:`)) {
    const { user } = splitUseKey(k);
    if (people[user]) people[user].flagged += await num(kv, k);
  }
  for (const p of Object.values(people)) {
    p.name = (await kv.get(`office:name:${tid}:${p.user}`)) || p.user;
    p.last = (await kv.get(`office:last:${tid}:${p.user}`)) || null;
    p.thisMonth = p.months[cur] || 0;
  }

  // Month by month: checks, what was found, feedback, AI cost and income.
  const mode = stripeMode(env);
  const byMonth = [];
  for (const m of months) {
    const checks = Object.values(people).reduce((a, p) => a + (p.months[m] || 0), 0);
    const found = { likely_scam: await num(kv, `office:vt:${tid}:${m}:likely_scam`), suspicious: await num(kv, `office:vt:${tid}:${m}:suspicious`), no_red_flags_found: await num(kv, `office:vt:${tid}:${m}:no_red_flags_found`) };
    const feedback = { up: await num(kv, `office:fb:${tid}:${m}:up`), down: await num(kv, `office:fb:${tid}:${m}:down`), wrong: await num(kv, `office:fb:${tid}:${m}:wrong`) };
    const aiCost = (await num(kv, `cost:office:${tid}:${m}`)) / 1e6;
    let income = 0;
    const billed = await kv.get(`office:billed:${m}:${tid}`);
    if (billed) { try { const b = JSON.parse(billed); income = (b.billedUsers || b.users) * b.rate; } catch {} }
    else if (c.billing === "stripe" && !c.test) {
      // Expected income for the month, until real Stripe amounts are read. An office that ended on the day it
      // started or the next (a trial run) never paid, so it counts nothing.
      const u = usersAt(c, m), started = (c.start || "9999") <= m + "-31", ended = c.endedAt && c.endedAt.slice(0, 7) < m;
      const neverPaid = c.endedAt && c.start && (new Date(c.endedAt) - new Date(c.start + "T00:00:00Z")) < 2 * 86400000; // ended within a day (UTC vs Pacific dates)
      if (u != null && started && !ended && !neverPaid && (c.active || c.endedAt)) income = Math.max(u, MIN_USERS) * Number(c.rate || DEFAULT_RATE);
    }
    byMonth.push({ month: m, checks, users: Object.values(people).filter((p) => p.months[m]).length, found, feedback, aiCost: Math.round(aiCost * 100) / 100, income: Math.round(income * 100) / 100 });
  }

  // Sign-up timeline from the sign-up record, if it came through the new journey.
  let timeline = [];
  if (c.flow) { const f = await kv.get(`flow:${c.flow}`); if (f) { try { timeline = JSON.parse(f).history || []; } catch {} } }
  for (const h of c.history || []) timeline.push({ at: h.date, what: `${h.users} user mailboxes` });
  if (c.endedAt) timeline.push({ at: c.endedAt, what: "ended" });
  timeline.sort((a, b) => String(a.at).localeCompare(String(b.at)));

  const referred = Object.entries(clients).filter(([, x]) => x.referredBy === tid).map(([t, x]) => ({ tid: t, name: x.name, active: !!x.active }));
  const stripeUrl = c.stripe && c.stripe.customer ? `https://dashboard.stripe.com/${mode === "test" ? "test/" : ""}customers/${c.stripe.customer}` : null;

  // Fair use (lib/fairuse.js): this month's shared pool of checks.
  const fa = await allowanceFor(env, tid).catch(() => null);
  const fairUse = fa ? { allowance: fa.allowance, used: await poolUsed(env, tid) } : null;
  return json({
    tid, client: c, mode, stripeUrl, months, byMonth, referred, fairUse,
    referredBy: c.referredBy && clients[c.referredBy] ? clients[c.referredBy].name : null,
    people: Object.values(people).sort((a, b) => b.thisMonth - a.thisMonth || b.total - a.total),
    timeline: timeline.slice(-60),
  });
}
