// /api/personal: the $25-a-year personal plan (lib/personal.js). Start with an email (we send a personal
// link), then everything else is authorized by that link's token: see the price, pay in Stripe, manage it.
import { normEmail, newToken, emailForToken, getPersonal, savePersonal, applyPersonal, personalCheckout, installLinks,
  sendPersonalVerify, sendPersonalWelcome, PERSONAL_PRICE } from "../../lib/personal.js";
import { stripe, stripeMode } from "../../lib/stripe.js";
import { billingPortalUrl } from "../../lib/office-signup.js";
import { addSubscriber } from "../../lib/subscribe.js";
import { tenantOf } from "../../lib/tenant.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i;

async function bump(env, key, max) {
  const n = Number((await env.LIMITS.get(key)) || 0);
  if (n >= max) return false;
  await env.LIMITS.put(key, String(n + 1), { expirationTtl: 172800 });
  return true;
}

export async function onRequestPost({ request, env }) {
  if (!env.LIMITS || !env.STRIPE_SECRET_KEY) return json({ error: "Sign-up isn't open yet. Email hello@fakes.com." }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }

  if (b.action === "begin") {
    if (b.website) return json({ ok: true });
    const email = normEmail(b.email).slice(0, 254);
    if (!EMAIL.test(email)) return json({ error: "Please enter your email address." }, 400);
    const ip = request.headers.get("CF-Connecting-IP") || "?", day = new Date().toISOString().slice(0, 10);
    if (!(await bump(env, `personal:ip:${day}:${ip}`, 5)) || !(await bump(env, `personal:to:${day}:${email}`, 3)) || !(await bump(env, `personal:site:${day}`, 200)))
      return json({ error: "Too many requests today. Please try again tomorrow or email hello@fakes.com." }, 429);
    // A work address on Microsoft 365 must sign up through the office route (inbox.fakes.com/get-started, where
    // offices with 1-4 mailboxes can still choose Personal): that route approves and installs the button.
    // This page can't install anything for a Microsoft 365 organization (Dec 21, 2026).
    if (await tenantOf(email.split("@")[1])) {
      return json({ error: "This is a Microsoft 365 work address, so it signs up a different way: go to inbox.fakes.com/get-started and enter your email there. You can still choose the $25 Personal plan.", m365: true }, 400);
    }
    const t = await newToken(env, email);
    const rec = (await getPersonal(env, email)) || { email, created: new Date().toISOString() };
    rec.newsletter = b.newsletter !== false;
    await savePersonal(env, rec);
    try { await sendPersonalVerify(env, email, t); } catch (e) { console.error("personal verify", e.message); return json({ error: "We couldn't send the email just now. Please try again." }, 503); }
    return json({ ok: true, email });
  }

  const email = await emailForToken(env, b.t);
  if (!email) return json({ error: "This link has expired or isn't valid. Please start again.", expired: true }, 404);
  const rec = (await getPersonal(env, email)) || { email };

  if (b.action === "state") {
    if (!rec.verifiedAt) { rec.verifiedAt = new Date().toISOString(); await savePersonal(env, rec); if (rec.newsletter) await addSubscriber(env, email, "personal").catch(() => {}); }
    return json({ email, active: !!rec.active, status: rec.stripe ? rec.stripe.status : null, periodEnd: rec.stripe ? rec.stripe.periodEnd : null,
      cancelAtPeriodEnd: !!(rec.stripe && rec.stripe.cancelAtPeriodEnd), price: PERSONAL_PRICE, tax: env.STRIPE_TAX !== "off", mode: stripeMode(env),
      pk: env.STRIPE_PUBLISHABLE_KEY || null, install: installLinks(env), hasBilling: !!(rec.stripe && rec.stripe.customer) });
  }

  if (b.action === "checkout") {
    if (!b.accept) return json({ error: "Please read and accept the terms first." }, 400);
    if (rec.active) return json({ error: "You already subscribe." }, 409);
    try {
      const s = await personalCheckout(env, { email, token: b.t, embedded: !!(b.embedded && env.STRIPE_PUBLISHABLE_KEY) });
      return s.client_secret ? json({ clientSecret: s.client_secret }) : json({ url: s.url });
    } catch (e) { console.error("personal checkout", e.message); return json({ error: "We couldn't open the payment page just now. Please try again in a minute, or email hello@fakes.com." }, 503); }
  }

  if (b.action === "activate") {
    const id = String(b.session || "");
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: "Bad request." }, 400);
    const s = await stripe(env, `checkout/sessions/${id}`, { expand: ["subscription"] }, "GET");
    if (!s.metadata || s.metadata.personal !== email) return json({ error: "This payment doesn't match your sign-up." }, 403);
    if (s.status !== "complete" || !s.subscription) return json({ error: "The payment hasn't gone through yet. Try again in a minute." }, 409);
    const first = !rec.active;
    applyPersonal(rec, s.subscription);
    rec.endedNotified = null;
    await savePersonal(env, rec);
    if (first && rec.active) await sendPersonalWelcome(env, email, b.t);
    return json({ ok: true, active: rec.active, install: installLinks(env) });
  }

  if (!rec.stripe || !rec.stripe.subscription) return json({ error: "No subscription found." }, 404);

  if (b.action === "portal") {
    try { return json({ url: await billingPortalUrl(env, rec.stripe.customer, `https://inbox.fakes.com/personal?t=${b.t}`) }); }
    catch (e) { return json({ error: "Stripe: " + e.message }, 503); }
  }
  if (b.action === "cancel" || b.action === "resume") {
    try {
      const sub = await stripe(env, `subscriptions/${rec.stripe.subscription}`, { cancel_at_period_end: b.action === "cancel" });
      applyPersonal(rec, sub); await savePersonal(env, rec);
      return json({ ok: true });
    } catch (e) { return json({ error: "Stripe: " + e.message }, 503); }
  }
  return json({ error: "Bad request." }, 400);
}
