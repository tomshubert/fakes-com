// Free Personal plans that Tom gives away, e.g. to family (Tom, Dec 21, 2026; console only). No Stripe, no
// card, no renewal: the person's record is simply switched on (comp) until Tom switches it off. The checker
// treats them like any personal subscriber (lib/personal.js activePersonal); the billing tick leaves them on.
// GET: everyone with a free plan. POST {email, give:true, note, welcome} or {email, remove:true}.
import { isAdmin } from "../../../lib/office-clients.js";
import { normEmail, getPersonal, savePersonal, sendCompWelcome } from "../../../lib/personal.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

async function listComps(env) {
  const out = [];
  let cursor;
  for (let i = 0; i < 20; i++) {
    const l = await env.LIMITS.list({ prefix: "personal:", cursor });
    for (const k of l.keys) {
      if (!/^personal:[^:]+@[^:]+$/.test(k.name)) continue;
      const r = JSON.parse((await env.LIMITS.get(k.name)) || "null");
      if (r && r.comp) out.push({ email: r.email, since: r.comp.since, note: r.comp.note || "", active: !!r.active, ended: r.comp.ended || null });
    }
    if (l.list_complete) break;
    cursor = l.cursor;
  }
  return out.sort((a, b) => (a.since < b.since ? 1 : -1));
}

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  return json({ comps: await listComps(env) });
}

export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const email = normEmail(b.email);
  if (!EMAIL.test(email)) return json({ error: "Enter their email address." }, 400);
  const rec = (await getPersonal(env, email)) || { email, created: new Date().toISOString() };
  if (b.remove) {
    if (!rec.comp) return json({ error: "That address doesn't have a free plan." }, 400);
    rec.comp.ended = new Date().toISOString();
    // Still on if they also pay through Stripe.
    rec.active = !!(rec.stripe && ["active", "trialing", "past_due"].includes(rec.stripe.status));
    await savePersonal(env, rec);
    return json({ ok: true, comps: await listComps(env) });
  }
  if (!b.give) return json({ error: "Bad request." }, 400);
  rec.comp = { since: new Date().toISOString(), note: String(b.note || "").slice(0, 120) };
  rec.active = true; rec.since = rec.since || rec.comp.since; rec.verifiedAt = rec.verifiedAt || rec.comp.since;
  delete rec.endedNotified;
  await savePersonal(env, rec);
  let mailed = false;
  if (b.welcome !== false) { try { await sendCompWelcome(env, email); mailed = true; } catch (e) { console.error("comp welcome", e.message); } }
  return json({ ok: true, mailed, comps: await listComps(env) });
}
