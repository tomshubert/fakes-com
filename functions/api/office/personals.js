// Console only: every Personal plan subscriber (paid or free), with this month's checks and last use, so Tom
// can see whether people are actually using the button. GET /api/office/personals
import { isAdmin } from "../../../lib/office-clients.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj, null, 1), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function listAll(kv, prefix) {
  const out = []; let cursor;
  do { const r = await kv.list({ prefix, cursor }); out.push(...r.keys.map((k) => k.name)); cursor = r.list_complete ? null : r.cursor; } while (cursor);
  return out;
}

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  const kv = env.LIMITS, month = new Date().toISOString().slice(0, 7);
  const out = [];
  for (const k of await listAll(kv, "personal:")) {
    if (!/^personal:[^:]+@[^:]+$/.test(k)) continue;
    let r; try { r = JSON.parse((await kv.get(k)) || "null"); } catch { r = null; }
    if (!r) continue;
    const tid = "p:" + r.email;
    let checksThisMonth = 0, checksAllTime = 0, last = null;
    for (const u of await listAll(kv, `office:use:${tid}:`)) {
      const n = Number((await kv.get(u)) || 0); checksAllTime += n;
      if (u.includes(`:${month}:`)) checksThisMonth += n;
    }
    for (const l of await listAll(kv, `office:last:${tid}:`)) { const d = await kv.get(l); if (d && (!last || d > last)) last = d; }
    out.push({
      email: r.email, active: !!r.active, kind: r.comp ? "free" : "paid",
      since: (r.comp && r.comp.since) || r.since || r.created || r.activated || null,
      status: r.stripe ? r.stripe.status : null, renews: r.stripe && r.stripe.periodEnd ? new Date(r.stripe.periodEnd * 1000).toISOString().slice(0, 10) : null,
      ending: !!(r.stripe && (r.stripe.cancelAt || r.stripe.cancelAtPeriodEnd)), customer: r.stripe ? r.stripe.customer : null,
      note: (r.comp && r.comp.note) || "", checksThisMonth, checksAllTime, lastUse: last,
    });
  }
  out.sort((a, b) => (a.email < b.email ? -1 : 1));
  // Outlook.com / Hotmail waiting list (functions/api/personal.js), to email when OUTLOOK_COM is switched on.
  const waitlist = [];
  for (const k of await listAll(env.LIMITS, "waitlist:outlookcom:")) { try { waitlist.push(JSON.parse(await env.LIMITS.get(k))); } catch {} }
  waitlist.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return json({ month, personals: out, waitlist, outlookCom: env.OUTLOOK_COM === "on" });
}
