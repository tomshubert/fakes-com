// Coupon codes (Tom, Dec 21, 2026; console only). Stripe keeps them: a coupon (the discount) plus a
// promotion code (what people type at checkout). Every checkout shows "Add promotion code".
// GET: the codes, newest first. POST {action:"create", ...} makes one; {action:"off", id} switches one off.
import { isAdmin } from "../../../lib/office-clients.js";
import { stripe, officePrice, cardFeeProduct } from "../../../lib/stripe.js";
import { personalPrice } from "../../../lib/personal.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const show = (p) => {
  const c = p.coupon || {};
  return {
    id: p.id, code: p.code, active: p.active, used: p.times_redeemed || 0, max: p.max_redemptions || null,
    expires: p.expires_at ? new Date(p.expires_at * 1000).toISOString().slice(0, 10) : null,
    firstTime: !!(p.restrictions && p.restrictions.first_time_transaction),
    percent: c.percent_off || null, amount: c.amount_off ? c.amount_off / 100 : null,
    duration: c.duration, months: c.duration_in_months || null, plan: (c.metadata && c.metadata.plan) || "any",
    note: (c.metadata && c.metadata.note) || "", created: new Date(p.created * 1000).toISOString().slice(0, 10),
  };
};

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  if (!env.STRIPE_SECRET_KEY) return json({ codes: [] });
  try {
    let list;
    try { list = await stripe(env, "promotion_codes", { limit: 100, expand: ["data.coupon"] }, "GET"); }
    catch { list = await stripe(env, "promotion_codes", { limit: 100, expand: ["data.promotion.coupon"] }, "GET"); }
    return json({ codes: (list.data || []).map((p) => show(p.coupon ? p : { ...p, coupon: p.promotion && p.promotion.coupon })) });
  } catch (e) { return json({ error: String(e.message).slice(0, 300) }, 502); }
}

export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    if (b.action === "off") {
      if (!/^promo_[A-Za-z0-9]+$/.test(b.id || "")) return json({ error: "Bad code." }, 400);
      await stripe(env, `promotion_codes/${b.id}`, { active: false });
      return json({ ok: true });
    }
    if (b.action !== "create") return json({ error: "Bad request." }, 400);
    const code = String(b.code || "").trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,30}$/.test(code)) return json({ error: "Code: 3 to 30 letters, numbers or dashes." }, 400);
    const value = Number(b.value);
    const coupon = { name: code, metadata: { plan: ["personal", "enterprise"].includes(b.plan) ? b.plan : "any", note: String(b.note || "").slice(0, 200) } };
    if (b.kind === "amount") { if (!(value > 0 && value <= 1000)) return json({ error: "Amount off: $0.01 to $1,000." }, 400); coupon.amount_off = Math.round(value * 100); coupon.currency = "usd"; }
    else { if (!(value > 0 && value <= 100)) return json({ error: "Percent off: 1 to 100." }, 400); coupon.percent_off = value; }
    coupon.duration = ["once", "repeating", "forever"].includes(b.duration) ? b.duration : "once";
    if (coupon.duration === "repeating") { const m = parseInt(b.months, 10); if (!(m >= 1 && m <= 36)) return json({ error: "Months: 1 to 36." }, 400); coupon.duration_in_months = m; }
    // Only one plan: limit the discount to that plan's product (Enterprise also covers the card-fee line,
    // so a percent-off code lowers the fee by the same share).
    if (coupon.metadata.plan !== "any") {
      const products = coupon.metadata.plan === "personal"
        ? [(await personalPrice(env)).product]
        : [(await officePrice(env)).product, await cardFeeProduct(env)];
      coupon.applies_to = { products: products.map((p) => (typeof p === "object" ? p.id : p)) };
    }
    const promo = { code, active: true };
    const max = parseInt(b.max, 10); if (max >= 1) promo.max_redemptions = max;
    if (b.expires) { const t = Date.parse(b.expires + "T23:59:59-08:00"); if (!(t > Date.now())) return json({ error: "The end date has to be in the future." }, 400); promo.expires_at = Math.floor(t / 1000); }
    if (b.firstTime) promo.restrictions = { first_time_transaction: true };
    const c = await stripe(env, "coupons", coupon);
    try {
      // Newer Stripe API versions name the coupon under "promotion"; older ones take "coupon".
      let p;
      try { p = await stripe(env, "promotion_codes", { ...promo, coupon: c.id, expand: ["coupon"] }); }
      catch (e) {
        if (!/coupon|promotion/i.test(e.message)) throw e;
        p = await stripe(env, "promotion_codes", { ...promo, promotion: { type: "coupon", coupon: c.id }, expand: ["promotion.coupon"] });
        if (p.promotion && p.promotion.coupon && !p.coupon) p.coupon = p.promotion.coupon;
      }
      return json({ ok: true, code: show(p) });
    } catch (e) { await stripe(env, `coupons/${c.id}`, null, "DELETE").catch(() => {}); throw e; }
  } catch (e) { return json({ error: String(e.message).slice(0, 300) }, 400); }
}
