// Self-serve office sign-up (inbox.fakes.com/signup) and keeping Stripe-billed clients in step.
// Price and rules are the same as for Tom's own clients: $1.50 per licensed mailbox user per month,
// 5-user minimum, charged in advance on the 1st, first part-month prorated, added users prorated,
// no credit for removed users (the lower count applies from the next bill).
import { loadClients, saveClients, pacificToday, lastDayOf, DEFAULT_RATE, MIN_USERS } from "./office-clients.js";
import { stripe, officePrice, nextFirstPacific, setQuantity, cardFeeProduct, isFeeItem } from "./stripe.js";
import { appToken, appReady } from "./apptoken.js";
import { uninstallForEveryone, countUserMailboxes } from "./exchange.js";
import { sendEnded, sendGrowNotice } from "./flow.js";

export const billable = (n) => Math.max(Number(n) || 0, MIN_USERS);
const round2 = (n) => Math.round(n * 100 + 1e-9) / 100;

// Sales tax (Stripe Tax, added on top) is on once Tom has added his California registration in Stripe
// and set STRIPE_TAX=on. The credit card fee starts on CARD_FEE_FROM (YYYY-MM-DD), set by Tom at least
// 30 days after he notified Stripe (Visa's rule).
// On since Dec 20, 2026 (California registration added in Stripe Tax, active Jan 1, 2027); STRIPE_TAX=off turns it off.
export const taxOn = (env) => env.STRIPE_TAX !== "off";
// Default start Jan 20, 2027: 30 days after Stripe recorded the notice (Dec 21, 2026, case sco_VqV8KDncyZGEva).
// The CARD_FEE_FROM setting overrides it; CARD_FEE_FROM=off turns the fee off.
export const CARD_FEE_DEFAULT_FROM = "2027-01-20";
export const cardFeeFrom = (env) => {
  const v = env.CARD_FEE_FROM === undefined || env.CARD_FEE_FROM === "" ? CARD_FEE_DEFAULT_FROM : env.CARD_FEE_FROM;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
};
export const cardFeeOn = (env, today = pacificToday()) => !!cardFeeFrom(env) && today >= cardFeeFrom(env);
export const CARD_FEE_MAX = 0.03;
// Visa: the fee may not be more than 3% or what the card actually costs us (2.9% + 30¢ a payment).
export const cardFeeRate = (billed) => Math.min(CARD_FEE_MAX, 0.029 + 0.30 / (billable(billed) * DEFAULT_RATE));

export function quoteFor(users, today = pacificToday()) {
  const billed = billable(users);
  const monthly = round2(billed * DEFAULT_RATE);
  const last = lastDayOf(today.slice(0, 7));
  const dim = Number(last.slice(8)), day = Number(today.slice(8));
  const daysLeft = dim - day + 1;
  return { users, billed, rate: DEFAULT_RATE, minUsers: MIN_USERS, monthly, daysLeft, daysInMonth: dim,
    firstCharge: round2(monthly * daysLeft / dim), renewsOn: nextFirstLabel(today) };
}
function nextFirstLabel(today) {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1, 12)).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

// embedded: Stripe's checkout shown inside our own page (a pop-up) instead of on stripe.com; returnUrl
// is where the page goes once the payment is done.
export async function createCheckout(env, { tid, org, users, email, origin, ref, flow, successUrl, cancelUrl, embedded, returnUrl, coupon, code }) {
  const price = await officePrice(env);
  const q = quoteFor(users);
  return stripe(env, "checkout/sessions", {
    mode: "subscription",
    ...(coupon ? { discounts: [{ coupon }] } : {}), // a code checked by lib/promos.js
    // Card or US bank account (ACH). Bank and debit payments never carry the credit card fee.
    allowed_payment_method_types: ["card", "us_bank_account"],
    payment_method_options: { us_bank_account: { verification_method: "automatic" } },
    billing_address_collection: "required",
    ...(taxOn(env) ? { automatic_tax: { enabled: true }, tax_id_collection: { enabled: true } } : {}),
    line_items: [{ price: price.id, quantity: q.billed }],
    client_reference_id: tid,
    customer_email: email || undefined,
    metadata: { tid, org: org.slice(0, 200), users: String(users), ref: ref || "", flow: flow || "", code: code || "" },
    subscription_data: {
      billing_cycle_anchor: nextFirstPacific(),
      proration_behavior: "create_prorations",
      description: `Check with Fakes for ${org}`.slice(0, 200),
      metadata: { tid, org: org.slice(0, 200) },
    },
    ...(embedded
      ? { ui_mode: "embedded", return_url: returnUrl }
      : { success_url: successUrl || `${origin}/signup?paid={CHECKOUT_SESSION_ID}`, cancel_url: cancelUrl || `${origin}/signup?canceled=1` }),
  });
}

