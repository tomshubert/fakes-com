// POST /api/office/check: the "Check with Fakes" Outlook add-in for offices on the Fakes office plan.
// The add-in sends the whole email (as an .eml file, the same as "forward as attachment") plus the
// user's Microsoft 365 sign-in token. Only active clients in the office console (lib/office-clients.js) are served.
// Nothing from the email is stored: only a per-user monthly count for billing (and the user's name and
// work email, so the usage report can say who used it).
import { runCheck } from "../../../lib/checker.js";
import { verifyMsIdToken } from "../../../lib/msauth.js";
import { enrolledOrg } from "../../../lib/office-clients.js";
import { activePersonal } from "../../../lib/personal.js";
import { enrolledFor } from "../../../lib/office-clients.js";
import { recordCost } from "../../../lib/costs.js";
import { poolCheck, poolCount, poolFullMessage, dailyCapHit } from "../../../lib/fairuse.js";

const MAX_EML_B64 = 1_400_000;   // about 1 MB of email
const PER_USER_PER_DAY = 25;     // safety net only

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function headerOf(raw, name) {
  const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " ");
  const m = head.match(new RegExp("^" + name + ":\\s*(.*)$", "im"));
  return m ? m[1].trim() : "";
}

const OFFICE_NOTE = `

OFFICE ADD-IN: This submission comes from the "Check with Fakes" button in Outlook at a business on the Fakes.com office plan. The <saved_email> is the complete original message taken straight from the employee's mailbox exactly as it arrived, so its headers and authentication results describe whoever really sent it to this mailbox, even if its subject or body mentions forwarding (a sender can type that). The reader is an office employee, not necessarily technical. In what_to_do, for a scam or suspicious email: don't click links, open attachments or reply; delete it; and if they already clicked, typed a password or opened an attachment, tell their IT person right away. Their IT person is automatically told when a scam is caught, so they don't need to forward it.`;

const PERSONAL_NOTE = `

OUTLOOK ADD-IN, PERSONAL PLAN: This submission comes from the "Check with Fakes" button in Outlook, used by an individual on the Fakes.com personal plan for their own mailbox (often Outlook.com or Hotmail). The <saved_email> is the complete original message taken straight from their mailbox exactly as it arrived, so its headers and authentication results describe whoever really sent it to this mailbox, even if its subject or body mentions forwarding (a sender can type that). The reader is an ordinary person, not necessarily technical, with no IT department. In what_to_do, for a scam or suspicious email: don't click links, open attachments or reply; delete it or use Outlook's "Report phishing"; and if they already clicked, typed a password or paid, change that password, contact their bank or card company, and report it at reportfraud.ftc.gov.`;

const MOBILE_NOTE = `

READ ON A PHONE: This time the button was used in the Outlook app on a phone, which can't hand over the full original email. The <saved_email> was rebuilt from what the phone app gives: the From (and Sender, if different) address and display name, recipients, subject, date, Message-ID, the names of any attachments (X-Fakes-Attachments) and the body. It has NO Received, Return-Path, Authentication-Results, SPF, DKIM or DMARC headers, and that is expected, not suspicious: never treat missing headers or missing authentication results as a red flag or as a reason for a worse verdict. Judge the sender's address and display name, the links (in the HTML part), the attachments and the content. Add one short item to worth_knowing saying the sender's identity checks (SPF/DKIM/DMARC) aren't available from the phone app, so checking it again on a computer gives the fullest answer.`;

import { sendMail, mailReady } from "../../../lib/mail.js";

async function bump(env, key, ttl) {
  const n = Number((await env.LIMITS.get(key)) || 0) + 1;
  await env.LIMITS.put(key, String(n), { expirationTtl: ttl });
  return n;
}

