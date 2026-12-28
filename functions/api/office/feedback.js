import { sendMail, mailReady } from "../../../lib/mail.js";
// POST /api/office/feedback: "Was this helpful?" from the Outlook add-in (Microsoft sign-in required).
// If someone says an email we cleared ("no red flags") was actually wrong, Tom gets a [Fakes Office] alert.
import { saveFeedback, VOTES } from "../../../lib/feedback.js";
import { verifyMsIdToken } from "../../../lib/msauth.js";
import { enrolledOrg } from "../../../lib/office-clients.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestPost({ request, env, waitUntil }) {
  if (!env.LIMITS || !env.OFFICE_CLIENT_ID) return json({ ok: false }, 503);
  let claims;
  try { claims = await verifyMsIdToken((request.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""), env.OFFICE_CLIENT_ID); }
  catch { return json({ ok: false }, 401); }
  const org = await enrolledOrg(env, claims.tid);
  if (!org) return json({ ok: false }, 403);
  let b; try { b = await request.json(); } catch { return json({ ok: false }, 400); }
  if (!VOTES.includes(b.vote)) return json({ ok: false }, 400);
  await saveFeedback(env, { vote: b.vote, verdict: b.verdict, mode: "office", note: b.note, source: "office", org });
  {
    const k = `office:fb:${claims.tid}:${new Date().toISOString().slice(0, 7)}:${b.vote}`;
    await env.LIMITS.put(k, String(Number((await env.LIMITS.get(k)) || 0) + 1), { expirationTtl: 60 * 60 * 24 * 400 });
  }

  // At most 5 "missed scam" alerts per person per day (security review, Dec 28, 2026).
  let alertOk = false;
  if (b.vote === "wrong" && b.verdict === "no_red_flags_found") {
    const ak = `office:fbalert:${claims.tid}:${claims.oid || claims.sub}:${new Date().toISOString().slice(0, 10)}`;
    const n = Number((await env.LIMITS.get(ak)) || 0);
    if (n < 5) { alertOk = true; await env.LIMITS.put(ak, String(n + 1), { expirationTtl: 60 * 60 * 48 }); }
  }
  if (alertOk && mailReady(env) && env.OFFICE_ALERT_EMAIL) {
    const esc = s => String(s || "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
    const subject = String(b.subject || "(no subject)").slice(0, 150);
    const p = sendMail(env, { to: env.OFFICE_ALERT_EMAIL, fromName: "Fakes.com Office", subject: `[Fakes Office] Possible missed scam at ${org}: ${subject}`.slice(0, 180), html: `<p><b>${esc(claims.name || "A user")}</b> at <b>${esc(org)}</b> says an email Fakes.com cleared ("no red flags found") was wrong.</p>
<ul><li>Subject: ${esc(subject)}</li><li>Their note: ${esc(String(b.note || "").slice(0, 300)) || "(none)"}</li></ul>
<p>Worth a look: it may have slipped past both the email filter and Fakes.com.</p>` }).catch(() => {});
    if (waitUntil) waitUntil(p); else await p;
  }
  return json({ ok: true });
}