const LIVE = new Set(["active", "trialing", "past_due"]);

// Record (or update) a Stripe-billed client from its subscription.
export function applySubscription(clients, sub, extra = {}) {
  const tid = String((sub.metadata && sub.metadata.tid) || "").toLowerCase();
  if (!tid) return false;
  const prev = clients[tid] || {};
  if (prev.billing && prev.billing !== "stripe") return false;  // one of Tom's own clients: leave it alone
  const today = pacificToday();
  const qty = (sub.items && sub.items.data && sub.items.data[0] && sub.items.data[0].quantity) || 0;
  const users = extra.users ?? prev.users ?? qty;
  const history = prev.history ? [...prev.history] : [{ date: today, users }];
  clients[tid] = {
    ...prev,
    name: prev.name || (sub.metadata && sub.metadata.org) || "New office",
    users, rate: prev.plan === "personal" ? prev.rate : DEFAULT_RATE, start: prev.start || today,
    active: LIVE.has(sub.status) && !prev.blocked && !(prev.endedAt && prev.stripe && prev.stripe.subscription === sub.id),
    billing: "stripe",
    stripe: { customer: sub.customer, subscription: sub.id, status: sub.status, quantity: qty, cancelAt: sub.cancel_at || (sub.cancel_at_period_end ? (sub.current_period_end || (item && item.current_period_end) || null) : null),
      periodEnd: sub.current_period_end || (item && item.current_period_end) || null },
    history, added: prev.added || new Date().toISOString(), updated: new Date().toISOString(),
    endedNotified: LIVE.has(sub.status) && !(prev.endedAt && prev.stripe && prev.stripe.subscription === sub.id) ? null : prev.endedNotified || null,
    // A Personal subscription seen before its sign-up finished covers nobody until it does (the billing check
    // finishes it), never everyone (security review, Dec 28, 2026).
    ...(!prev.plan && !extra.plan && sub.metadata && sub.metadata.plan === "personal" ? { plan: "personal", covered: [], people: [], rate: 25 / 12 } : {}),
    ...extra,
  };
  return true;
}

// Runs with the billing tick: Stripe is the record of who has paid, so its status turns the button on or off.
export async function syncStripe(env) {
  if (!env.STRIPE_SECRET_KEY) return { synced: 0 };
  const clients = await loadClients(env);
  let n = 0, after; const subs = [];
  for (let page = 0; page < 10; page++) {
    const list = await stripe(env, "subscriptions", { status: "all", limit: 100, starting_after: after }, "GET");
    subs.push(...(list.data || []));
    if (!list.has_more) break;
    after = list.data[list.data.length - 1].id;
  }
  const before = Object.fromEntries(Object.entries(clients).map(([t, c]) => [t, !!c.active]));
  // Oldest first, so an office's newest subscription is the one that counts.
  for (const sub of subs.sort((a, b) => a.created - b.created)) if (applySubscription(clients, sub)) n++;
  // Offices that just lost the button: take it out of Outlook (our app still has its rights) and tell them.
  let ended = 0;
  for (const [tid, c] of Object.entries(clients)) {
    if (!before[tid] || c.active || c.billing !== "stripe" || c.endedNotified) continue;
    ended++;
    if (c.appApproved && appReady(env)) {
      try { await uninstallForEveryone(await appToken(env, tid), tid); c.installed = false; } catch (e) { console.error("uninstall", tid, e.message); }
    }
    c.endedNotified = new Date().toISOString();
    if (!c.test) await sendEnded(env, c);
  }
  if (n || ended) await saveClients(env, clients);
  return { synced: n, ended };
}

