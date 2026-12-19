// POST /api/office/invite: someone who isn't their organization's Microsoft 365 Global Admin asks their admin
// to finish the sign-up. Their admin gets a short email (fixed wording, no free text, so it can't be used to
// send spam) with the link to office.fakes.com/signup, the requester gets a copy, and hello@fakes.com is told.
// Only when both addresses share the same domain does it go straight to the admin; otherwise it comes to
// hello@fakes.com to check and forward. Nothing is stored except per-connection and site-wide daily counts.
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
  if (!r.ok) throw new Error("email " + r.status);
}

export async function onRequestPost({ request, env }) {
  if (!env.LIMITS || !env.BREVO_API_KEY) return json({ error: "This isn't available right now. Email hello@fakes.com." }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: "Something went wrong. Please try again." }, 400); }
  if (b.website) return json({ ok: true }); // bot trap
  const name = clean(b.name, 80), org = clean(b.org, 100);
  const me = clean(b.email, 254).toLowerCase(), admin = clean(b.admin, 254).toLowerCase();
  if (!name || !org) return json({ error: "Please fill in your name and your organization." }, 400);
  if (!EMAIL.test(me) || !EMAIL.test(admin)) return json({ error: "Please check both email addresses." }, 400);
  if (me === admin) return json({ error: "Enter your admin's email address, not your own." }, 400);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown", day = new Date().toISOString().slice(0, 10);
  if (!(await bump(env, `invite:ip:${day}:${ip}`, PER_IP))) return json({ error: "Too many requests from this connection today. Please try again tomorrow." }, 429);
  if (!(await bump(env, `invite:site:${day}`, PER_SITE))) return json({ error: "Too many requests today. Please email hello@fakes.com." }, 429);

  const sameDomain = me.split("@")[1] === admin.split("@")[1];
  const link = "https://office.fakes.com/signup";
  const subject = `${name} asked you to set up Check with Fakes for ${org}`.slice(0, 150);
  const toAdmin = `Hello,

${name} (${me}) would like ${org} to have the Check with Fakes button in Outlook. It lets anyone in your office check a suspicious email with one click and get a plain-English answer in about 20 seconds.

Setting it up needs a Microsoft 365 Global Administrator and takes a few minutes: approve the app, see the price for your number of users ($1.50 per user per month, 5-user minimum), pay by card, and the button is added to Outlook for everyone.

Finish the setup here: ${link}
Details and terms: https://office.fakes.com/

If you weren't expecting this, you can ignore it. Questions: reply to this email or write to hello@fakes.com.

Fakes.com
FAKES.COM, PO Box 8922, Calabasas, CA 91372-8922`;
  try {
    if (sameDomain) {
      await send(env, admin, subject, toAdmin, me);
      await send(env, me, `We sent your setup request to ${admin}`, `Hello ${name},\n\nWe emailed ${admin} a link to finish setting up Check with Fakes for ${org}. Here's a copy of what they received:\n\n----\n${toAdmin}`, null);
      await send(env, "hello@fakes.com", `[Office request] Sent to admin for ${org}`, `${name} <${me}> asked ${admin} to set up ${org}. The setup link went straight to the admin.`, me);
    } else {
      await send(env, "hello@fakes.com", `[Office request] Please check: ${org}`, `${name} <${me}> asked us to send the setup link to their admin, ${admin}. The two addresses are on different domains, so nothing was sent to the admin. Check it, then forward the text below if it's genuine.\n\n----\nTo: ${admin}\nSubject: ${subject}\n\n${toAdmin}`, me);
      await send(env, me, `We got your request for ${org}`, `Hello ${name},\n\nThanks. Because ${admin} isn't on the same domain as your address, we'll check the request and then send your admin the setup link, usually within one business day.\n\nFakes.com`, null);
    }
  } catch (e) { console.error("invite", e.message); return json({ error: "We couldn't send that just now. Please try again, or email hello@fakes.com." }, 502); }
  return json({ ok: true, direct: sameDomain });
}
