// The personal plan (Tom's decision, Dec 20, 2026): one person, $25 a year, sales tax on top, billed yearly
// through Stripe. It covers the Check with Fakes button in Gmail (including @gmail.com) and in Outlook
// (including Outlook.com and Hotmail). The button matches the person by their own verified email address.
// KV: personal:<email> = { email, active, stripe: {customer, subscription, status, periodEnd, cancelAt}, since, updated }
//     ptok:<token> = email (their personal link, 400 days)
import { stripe } from "./stripe.js";
import { sendMail } from "./mail.js";
import { brandedEmail, esc } from "./email-template.js";

export const PERSONAL_PRICE = 25;
const PRICE_KEY = "fakes_personal_yearly";
const TAX_CODE_PERSONAL = "txcd_10103000"; // software as a service, personal use
const TOKEN_TTL = 60 * 60 * 24 * 400;
const LIVE = new Set(["active", "trialing", "past_due"]);
export const PERSONAL_URL = "https://inbox.fakes.com/personal";

export const normEmail = (e) => String(e || "").trim().toLowerCase();
export const rand = (n = 18) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function getPersonal(env, email) {
  const raw = await env.LIMITS.get("personal:" + normEmail(email));
  return raw ? JSON.parse(raw) : null;
}
export async function savePersonal(env, rec) {
  rec.updated = new Date().toISOString();
  await env.LIMITS.put("personal:" + normEmail(rec.email), JSON.stringify(rec));
}
// Is this person a paying personal subscriber? Returns their record or null.
export async function activePersonal(env, email) {
  if (!email) return null;
  const r = await getPersonal(env, email);
  return r && r.active ? r : null;
}

export async function newToken(env, email) {
  const t = rand();
  await env.LIMITS.put("ptok:" + t, normEmail(email), { expirationTtl: TOKEN_TTL });
  return t;
}
export async function emailForToken(env, t) {
  if (!/^[0-9a-f]{36}$/.test(String(t || ""))) return null;
  return env.LIMITS.get("ptok:" + t);
}

export async function personalPrice(env) {
  const found = await stripe(env, "prices", { lookup_keys: [PRICE_KEY], active: true, limit: 1 }, "GET");
  if (found.data && found.data[0]) return found.data[0];
  const product = await stripe(env, "products", {
    name: "Check with Fakes (personal, yearly)",
    description: "One person, one year: the Check with Fakes button in Gmail and Outlook.",
    statement_descriptor: "FAKES.COM", tax_code: TAX_CODE_PERSONAL,
  });
  return stripe(env, "prices", {
    product: product.id, currency: "usd", unit_amount: PERSONAL_PRICE * 100, tax_behavior: "exclusive",
    recurring: { interval: "year" }, lookup_key: PRICE_KEY, nickname: "Personal, yearly",
  });
}

export async function personalCheckout(env, { email, token, embedded, coupon, code }) {
  const price = await personalPrice(env);
  const back = `${PERSONAL_URL}?t=${token}&paid={CHECKOUT_SESSION_ID}`;
  return stripe(env, "checkout/sessions", {
    mode: "subscription",
    ...(coupon ? { discounts: [{ coupon }] } : {}), // a code checked by lib/promos.js
    allowed_payment_method_types: ["card"],
    billing_address_collection: "required",
    ...(env.STRIPE_TAX !== "off" ? { automatic_tax: { enabled: true } } : {}),
    line_items: [{ price: price.id, quantity: 1 }],
    customer_email: email,
    client_reference_id: "p:" + email,
    metadata: { personal: email, ...(code ? { code } : {}) },
    subscription_data: { description: `Check with Fakes, personal: ${email}`.slice(0, 200), metadata: { personal: email } },
    ...(embedded ? { ui_mode: "embedded", return_url: back } : { success_url: back, cancel_url: `${PERSONAL_URL}?t=${token}&canceled=1` }),
  });
}

