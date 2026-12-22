// Coupon codes, console only (Tom, Dec 21, 2026). The rules live in Fakes.com (lib/promos.js); Stripe
// only holds the discount (a coupon), applied by our checkout after we've checked the code.
// GET: every code with who can use it, uses and sends. POST {action:"create"|"off"|"on"|"send", ...}.
import { isAdmin } from "../../../lib/office-clients.js";
import { stripe, officePrice, cardFeeProduct } from "../../../lib/stripe.js";
import { personalPrice } from "../../../lib/personal.js";
import { cleanCode, getPromo, savePromo, listPromos, describe, whoCanUse } from "../../../lib/promos.js";
import { sendMail } from "../../../lib/mail.js";
import { brandedEmail, esc } from "../../../lib/email-template.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i, DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/i;
const START = "https://inbox.fakes.com/get-started?go=1&code=";
const view = (p) => ({ ...p, text: describe(p), who: whoCanUse(p), used: (p.uses || []).length });

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  return json({ codes: (await listPromos(env)).map(view) });
}

export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    if (b.action === "off" || b.action === "on") {
      const p = await getPromo(env, b.code);
      if (!p) return json({ error: "No such code." }, 404);
      p.active = b.action === "on"; await savePromo(env, p);
      return json({ ok: true, codes: (await listPromos(env)).map(view) });
    }

    if (b.action === "send") {
      const p = await getPromo(env, b.code);
      if (!p || !p.active) return json({ error: "That code isn't switched on." }, 400);
      const to = String(b.to || "").trim().toLowerCase(), name = String(b.name || "").trim().slice(0, 80), note = String(b.note || "").trim().slice(0, 1500);
      if (!EMAIL.test(to)) return json({ error: "Enter their email address." }, 400);
      const l = p.lock || { type: "any" };
      if ((l.type === "email" && to !== l.value) || (l.type === "domain" && to.split("@")[1] !== l.value))
        return json({ error: `This code is for ${l.type === "email" ? l.value : "@" + l.value + " addresses"} only, so it wouldn't work for ${to}.` }, 400);
      const url = START + encodeURIComponent(p.code), deal = describe(p);
      const plan = p.plan === "personal" ? " on the Personal plan" : p.plan === "enterprise" ? " on the Enterprise plan" : "";
      const ends = p.expires ? ` Use it by ${new Date(p.expires + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.` : "";
      const hi = name ? `Hi ${name.split(/\s+/)[0]},` : "Hi,";
      const paras = [esc(hi), ...(note ? note.split(/\n{2,}/).map((x) => esc(x).replace(/\n/g, "<br>")) : []),
        `Your code <b style="font-size:20px;letter-spacing:1px">${esc(p.code)}</b> gives you <b>${esc(deal)}</b>${plan} of <b>Check with Fakes</b>, the button in Outlook and Gmail that tells you in seconds whether an email is a scam.${esc(ends)}`,
        "The button below starts your sign-up with the code already filled in."];
      await sendMail(env, { to, fromName: "Tom at Fakes.com", replyTo: "hello@fakes.com",
        subject: `Your Check with Fakes code: ${deal}`,
        text: `${hi}\n\n${note ? note + "\n\n" : ""}Your code ${p.code} gives you ${deal}${plan} of Check with Fakes, the button in Outlook and Gmail that tells you in seconds whether an email is a scam.${ends}\n\nStart here (the code is filled in for you): ${url}\n\nTom\nFakes.com\nFAKES.COM, PO Box 8922, Calabasas, CA 91372-8922`,
        html: brandedEmail({ preheader: `${deal} on Check with Fakes`, kicker: "A deal from Tom", title: `${deal} on Check with Fakes`, paras,
          button: { label: "Get started", url }, note: `Or go to inbox.fakes.com/get-started and enter code ${esc(p.code)} at the price step.` }) });
      p.sent = p.sent || []; p.sent.push({ to, name, date: new Date().toISOString() }); await savePromo(env, p);
      return json({ ok: true, codes: (await listPromos(env)).map(view) });
    }

    if (b.action !== "create") return json({ error: "Bad request." }, 400);
    const code = cleanCode(b.code);
    if (code.length < 3) return json({ error: "Code: 3 to 30 letters, numbers or dashes." }, 400);
    if (await getPromo(env, code)) return json({ error: "That code already exists. Pick another." }, 400);
    const value = Number(b.value), plan = ["personal", "enterprise"].includes(b.plan) ? b.plan : "any";
    const coupon = { name: code, metadata: { fakes_code: code, plan } };
    const mine = { percent: null, amount: null };
    if (b.kind === "amount") { if (!(value > 0 && value <= 1000)) return json({ error: "Amount off: $0.01 to $1,000." }, 400); coupon.amount_off = Math.round(value * 100); coupon.currency = "usd"; mine.amount = coupon.amount_off / 100; }
    else { if (!(value > 0 && value <= 100)) return json({ error: "Percent off: 1 to 100." }, 400); coupon.percent_off = value; mine.percent = value; }
    coupon.duration = ["once", "repeating", "forever"].includes(b.duration) ? b.duration : "once";
    if (coupon.duration === "repeating") { const m = parseInt(b.months, 10); if (!(m >= 1 && m <= 36)) return json({ error: "Months: 1 to 36." }, 400); coupon.duration_in_months = m; }
    // Who can use it.
    let lock = { type: "any", value: "" };
    if (b.lock === "email") { const v = String(b.lockValue || "").trim().toLowerCase(); if (!EMAIL.test(v)) return json({ error: "Enter the email address it's for." }, 400); lock = { type: "email", value: v }; }
    if (b.lock === "domain") { const v = String(b.lockValue || "").trim().toLowerCase().replace(/^.*@/, ""); if (!DOMAIN.test(v)) return json({ error: "Enter the domain it's for, like loansbyalan.com." }, 400); lock = { type: "domain", value: v }; }
    const max = b.uses === "single" ? 1 : parseInt(b.max, 10) >= 1 ? parseInt(b.max, 10) : null;
    let expires = null;
    if (b.expires) { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.expires) || b.expires < new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())) return json({ error: "The last day has to be today or later." }, 400); expires = b.expires; }
    // Only one plan: the discount applies to that plan's product (Enterprise also covers the card-fee line,
    // so a percent-off code lowers the fee by the same share).
    if (plan !== "any") {
      const prods = plan === "personal" ? [(await personalPrice(env)).product] : [(await officePrice(env)).product, await cardFeeProduct(env)];
      coupon.applies_to = { products: prods.map((x) => (typeof x === "object" ? x.id : x)) };
    }
    const c = await stripe(env, "coupons", coupon);
    const rec = { code, coupon: { id: c.id, ...mine, duration: coupon.duration, months: coupon.duration_in_months || null }, plan, lock, max, expires,
      firstTime: !!b.firstTime, active: true, note: String(b.note || "").slice(0, 200), created: new Date().toISOString(), uses: [], sent: [] };
    await savePromo(env, rec);
    return json({ ok: true, code: view(rec), codes: (await listPromos(env)).map(view) });
  } catch (e) { return json({ error: String(e.message).slice(0, 300) }, 400); }
}
