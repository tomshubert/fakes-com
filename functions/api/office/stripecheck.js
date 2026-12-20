// GET /api/office/stripecheck (console only): confirms the Stripe key works and the office price exists
// (creating it in live mode the first time). Answers with the mode, the price and the key's access only.
import { isAdmin } from "../../../lib/office-clients.js";
import { stripe, stripeMode, officePrice } from "../../../lib/stripe.js";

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
