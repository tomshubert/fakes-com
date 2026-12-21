// inbox.fakes.com/signup : self-serve sign-up for the "Check with Fakes" Outlook button.
// 1. The office's Microsoft 365 admin approves the Fakes.com app (Microsoft's own approval page).
// 2. They sign in; we count their user mailboxes and show the price.
// 3. They accept the terms and pay by card through Stripe Checkout.
// 4. Back here, the button is installed for everyone in the organization and the office is enrolled.
// The admin's sign-in stays in this browser tab; the server uses it only while answering each request.
import { PublicClientApplication } from "@azure/msal-browser";
import { openReferral } from "./refer-ui.js";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
const money = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const EXO = ["https://outlook.office365.com/Exchange.Manage"];
const q = new URLSearchParams(location.search);
let pca, clientId = "", token = "", quote = null;

function show(id) { for (const s of document.querySelectorAll(".step")) s.hidden = s.id !== id; const h = $(id).querySelector("h2"); if (h) { h.tabIndex = -1; h.focus(); } }
function say(id, html) { $(id).innerHTML = html; }
function busy(btn, on, label) { btn.disabled = on; if (label) btn.textContent = label; }

async function api(body) {
  const r = await fetch("/api/office/signup", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({ error: "Unexpected answer from the server. Please try again." }));
  if (r.status === 401) token = "";
  return d;
}

async function silentToken() {
  const acct = pca.getAllAccounts()[0];
  if (!acct) return "";
  try { return (await pca.acquireTokenSilent({ scopes: EXO, account: acct })).accessToken; } catch { return ""; }
}
async function signIn() {
  const r = await pca.loginPopup({ scopes: EXO, prompt: "select_account" });
  pca.setActiveAccount(r.account);
  return r.accessToken || (await silentToken());
}

function approveUrl() {
  return `https://login.microsoftonline.com/organizations/adminconsent?client_id=${clientId}&redirect_uri=${encodeURIComponent(location.origin + "/office/admin")}`;
}

async function countAndQuote(btn) {
  say("signMsg", "");
  try {
    busy(btn, true, "Signing in…");
    token = await signIn();
    busy(btn, true, "Counting your mailboxes…");
    const d = await api({ action: "quote" });
    busy(btn, false, "Sign in and count my users");
    if (d.error) { say("signMsg", esc(d.error)); return; }
    renderQuote(d);
  } catch (e) {
    busy(btn, false, "Sign in and count my users");
    say("signMsg", e && e.errorCode === "user_cancelled" ? "Sign-in was closed before it finished." : "Sign-in didn't finish: " + esc((e && (e.errorMessage || e.message)) || e).slice(0, 200));
  }
}