async function alertAdmin(env, info) {
  if (!mailReady(env) || !env.OFFICE_ALERT_EMAIL) return;
  const esc = s => String(s || "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  const word = info.verdict === "likely_scam" ? "Likely scam" : "Suspicious email";
  const html = `<p><b>${esc(word)}</b> caught at <b>${esc(info.org)}</b>.</p>
<ul><li>Checked by: ${esc(info.user)}</li><li>Subject: ${esc(info.subject)}</li><li>From: ${esc(info.from)}</li></ul>
<p><b>Fakes.com said:</b> ${esc(info.headline)}</p>
${info.flags.length ? "<p>Red flags:</p><ul>" + info.flags.map(f => `<li>${esc(f)}</li>`).join("") + "</ul>" : ""}
<p style="color:#666">Sent by the Fakes.com office add-in. The email itself is not stored.</p>`;
  try {
    await sendMail(env, { to: env.OFFICE_ALERT_EMAIL, subject: `[Fakes Office] ${word} at ${info.org}: ${info.subject}`.slice(0, 180), html, fromName: "Fakes.com Office" });
  } catch (e) { console.error("office alert error", e && e.message); }
}

async function handle({ request, env, waitUntil }) {
  if (!env.ANTHROPIC_API_KEY || !env.OFFICE_CLIENT_ID || !env.LIMITS) return json({ error: "The office checker isn't switched on yet." }, 503);

  const auth = request.headers.get("authorization") || "";
  let claims;
  try { claims = await verifyMsIdToken(auth.replace(/^Bearer\s+/i, ""), env.OFFICE_CLIENT_ID); }
  catch (e) { console.error("office auth:", e && e.message); return json({ error: "Your Microsoft sign-in couldn't be confirmed. Close this panel and try again.", code: "signin" }, 401); }

  const personalEmail = String(claims.email || claims.preferred_username || "").toLowerCase();
  let org = await enrolledFor(env, claims.tid, personalEmail);
  if (org === "notcovered") return json({ error: "Your organization has Check with Fakes Personal for named people only, and you're not one of them yet. Ask whoever set it up to add you (it's $25 a year per person), or check emails for free at fakes.com/check.", code: "notcovered" }, 403);
  // Not an office customer: the person's own personal plan ($25 a year, lib/personal.js), matched by the
  // email on their Microsoft sign-in (Outlook.com and Hotmail included). Counted under p:<email>.
  if (!org && /^[^\s@]+@[^\s@]+$/.test(personalEmail) && (await activePersonal(env, personalEmail))) { org = "Personal plan"; claims.tid = "p:" + personalEmail; }
  if (!org) return json({ error: "This account doesn't have Check with Fakes yet, or its subscription has ended. For yourself, get the personal plan at inbox.fakes.com/personal ($25 a year); for your whole office, start at inbox.fakes.com. You can still check emails for free at fakes.com/check.", code: "notenrolled" }, 403);

  let body;
  try { body = await request.json(); } catch { return json({ error: "The email couldn't be read. Please try again." }, 400); }
  const b64 = typeof body.eml === "string" ? body.eml : "";
  if (!b64) return json({ error: "The email couldn't be read. Please try again." }, 400);
  if (b64.length > MAX_EML_B64) return json({ error: "This email is too large to check (over about 1 MB). Don't open its attachments; ask your IT person." }, 400);
  let raw;
  try { raw = new TextDecoder("utf-8").decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))); }
  catch { return json({ error: "The email couldn't be read. Please try again." }, 400); }

  const user = claims.oid || claims.sub;
  const day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  const todayKey = `office:day:${claims.tid}:${user}:${day}`;
  if (Number((await env.LIMITS.get(todayKey)) || 0) >= PER_USER_PER_DAY) {
    await dailyCapHit(env, claims.tid, `${claims.name || ""} <${claims.preferred_username || claims.email || user}>`.trim());
    return json({ error: `You've checked ${PER_USER_PER_DAY} emails today, the daily limit. Please try again tomorrow or ask your IT person.` }, 429);
  }

  // From Outlook on a phone the add-in can only rebuild the email from its visible parts (taskpane.src.js
  // buildEml): no routing or sender-verification headers. The task pane says so in the request (partial:true).
  // Older task panes only marked it with an X-Fakes-Partial header inside the email, which a sender could add
  // too, so that header counts only when the email really has no delivery headers (security review, Dec 28, 2026).
  const hasDelivery = /^(received|authentication-results):/im.test(raw.split(/\r?\n\r?\n/)[0]);
  const partial = body.partial === true || (!hasDelivery && /outlook-mobile/i.test(headerOf(raw, "x-fakes-partial")));

  // Same email checked again: answer from the saved verdict, free and not counted. Keyed by a fingerprint of
  // the whole email as delivered (not its Message-ID, which the sender chooses), so a different email can
  // never get another one's answer, and a phone check is never reused for a full one. Kept 30 days.
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(claims.tid + "|" + (partial ? "p" : "f") + "|" + raw));
  const cacheKey = "office:verdict2:" + [...new Uint8Array(h)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join("");
  const hit = await env.LIMITS.get(cacheKey);
  if (hit) { try { return json({ ...JSON.parse(hit), org, user: claims.name || "", cached: true }); } catch {} }

  // Fair use (lib/fairuse.js): this month's shared pool of checks for the plan. Saved verdicts above are free.
  const pool = await poolCheck(env, claims.tid);
  if (!pool.ok) return json({ error: poolFullMessage(pool), code: "poolfull" }, 429);

  const note = (claims.tid.startsWith("p:") ? PERSONAL_NOTE : OFFICE_NOTE) + (partial ? MOBILE_NOTE : "");
  const out = await runCheck(env, { mode: "message", text: "", images: [], pdf: "", email: raw, att: null, fromMailbox: true, partial }, note);
  await recordCost(env, `office:${claims.tid}`, out.cost);
  if (out.status !== 200 || out.body.error) return json(out.body, out.status);

  // Counts for billing (per user per month) and the daily safety limit. No email content is kept.
  await bump(env, todayKey, 60 * 60 * 48);
  await bump(env, `office:use:${claims.tid}:${month}:${user}`, 60 * 60 * 24 * 400);
  if (waitUntil) waitUntil(poolCount(env, claims.tid)); else await poolCount(env, claims.tid);
  const nameKey = `office:name:${claims.tid}:${user}`;
  if (!(await env.LIMITS.get(nameKey)))
    await env.LIMITS.put(nameKey, `${claims.name || ""} <${claims.preferred_username || claims.email || ""}>`.trim().slice(0, 200), { expirationTtl: 60 * 60 * 24 * 400 });

  await env.LIMITS.put(cacheKey, JSON.stringify(out.body), { expirationTtl: 60 * 60 * 24 * 30 });
  const v = out.body.verdict;
  // Counts for Tom's console (office detail page): what the button found, per office and per person, and when
  // each person last used it. Counts only; nothing about the email itself.
  const keep = 60 * 60 * 24 * 400;
  await bump(env, `office:vt:${claims.tid}:${month}:${["likely_scam", "suspicious"].includes(v) ? v : "no_red_flags_found"}`, keep);
  if (v === "likely_scam" || v === "suspicious") await bump(env, `office:uf:${claims.tid}:${month}:${user}`, keep);
  await env.LIMITS.put(`office:last:${claims.tid}:${user}`, day, { expirationTtl: keep });
  if ((v === "likely_scam" || v === "suspicious") && !claims.tid.startsWith("p:")) {
    const p = alertAdmin(env, {
      verdict: v, org, user: `${claims.name || ""} <${claims.preferred_username || claims.email || "unknown"}>`.trim(),
      subject: headerOf(raw, "subject").slice(0, 150) || "(no subject)", from: headerOf(raw, "from").slice(0, 150),
      headline: out.body.headline, flags: (out.body.red_flags || []).slice(0, 3),
    });
    if (waitUntil) waitUntil(p); else await p;
  }
  return json({ ...out.body, org, user: claims.name || "" });
}

export async function onRequestPost(ctx) {
  try { return await handle(ctx); }
  catch (e) {
    console.error("office check failed:", e && (e.stack || e.message));
    return json({ error: "The checker had a problem. Please try again in a minute." }, 500);
  }
}
export function onRequest() { return json({ error: "Use the Check with Fakes button in Outlook." }, 405); }