// Keeps the credit card fee in step with how the office pays: a fee line (3% of the users' price, less
// for big offices) when the subscription is paid by a credit card, none for bank (ACH), debit or prepaid.
// Changes apply from the next monthly bill; the fee on the first part-month charge goes on that bill too.
export async function syncCardFee(env, client) {
  if (!client || !client.stripe || !client.stripe.subscription || client.plan === "personal") return null;
  const sub = await stripe(env, `subscriptions/${client.stripe.subscription}`, { expand: ["default_payment_method", "customer.invoice_settings.default_payment_method"] }, "GET");
  const pm = (typeof sub.default_payment_method === "object" && sub.default_payment_method) ||
    (sub.customer && sub.customer.invoice_settings && typeof sub.customer.invoice_settings.default_payment_method === "object" && sub.customer.invoice_settings.default_payment_method) || null;
  const funding = pm ? (pm.type === "card" ? (pm.card && pm.card.funding) || "unknown" : pm.type) : "none";
  const base = sub.items.data.find((i) => !isFeeItem(i)), fee = sub.items.data.find(isFeeItem);
  const want = cardFeeOn(env) && funding === "credit" && LIVE.has(sub.status) && !sub.cancel_at_period_end && !!base;
  const id = `subscriptions/${sub.id}`;
  let changed = false;
  if (want) {
    const qty = base.quantity, cents = (DEFAULT_RATE * 100 * cardFeeRate(qty)).toFixed(4);
    const priceData = { currency: "usd", product: await cardFeeProduct(env), unit_amount_decimal: cents, recurring: { interval: "month" }, tax_behavior: "exclusive" };
    if (!fee) { await stripe(env, id, { items: [{ price_data: priceData, quantity: qty, metadata: { fakes: "card_fee" } }], proration_behavior: "none" }); changed = true; }
    else if (fee.quantity !== qty || Number(fee.price.unit_amount_decimal) !== Number(cents)) {
      await stripe(env, id, { items: [{ id: fee.id, price_data: priceData, quantity: qty }], proration_behavior: "none" }); changed = true;
    }
  } else if (fee) { await stripe(env, id, { items: [{ id: fee.id, deleted: true }], proration_behavior: "none" }); changed = true; }
  // The first, prorated charge at checkout: Stripe can't add a fee before it knows the card type, so
  // the fee on that charge is added once, as its own line, to the first monthly bill (Tom, Dec 21, 2026).
  // Only for subscriptions that started on or after CARD_FEE_FROM, so nobody is charged retroactively.
  let firstFee = client.firstCardFee || null;
  if (want && !firstFee) {
    try { firstFee = await addFirstChargeFee(env, sub); if (firstFee) changed = true; } catch (e) { console.error("first card fee", sub.id, e.message); }
  }
  // Sales tax on subscriptions made before it was turned on (needs the customer's address; skipped if missing).
  let taxNote = null;
  if (taxOn(env) && LIVE.has(sub.status) && !(sub.automatic_tax && sub.automatic_tax.enabled)) {
    try { await stripe(env, id, { automatic_tax: { enabled: true } }); changed = true; } catch (e) { taxNote = String(e.message).slice(0, 160); }
  }
  return { funding, fee: want, changed, taxNote, firstFee };
}

// Adds the card fee for the subscription's first (checkout) invoice to its next bill. Returns
// { invoice, amount } once done (or "none" when there's nothing to add), null if it can't be decided yet.
async function addFirstChargeFee(env, sub) {
  const from = cardFeeFrom(env);
  const started = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(sub.created * 1000));
  if (!from || started < from) return { invoice: null, amount: 0, skipped: "started before the fee" };
  const list = await stripe(env, "invoices", { subscription: sub.id, limit: 100 }, "GET");
  const first = (list.data || []).find((i) => i.billing_reason === "subscription_create");
  if (!first || first.status !== "paid") return null;
  // Already added (for example by a run that saved nothing afterwards)?
  const pending = await stripe(env, "invoiceitems", { customer: sub.customer, pending: true, limit: 100 }, "GET");
  const had = (pending.data || []).find((x) => x.metadata && x.metadata.fakes === "card_fee_first" && x.metadata.invoice === first.id);
  if (had) return { invoice: first.id, amount: had.amount / 100 };
  const base = Number(first.subtotal_excluding_tax ?? first.subtotal) / 100;
  if (!(base > 0)) return { invoice: first.id, amount: 0 };
  // Same rule as the monthly fee: 3%, or less if the card costs us less (2.9% + 30¢ on this charge).
  const rate = Math.min(CARD_FEE_MAX, 0.029 + 0.30 / base);
  const cents = Math.round(base * rate * 100);
  if (cents < 1) return { invoice: first.id, amount: 0 };
  await stripe(env, "invoiceitems", {
    customer: sub.customer, subscription: sub.id,
    price_data: { currency: "usd", product: await cardFeeProduct(env), unit_amount: cents, tax_behavior: "exclusive" }, quantity: 1,
    description: `Credit card fee (${Math.round(rate * 1000) / 10}%) on your first charge`,
    metadata: { fakes: "card_fee_first", invoice: first.id },
  });
  return { invoice: first.id, amount: cents / 100 };
}