function renderQuote(d) {
  quote = d.quote;
  const k = d.quote;
  const testNote = d.mode === "test" ? `<p class="note">Test mode: no real card is charged. Use Stripe's test card 4242 4242 4242 4242.</p>` : "";
  if (d.status === "restricted") {
    say("quoteBody", `<p><b>Your organization's access is restricted.</b></p><p>Your request to sign up <b>${esc(d.org)}</b> has been sent to Fakes.com for review. We'll email you at <b>${esc(d.admin)}</b> once it's been reviewed. Questions: <b>hello@fakes.com</b>.</p>`);
    $("buyArea").hidden = true; $("manageArea").hidden = true; show("s-quote"); return;
  }
  if (d.status === "managed") {
    say("quoteBody", `<p><b>${esc(d.org)}</b> is already set up with Fakes.com, and its billing is handled directly. Email <b>hello@fakes.com</b> for any changes.</p>`);
    $("buyArea").hidden = true; $("manageArea").hidden = true; show("s-quote"); return;
  }
  const lines = `<table class="price"><tbody>
    <tr><th scope="row">User mailboxes found</th><td>${k.users}</td></tr>
    <tr><th scope="row">Billed users</th><td>${k.billed}${k.users < k.minUsers ? ` <span class="muted">(${k.minUsers}-user minimum)</span>` : ""}</td></tr>
    <tr><th scope="row">Monthly, from ${esc(k.renewsOn)}</th><td>${k.billed} × ${money(k.rate)} = <b>${money(k.monthly)}</b></td></tr>
    <tr><th scope="row">Today, for the rest of this month</th><td>about <b>${money(k.firstCharge)}</b> <span class="muted">(${k.daysLeft} of ${k.daysInMonth} days)</span></td></tr>
  </tbody></table>`;
  if (d.status === "subscribed") {
    say("quoteBody", `<p><b>${esc(d.org)}</b> already subscribes, for ${d.current.users} user${d.current.users === 1 ? "" : "s"}.${d.current.installed ? "" : " The Outlook button isn't installed yet."}</p>
      <p>We counted <b>${k.users}</b> user mailboxes just now.${k.users !== d.current.users ? " Update the subscription to match? Added users are charged for the rest of the month on your next bill; fewer users count from your next bill." : ""}</p>`);
    $("buyArea").hidden = true; $("manageArea").hidden = false;
    $("update").hidden = k.users === d.current.users;
    show("s-quote"); return;
  }
  if (!k.users) {
    say("quoteBody", `<p>Signed in to <b>${esc(d.org || "your organization")}</b> as ${esc(d.admin)}.</p><p class="note">We didn't find any Microsoft 365 (Exchange Online) mailboxes in your organization. The Check with Fakes button works in Outlook with Microsoft 365 email, so there's nothing to install it on yet. If your email is somewhere else, anyone can still check messages free at <a href="https://fakes.com/check">fakes.com/check</a>. Questions: <b>hello@fakes.com</b>.</p>`);
    $("buyArea").hidden = true; $("manageArea").hidden = true; show("s-quote"); return;
  }
  say("quoteBody", `<p>Signed in to <b>${esc(d.org || "your organization")}</b> as ${esc(d.admin)}.</p>${lines}${k.users > 50 ? `<p class="note">More than 50 users? Email <b>hello@fakes.com</b> for a quote before you sign up.</p>` : ""}${testNote}`);
  $("buyArea").hidden = false; $("manageArea").hidden = true;
  show("s-quote");
}

async function checkout() {
  const btn = $("pay");
  if (!$("accept").checked) { say("payMsg", "Please tick the box to accept the terms."); $("accept").focus(); return; }
  busy(btn, true, "Opening secure payment…"); say("payMsg", "");
  if (!token) token = await silentToken();
  let ref = ""; try { ref = sessionStorage.getItem("fakesRef") || ""; } catch {}
  const d = await api({ action: "checkout", accept: true, ref, newsletter: $("news").checked });
  if (d.status === "restricted") { renderQuote({ ...d, quote: quote }); return; }
  if (d.error || !d.url) { busy(btn, false, "Continue to payment"); say("payMsg", esc(d.error || "Couldn't start the payment.")); return; }
  location.href = d.url;
}

