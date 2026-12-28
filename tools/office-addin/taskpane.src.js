// "Check with Fakes" Outlook add-in task pane.
// Signs the user in with their Microsoft 365 work account (nested app authentication: no extra
// sign-in screen inside Outlook), takes a full copy of the open email (like "forward as attachment"),
// sends it to inbox.fakes.com and shows the verdict.
import { createNestablePublicClientApplication } from "@azure/msal-browser";
import { gaugeSvg } from "./gauge.js";

const $ = id => document.getElementById(id);
const esc = s => String(s || "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
const VERDICTS = {
  likely_scam: ["Likely a scam", "bad", "Don't click anything in this email."],
  suspicious: ["Suspicious", "warn", "Be careful with this email."],
  no_red_flags_found: ["No red flags found", "good", "Nothing obviously wrong, but stay alert."],
  cant_tell: ["Can't tell", "warn", "We couldn't decide. Check with the sender another way."],
};

function show(state, html) {
  $("status").hidden = state !== "status";
  $("result").hidden = state !== "result";
  if (state === "status") $("status").innerHTML = html;
  if (state === "result") $("result").innerHTML = html;
}

let pca = null;
let lastToken = "";
async function signIn(clientId) {
  if (!pca) pca = await createNestablePublicClientApplication({ auth: { clientId, authority: "https://login.microsoftonline.com/common" } });
  const req = { scopes: ["User.Read"] };
  try { return await pca.acquireTokenSilent(req); }
  catch { return await pca.acquireTokenPopup(req); }
}

function getEml() {
  return new Promise((resolve, reject) => {
    Office.context.mailbox.item.getAsFileAsync(r => r.status === Office.AsyncResultStatus.Succeeded ? resolve(r.value) : reject(r.error));
  });
}

// Outlook on iPhone and Android (Mailbox 1.5) can't hand over the whole email (getAsFileAsync), so there we
// rebuild a plain copy from what the phone app does give: sender, recipients, subject, date, message ID,
// attachment names and the body (text and HTML, for the links). The routing and sender-verification headers
// aren't available; the header X-Fakes-Partial tells the server so the checker doesn't hold that against the
// sender (functions/api/office/check.js).
const canFullCopy = () => typeof Office.context.mailbox.item.getAsFileAsync === "function" && Office.context.requirements.isSetSupported("Mailbox", "1.14");
function bodyAs(type) {
  return new Promise((resolve) => {
    try { Office.context.mailbox.item.body.getAsync(type, r => resolve(r.status === Office.AsyncResultStatus.Succeeded ? String(r.value || "") : "")); }
    catch { resolve(""); }
  });
}
function b64utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function buildEml() {
  const it = Office.context.mailbox.item;
  const clean = (v) => String(v || "").replace(/[\r\n]+/g, " ").trim();
  const addr = (a) => a ? (a.displayName && a.displayName !== a.emailAddress ? `"${clean(a.displayName).replace(/"/g, "'")}" <${clean(a.emailAddress)}>` : `<${clean(a.emailAddress)}>`) : "";
  const list = (xs) => (Array.isArray(xs) ? xs : []).map(addr).filter(Boolean).join(", ");
  const [text, html] = await Promise.all([bodyAs(Office.CoercionType.Text), bodyAs(Office.CoercionType.Html)]);
  const atts = (it.attachments || []).filter(a => !a.isInline).map(a => `${clean(a.name)} (${clean(a.contentType) || "file"}, ${Math.round((a.size || 0) / 1024)} KB)`);
  const date = it.dateTimeCreated instanceof Date ? it.dateTimeCreated.toUTCString() : "";
  const sender = it.sender && it.from && it.sender.emailAddress && it.from.emailAddress && it.sender.emailAddress.toLowerCase() !== it.from.emailAddress.toLowerCase() ? it.sender : null;
  const B = "fakes-" + Math.random().toString(36).slice(2);
  const head = [
    `From: ${addr(it.from)}`, sender ? `Sender: ${addr(sender)}` : "", `To: ${list(it.to)}`, it.cc && it.cc.length ? `Cc: ${list(it.cc)}` : "",
    `Subject: ${clean(it.subject)}`, date ? `Date: ${date}` : "", it.internetMessageId ? `Message-ID: ${clean(it.internetMessageId)}` : "",
    "X-Fakes-Partial: outlook-mobile (read on a phone: no routing or sender-verification headers available)",
    atts.length ? `X-Fakes-Attachments: ${atts.join("; ").slice(0, 900)}` : "",
    "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${B}"`,
  ].filter(Boolean).join("\r\n");
  const part = (type, body) => `--${B}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body}\r\n`;
  const raw = `${head}\r\n\r\n${part("text/plain", text.slice(0, 200000))}${html ? part("text/html", html.slice(0, 600000)) : ""}--${B}--\r\n`;
  return b64utf8(raw);
}

function sendFeedback(d, vote, note) {
  const subject = (Office.context.mailbox.item && Office.context.mailbox.item.subject) || "";
  fetch("/api/office/feedback", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + lastToken },
    body: JSON.stringify({ vote, verdict: d.verdict, note: note || "", subject }) }).catch(() => {});
}

function wireFeedback(d) {
  const box = $("fb"); if (!box) return;
  box.addEventListener("click", ev => {
    const v = ev.target && ev.target.dataset && ev.target.dataset.v; if (!v) return;
    if (v === "up") { sendFeedback(d, "up"); box.innerHTML = "<span>Thanks!</span>"; return; }
    box.innerHTML = '<label for="fbnote">What did we get wrong? (optional)</label><textarea id="fbnote" maxlength="300" rows="2"></textarea><button type="button" id="fbsend">Send</button>';
    $("fbsend").addEventListener("click", () => {
      sendFeedback(d, "wrong", $("fbnote").value.trim());
      box.innerHTML = "<span>Thanks. " + (d.verdict === "no_red_flags_found" ? "Your IT person has been told so they can take a look." : "This helps us improve.") + "</span>";
    });
  });
}

function render(d) {
  const [label, tone, sub] = VERDICTS[d.verdict] || VERDICTS.cant_tell;
  // Same look as the Gmail panel: a colored verdict with its icon, then each red flag with a red "!", each
  // reassuring sign with a green check and each step with a blue check (icons in office/addin/icons/).
  const VICON = { likely_scam: "scam", suspicious: "suspicious", no_red_flags_found: "ok" }[d.verdict] || "unsure";
  const list = (title, items, kind, icon) => items && items.length ? `<h3 class="${kind}">${title}</h3><ul class="icons">${items.map(i => `<li><img src="icons/${icon}.png" alt="" width="18" height="18"><span>${esc(i)}</span></li>`).join("")}</ul>` : "";
  show("result", `
    <div class="verdict ${tone}"><img src="icons/${VICON}.png" alt="" width="34" height="34"><div><div class="label">${label}</div><div class="sub">${sub}</div></div></div>
    ${typeof d.risk === "number" ? `<div class="meter">${gaugeSvg(d.risk)}</div>` : ""}
    <p class="headline">${esc(d.headline)}</p>
    ${d.verdict === "no_red_flags_found" ? "" : list("Red flags", d.red_flags, "hbad", "flag")}
    ${list("Worth knowing", [...(d.worth_knowing || []), ...(d.verdict === "no_red_flags_found" ? d.red_flags || [] : [])], "hinfo", "info")}
    ${list("Reassuring signs", d.reassuring_signs, "hgood", "ok")}
    ${list("What to do", d.what_to_do, "hstep", "step")}
    ${d.how_to_verify ? `<h3>How to check for sure</h3><p>${esc(d.how_to_verify)}</p>` : ""}
    <p class="disclaim">Fakes.com can be wrong. To be sure, call the sender or company at a number you already know.</p>
    <div class="fb" id="fb"><span>Was this right?</span> <button type="button" data-v="up">Yes</button> <button type="button" data-v="wrong">No, it's wrong</button></div>
    <p class="who">${d.cached ? "Already checked (saved result). " : ""}${(d.verdict === "likely_scam" || d.verdict === "suspicious") && !d.cached && d.org !== "Personal plan" ? "Your IT person has been notified. " : ""}${esc(d.org || "")}</p>`);
}

async function run() {
  $("again").disabled = true;
  try {
    const req = Office.context.requirements;
    if (!req.isSetSupported("NestedAppAuth", "1.1")) {
      show("status", "This version of Outlook can't run the checker yet. Please update Outlook, or save the email and check it at <b>fakes.com/check</b>.");
      return;
    }
    show("status", '<span class="spin"></span>Signing you in…');
    const cfg = await (await fetch("/api/office/config", { cache: "no-store" })).json();
    if (!cfg.clientId) { show("status", "The office checker isn't switched on yet. Please ask your IT person."); return; }
    const auth = await signIn(cfg.clientId);
    lastToken = auth.idToken;
    show("status", '<span class="spin"></span>Checking this email… this takes about 20 seconds.');
    const full = canFullCopy();
    const eml = full ? await getEml() : await buildEml();
    const r = await fetch("/api/office/check", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + auth.idToken },
      body: JSON.stringify({ eml, partial: !full }),
    });
    const d = await r.json().catch(() => ({ error: "The checker had a problem. Please try again in a minute." }));
    if (d.error) { show("status", `<p class="err">${esc(d.error)}</p>`); return; }
    render(d);
    wireFeedback(d);
  } catch (e) {
    console.error(e);
    show("status", `<p class="err">Something went wrong (${esc(e && (e.errorCode || e.code || e.message) || "unknown")}). Close this panel and try again.</p>`);
  } finally { $("again").disabled = false; }
}

// When the panel is pinned and the person moves to another email, don't check it automatically:
// show a button instead, so checks only happen on purpose.
function ready() {
  $("again").textContent = "Check this email";
  show("status", "Click <b>Check this email</b> to check the email that's open now.");
}

Office.onReady(() => {
  $("again").addEventListener("click", () => { $("again").textContent = "Check again"; run(); });
  try {
    if (Office.context.mailbox.addHandlerAsync && Office.EventType.ItemChanged)
      Office.context.mailbox.addHandlerAsync(Office.EventType.ItemChanged, () => { if (Office.context.mailbox.item) ready(); });
  } catch {}
  run();
});
