// GET /api/office/stripecheck (console only): confirms the Stripe key works and the office price exists
// (creating it in live mode the first time). Answers with the mode, the price and the key's access only.
import { isAdmin } from "../../../lib/office-clients.js";
import { stripe, stripeMode, officePrice } from "../../../lib/stripe.js";
import { createCheckout } from "../../../lib/office-signup.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  if (!env.STRIPE_SECRET_KEY) return json({ ok: false, error: "No Stripe key set." });
  const out = { mode: stripeMode(env) };
  try { const b = await stripe(env, "balance", null, "GET"); out.balanceOk = true; out.livemode = !!b.livemode; }
  catch (e) { return json({ ...out, ok: false, error: String(e.message).slice(0, 200) }); }
  try { const p = await officePrice(env); out.price = { id: p.id, amount: p.unit_amount, tax: p.tax_behavior, live: !!p.livemode }; }
  catch (e) { return json({ ...out, ok: false, error: "Price: " + String(e.message).slice(0, 200) }); }
  return json({ ...out, ok: true });
}

// POST {action:"tax"} (console only): lists Stripe Tax registrations; with register:true adds California
// (state sales tax) from Jan 1, 2027, 00:00 Pacific, when SaaS becomes taxable there (SB 122).
export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  let b = {}; try { b = await request.json(); } catch {}
  if (b.action === "checkout") {
    // Creates (but never pays) a Checkout session for a made-up office, to see Stripe's exact answer.
    try { const c = await createCheckout(env, { tid: "00000000-0000-0000-0000-000000000000", org: "Checkout test", users: 5, email: "hello@fakes.com", origin: "https://office.fakes.com", flow: "test" }); return json({ ok: true, id: c.id }); }
    catch (e) { return json({ ok: false, error: String(e.message).slice(0, 500) }); }
  }
  if (b.action === "domains") {
    // Wallets (Apple Pay, Google Pay, Link) in the pop-up checkout need the page's domain registered with Stripe
    // (b.domain, default inbox.fakes.com, where sign-up lives since Dec 21, 2026).
    try {
      const name = b.domain === "office.fakes.com" ? "office.fakes.com" : "inbox.fakes.com";
      const list = await stripe(env, "payment_method_domains", { limit: 20 }, "GET");
      let d = list.data.find((x) => x.domain_name === name);
      if (!d) d = await stripe(env, "payment_method_domains", { domain_name: name, enabled: true });
      else if (!(d.apple_pay && d.apple_pay.status === "active")) d = await stripe(env, `payment_method_domains/${d.id}/validate`, {});
      return json({ ok: true, domain: name, id: d.id, enabled: d.enabled, apple_pay: d.apple_pay, google_pay: d.google_pay, link: d.link });
    } catch (e) { return json({ ok: false, error: String(e.message).slice(0, 400) }); }
  }
  if (b.action !== "tax") return json({ error: "Bad request." }, 400);
  const list = async () => (await stripe(env, "tax/registrations", { limit: 20 }, "GET")).data.map((r) => ({ id: r.id, country: r.country, state: r.country_options && r.country_options.us && r.country_options.us.state, type: r.country_options && r.country_options.us && r.country_options.us.type, status: r.status, active_from: r.active_from }));
  try {
    let regs = await list();
    if (b.register && !regs.some((r) => r.country === "US" && r.state === "CA" && r.status !== "expired")) {
      await stripe(env, "tax/registrations", { country: "US", country_options: { us: { state: "CA", type: "state_sales_tax" } }, active_from: Math.floor(Date.parse("2027-01-01T08:00:00Z") / 1000) });
      regs = await list();
    }
    const settings = await stripe(env, "tax/settings", null, "GET");
    return json({ ok: true, regs, settings: { status: settings.status, head_office: settings.head_office && settings.head_office.address && settings.head_office.address.state, defaults: settings.defaults } });
  } catch (e) { return json({ ok: false, error: String(e.message).slice(0, 300) }); }
}