// Once a day with the billing tick: card fee and sales tax for every paying office.
export async function syncCardFees(env) {
  if (!env.STRIPE_SECRET_KEY) return { checked: 0 };
  const clients = await loadClients(env), day = pacificToday();
  let checked = 0, changed = 0;
  for (const [tid, c] of Object.entries(clients)) {
    if (!c.active || c.billing !== "stripe") continue;
    const mark = `office:cardfee:${tid}:${day}`;
    if (await env.LIMITS.get(mark)) continue;
    await env.LIMITS.put(mark, "1", { expirationTtl: 172800 });
    try {
      const r = await syncCardFee(env, c); checked++;
      if (r) { clients[tid] = { ...c, pay: { funding: r.funding, cardFee: r.fee, taxNote: r.taxNote, checked: new Date().toISOString() }, ...(r.firstFee ? { firstCardFee: r.firstFee } : {}) }; if (r.changed) changed++; }
    } catch (e) { console.error("card fee", tid, e.message); }
  }
  if (checked) await saveClients(env, clients);
  return { checked, changed };
}

// A new user count for a Stripe-billed client (from the console or the customer's own re-count).
export async function changeStripeUsers(env, client, users) {
  if (!client.stripe || !client.stripe.subscription) return;
  await setQuantity(env, client.stripe.subscription, client.plan === "personal" ? Math.max(1, Number(users) || 1) : billable(users));
}

// Personal plan for a small Microsoft 365 organization: $25 per chosen person per year, billed yearly,
// cards only, no card fee. Same yearly price as the personal plan (lib/personal.js personalPrice).
export async function createPersonalOrgCheckout(env, { tid, org, people, email, flow, successUrl, cancelUrl, embedded, returnUrl, coupon, code }) {
  const { personalPrice } = await import("./personal.js");
  const price = await personalPrice(env);
  return stripe(env, "checkout/sessions", {
    mode: "subscription",
    ...(coupon ? { discounts: [{ coupon }] } : {}), // a code checked by lib/promos.js
    allowed_payment_method_types: ["card"],
    billing_address_collection: "required",
    ...(taxOn(env) ? { automatic_tax: { enabled: true } } : {}),
    line_items: [{ price: price.id, quantity: people.length }],
    client_reference_id: tid,
    customer_email: email || undefined,
    metadata: { tid, org: org.slice(0, 200), plan: "personal", people: people.join(",").slice(0, 480), flow: flow || "", code: code || "" },
    subscription_data: { description: `Check with Fakes Personal for ${org}`.slice(0, 200), metadata: { tid, org: org.slice(0, 200), plan: "personal" } },
    ...(embedded ? { ui_mode: "embedded", return_url: returnUrl } : { success_url: successUrl, cancel_url: cancelUrl }),
  });
}

// A short code for an office's referral link (inbox.fakes.com/get-started?ref=CODE).
export function newRefCode() {
  const A = "abcdefghjkmnpqrstuvwxyz23456789";
  return [...crypto.getRandomValues(new Uint8Array(7))].map((x) => A[x % A.length]).join("");
}

// Stripe's own page where a customer updates their card, sees invoices and receipts, or cancels.
// The settings are created here the first time (cancel at the end of the paid month, no refunds).
export async function billingPortalUrl(env, customer, returnUrl) {
  let configuration;
  const list = await stripe(env, "billing_portal/configurations", { limit: 10, active: true }, "GET");
  const mine = (list.data || []).find((c) => c.metadata && c.metadata.fakes === "office");
  if (mine) configuration = mine.id;
  else configuration = (await stripe(env, "billing_portal/configurations", {
    business_profile: { headline: "Your Check with Fakes subscription" },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      customer_update: { enabled: true, allowed_updates: ["email", "address", "name"] },
      subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
    },
    metadata: { fakes: "office" },
  })).id;
  return (await stripe(env, "billing_portal/sessions", { customer, return_url: returnUrl, configuration })).url;
}

