// The "Check with Fakes" Gmail add-on (Google Workspace add-on, HTTP runtime). Google calls these URLs:
//   POST /api/gmail/home   homepage and "message opened" card (a Check this email button)
//   POST /api/gmail/check  the button: reads the open email with the add-on's per-message token and checks it
// Every request carries Google's system ID token (proves it's Google calling for our deployment) and the
// user's ID token (who clicked; hd = their Google Workspace domain). Only paying offices are served: the
// office console lists Google Workspace offices as "g:<domain>". Nothing from the email is stored; only
// the same per-user counts as the Outlook button.
import { activePersonal } from "../../../lib/personal.js";
import { runCheck } from "../../../lib/checker.js";
import { poolCheck, poolCount, poolFullMessage, dailyCapHit } from "../../../lib/fairuse.js";
import { verifyGoogleIdToken } from "../../../lib/googleauth.js";
import { enrolledOrg } from "../../../lib/office-clients.js";
import { recordCost } from "../../../lib/costs.js";

const BASE = "https://office.fakes.com/api/gmail/";
// The add-on deployments' Google service accounts (deployment "fakes-check" in each Cloud project):
// fakes-check-gmail (tom@fakes.com, yourweb.com organization) and fakes-check-gmail-ts (tom@tomshubert.com,
// the test install). GMAIL_ADDON_SA (comma-separated) replaces the list.
const ADDON_SAS = ["service-177635060877@gcp-sa-gsuiteaddons.iam.gserviceaccount.com", "service-556016165093@gcp-sa-gsuiteaddons.iam.gserviceaccount.com"];
const ACTION_SCOPE = "https://www.googleapis.com/auth/gmail.addons.current.message.action";
const PER_USER_PER_DAY = 25;
const MAX_RAW = 1_400_000;
const LOGO = "https://office.fakes.com/office/addin/fakes-mark-80.png"; // the fakes.com site mark (red dot) with a white outline for dark mode (Dec 23, 2026)

