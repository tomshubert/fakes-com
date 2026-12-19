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

export async function stripe(env, path, params, method = "POST") {
  if (!env.STRIPE_SECRET_KEY) throw new Error("Stripe isn't set up (STRIPE_SECRET_KEY).");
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

// The monthly per-user price, created the first time it's needed.
export async function officePrice(env) {
  const found = await stripe(env, "prices", { lookup_keys: [PRICE_KEY], active: true, limit: 1 }, "GET");
  if (found.data && found.data[0]) return found.data[0];
  const product = await stripe(env, "products", {
    name: "Check with Fakes (Outlook add-in)",
    description: "Per licensed Microsoft 365 mailbox user, per month. 5-user minimum.",
    statement_descriptor: "FAKES.COM",
  });
  return stripe(env, "prices", {
    product: product.id, currency: "usd", unit_amount: Math.round(DEFAULT_RATE * 100),
    recurring: { interval: "month" }, lookup_key: PRICE_KEY, nickname: "Per user per month",
  });
}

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
export async function setQuantity(env, subscriptionId, quantity) {
  const sub = await stripe(env, `subscriptions/${subscriptionId}`, null, "GET");
  const item = sub.items.data[0];
  if (!item || item.quantity === quantity) return sub;
  return stripe(env, `subscriptions/${subscriptionId}`, {
    items: [{ id: item.id, quantity }],
    proration_behavior: quantity > item.quantity ? "create_prorations" : "none",
  });
}