async function activate(btn) {
  show("s-finish");
  say("finishMsg", "Finishing setup…");
  token = token || (await silentToken());
  if (!token) {
    say("finishMsg", "Payment received. Sign in once more as the same admin so we can install the button for everyone.");
    $("finishSignin").hidden = false; return;
  }
  $("finishSignin").hidden = true;
  const d = await api({ action: "activate", session: q.get("paid") });
  if (d.error) { say("finishMsg", esc(d.error)); $("finishSignin").hidden = false; return; }
  history.replaceState(null, "", "/signup?done=1");
  show("s-done");
  say("doneBody", `<p><b>${esc(d.org)}</b> is subscribed for ${d.billed} user${d.billed === 1 ? "" : "s"}. A receipt is on its way to your email.</p>
    ${d.install === "failed"
      ? `<p class="note">We couldn't install the button automatically (${esc(d.note)}). You can add it yourself: in the Microsoft 365 admin center, go to <b>Settings</b>, <b>Integrated apps</b>, <b>Upload custom apps</b>, choose <b>Provide link to manifest file</b>, and paste <span class="mono">https://office.fakes.com/office/addin/manifest.xml</span>. Assign it to everyone. Or come back to this page and choose <b>Install the button again</b>.</p>`
      : `<p>The <b>Check with Fakes</b> button is being added to Outlook for everyone in your organization. Microsoft can take up to 24 hours to show it. People may need to close and reopen Outlook.</p>`}
    <p>You can see your subscription, update your card, or cancel any time at <a href="/account">inbox.fakes.com/account</a>.</p>
    ${d.refCode ? `<p><b>Know another office that would like this?</b> <button type="button" class="btn ghost" id="doneRefer">Tell another office</button></p>` : ""}
    <p>Questions or changes: <b>hello@fakes.com</b>.</p>`);
  const rb = $("doneRefer");
  if (rb) rb.addEventListener("click", () => openReferral({ api, link: `https://inbox.fakes.com/get-started?ref=${d.refCode}` }));
}

async function manage(action) {
  const btn = $(action === "update" ? "update" : "reinstall");
  busy(btn, true);
  token = token || (await silentToken());
  const d = await api({ action });
  busy(btn, false);
  if (d.error) { say("manageMsg", esc(d.error)); return; }
  say("manageMsg", action === "update" ? `Done: now ${d.billed} billed user${d.billed === 1 ? "" : "s"} (${money(d.quote.monthly)} a month).` : "Done. Microsoft can take up to 24 hours to show the button.");
}

