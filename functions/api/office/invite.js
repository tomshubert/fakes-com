// POST /api/office/invite: someone who isn't their organization's Microsoft 365 Global Admin asks their admin
// to finish the sign-up. Two steps:
//  1. {name, email, org, admin}: both addresses must belong to a real Microsoft 365 organization (Microsoft's
//     public sign-in directory tells us the tenant ID for a domain; personal Outlook/Hotmail addresses don't
//     count). We email the requester a confirmation link; nothing goes to the admin yet. The request waits
//     in KV for 24 hours (invite:pending:<token>).
//  2. {confirm: token}, sent by the sign-up page when they open that link: if both addresses are in the SAME
//     Microsoft 365 organization, the admin gets the setup link (fixed wording) and the requester a copy;
//     otherwise it comes to hello@fakes.com to check and forward. hello@fakes.com is told either way.
// Limits: 3 requests per connection and 30 site-wide a day.
import { sendMail, mailReady } from "../../../lib/mail.js";
import { brandedEmail, esc } from "../../../lib/email-template.js";
import { addSubscriber } from "../../../lib/subscribe.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i;
const clean = (s, n) => String(s || "").replace(/[\r\n\t<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const PER_IP = 3, PER_SITE = 30;

async function bump(env, key, max) {
  const n = Number((await env.LIMITS.get(key)) || 0);
  if (n >= max) return false;
  await env.LIMITS.put(key, String(n + 1), { expirationTtl: 60 * 60 * 48 });
  return true;
}
async function send(env, to, subject, text, replyTo, html) {
  return sendMail(env, { to, subject, text, html, replyTo, fromName: "Fakes.com for Offices" });
}
const FOOT = "\n\nFakes.com\nFAKES.COM, PO Box 8922, Calabasas, CA 91372-8922";

const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad"; // personal Microsoft accounts (outlook.com, hotmail.com)

// The Microsoft 365 tenant ID for an email domain, or null if the domain isn't a real Microsoft 365
// organization. Two public Microsoft lookups: getuserrealm says whether the domain is "Managed" (or federated
// to the organization's own sign-in) and whether it's an unclaimed "viral" tenant; the OpenID page gives the
// tenant ID. Gmail, Outlook.com and similar come back federated to Microsoft's consumer service and are refused.
export async function tenantOf(domain) {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) return null;
  try {
    const realm = await (await fetch(`https://login.microsoftonline.com/getuserrealm.srf?login=${encodeURIComponent("x@" + domain)}&json=1`)).json();
    const org = (realm.NameSpaceType === "Managed" || (realm.NameSpaceType === "Federated" && String(realm.DomainName || "").toLowerCase() === domain.toLowerCase()))
      && !realm.IsViral && !/live\.com$/i.test(realm.DomainName || "");
    if (!org) return null;
    const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(domain)}/v2.0/.well-known/openid-configuration`);
    if (!r.ok) return null;
    const m = String((await r.json()).issuer || "").match(/microsoftonline\.com\/([0-9a-f-]{36})\//i);
    const tid = m && m[1].toLowerCase();
    return tid && tid !== CONSUMER_TENANT ? tid : null;
  } catch { return null; }
}

export async function onRequestPost({ request, env }) {
  if (!env.LIMITS || !mailReady(env)) return json({ error: "This isn't available right now. Email hello@fakes.com." }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: "Something went wrong. Please try again." }, 400); }
  if (b.website) return json({ ok: true, pending: true }); // bot trap
  if (b.confirm) return confirm(env, String(b.confirm));
  if (b.request) return lookup(env, String(b.request));
  if (b.decline) return decline(env, String(b.decline));
  const name = clean(b.name, 80), org = clean(b.org, 100);
  const me = clean(b.email, 254).toLowerCase(), admin = clean(b.admin, 254).toLowerCase();
  if (!name || !org) return json({ error: "Please fill in your name and your organization." }, 400);
  if (!EMAIL.test(me) || !EMAIL.test(admin)) return json({ error: "Please check both email addresses." }, 400);
  if (me === admin) return json({ error: "Enter your admin's email address, not your own." }, 400);

  const [myTid, adminTid] = await Promise.all([tenantOf(me.split("@")[1]), tenantOf(admin.split("@")[1])]);
  if (!myTid) return json({ error: "Please use your work email address. It needs to be on a Microsoft 365 organization (personal Gmail, Outlook.com or Hotmail addresses won't work)." }, 400);
  if (!adminTid) return json({ error: "Your admin's address doesn't belong to a Microsoft 365 organization. Please check it." }, 400);
  if (await env.LIMITS.get(`invite:declined:${admin}`)) return json({ error: "That admin has asked us not to send them setup requests. Please talk to them directly, or email hello@fakes.com." }, 400);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown", day = new Date().toISOString().slice(0, 10);
  if (!(await bump(env, `invite:ip:${day}:${ip}`, PER_IP))) return json({ error: "Too many requests from this connection today. Please try again tomorrow." }, 429);
  if (!(await bump(env, `invite:site:${day}`, PER_SITE))) return json({ error: "Too many requests today. Please email hello@fakes.com." }, 429);
  const token = newToken();
  await env.LIMITS.put(`invite:pending:${token}`, JSON.stringify({ name, me, org, admin, sameTenant: myTid === adminTid, newsletter: !!b.newsletter, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 });
  try {
    const url = `https://office.fakes.com/signup?confirm=${token}`;
    await send(env, me, "Please confirm your Check with Fakes request",
      `Hi ${name},\n\nYou asked us to invite ${admin} to set up the Check with Fakes button in Outlook for ${org}. Before we email them, please confirm the request came from you:\n\n${url}\n\nThe link works for 24 hours. Didn't ask for this? Ignore this email and we won't contact anyone.` + FOOT, null,
      brandedEmail({ preheader: `Confirm before we email ${admin}.`, kicker: "One quick step", title: "Please confirm your request",
        paras: [`Hi ${esc(name)},`, `You asked us to invite <b>${esc(admin)}</b> to set up the <b>Check with Fakes</b> button in Outlook for <b>${esc(org)}</b>. Before we email them, please confirm the request came from you.`],
        button: { label: "Confirm and notify my admin", url },
        note: "The link works for 24 hours. Didn't ask for this? Ignore this email and we won't contact anyone." }));
  } catch (e) { console.error("invite confirm", e.message); return json({ error: "We couldn't send that just now. Please try again, or email hello@fakes.com.", detail: e.message.slice(0, 60) }, 503); }
  return json({ ok: true, pending: true });
}

