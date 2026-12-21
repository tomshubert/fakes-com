// office.fakes.com/account : a customer's own page. Their Microsoft 365 admin signs in (the same sign-in as
// sign-up, so only admins of that organization get in) and sees the subscription, can open Stripe's page for
// the card and invoices, re-count users, re-install the button, cancel, and share a referral link.
import { PublicClientApplication } from "@azure/msal-browser";
import { openReferral } from "./refer-ui.js";
let refLinkUrl = "";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
const money = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (t) => new Date(t * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
const EXO = ["https://outlook.office365.com/Exchange.Manage"];
let pca, token = "";
// The personal link from our emails (account?t=...) works without a Microsoft sign-in.
const LINK = new URLSearchParams(location.search).get("t") || "";

async function api(body) {
  const r = await fetch("/api/office/signup", { method: "POST", headers: { ...(token ? { authorization: "Bearer " + token } : {}), "content-type": "application/json" }, body: JSON.stringify(LINK ? { ...body, t: LINK } : body) });
  return r.json().catch(() => ({ error: "Unexpected answer from the server. Please try again." }));
}
async function getToken(interactive) {
  const acct = pca.getAllAccounts()[0];
  if (acct) { try { return (await pca.acquireTokenSilent({ scopes: EXO, account: acct })).accessToken; } catch {} }
  if (!interactive) return "";
  const r = await pca.loginPopup({ scopes: EXO, prompt: "select_account" });
  return r.accessToken;
}

async function load() {
  $("aSignMsg").textContent = "Loading…";
  const d = await api({ action: "status" });
  if (d.error) { $("a-sign").hidden = false; $("aSignMsg").textContent = d.error; return; }
  $("aSignMsg").textContent = "";
  $("a-sign").hidden = true; $("a-info").hidden = false;
  const who = `<p>Signed in to <b>${esc(d.org)}</b> as ${esc(d.admin)}.</p>`;
  if (d.status === "none") { $("aInfo").innerHTML = who + `<p>Your organization doesn't have a subscription. <a href="/signup">Sign up</a>.</p>`; return; }
  if (d.status === "managed") { $("aInfo").innerHTML = who + `<p>The button is <b>${d.active ? "on" : "off"}</b>. Your billing is handled directly by your IT provider; email hello@fakes.com for changes.</p>`; return; }
  const state = d.endsOn ? `Canceled. The button works until <b>${day(d.endsOn)}</b>, then turns off.`
    : d.status === "past_due" ? "Your last payment didn't go through. Please update your card." 
    : d.active ? "Active" : `Not active (${esc(d.status)})`;
  $("aInfo").innerHTML = who + `<table class="price"><tbody>
    <tr><th scope="row">Status</th><td>${state}</td></tr>
    <tr><th scope="row">Users billed</th><td>${d.billed}${d.users < d.billed ? ` <span class="muted">(5-user minimum)</span>` : ""}${d.kind === "google" ? ` <span class="muted">(goes up automatically if more people use it)</span>` : ""}</td></tr>
    <tr><th scope="row">Monthly</th><td>${money(d.monthly)}${d.tax ? ` <span class="muted">plus any sales tax</span>` : ""}${d.pay && d.pay.cardFee && d.cardFee ? ` <span class="muted">plus a ${d.cardFee.percent}% credit card fee</span>` : ""}</td></tr>
    ${d.pay ? `<tr><th scope="row">Pays with</th><td>${{ credit: "Credit card", debit: "Debit card", prepaid: "Prepaid card", us_bank_account: "Bank account (ACH)" }[d.pay.funding] || "Card"}</td></tr>` : ""}
    ${d.nextBill ? `<tr><th scope="row">Next bill</th><td>${day(d.nextBill)}</td></tr>` : ""}
    ${d.kind === "google" ? `<tr><th scope="row">Gmail button</th><td>${d.active ? "Works for everyone at your organization once your Google admin installs it" : "Off"}${d.installUrl ? ` (<a href="${esc(d.installUrl)}" target="_blank" rel="noopener">install link</a>)` : ""}</td></tr>` : `<tr><th scope="row">Outlook button</th><td>${d.installed ? "Installed for everyone" : "Not installed yet"}</td></tr>`}
  </tbody></table>${d.cardFee ? `<p class="muted">Paying by credit card adds a ${d.cardFee.percent}% card fee to each monthly bill${d.cardFee.on ? "" : ` from ${day(Date.parse(d.cardFee.from + "T12:00:00Z") / 1000)}`}. There's no fee for a bank account (ACH), debit or prepaid card; switch under "Payment method, invoices and receipts" and the fee comes off your next bill.</p>` : ""}${d.mode === "test" ? `<p class="note">Test mode: no real card is charged.</p>` : ""}`;
  $("aActions").hidden = false;
  $("aUpdate").hidden = $("aInstall").hidden = d.kind === "google";
  $("aCancel").hidden = !!d.endsOn; $("aResume").hidden = !d.endsOn;
  const link = `https://office.fakes.com/?ref=${d.refCode}`; refLinkUrl = link;
  $("a-refer").hidden = false;
  $("refLink").value = link;
  $("refMail").href = "mailto:?subject=" + encodeURIComponent("A one-click scam check for Outlook") + "&body=" + encodeURIComponent(`We use Check with Fakes in Outlook: open a suspicious email, click the button, and it tells you in plain English whether it looks like a scam. It's $1.50 per user a month. Have a look: ${link}`);
  if (d.referred) $("refMsg").textContent = `${d.referred} office${d.referred === 1 ? " has" : "s have"} signed up through your link. Thank you!`;
}

async function act(action, okText) {
  $("aMsg").textContent = "Working…";
  if (!LINK) token = token || (await getToken(false));
  const d = await api({ action });
  if (d.error) { $("aMsg").textContent = d.error; return null; }
  if (d.url) { location.href = d.url; return d; }
  $("aMsg").textContent = okText || "Done.";
  return d;
}

async function init() {
  if (LINK) { $("a-sign").hidden = true; return load(); }
  const cfg = await (await fetch("/api/office/config", { cache: "no-store" })).json();
  pca = new PublicClientApplication({ auth: { clientId: cfg.clientId, authority: "https://login.microsoftonline.com/organizations", redirectUri: location.origin + "/office/admin" }, cache: { cacheLocation: "sessionStorage" } });
  await pca.initialize();
  token = await getToken(false);
  if (token) load();
}

$("aSign").addEventListener("click", async () => {
  try { token = await getToken(true); load(); }
  catch (e) { $("aSignMsg").textContent = e && e.errorCode === "user_cancelled" ? "Sign-in was closed before it finished." : "Sign-in didn't finish."; }
});
$("aPortal").addEventListener("click", () => act("portal"));
$("aUpdate").addEventListener("click", async () => { const d = await act("update"); if (d) { $("aMsg").textContent = `Done: ${d.billed} billed users.`; load(); } });
$("aInstall").addEventListener("click", () => act("install", "Done. Microsoft can take up to 24 hours to show the button."));
$("aCancel").addEventListener("click", () => { $("aCancelConfirm").hidden = false; $("aCancelYes").focus(); });
$("aCancelNo").addEventListener("click", () => { $("aCancelConfirm").hidden = true; });
$("aCancelYes").addEventListener("click", async () => { $("aCancelConfirm").hidden = true; if (await act("cancel", "Canceled.")) load(); });
$("aResume").addEventListener("click", async () => { if (await act("resume", "Your subscription will continue.")) load(); });
$("refSend").addEventListener("click", async () => { if (!LINK) token = token || (await getToken(false)); openReferral({ api, link: refLinkUrl }); });
$("refCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("refLink").value); $("refMsg").textContent = "Copied."; }
  catch { $("refLink").select(); $("refMsg").textContent = "Press Ctrl+C to copy."; }
});
init().catch((e) => { $("aSignMsg").textContent = "Something went wrong starting this page: " + e.message; });
