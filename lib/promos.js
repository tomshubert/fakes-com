// Coupon codes (Tom, Dec 21, 2026). Fakes.com keeps the rules; Stripe only holds the discount (a coupon).
// People type a code on our price step (or arrive with ?code= from an email Tom sent from the console); we
// check it here and hand Stripe the coupon for that one checkout. There are no Stripe promotion codes, so a
// code can't be used anywhere we haven't checked it.
// KV promo:<CODE> = { code, coupon:{id, percent, amount, duration, months}, plan: any|personal|enterprise,
//   lock:{type: any|email|domain, value}, max, expires (YYYY-MM-DD, Pacific), firstTime, active, note, created,
//   uses:[{email, org, plan, date, session}], sent:[{to, name, date}] }
import { stripe } from "./stripe.js";

export const cleanCode = (c) => String(c || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 30);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());

export async function getPromo(env, code) {
  const c = cleanCode(code);
  if (!c) return null;
  const raw = await env.LIMITS.get("promo:" + c);
  return raw ? JSON.parse(raw) : null;
}
export async function savePromo(env, rec) {
  rec.updated = new Date().toISOString();
  await env.LIMITS.put("promo:" + rec.code, JSON.stringify(rec));
}
export async function listPromos(env) {
  const out = [];
  let cursor;
  for (let i = 0; i < 20; i++) {
    const l = await env.LIMITS.list({ prefix: "promo:", cursor });
    for (const k of l.keys) { const r = JSON.parse((await env.LIMITS.get(k.name)) || "null"); if (r && r.code) out.push(r); }
    if (l.list_complete) break;
    cursor = l.cursor;
  }
  return out.sort((a, b) => (a.created < b.created ? 1 : -1));
}

// "20% off for 3 months", "$10 off your first bill"
export function describe(p) {
  const c = p.coupon || {};
  const what = c.percent ? `${c.percent}% off` : `$${Number(c.amount).toFixed(c.amount % 1 ? 2 : 0)} off`;
  const when = c.duration === "forever" ? "every bill" : c.duration === "repeating" ? `for ${c.months} month${c.months === 1 ? "" : "s"}` : "your first bill";
  return c.duration === "once" ? `${what} ${when}` : `${what} ${when}`;
}
export function whoCanUse(p) {
  const l = p.lock || { type: "any" };
  return l.type === "email" ? `only ${l.value}` : l.type === "domain" ? `only @${l.value} addresses` : "anyone";
}

// Has this email paid us before (any Stripe customer with that address and a subscription)?
async function hadSubscription(env, email) {
  const cs = await stripe(env, "customers", { email, limit: 10 }, "GET");
  for (const c of cs.data || []) {
    const subs = await stripe(env, "subscriptions", { customer: c.id, status: "all", limit: 1 }, "GET");
    if (subs.data && subs.data.length) return true;
  }
  return false;
}

// Can this person use this code on this plan? { ok, promo, text } or { error }.
export async function checkCode(env, code, { email, plan }) {
  const c = cleanCode(code);
  if (!c) return { error: "Please enter a code." };
  const p = await getPromo(env, c);
  const no = { error: "That code isn't valid." };
  if (!p || !p.active) return no;
  if (p.expires && today() > p.expires) return { error: "That code has expired." };
  if (p.max && (p.uses || []).length >= p.max) return { error: "That code has already been used." };
  if (p.plan !== "any" && plan && p.plan !== plan) return { error: `That code is only for the ${p.plan === "personal" ? "Personal" : "Enterprise"} plan.` };
  const e = String(email || "").toLowerCase(), l = p.lock || { type: "any" };
  if (l.type === "email" && e !== l.value) return { error: "That code isn't valid for this email address." };
  if (l.type === "domain" && e.split("@")[1] !== l.value) return { error: "That code isn't valid for this email address." };
  if ((p.uses || []).some((u) => u.email === e)) return { error: "You've already used that code." };
  if (p.firstTime && e && (await hadSubscription(env, e).catch(() => false))) return { error: "That code is for new customers only." };
  return { ok: true, promo: p, code: p.code, text: describe(p) };
}

// After a paid checkout that carried the code.
export async function recordUse(env, code, use) {
  const p = await getPromo(env, code);
  if (!p) return;
  p.uses = p.uses || [];
  if (use.session && p.uses.some((u) => u.session === use.session)) return;
  p.uses.push({ ...use, date: new Date().toISOString() });
  await savePromo(env, p);
}