async function confirm(env, token) {
  if (!/^[0-9a-f]{36}$/.test(token)) return json({ error: "That confirmation link isn't right." }, 400);
  const key = `invite:pending:${token}`;
  const raw = await env.LIMITS.get(key);
  if (!raw) return json({ error: "That confirmation link has expired or was already used. You can send the request again." }, 404);
  await env.LIMITS.delete(key);
  const { name, me, org, admin, sameTenant } = JSON.parse(raw);
  if (JSON.parse(raw).newsletter) await addSubscriber(env, me, "office-request");
  const direct = sameTenant;
  const req = newToken();
  await env.LIMITS.put(`invite:req:${req}`, JSON.stringify({ name, me, org, admin, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 60 });
  const link = `https://office.fakes.com/signup?req=${req}`;
  const subject = `${name} asked you to add Check with Fakes to Outlook`.slice(0, 150);
  const adminParas = (u) => [
    "Hello,",
    `<b>${esc(name)}</b> (${esc(me)}) would like <b>${esc(org)}</b> to have the <b>Check with Fakes</b> button in Outlook. When an email looks suspicious, anyone in the office clicks one button and gets a plain-English answer in about 20 seconds: whether it looks like a scam, why, and what to do.`,
    `Setting it up takes a Microsoft 365 Global Administrator a few minutes: approve the app, see the price for your number of users ($1.50 per user per month, 5-user minimum), pay by card, and the button appears in everyone's Outlook automatically. Nothing to install.`,
  ];
  const adminHtml = (u) => brandedEmail({ preheader: `${name} would like a one-click scam check in Outlook for ${org}.`, kicker: "For Microsoft 365 admins", title: "Your team would like a one-click scam check",
    paras: adminParas(u), button: { label: "See the details and set it up", url: u },
    note: `Not interested? Open the same link and choose <b>No thanks</b>. We'll let ${esc(name)} know and won't contact you about this again. Questions? Just reply to this email.` });
  const toAdmin = `Hello,

${name} (${me}) would like ${org} to have the Check with Fakes button in Outlook. When an email looks suspicious, anyone in the office clicks one button and gets a plain-English answer in about 20 seconds: whether it looks like a scam, why, and what to do.

Setting it up takes a Microsoft 365 Global Administrator a few minutes: approve the app, see the price for your number of users ($1.50 per user per month, 5-user minimum), pay by card, and the button appears in everyone's Outlook automatically. Nothing to install.

See the details and set it up: ${link}

Not interested? Open the same link and choose "No thanks". We'll let ${name} know and won't contact you about this again. Questions? Just reply to this email.` + FOOT;
  const plain = "https://office.fakes.com/signup";
  try {
    if (direct) {
      await send(env, admin, subject, toAdmin, me, adminHtml(link));
      await send(env, me, `We've sent your request to ${admin}`,
        `Hi ${name},\n\nThanks. We've emailed ${admin} a link to set up Check with Fakes for ${org}. If they decide not to, we'll let you know.\n\nHere's what they received:\n\n----\n${toAdmin.split(link).join(plain)}`, null,
        brandedEmail({ preheader: `Your admin has the setup link.`, kicker: "Request sent", title: "We've sent your request",
          paras: [`Hi ${esc(name)},`, `Thanks. We've emailed <b>${esc(admin)}</b> a link to set up the Check with Fakes button for <b>${esc(org)}</b>. If they decide not to, we'll let you know.`, `Until then, anyone can check a suspicious message for free at fakes.com.`],
          button: { label: "Check a message free", url: "https://fakes.com/check" } }));
      await send(env, "hello@fakes.com", `[Office request] Sent to admin for ${org}`, `${name} <${me}> asked ${admin} to set up ${org}. Both addresses are in the same Microsoft 365 organization and the requester confirmed their address, so the setup link went straight to the admin.`, me);
    } else {
      await send(env, "hello@fakes.com", `[Office request] Please check: ${org}`, `${name} <${me}> asked us to send the setup link to their admin, ${admin}. The two addresses are in different Microsoft 365 organizations, so nothing was sent to the admin. (The requester confirmed their own address.) Check it, then forward the text below if it's genuine.\n\n----\nTo: ${admin}\nSubject: ${subject}\n\n${toAdmin}`, me);
      await send(env, me, `We got your request for ${org}`,
        `Hi ${name},\n\nThanks. ${admin} is in a different Microsoft 365 organization from your address, so we'll check the request and then send your admin the setup link, usually within one business day.` + FOOT, null,
        brandedEmail({ preheader: `We'll check it and send your admin the link.`, kicker: "Request received", title: "We got your request",
          paras: [`Hi ${esc(name)},`, `Thanks. <b>${esc(admin)}</b> is in a different Microsoft 365 organization from your address, so we'll check the request first and then send your admin the setup link, usually within one business day.`] }));
    }
  } catch (e) { console.error("invite", e.message); return json({ error: "We couldn't send that just now. Please try again, or email hello@fakes.com.", detail: e.message.slice(0, 60) }, 503); }
  return json({ ok: true, direct, admin, org });
}

function newToken() { return [...crypto.getRandomValues(new Uint8Array(18))].map((x) => x.toString(16).padStart(2, "0")).join(""); }

// The admin opened the link in our email: show who asked (their own request, so nothing new is revealed).
async function lookup(env, token) {
  if (!/^[0-9a-f]{36}$/.test(token)) return json({ error: "bad" }, 400);
  const raw = await env.LIMITS.get(`invite:req:${token}`);
  if (!raw) return json({ error: "gone" }, 404);
  const { name, org, closed } = JSON.parse(raw);
  return json({ name, org, closed: closed || null });
}

// "No thanks": tell the requester and hello@fakes.com, and send this admin no more requests for 6 months.
async function decline(env, token) {
  if (!/^[0-9a-f]{36}$/.test(token)) return json({ error: "That link isn't right." }, 400);
  const key = `invite:req:${token}`;
  const raw = await env.LIMITS.get(key);
  if (!raw) return json({ error: "That request has expired. Nothing more will be sent." }, 404);
  const r = JSON.parse(raw);
  if (r.closed) return json({ ok: true, already: true });
  await env.LIMITS.put(key, JSON.stringify({ ...r, closed: "declined", closedAt: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 60 });
  await env.LIMITS.put(`invite:declined:${r.admin}`, new Date().toISOString(), { expirationTtl: 60 * 60 * 24 * 180 });
  try {
    await send(env, r.me, `Your admin decided not to set up Check with Fakes`,
      `Hi ${r.name},\n\n${r.admin} decided not to set up Check with Fakes for ${r.org}, so we won't contact them about it again. You can still check any suspicious message for free at https://fakes.com/check.` + FOOT, null,
      brandedEmail({ preheader: `We won't contact your admin again about this.`, kicker: "Request update", title: "Your admin said no thanks",
        paras: [`Hi ${esc(r.name)},`, `<b>${esc(r.admin)}</b> decided not to set up Check with Fakes for <b>${esc(r.org)}</b>, so we won't contact them about it again.`, `You can still check any suspicious message for free at fakes.com.`],
        button: { label: "Check a message free", url: "https://fakes.com/check" } }));
    await send(env, "hello@fakes.com", `[Office request] Declined: ${r.org}`, `${r.admin} declined ${r.name} <${r.me}>'s request to set up ${r.org}. They won't get more requests for 6 months.`, null);
  } catch (e) { console.error("invite decline", e.message); }
  return json({ ok: true });
}