// Safety net: Gmail rejects the WHOLE card ("Something went wrong when executing the add-on") if any link isn't on
// the deployment's openLinkUrlPrefixes. So every href in a card that isn't on an allowed prefix becomes plain text.
const LINK_OK = /^https:\/\/(office\.fakes\.com|fakes\.com)(\/|$)/;
const safeLinks = (s) => s.replace(/<a href=\\"([^"\\]*)\\">(.*?)<\/a>/g, (m, url, label) => (LINK_OK.test(url) ? m : label));
const json = (obj, status = 200) => new Response(safeLinks(JSON.stringify(obj)), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const esc = (s) => String(s == null ? "" : s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
const text = (t) => ({ textParagraph: { text: t } });
const card = (title, sections, subtitle) => ({ header: { title, subtitle: subtitle || "Fakes.com", imageUrl: LOGO, imageType: "CIRCLE" }, sections });
const render = (c) => json({ action: { navigations: [{ pushCard: c }] } });
const actionReply = (c) => json({ action: { navigations: [{ updateCard: c }] } });
const checkButton = (label = "Check this email") => ({ buttonList: { buttons: [{ text: label, onClick: { action: { function: BASE + "check" } } }] } });
// Links in cards must start with an openLinkUrlPrefixes entry of the deployment (tools/gmail-addon/deployment.json:
// office.fakes.com, fakes.com). inbox.fakes.com is NOT allowed there: one such link breaks the whole card.
const footer = { widgets: [text(`<font color="#6b7280">Your email isn't stored. <a href="https://office.fakes.com/privacy">Privacy</a> · <a href="https://office.fakes.com/terms">Terms</a> · Questions: support@fakes.com</font>`)] };

async function bump(env, key, ttl) {
  const n = Number((await env.LIMITS.get(key)) || 0) + 1;
  await env.LIMITS.put(key, String(n), { expirationTtl: ttl });
  return n;
}
function headerOf(raw, name) {
  const head = raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " ");
  const m = head.match(new RegExp("^" + name + ":\\s*(.*)$", "im"));
  return m ? m[1].trim() : "";
}

const PERSONAL_NOTE = `

GMAIL ADD-ON, PERSONAL PLAN: This submission comes from the "Check with Fakes" add-on in Gmail, used by an individual on the Fakes.com personal plan for their own mailbox (often @gmail.com). The <saved_email> is the complete original message taken straight from their mailbox exactly as it arrived, so its headers and authentication results describe whoever really sent it to this mailbox, even if its subject or body mentions forwarding (a sender can type that). The reader is an ordinary person, not necessarily technical, with no IT department. In what_to_do, for a scam or suspicious email: don't click links, open attachments or reply; delete it or use Gmail's "Report phishing"; and if they already clicked, typed a password or paid, change that password, contact their bank or card company, and report it at reportfraud.ftc.gov.`;
const NOTE = `

GMAIL ADD-ON: This submission comes from the "Check with Fakes" add-on in Gmail at a business on the Fakes.com office plan. The <saved_email> is the complete original message taken straight from the employee's mailbox exactly as it arrived, so its headers and authentication results describe whoever really sent it to this mailbox, even if its subject or body mentions forwarding (a sender can type that). The reader is an office employee, not necessarily technical. In what_to_do, for a scam or suspicious email: don't click links, open attachments or reply; delete it or use Gmail's "Report phishing"; and if they already clicked, typed a password or opened an attachment, tell their IT person right away.`;

// Free trial (Tom, Dec 21, 2026): anyone signed in with a verified Google address gets TRIAL_CHECKS free checks
// in total, then the subscribe card. Counted per address in KV trial:g:<email> (no expiry).
const TRIAL_CHECKS = 3;
const SIGNUP = "https://office.fakes.com/";  // forwards to inbox.fakes.com/get-started (one start for Personal and Enterprise)
const NOT_ENROLLED = card("Check with Fakes", [{ widgets: [
  text(`<b>You've used your ${TRIAL_CHECKS} free checks.</b> To keep checking emails, subscribe: $25 a year for yourself, or $1.50 per person a month for your whole organization.`),
  text(`<a href="${SIGNUP}">Get Check with Fakes</a>. Anyone can still check a message for free at <a href="https://fakes.com/check">fakes.com/check</a>.`),
] }]);
const trialKey = (email) => "trial:g:" + email;
const trialLine = (left) => text(`<font color="#475467">Free trial: <b>${left}</b> free check${left === 1 ? "" : "s"} left. <a href="${SIGNUP}">Subscribe</a> for more. Using the button means you accept our <a href="https://office.fakes.com/terms">terms</a>.</font>`);

// Diagnostics (Dec 22, 2026, after a Marketplace reviewer saw "Something went wrong"): the last 40 calls, with
// what Google sent (no tokens, no email content), readable in the console via /api/office/gmaildiag.
async function diag(env, fn, body, outcome, u) {
  try {
    const a = (body && body.authorizationEventObject) || {};
    let sys = {};
    try { sys = JSON.parse(atob(String(a.systemIdToken || "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch {}
    const cut = (x) => (x == null ? null : String(x).slice(0, 120)); // fields from unverified tokens: keep them short
    const row = { at: new Date().toISOString(), fn: cut(fn), outcome: String(outcome).slice(0, 200), sa: cut(sys.email), aud: cut(sys.aud),
      hasUserIdToken: !!a.userIdToken, hasOAuthToken: !!a.userOAuthToken, scopes: a.authorizedScopes || null,
      host: body && body.commonEventObject ? body.commonEventObject.hostApp : null, messageOpen: !!(body && body.gmail && body.gmail.messageId),
      user: u ? cut(u.email) : null };
    const list = JSON.parse((await env.LIMITS.get("gmaildiag")) || "[]");
    list.unshift(row);
    await env.LIMITS.put("gmaildiag", JSON.stringify(list.slice(0, 40)), { expirationTtl: 30 * 86400 });
  } catch {}
}

async function who(env, body, fn) {
  const a = body.authorizationEventObject || {};
  // 1) Google is calling, for our deployment.
  const sys = await verifyGoogleIdToken(a.systemIdToken, {});
  const okAud = [BASE + fn, BASE + fn + "/"].includes(String(sys.aud).split("?")[0]);
  if (!okAud || !sys.email_verified || !/@gcp-sa-gsuiteaddons\.iam\.gserviceaccount\.com$/.test(sys.email || "")) throw new Error("not google: " + sys.aud + " " + sys.email);
  const allowed = [...ADDON_SAS, ...String(env.GMAIL_ADDON_SA || "").split(",").map((x) => x.trim()).filter(Boolean)];
  if (!allowed.includes(sys.email)) throw new Error("other deployment: " + sys.email);
  // 2) Who clicked. With granular consent the person may not have granted userinfo.email yet: no userIdToken.
  if (!a.userIdToken) { const e = new Error("no userIdToken"); e.needScopes = true; throw e; }
  const u = await verifyGoogleIdToken(a.userIdToken, {});
  return { email: String(u.email || "").toLowerCase(), name: u.name || "", sub: u.sub, hd: String(u.hd || "").toLowerCase(), verified: u.email_verified === true || u.email_verified === "true", sa: sys.email, scopes: a.authorizedScopes || null };
}

async function handle({ request, env, params }) {
  const fn = String(params.fn || "");
  if (!["home", "check"].includes(fn)) return json({ error: "not found" }, 404);
  let body; try { body = await request.json(); } catch { return json({ error: "bad request" }, 400); }
  let u;
  try { u = await who(env, body, fn); }
  catch (e) {
    console.error("gmail addon auth:", e.message);
    await diag(env, fn, body, "auth: " + e.message);
    if (e.needScopes) return json({ requesting_google_scopes: { all_scopes: true } });
    return json({ error: "unauthorized" }, 401);
  }
  await diag(env, fn, body, "ok", u);
  // A Workspace office is listed by its domain: the user's own email domain (an organization can have several),
  // or its primary domain (hd). Personal Gmail accounts have no hd and are never served.
  const emailDomain = u.email.split("@")[1] || "";
  let key = "", org = null;
  if (u.hd) for (const d of [emailDomain, u.hd]) { if (!d) continue; const o = await enrolledOrg(env, "g:" + d); if (o) { key = "g:" + d; org = o; break; } }
  // Otherwise the person's own personal plan ($25 a year, lib/personal.js), matched by their verified email.
  if (!org && u.email && u.verified && (await activePersonal(env, u.email))) { key = "p:" + u.email; org = "Personal plan"; }
  let trialLeft = null;
  if (!org && u.email && u.verified) {
    const used = Number((await env.LIMITS.get(trialKey(u.email))) || 0);
    if (used < TRIAL_CHECKS) { trialLeft = TRIAL_CHECKS - used; key = "t:" + u.email; org = "Free trial"; }
  }
  if (!org) return fn === "home" ? render(NOT_ENROLLED) : actionReply(NOT_ENROLLED);

  if (fn === "home") {
    const opened = body.gmail && body.gmail.messageId;
    return render(card("Check with Fakes", [{ widgets: [
      text(opened ? "Not sure about this email? Fakes.com can check it for scam signs: who really sent it, where its links go, and what it asks you to do." : "Open an email, then use this panel to check it for scam signs."),
      ...(opened ? [checkButton()] : []),
      ...(trialLeft != null ? [trialLine(trialLeft)] : []),
    ] }, footer], org));
  }

  // check
  if (Array.isArray(u.scopes) && !u.scopes.includes(ACTION_SCOPE)) return json({ requesting_google_scopes: { all_scopes: true } });
  const g = body.gmail || {};
  const token = (body.authorizationEventObject || {}).userOAuthToken;
  if (!g.messageId || !g.accessToken || !token) return actionReply(card("Check with Fakes", [{ widgets: [text("Open an email first, then click Check this email.")] }]));

  const user = u.sub, day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  const todayKey = `office:day:${key}:${user}:${day}`;
  if (Number((await env.LIMITS.get(todayKey)) || 0) >= PER_USER_PER_DAY) {
    if (!key.startsWith("t:")) await dailyCapHit(env, key, `${u.name || ""} <${u.email || user}>`.trim());
    return actionReply(card("Daily limit reached", [{ widgets: [text(`You've checked ${PER_USER_PER_DAY} emails today. Please try again tomorrow.`)] }]));
  }

  const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(g.messageId)}?format=raw`, {
    headers: { Authorization: `Bearer ${token}`, "X-Goog-Gmail-Access-Token": g.accessToken },
  });
  if (!r.ok) { console.error("gmail read", r.status, (await r.text()).slice(0, 300)); return actionReply(card("Couldn't read this email", [{ widgets: [text("Gmail didn't let us read this email just now. Please try again.")] }])); }
  const m = await r.json();
  if (!m.raw || m.raw.length > MAX_RAW) return actionReply(card("Too large to check", [{ widgets: [text("This email is too large to check (over about 1 MB). Don't open its attachments.")] }]));
  const bin = atob(m.raw.replace(/-/g, "+").replace(/_/g, "/"));
  const raw = new TextDecoder("utf-8").decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));

  // Same email checked before in this office: reuse the verdict (free, not counted). Keyed by a fingerprint
  // of the whole email as delivered, not its Message-ID, which the sender chooses (security review, Dec 28, 2026).
  let result = null;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key + "|f|" + raw));
  const cacheKey = "office:verdict2:" + [...new Uint8Array(h)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
  const hit = await env.LIMITS.get(cacheKey);
  if (hit) { try { result = JSON.parse(hit); } catch {} }
  if (!result) {
    // Fair use (lib/fairuse.js): this month's shared pool of checks for the plan.
    const pool = await poolCheck(env, key);
    if (!pool.ok) return actionReply(card("This month's checks are used up", [{ widgets: [text(esc(poolFullMessage(pool)))] }]));
    const out = await runCheck(env, { mode: "message", text: "", images: [], pdf: "", email: raw, att: null, fromMailbox: true }, key.startsWith("p:") || key.startsWith("t:") ? PERSONAL_NOTE : NOTE);
    await recordCost(env, `office:${key}`, out.cost);
    if (out.status !== 200 || out.body.error) return actionReply(card("Check with Fakes", [{ widgets: [text(esc(out.body.error || "The checker had a problem. Please try again in a minute."))] }]));
    result = out.body;
    if (trialLeft != null) { await env.LIMITS.put(trialKey(u.email), String(TRIAL_CHECKS - trialLeft + 1)); trialLeft -= 1; }
    const keep = 60 * 60 * 24 * 400;
    await bump(env, todayKey, 60 * 60 * 48);
    await bump(env, `office:use:${key}:${month}:${user}`, keep);
    await poolCount(env, key);
    const nameKey = `office:name:${key}:${user}`;
    if (!(await env.LIMITS.get(nameKey))) await env.LIMITS.put(nameKey, `${u.name} <${u.email}>`.trim().slice(0, 200), { expirationTtl: keep });
    const v = result.verdict;
    await bump(env, `office:vt:${key}:${month}:${["likely_scam", "suspicious"].includes(v) ? v : "no_red_flags_found"}`, keep);
    if (v === "likely_scam" || v === "suspicious") await bump(env, `office:uf:${key}:${month}:${user}`, keep);
    await env.LIMITS.put(`office:last:${key}:${user}`, day, { expirationTtl: keep });
    await env.LIMITS.put(cacheKey, JSON.stringify(result), { expirationTtl: 60 * 60 * 24 * 30 });
  }

  // Colored, scannable result: a big verdict line with its icon, then each red flag and each step on its own
  // line with a red "!" or a blue check (icons in office/addin/icons/).
  const ICON = "https://office.fakes.com/office/addin/icons/";
  const V = { likely_scam: ["Likely scam", "#b42318", "scam"], suspicious: ["Suspicious", "#b54708", "suspicious"], no_red_flags_found: ["No red flags found", "#067647", "ok"], cant_tell: ["Can't tell", "#475467", "unsure"] }[result.verdict] || ["Result", "#475467", "unsure"];
  const line = (t, icon) => ({ decoratedText: { startIcon: { iconUrl: ICON + icon + ".png" }, text: t, wrapText: true } });
  const sections = [{ widgets: [
    { decoratedText: { startIcon: { iconUrl: ICON + V[2] + ".png" }, text: `<font color="${V[1]}"><b>${V[0].toUpperCase()}</b></font>`, bottomLabel: "Check with Fakes verdict", wrapText: true } },
    ...(typeof result.risk === "number" ? [{ image: { imageUrl: `https://office.fakes.com/office/addin/gauge/${Math.round(result.risk / 5) * 5}.png?v=2`, altText: "Scam Meter: " + (result.risk >= 67 ? "Likely scam" : result.risk >= 34 ? "Be careful" : "Looks OK") } }] : []),
    text(`<b>${esc(result.headline)}</b>`),
  ] }];
  if ((result.red_flags || []).length && result.verdict !== "no_red_flags_found") sections.push({ header: `<font color="#b42318"><b>Red flags</b></font>`, widgets: result.red_flags.map((f) => line(esc(f), "flag")) });
  // Older saved results may still list "red flags" on a no-red-flags verdict: show those as Worth knowing.
  const wk = [...(result.worth_knowing || []), ...(result.verdict === "no_red_flags_found" ? result.red_flags || [] : [])];
  if (wk.length) sections.push({ header: `<font color="#475467"><b>Worth knowing</b></font>`, widgets: wk.map((f) => line(esc(f), "info")) });
  if ((result.what_to_do || []).length) sections.push({ header: `<font color="#1f63a8"><b>What to do</b></font>`, widgets: result.what_to_do.map((f) => line(esc(f), "step")) });
  if (result.verdict === "no_red_flags_found") sections.push({ widgets: [text('<font color="#6b7280">No red flags isn\'t a guarantee. If it asks for money, a password or a quick decision, check with the sender another way.</font>')] });
  sections.push({ widgets: [text('<font color="#6b7280"><i>Fakes.com can be wrong. To be sure, call the sender or company at a number you already know.</i></font>')] });
  if (trialLeft != null) sections.push({ widgets: [trialLine(trialLeft)] });
  sections.push(footer);
  return actionReply(card(V[0], sections, org));
}

export async function onRequestPost(ctx) {
  try { return await handle(ctx); }
  catch (e) {
    console.error("gmail addon failed:", e && (e.stack || e.message));
    try { await diag(ctx.env, String((ctx.params || {}).fn || ""), {}, "error: " + (e && e.message)); } catch {}
    return render(card("Check with Fakes", [{ widgets: [text("Something went wrong on our side. Please try again in a minute. If it keeps happening, email support@fakes.com.")] }]));
  }
}
export function onRequest() { return json({ error: "This address is for Google's Gmail add-on service." }, 405); }
