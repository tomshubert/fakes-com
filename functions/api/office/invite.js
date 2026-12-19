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
async function send(env, to, subject, text, replyTo) {
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sender: { name: "Fakes.com for Offices", email: "hello@fakes.com" }, to: [{ email: to }], subject, textContent: text, ...(replyTo ? { replyTo: { email: replyTo } } : {}) }),
  });
  if (!r.ok) throw new Error("email " + r.status + " " + (await r.text()).slice(0, 120));
}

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
  if (!env.LIMITS || !env.BREVO_API_KEY) return json({ error: "This isn't available right now. Email hello@fakes.com." }, 503);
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
  await env.LIMITS.put(`invite:pending:${token}`, JSON.stringify({ name, me, org, admin, sameTenant: myTid === adminTid, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 });
  try {
    await send(env, me, "Confirm your request to your Microsoft 365 admin", `Hello ${name},

To send your Check with Fakes setup request for ${org} to ${admin}, confirm it's you by opening this link within 24 hours:

https://office.fakes.com/signup?confirm=${token}

If you didn't ask for this, ignore this email and nothing will be sent.

Fakes.com
FAKES.COM, PO Box 8922, Calabasas, CA 91372-8922`, null);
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
  const direct = sameTenant;
  const req = newToken();
  await env.LIMITS.put(`invite:req:${req}`, JSON.stringify({ name, me, org, admin, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 60 });
  const link = `https://office.fakes.com/signup?req=${req}`;
  const subject = `${name} asked you to set up Check with Fakes for ${org}`.slice(0, 150);
  const toAdmin = `Hello,

${name} (${me}) would like ${org} to have the Check with Fakes button in Outlook. It lets anyone in your office check a suspicious email with one click and get a plain-English answer in about 20 seconds.

Setting it up needs a Microsoft 365 Global Administrator and takes a few minutes: approve the app, see the price for your number of users ($1.50 per user per month, 5-user minimum), pay by card, and the button is added to Outlook for everyone.

Finish the setup here: ${link}
Details and terms: https://office.fakes.com/

Not interested? Open the same link and choose "No thanks": we'll let ${name} know and won't send you more requests. Questions: reply to this email or write to hello@fakes.com.

Fakes.com
FAKES.COM, PO Box 8922, Calabasas, CA 91372-8922`;
  try {
    if (direct) {
      await send(env, admin, subject, toAdmin, me);
      await send(env, me, `We sent your setup request to ${admin}`, `Hello ${name},\n\nWe emailed ${admin} a link to finish setting up Check with Fakes for ${org}. Here's a copy of what they received:\n\n----\n${toAdmin.split(link).join("https://office.fakes.com/signup")}`, null);
      await send(env, "hello@fakes.com", `[Office request] Sent to admin for ${org}`, `${name} <${me}> asked ${admin} to set up ${org}. Both addresses are in the same Microsoft 365 organization and the requester confirmed their address, so the setup link went straight to the admin.`, me);
    } else {
      await send(env, "hello@fakes.com", `[Office request] Please check: ${org}`, `${name} <${me}> asked us to send the setup link to their admin, ${admin}. The two addresses are in different Microsoft 365 organizations, so nothing was sent to the admin. (The requester confirmed their own address.) Check it, then forward the text below if it's genuine.\n\n----\nTo: ${admin}\nSubject: ${subject}\n\n${toAdmin}`, me);
      await send(env, me, `We got your request for ${org}`, `Hello ${name},\n\nThanks. Because ${admin} is in a different Microsoft 365 organization from your address, we'll check the request and then send your admin the setup link, usually within one business day.\n\nFakes.com`, null);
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
    await send(env, r.me, `Your admin declined the Check with Fakes setup for ${r.org}`, `Hello ${r.name},

${r.admin} chose not to set up Check with Fakes for ${r.org}, so nothing more will be sent to them. You can still check any suspicious message for free at https://fakes.com/check.

Fakes.com
FAKES.COM, PO Box 8922, Calabasas, CA 91372-8922`, null);
    await send(env, "hello@fakes.com", `[Office request] Declined: ${r.org}`, `${r.admin} declined ${r.name} <${r.me}>'s request to set up ${r.org}. They won't get more requests for 6 months.`, null);
  } catch (e) { console.error("invite decline", e.message); }
  return json({ ok: true });
}

