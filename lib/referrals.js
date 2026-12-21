// "Tell another office": a subscribed office's Microsoft 365 admin (signed in, so we know who they are)
// types up to 5 email addresses, and each gets one branded email saying who recommended Fakes.com for Offices,
// with that office's referral link. Fixed wording (no free text), limits per office, never the same address
// twice in 90 days, and every email has a one-click opt-out (refer:block:<email>, kept for 3 years).
import { sendMail } from "./mail.js";
import { brandedEmail, esc } from "./email-template.js";

const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i;
const PER_DAY = 10, PER_MONTH = 40;
const rand = () => [...crypto.getRandomValues(new Uint8Array(18))].map((x) => x.toString(16).padStart(2, "0")).join("");

async function bump(env, key, max, ttl) {
  const n = Number((await env.LIMITS.get(key)) || 0);
  if (n >= max) return false;
  await env.LIMITS.put(key, String(n + 1), { expirationTtl: ttl });
  return true;
}

export async function sendReferrals(env, { tid, client, fromName, fromEmail, to }) {
  const list = [...new Set((Array.isArray(to) ? to : []).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean))];
  if (!list.length) return { error: "Enter at least one email address." };
  if (list.length > 5) return { error: "Up to 5 addresses at a time, please." };
  const bad = list.find((x) => x.length > 254 || !EMAIL.test(x));
  if (bad) return { error: `"${bad}" doesn't look like an email address.` };
  const org = client.name || "an office", who = (fromName || fromEmail || "A customer").slice(0, 80);
  const link = `https://inbox.fakes.com/get-started?ref=${client.refCode}`;
  const day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  const results = [];
  for (const addr of list) {
    if (addr === String(fromEmail).toLowerCase()) { results.push({ email: addr, status: "that's you" }); continue; }
    if (await env.LIMITS.get(`refer:block:${addr}`)) { results.push({ email: addr, status: "has asked not to get these emails" }); continue; }
    if (await env.LIMITS.get(`refer:sent:${addr}`)) { results.push({ email: addr, status: "was already invited recently" }); continue; }
    if (!(await bump(env, `refer:count:${tid}:${day}`, PER_DAY, 172800)) || !(await bump(env, `refer:count:${tid}:${month}`, PER_MONTH, 3456000))) {
      results.push({ email: addr, status: "not sent: daily limit reached, try tomorrow" }); continue;
    }
    const opt = rand();
    await env.LIMITS.put(`refer:opt:${opt}`, addr, { expirationTtl: 60 * 60 * 24 * 365 });
    const optUrl = `https://inbox.fakes.com/optout?t=${opt}`;
    const subject = `${who} recommends Check with Fakes for your office`.slice(0, 150);
    const text = `Hello,

${who} at ${org} uses Check with Fakes and thought your office would like it too.

Check with Fakes adds one button to Outlook. When an email looks suspicious, anyone in the office clicks it and gets a plain-English answer in about 20 seconds: whether it looks like a scam, why, and what to do. Your Microsoft 365 admin can set it up in a few minutes, and there's nothing to install.

Take a look: ${link}

${who} asked us to send you this. We won't email you again unless someone else recommends us. To never get these: ${optUrl}

Fakes.com
FAKES.COM, PO Box 8922, Calabasas, CA 91372-8922`;
    const html = brandedEmail({
      preheader: `${who} thought your office would like a one-click scam check in Outlook.`,
      kicker: "A recommendation", title: `${who} thinks your office would like this`,
      paras: [
        "Hello,",
        `<b>${esc(who)}</b> at <b>${esc(org)}</b> uses <b>Check with Fakes</b> and thought your office would like it too.`,
        "It adds one button to Outlook. When an email looks suspicious, anyone in the office clicks it and gets a plain-English answer in about 20 seconds: whether it looks like a scam, why, and what to do.",
        "Your Microsoft 365 admin can set it up in a few minutes, and the button appears in everyone's Outlook automatically. There's nothing to install.",
      ],
      button: { label: "Take a look", url: link },
      note: `${esc(who)} asked us to send you this. We won't email you again unless someone else recommends us. <a href="${optUrl}" style="color:#4a5c72">Never get these emails</a>.`,
    });
    try {
      await sendMail(env, { to: addr, subject, text, html, replyTo: fromEmail || undefined, fromName: "Fakes.com for Offices" });
      await env.LIMITS.put(`refer:sent:${addr}`, JSON.stringify({ tid, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 90 });
      results.push({ email: addr, status: "sent" });
    } catch (e) { console.error("referral", e.message); results.push({ email: addr, status: "couldn't be sent, try again later" }); }
  }
  const sent = results.filter((r) => r.status === "sent").length;
  if (sent) {
    const k = `refer:total:${tid}`;
    await env.LIMITS.put(k, String(Number((await env.LIMITS.get(k)) || 0) + sent));
  }
  return { ok: true, sent, results };
}

export async function optOut(env, token) {
  if (!/^[0-9a-f]{36}$/.test(String(token || ""))) return null;
  const addr = await env.LIMITS.get(`refer:opt:${token}`);
  if (!addr) return null;
  await env.LIMITS.put(`refer:block:${addr}`, new Date().toISOString(), { expirationTtl: 60 * 60 * 24 * 365 * 3 });
  return addr;
}