// Record a person's subscription from Stripe.
export function applyPersonal(rec, sub) {
  const item = sub.items && sub.items.data && sub.items.data[0];
  rec.active = LIVE.has(sub.status);
  rec.stripe = { customer: sub.customer, subscription: sub.id, status: sub.status,
    periodEnd: sub.current_period_end || (item && item.current_period_end) || null, cancelAt: sub.cancel_at || null, cancelAtPeriodEnd: !!sub.cancel_at_period_end };
  if (rec.active && !rec.since) rec.since = new Date().toISOString();
  return rec;
}

// Billing tick: Stripe decides who is paid up.
export async function syncPersonal(env) {
  if (!env.STRIPE_SECRET_KEY) return { personal: 0 };
  let after, n = 0;
  const latest = {};
  for (let page = 0; page < 10; page++) {
    const list = await stripe(env, "subscriptions", { status: "all", limit: 100, starting_after: after }, "GET");
    for (const s of list.data || []) {
      const e = normEmail(s.metadata && s.metadata.personal);
      if (e && (!latest[e] || s.created > latest[e].created)) latest[e] = s;
    }
    if (!list.has_more) break;
    after = list.data[list.data.length - 1].id;
  }
  for (const [email, sub] of Object.entries(latest)) {
    const rec = (await getPersonal(env, email)) || { email };
    const was = !!rec.active, before = JSON.stringify(rec);
    applyPersonal(rec, sub);
    if (rec.comp && !rec.comp.ended) rec.active = true;  // a free plan from Tom stays on whatever Stripe says
    if (JSON.stringify(rec) !== before) await savePersonal(env, rec);  // write only when something changed
    if (was && !rec.active && !rec.endedNotified) { rec.endedNotified = new Date().toISOString(); await savePersonal(env, rec); await sendPersonalEnded(env, rec).catch(() => {}); }
    n++;
  }
  return { personal: n };
}

const FOOT = "\n\nFakes.com\nFAKES.COM, PO Box 8922, Calabasas, CA 91372-8922";
const send = (env, to, subject, text, html) => sendMail(env, { to, subject, text: text + FOOT, html, fromName: "Fakes.com" });

export function installLinks(env) {
  return { gmail: env.GMAIL_INSTALL_URL || "", outlook: env.OUTLOOK_INSTALL_URL || "" };
}

export function sendPersonalVerify(env, email, token) {
  const url = `${PERSONAL_URL}?t=${token}`;
  return send(env, email, "Confirm your email for Check with Fakes",
    `Hi,\n\nPlease confirm this is your email address to continue with Check with Fakes (the scam-check button for Gmail and Outlook):\n\n${url}\n\nDidn't ask for this? Ignore this email.`,
    brandedEmail({ preheader: "Confirm your email to continue.", kicker: "One quick step", title: "Please confirm your email",
      paras: ["Hi,", `Please confirm that <b>${esc(email)}</b> is your email address to continue with <b>Check with Fakes</b>, the scam-check button for Gmail and Outlook.`],
      button: { label: "Confirm and continue", url }, note: "This link is just for you. Didn't ask for this? Ignore this email and nothing happens." }));
}

