// /api/office/clients: the office plan client list, for Tom's console at office.fakes.com/office/admin.
// GET lists clients and this month's charges; POST adds, edits or removes one. Fakes.com admin sign-in only.
import { loadClients, saveClients, isAdmin, chargesFor, billedLookup, pacificToday, nextMonth, DEFAULT_RATE, MIN_USERS } from "../../../lib/office-clients.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function view(env) {
  const clients = await loadClients(env);
  const month = pacificToday().slice(0, 7);
  const billed = await billedLookup(env, clients, month);
  const charges = chargesFor(clients, month, billed);
  const sent = {};
  for (const tid of Object.keys(clients)) if (billed(tid, nextMonth(month))) sent[tid] = true;
  return {
    month, billingEmail: env.OFFICE_BILLING_EMAIL || "", defaultRate: DEFAULT_RATE, minUsers: MIN_USERS,
    clients: Object.entries(clients).map(([tid, c]) => ({ tid, ...c, sentThisMonth: sent[tid] || null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    charges: charges.map(({ tid, name, users, rate, total, text }) => ({ tid, name, users, rate, total, text })), aheadMonth: nextMonth(month),
    chargesTotal: Math.round(charges.reduce((a, c) => a + c.total, 0) * 100) / 100,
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
  const tid = String(b.tid || "").trim().toLowerCase();
  if (!GUID.test(tid)) return json({ error: "The tenant ID should look like 1a2b3c4d-1234-5678-9abc-1234567890ab." }, 400);
  const clients = await loadClients(env);
  if (b.remove) {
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
  clients[tid] = { ...(prev || {}), name, users, rate, start, active: !!b.active, history: history.slice(-60), updated: new Date().toISOString() };
  if (!clients[tid].added) clients[tid].added = clients[tid].updated;
  await saveClients(env, clients);
  return json(await view(env));
}