export async function resumeSubscription(env, client) {
  if (!client.stripe || !client.stripe.subscription) return null;
  return stripe(env, `subscriptions/${client.stripe.subscription}`, { cancel_at_period_end: false });
}

// Tom only (console): end a subscription right away, e.g. fraud or a forced refund. The button stops
// working immediately. Optionally refunds the customer's most recent card payment in full.
export async function endNow(env, client, refund) {
  if (!client.stripe || !client.stripe.subscription) throw new Error("No Stripe subscription.");
  let sub;
  try { sub = await stripe(env, `subscriptions/${client.stripe.subscription}`, { invoice_now: false, prorate: false }, "DELETE"); }
  catch (e) { if (!/No such subscription|canceled/i.test(e.message)) throw e; }
  let refunded = null;
  if (refund && client.stripe.customer) {
    const ch = await stripe(env, "charges", { customer: client.stripe.customer, limit: 5 }, "GET");
    const last = (ch.data || []).find((c) => c.paid && c.status === "succeeded" && !c.refunded);
    if (last) {
      const r = await stripe(env, "refunds", { charge: last.id, reason: "requested_by_customer" });
      refunded = { amount: (r.amount || 0) / 100, currency: r.currency, id: r.id };
    }
  }
  return { status: (sub && sub.status) || "canceled", refunded };
}

export async function cancelAtPeriodEnd(env, client) {
  if (!client.stripe || !client.stripe.subscription) return null;
  return stripe(env, `subscriptions/${client.stripe.subscription}`, { cancel_at_period_end: true });
}

// Once a day: our app re-counts each paying office's mailboxes and keeps the subscription in step
// (added users are prorated on the next bill; fewer users count from the next bill).
export async function recountAll(env) {
  const ready = appReady(env);
  const clients = await loadClients(env), day = pacificToday();
  let changed = 0;
  for (const [tid, c] of Object.entries(clients)) {
    // Google offices chose their own count: if more different people than that used the button this
    // month, raise the count (never lower it; they can email us to lower it).
    if (c.active && c.billing === "stripe" && tid.startsWith("g:")) {
      try {
        const month = day.slice(0, 7), seen = new Set();
        let cursor;
        do { const l = await env.LIMITS.list({ prefix: `office:use:${tid}:${month}:`, cursor }); l.keys.forEach((k) => seen.add(k.name)); cursor = l.list_complete ? null : l.cursor; } while (cursor);
        if (seen.size > Number(c.users || 0)) {
          await changeStripeUsers(env, c, seen.size);
          const history = [...(c.history || [])];
          const i = history.findIndex((h) => h.date === day);
          if (i >= 0) history[i].users = seen.size; else history.push({ date: day, users: seen.size });
          clients[tid] = { ...c, users: seen.size, history: history.slice(-60), updated: new Date().toISOString() };
          changed++;
        }
      } catch (e) { console.error("google recount", tid, e.message); }
      continue;
    }
    if (c.plan === "personal") { if (ready && c.active && c.billing === "stripe" && c.appApproved && (await personalGrowth(env, tid, c, day))) changed++; continue; }
    if (!ready || !c.active || c.billing !== "stripe" || !c.appApproved) continue;
    const mark = `office:recount:${tid}:${day}`;
    if (await env.LIMITS.get(mark)) continue;
    await env.LIMITS.put(mark, "1", { expirationTtl: 172800 });
    try {
      const users = await countUserMailboxes(await appToken(env, tid), tid);
      if (users > 0 && users !== Number(c.users)) {
        await changeStripeUsers(env, c, users);
        const history = [...(c.history || [])];
        const i = history.findIndex((h) => h.date === day);
        if (i >= 0) history[i].users = users; else history.push({ date: day, users });
        clients[tid] = { ...c, users, history: history.slice(-60), updated: new Date().toISOString() };
        changed++;
      }
    } catch (e) { console.error("recount", tid, e.message); }
  }
  if (changed) await saveClients(env, clients);
  return { recounted: changed };
}