export function sendPersonalWelcome(env, email, token) {
  const url = `${PERSONAL_URL}?t=${token}`, l = installLinks(env);
  const how = [
    l.gmail ? `Gmail: install it from Google's Marketplace (${l.gmail}), then look for the shield icon in Gmail's right-hand side panel.` : "Gmail: we'll email you the install link within one business day.",
    l.outlook ? `Outlook, Outlook.com or Hotmail: install it from Microsoft's add-in store (${l.outlook}), then open an email and click Check with Fakes.` : "Outlook, Outlook.com or Hotmail: we'll email you the install link as soon as Microsoft's store has it.",
  ];
  return Promise.allSettled([
    send(env, email, "You're all set: Check with Fakes",
      `Hi,\n\nThanks for subscribing to Check with Fakes. Here's how to add the button:\n\n- ${how.join("\n- ")}\n\nUse the button while signed in as ${email}. Your account (card, receipts, cancel): ${url}\n\nYour Personal plan is a 1-year subscription that renews automatically each year at $${PERSONAL_PRICE} plus any sales tax until you cancel. We'll email you a reminder before each renewal. To stop it renewing, cancel any time before your renewal date on your account page; the year you've paid for isn't refunded.`,
      brandedEmail({ kicker: "Welcome", title: "You're all set",
        paras: ["Hi,", "Thanks for subscribing to <b>Check with Fakes</b>. Here's how to add the button:", `<ul>${how.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>`,
          `Use the button while signed in as <b>${esc(email)}</b>. Your account page has your card, receipts and cancel. Keep this email: the button below is your personal link.`,
          `<b>Your Personal plan is a 1-year subscription that renews automatically</b> each year at $${PERSONAL_PRICE} plus any sales tax until you cancel. We'll email you a reminder before each renewal. To stop it renewing, cancel any time before your renewal date on your account page; the year you've paid for isn't refunded.`],
        button: { label: "My account", url } })),
    sendMail(env, { to: "hello@fakes.com", subject: `[Personal] New subscriber${l.gmail && l.outlook ? "" : " (send install link)"}`, fromName: "Fakes.com",
      text: `New personal subscriber: ${email} ($${PERSONAL_PRICE}/year).\n${l.gmail ? "" : "GMAIL_INSTALL_URL isn't set: send the Gmail link if they use Gmail.\n"}${l.outlook ? "" : "OUTLOOK_INSTALL_URL isn't set: send the Outlook link when it exists.\n"}` }),
  ]);
}

// A free plan from Tom (functions/api/office/comp.js): how to add the button, no account or billing.
export function sendCompWelcome(env, email) {
  const l = installLinks(env);
  const how = [
    l.gmail ? `Gmail: install it from Google's Marketplace (${l.gmail}), then look for the shield icon in Gmail's right-hand side panel.` : "Gmail: we'll email you the install link as soon as it's ready.",
    l.outlook ? `Outlook, Outlook.com or Hotmail: install it from Microsoft's add-in store (${l.outlook}), then open an email and click Check with Fakes.` : "Outlook, Outlook.com or Hotmail: we'll email you the install link as soon as Microsoft's store has it.",
  ];
  return Promise.allSettled([
    send(env, email, "Your free Check with Fakes",
      `Hi,\n\nTom has given you Check with Fakes for free: a button in Gmail and Outlook that tells you in seconds whether an email is a scam.\n\n- ${how.join("\n- ")}\n\nUse the button while signed in as ${email}. There's nothing to pay and nothing to renew.`,
      brandedEmail({ kicker: "A gift from Tom", title: "Check with Fakes is yours, free",
        paras: ["Hi,", "Tom has given you <b>Check with Fakes</b> for free: a button in Gmail and Outlook that tells you in seconds whether an email is a scam.", `<ul>${how.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>`,
          `Use the button while signed in as <b>${esc(email)}</b>. There's nothing to pay and nothing to renew.`] })),
    ...(l.gmail && l.outlook ? [] : [sendMail(env, { to: "hello@fakes.com", subject: "[Personal] Free plan given (send install link)", fromName: "Fakes.com",
      text: `Free personal plan for ${email}.\n${l.gmail ? "" : "GMAIL_INSTALL_URL isn't set: send the Gmail link if they use Gmail.\n"}${l.outlook ? "" : "OUTLOOK_INSTALL_URL isn't set: send the Outlook link when it exists.\n"}` })]),
  ]);
}

export function sendPersonalEnded(env, rec) {
  return send(env, rec.email, "Your Check with Fakes subscription has ended",
    `Hello,\n\nYour Check with Fakes subscription has ended, so the button no longer checks emails. You can remove it from Gmail (Settings > Add-ons) or Outlook (Get add-ins > My add-ins). You can still check messages for free at https://fakes.com/check.\n\nThank you for using Fakes.com.`,
    brandedEmail({ kicker: "Subscription ended", title: "Your subscription has ended",
      paras: ["Hello,", "Your Check with Fakes subscription has ended, so the button no longer checks emails. You can remove it from Gmail or Outlook whenever you like.", "You can still check messages for free at fakes.com."],
      button: { label: "Check a message free", url: "https://fakes.com/check" } }));
}