async function init() {
  const cfg = await (await fetch("/api/office/config", { cache: "no-store" })).json();
  clientId = cfg.clientId;
  pca = new PublicClientApplication({ auth: { clientId, authority: "https://login.microsoftonline.com/organizations", redirectUri: location.origin + "/office/admin" }, cache: { cacheLocation: "sessionStorage" } });
  await pca.initialize();
  $("approve").href = approveUrl();
  if (/^[a-z0-9]{7}$/.test(q.get("ref") || "")) { try { sessionStorage.setItem("fakesRef", q.get("ref")); } catch {} }
  if (q.get("paid")) return activate();
  if (q.get("req")) {
    show("s-approve");
    const r = await fetch("/api/office/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ request: q.get("req") }) });
    const d = await r.json().catch(() => ({}));
    if (d.name) {
      $("reqBox").hidden = false;
      if (d.closed === "declined") { say("reqText", "You've already canceled this request. Nothing more will be sent."); $("declineBtn").hidden = true; }
      else say("reqText", `<b>${esc(d.name)}</b> asked you to set up the Check with Fakes button for <b>${esc(d.org)}</b>. To go ahead, follow the steps below. Not interested? You can cancel the request.`);
    }
    return;
  }
  if (q.get("confirm")) {
    show("s-approve"); $("invite").open = true;
    say("inviteMsg", "Confirming…");
    history.replaceState(null, "", "/signup");
    const r = await fetch("/api/office/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: q.get("confirm") }) });
    const d = await r.json().catch(() => ({ error: "Something went wrong. Please try again." }));
    say("inviteMsg", d.error ? esc(d.error) : d.direct
      ? `Confirmed. We emailed ${esc(d.admin)} the link to finish setting up ${esc(d.org)}, and sent you a copy.`
      : `Confirmed. Your admin is in a different Microsoft 365 organization from you, so we'll check the request and send them the setup link, usually within one business day.`);
    return;
  }
  if (q.get("approved")) { show("s-sign"); say("signIntro", "Thanks, the app is approved. Now sign in once more so we can count your organization's user mailboxes."); return; }
  if (q.get("declined")) { show("s-approve"); say("approveMsg", "The approval didn't go through. It has to be done by a Global Administrator (or a Privileged Role or Cloud Application Administrator). Try again, or email hello@fakes.com."); return; }
  if (q.get("canceled")) { show("s-approve"); say("approveMsg", "Payment canceled. Nothing was charged. You can start again any time."); return; }
  show("s-approve");
}

// Links to our own pages (the terms) open in a window over this page, so nothing filled in here is lost.
document.addEventListener("click", async (e) => {
  const a = e.target.closest && e.target.closest("a[href^='/terms']");
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  const d = $("pop");
  try {
    const html = await (await fetch(a.getAttribute("href"))).text();
    const main = new DOMParser().parseFromString(html, "text/html").querySelector("main");
    $("popBody").innerHTML = main ? main.innerHTML : "";
    const h = $("popBody").querySelector("h1"); if (h) h.id = "popTitle";
    // Cloudflare hides email addresses in pages it serves; its decoder doesn't run on copied-in text, so decode here.
    $("popBody").querySelectorAll("[data-cfemail]").forEach((el) => {
      const x = el.getAttribute("data-cfemail"), k = parseInt(x.slice(0, 2), 16);
      let m = ""; for (let i = 2; i < x.length; i += 2) m += String.fromCharCode(parseInt(x.slice(i, i + 2), 16) ^ k);
      const b = document.createElement("b"); b.textContent = m; (el.closest("a.__cf_email__") || el).replaceWith(b);
    });
  } catch { window.open(a.href, "_blank", "noopener"); return; }
  d.showModal();
  $("popClose").focus();
});
$("popClose").addEventListener("click", () => $("pop").close());
$("pop").addEventListener("click", (e) => { if (e.target === $("pop")) $("pop").close(); });
$("declineBtn").addEventListener("click", () => { $("declineConfirm").hidden = false; $("declineYes").focus(); });
$("declineNo").addEventListener("click", () => { $("declineConfirm").hidden = true; $("declineBtn").focus(); });
$("declineYes").addEventListener("click", async () => {
  busy($("declineYes"), true);
  const r = await fetch("/api/office/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decline: q.get("req") }) });
  const d = await r.json().catch(() => ({ error: "Something went wrong. Please try again." }));
  busy($("declineYes"), false);
  if (d.error) { say("reqMsg", esc(d.error)); return; }
  $("declineConfirm").hidden = true; $("declineBtn").hidden = true;
  say("reqText", "Request canceled. We've let them know, and we won't send you more requests for 6 months. Nothing was set up and nothing was charged.");
  $("reqText").tabIndex = -1; $("reqText").focus();
});
$("inviteForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector("button");
  const body = { name: $("i_name").value, email: $("i_email").value, org: $("i_org").value, admin: $("i_admin").value, website: $("i_website").value, newsletter: $("i_news").checked };
  if (!body.name.trim() || !body.org.trim() || !body.email.includes("@") || !body.admin.includes("@")) { say("inviteMsg", "Please fill in all four boxes."); return; }
  busy(btn, true); say("inviteMsg", "Sending…");
  const r = await fetch("/api/office/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({ error: "Something went wrong. Please try again." }));
  busy(btn, false);
  if (d.error) { say("inviteMsg", esc(d.error)); return; }
  e.target.reset();
  say("inviteMsg", `Almost done: we emailed ${esc(body.email)} a link. Open it within 24 hours to confirm it's you, and then we'll send the request to your admin.`);
});
$("signBtn").addEventListener("click", (e) => countAndQuote(e.currentTarget));
$("skipApprove").addEventListener("click", (e) => { e.preventDefault(); show("s-sign"); });
$("pay").addEventListener("click", checkout);
$("finishSignin").addEventListener("click", async () => { try { token = await signIn(); activate(); } catch (e) { say("finishMsg", "Sign-in didn't finish."); } });
$("update").addEventListener("click", () => manage("update"));
$("reinstall").addEventListener("click", () => manage("install"));
init().catch((e) => { show("s-approve"); say("approveMsg", "Something went wrong starting this page: " + esc(e.message)); });