// Personal plan (1-4 people) whose organization now has 5+ mailboxes: notice once, stop the yearly renewal,
// and on the renewal date (at least 30 days after the notice; otherwise the following one) start Enterprise
// for everyone on the same card. If they drop back under 5 before then, the change is called off.
async function personalGrowth(env, tid, c, day) {
  const mark = `office:recount:${tid}:${day}`;
  if (await env.LIMITS.get(mark)) return false;
  await env.LIMITS.put(mark, "1", { expirationTtl: 172800 });
  let total;
  try { total = await countUserMailboxes(await appToken(env, tid), tid); } catch (e) { console.error("personal recount", tid, e.message); return false; }
  c.mailboxTotal = total;
  const subId = c.stripe && c.stripe.subscription;
  if (total < MIN_USERS) {
    if (c.convertOn && subId) { try { await stripe(env, `subscriptions/${subId}`, { cancel_at_period_end: false }); } catch (e) { console.error("undo convert", e.message); } }
    if (c.convertOn) { c.convertOn = null; c.growNotice = null; }
    return true;
  }
  const sub = await stripe(env, `subscriptions/${subId}`, { expand: ["customer.invoice_settings.default_payment_method"] }, "GET");
  const item = sub.items && sub.items.data && sub.items.data[0];
  const periodEnd = (sub.current_period_end || (item && item.current_period_end)) * 1000;
  const toDay = (ms) => new Date(ms).toISOString().slice(0, 10);
  if (!c.convertOn) {
    // The renewal at least 30 days away: this one, or the one after it.
    const notice30 = Date.now() + 30 * 864e5;
    const end = periodEnd >= notice30 ? periodEnd : periodEnd + 365 * 864e5;
    c.convertOn = toDay(end); c.growNotice = day;
    if (end === periodEnd) await stripe(env, `subscriptions/${subId}`, { cancel_at_period_end: true });
    await sendGrowNotice(env, c, total, c.convertOn);
    return true;
  }
  // A notice for a later renewal: stop this personal subscription from renewing once we're within 30 days of it.
  if (!sub.cancel_at_period_end && toDay(periodEnd) === c.convertOn) await stripe(env, `subscriptions/${subId}`, { cancel_at_period_end: true });
  if (day < c.convertOn) return true;
  // Renewal day: start Enterprise for everyone on the same card; the personal year has run out.
  const pm = sub.default_payment_method || (sub.customer && sub.customer.invoice_settings && sub.customer.invoice_settings.default_payment_method);
  const price = await officePrice(env);
  const ent = await stripe(env, "subscriptions", {
    customer: typeof sub.customer === "object" ? sub.customer.id : sub.customer,
    items: [{ price: price.id, quantity: billable(total) }],
    ...(pm ? { default_payment_method: typeof pm === "object" ? pm.id : pm } : {}),
    billing_cycle_anchor: nextFirstPacific(), proration_behavior: "create_prorations",
    ...(taxOn(env) ? { automatic_tax: { enabled: true } } : {}),
    description: `Check with Fakes for ${c.name}`.slice(0, 200),
    metadata: { tid, org: String(c.name || "").slice(0, 200), from: "personal" },
  });
  Object.assign(c, { plan: "enterprise", covered: null, people: null, users: total, rate: DEFAULT_RATE, convertOn: null, convertedOn: day,
    stripe: { customer: ent.customer, subscription: ent.id, status: ent.status, quantity: billable(total), cancelAt: null } });
  return true;
}


// Anyone who paid but closed the page before the "all set" step: finish their sign-up from the Stripe
// checkout session, exactly as that page would (lib/activate.js). Run by the billing check.
export async function finishUnactivated(env) {
  if (!env.STRIPE_SECRET_KEY) return { finished: 0 };
  const clients = await loadClients(env);
  let finished = 0;
  for (const [tid, c] of Object.entries(clients)) {
    if (c.billing !== "stripe" || c.flow || !c.stripe || !c.stripe.subscription || c.endedAt) continue;
    try {
      const list = await stripe(env, "checkout/sessions", { subscription: c.stripe.subscription, limit: 1, expand: ["data.subscription"] }, "GET");
      const s = list.data && list.data[0];
      if (!s || s.status !== "complete" || !s.metadata || !s.metadata.flow || !s.subscription) continue;
      const rec = JSON.parse((await env.LIMITS.get(`flow:${s.metadata.flow}`)) || "null");
      if (!rec || rec.tid !== tid || !["approved", "paid"].includes(rec.stage)) continue;
      const { activateFlow } = await import("./activate.js");
      await activateFlow(env, rec, s, await loadClients(env));
      finished++;
    } catch (e) { console.error("finish sign-up", tid, e.message); }
  }
  return { finished };
}
