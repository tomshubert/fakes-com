// Sends the site's own emails (setup requests, confirmations, office scam alerts) from the real
// hello@fakes.com Google Workspace mailbox, so they pass fakes.com's SPF/DKIM and land in its Sent folder.
//
// How: the message is put in a short-lived outbox (KV mail:out:<id>, 10 minutes) and a small Google Apps
// Script running as hello@fakes.com is poked with only the id (MAIL_WEBHOOK, its web-app address). The
// script fetches that one message from https://fakes.com/api/mail/outbox?id=..., which hands it over once
// and deletes it, and sends it with Gmail. No password or key is stored anywhere: the script can only send
// what this site queued, and ids are random, so knowing the script's address lets nobody send anything.
// Source of the script: tools/mail-apps-script.gs. Without MAIL_WEBHOOK it falls back to Brevo.
export async function sendMail(env, { to, subject, text, html, replyTo, fromName = "Fakes.com" }) {
  if (env.MAIL_WEBHOOK && env.LIMITS) {
    const id = [...crypto.getRandomValues(new Uint8Array(20))].map((x) => x.toString(16).padStart(2, "0")).join("");
    await env.LIMITS.put(`mail:out:${id}`, JSON.stringify({ to, subject, text: text || "", html: html || "", replyTo: replyTo || "", fromName }), { expirationTtl: 600 });
    const r = await fetch(env.MAIL_WEBHOOK, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "id=" + id, redirect: "follow" });
    const t = (await r.text()).trim();
    if (!r.ok || t !== "sent") throw new Error("mail " + r.status + " " + t.slice(0, 80));
    return true;
  }
  if (!env.BREVO_API_KEY) throw new Error("no mail service");
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sender: { name: fromName, email: "hello@fakes.com" }, to: [{ email: to }], subject,
      ...(html ? { htmlContent: html } : { textContent: text }), ...(replyTo ? { replyTo: { email: replyTo } } : {}) }),
  });
  if (!r.ok) throw new Error("email " + r.status + " " + (await r.text()).slice(0, 120));
  return true;
}
export const mailReady = (env) => !!(env.MAIL_WEBHOOK || env.BREVO_API_KEY);
