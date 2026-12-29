import { TERMS_VERSION, TERMS_URL } from "./terms.js";
// Stripe for office plan subscriptions (Fakes.com's own Stripe account; secret STRIPE_SECRET_KEY, set by Tom).
// Plain REST calls, no library. One price: $1.50 per licensed mailbox user per month, billed in advance on
// the 1st, with Stripe prorating the first partial month and any users added later.
import { DEFAULT_RATE } from "./office-clients.js";

const PRICE_KEY = "fakes_office_user_monthly";

function form(obj, prefix = "", out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === "object" ? form(x, `${key}[${i}]`, out) : out.push([`${key}[${i}]`, String(x)])));
    else if (typeof v === "object") form(v, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}

// A Personal plan checkout (yearly, renews automatically): one person (metadata.personal) or named people in an
// organization (metadata.plan "personal").
function yearly(params) {
  const m = params.metadata || {}, sd = (params.subscription_data && params.subscription_data.metadata) || {};
  return !!(m.personal || sd.personal || m.plan === "personal" || sd.plan === "personal");
}
export async function stripe(env, path, params, method = "POST") {
  if (!env.STRIPE_SECRET_KEY) throw new Error("Stripe isn't set up (STRIPE_SECRET_KEY).");
  // Every checkout (Enterprise, Personal, Personal-in-an-organization) records the terms version the customer
  // accepted (they tick "I accept the terms" before this is called, and the server refuses without it) and
  // repeats the terms line next to Stripe's pay button.
  if (path === "checkout/sessions" && method === "POST" && params) {
    const sd = params.subscription_data || {};
    params = { ...params,
      metadata: { ...(params.metadata || {}), terms_version: TERMS_VERSION, ...(yearly(params) ? { autorenew_consent: "checkbox" } : {}) },
      ...(params.mode === "subscription" ? { subscription_data: { ...sd, metadata: { ...(sd.metadata || {}), terms_version: TERMS_VERSION } } } : {}),
      custom_text: { ...(params.custom_text || {}), submit: { message: (yearly(params) ? "This is a 1-year subscription that renews automatically every year until you cancel. Cancel any time before your renewal date on your account page. " : "") + `By subscribing you accept the Check with Fakes terms (${TERMS_URL.replace("https://", "")}), including fair use.` } } };
  }
  const inQuery = method === "GET" || method === "DELETE";
  const url = "https://api.stripe.com/v1/" + path + (inQuery && params ? "?" + new URLSearchParams(form(params)) : "");
  const r = await fetch(url, {
    method,
    headers: { Authorization: "Bearer " + env.STRIPE_SECRET_KEY, "Content-Type": "application/x-www-form-urlencoded" },
    body: inQuery || !params ? undefined : new URLSearchParams(form(params)),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d.error && d.error.message) || `Stripe error ${r.status}`);
  return d;
}

export const stripeMode = (env) => (!env.STRIPE_SECRET_KEY ? "off" : env.STRIPE_SECRET_KEY.startsWith("sk_live") || env.STRIPE_SECRET_KEY.startsWith("rk_live") ? "live" : "test");

// Stripe Tax code for software as a service bought by businesses. Sales tax is added on top of the price.
export const TAX_CODE = "txcd_10103001";

// The monthly per-user price, created the first time it's needed. Sales tax is added on top (exclusive).
export async function officePrice(env) {
  const found = await stripe(env, "prices", { lookup_keys: [PRICE_KEY], active: true, limit: 1, expand: ["data.product"] }, "GET");
  let price = found.data && found.data[0];
  if (price) {
    // Older price from before sales tax: mark it "tax added on top" (Stripe allows setting this once).
    if (price.tax_behavior === "unspecified") price = await stripe(env, `prices/${price.id}`, { tax_behavior: "exclusive" });
    const prod = typeof price.product === "object" ? price.product : null;
    if (prod && !prod.tax_code) await stripe(env, `products/${prod.id}`, { tax_code: TAX_CODE }).catch(() => {});
    return price;
  }
  const product = await stripe(env, "products", {
    name: "Check with Fakes (Outlook add-in)",
    description: "Per licensed Microsoft 365 mailbox user, per month. 5-user minimum.",
    statement_descriptor: "FAKES.COM", tax_code: TAX_CODE,
  });
  return stripe(env, "prices", {
    product: product.id, currency: "usd", unit_amount: Math.round(DEFAULT_RATE * 100), tax_behavior: "exclusive",
    recurring: { interval: "month" }, lookup_key: PRICE_KEY, nickname: "Per user per month",
  });
}

// The product the credit card fee is billed under (its amount is set per office). Created once.
export async function cardFeeProduct(env) {
  const key = `stripe:feeproduct:${stripeMode(env)}`;
  const known = env.LIMITS && (await env.LIMITS.get(key));
  if (known) return known;
  const p = await stripe(env, "products", {
    name: "Credit card fee (3%)",
    description: "Added only when the subscription is paid by credit card. No fee for bank account (ACH), debit or prepaid cards.",
    tax_code: TAX_CODE, metadata: { fakes: "card_fee" },
  });
  if (env.LIMITS) await env.LIMITS.put(key, p.id);
  return p.id;
}

export const isFeeItem = (item) => !!(item && item.metadata && item.metadata.fakes === "card_fee");

// Unix time of 00:00 Pacific on the 1st of next month: every subscription renews on the 1st.
export function nextFirstPacific(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "numeric" }).formatToParts(now).map((x) => [x.type, x.value]));
  let y = Number(p.year), m = Number(p.month) + 1; if (m > 12) { m = 1; y++; }
  // Midnight Pacific is 08:00 UTC in winter, 07:00 in summer; take whichever lands on the 1st in Pacific time.
  for (const h of [8, 7]) {
    const t = Date.UTC(y, m - 1, 1, h, 0, 0);
    const d = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", day: "numeric", hour: "numeric", hour12: false }).formatToParts(new Date(t));
    const day = Number(d.find((x) => x.type === "day").value), hour = Number(d.find((x) => x.type === "hour").value) % 24;
    if (day === 1 && hour === 0) return Math.floor(t / 1000);
  }
  return Math.floor(Date.UTC(y, m - 1, 1, 8) / 1000);
}

// Change the number of users billed. Added users are prorated onto the next bill; removals get no credit.
// The card fee item (if any) follows the user count from the next bill, without proration.
export async function setQuantity(env, subscriptionId, quantity) {
  const sub = await stripe(env, `subscriptions/${subscriptionId}`, null, "GET");
  const item = sub.items.data.find((i) => !isFeeItem(i));
  if (!item || item.quantity === quantity) return sub;
  const out = await stripe(env, `subscriptions/${subscriptionId}`, {
    items: [{ id: item.id, quantity }],
    proration_behavior: quantity > item.quantity ? "create_prorations" : "none",
  });
  const fee = sub.items.data.find(isFeeItem);
  if (fee) await stripe(env, `subscriptions/${subscriptionId}`, { items: [{ id: fee.id, quantity }], proration_behavior: "none" });
  return out;
}
