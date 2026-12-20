// console.fakes.com : Tom's console for the office plan, behind Cloudflare Access (his Cloudflare sign-in).
// (On other addresses it still works with a Microsoft sign-in from the Fakes.com tenant.)
// Clients (who may use the Outlook button, users and price), this month's charges, and usage.
import { PublicClientApplication } from "@azure/msal-browser";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
const money = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let pca, token = "", data = null, clientId = "";
const CONSOLE = location.hostname === "console.fakes.com";
const OFFICE = "https://office.fakes.com";

async function api(path, body) {
  const auth = token ? { authorization: "Bearer " + token } : {};
  const r = await fetch(path, body ? { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }
    : { headers: auth, cache: "no-store", credentials: "same-origin" });
  const d = await r.json().catch(() => ({ error: "Unexpected answer from the server." }));
  if (r.status === 401 && !CONSOLE) { token = ""; $("signin").hidden = false; }
  if (r.status === 403 && CONSOLE) location.reload();
  return d;
}

async function init() {
  const cfg = await (await fetch("/api/office/config", { cache: "no-store" })).json();
  clientId = cfg.clientId;
  $("month").value = new Date().toISOString().slice(0, 7);
  if (CONSOLE) { loadAll(); return; }
  pca = new PublicClientApplication({ auth: { clientId, authority: "https://login.microsoftonline.com/organizations", redirectUri: location.origin + "/office/admin" }, cache: { cacheLocation: "sessionStorage" } });
  await pca.initialize();
  const r = await pca.handleRedirectPromise().catch(() => null);
  const acct = (r && r.account) || pca.getAllAccounts()[0];
  if (acct) { try { token = (await pca.acquireTokenSilent({ scopes: ["User.Read"], account: acct })).idToken; } catch {} }
  $("month").value = new Date().toISOString().slice(0, 7);
  if (token) loadAll(); else { $("signin").hidden = false; $("status").textContent = "Sign in with the Fakes.com admin account."; }
}

async function signIn() {
  try { const r = await pca.loginPopup({ scopes: ["User.Read"], prompt: "select_account" }); token = r.idToken; $("signin").hidden = true; loadAll(); }
  catch (e) { $("status").textContent = "Sign-in didn't finish: " + (e.errorCode || e.message); }
}

async function loadAll() { await loadClients(); await loadUsage(); await loadCosts(); }

// ---------- Clients ----------
async function loadClients() {
  $("status").textContent = "Loading…";
  const d = await api("/api/office/clients");
  if (d.error) { $("status").textContent = d.error; return; }
  render(d);
}

function lastDay(month) { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); }
function todayLocal() { return new Date().toLocaleDateString("en-CA"); }
function niceDate(s) { return s ? new Date(s + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "right away"; }

function contactsHtml(c) {
  const k = c.contacts; if (!k) return "";
  const mail = (e) => e ? ` <a href="mailto:${esc(e)}">${esc(e)}</a>` : "";
  const s = k.subscriber || {}, a = k.admin || {}, ap = k.approvedBy || {};
  return `<div class="muted" style="font-size:13px;margin-top:4px">Subscriber: ${esc(s.name || "")}${s.title ? `, ${esc(s.title)}` : ""}${mail(s.email)}${s.phone ? ` · ${esc(s.phone)}` : ""}` +
    `${a.email || ap.email ? `<br>Admin: ${esc(a.name || ap.name || "")}${mail(a.email || ap.email)}${ap.email ? ` · approved by ${esc(ap.email)}${ap.at ? " " + esc(niceDate(ap.at.slice(0, 10))) : ""}` : ""}` : ""}</div>`;
}

function render(d) {
  data = d;
  $("status").textContent = "";
  $("app").hidden = false;
  $("stripeMode").textContent = d.stripeMode === "test" ? " (test mode: no real charges yet)" : d.stripeMode === "off" ? " (Stripe isn't set up)" : "";
  const sm = d.summary;
  $("billSummary").textContent = `${sm.paying} paying office${sm.paying === 1 ? "" : "s"}, ${money(sm.monthly)} a month${sm.canceling ? `, ${sm.canceling} canceling` : ""}. Next charge: ${niceDate(d.nextBill)}.`;
  const rows = d.clients.map((c) => {
    return `<tr>
      <td><b>${esc(c.name)}</b><br><span class="mono">${esc(c.tid)}</span>${contactsHtml(c)}</td>
      <td><span class="pill ${c.active ? "ok" : "off"}">${c.active ? "On" : "Off"}</span>${c.blocked ? ` <span class="pill off">blocked</span>` : ""}${c.billing === "stripe" && c.installed === false ? `<br><span class="pill off" title="${esc(c.installNote || "")}">not installed</span>` : ""}</td>
      <td>${c.billing === "stripe" ? `Stripe${d.stripeMode === "test" ? " (test)" : ""}${c.stripe && c.stripe.status && c.stripe.status !== "active" ? ` · ${esc(c.stripe.status)}` : ""}${c.stripe && c.stripe.cancelAt ? " · ends " + esc(new Date(c.stripe.cancelAt * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" })) : ""}` : "Not billed (added by hand)"}${c.referredBy ? `<br><span class="muted">referred by ${esc((d.clients.find((x) => x.tid === c.referredBy) || {}).name || "another office")}</span>` : ""}</td>
      <td class="num">${c.users}</td><td class="num">${money(c.rate)}</td>
      <td>${esc(niceDate(c.start))}</td>
      <td class="num">${c.billing === "stripe" && c.active && !(c.stripe && c.stripe.cancelAt) ? money(Math.max(c.users, d.minUsers) * c.rate) : "—"}</td>
      <td><button type="button" class="link" data-edit="${esc(c.tid)}">Edit</button></td></tr>`;
  }).join("");
  $("clients").innerHTML = d.clients.length
    ? `<div class="scroll"><table><thead><tr><th>Client</th><th>Button</th><th>Billing</th><th class="num">Users</th><th class="num">Per user</th><th>Started</th><th class="num">Monthly</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p class="none">No clients yet. Add your first one below.</p>`;
  document.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => edit(b.dataset.edit)));
}

function edit(tid) {
  const c = tid ? data.clients.find((x) => x.tid === tid) : null;
  $("formTitle").textContent = c ? `Edit ${c.name}` : "Add a client";
  $("f_name").value = c ? c.name : "";
  $("f_tid").value = c ? c.tid : "";
  $("f_tid").readOnly = !!c;
  $("f_users").value = c ? c.users : "";
  $("f_rate").value = c ? Number(c.rate).toFixed(2) : Number(data.defaultRate).toFixed(2);
  $("f_start").value = c ? c.start || "" : todayLocal();
  $("f_active").checked = c ? !!c.active : true;
  $("remove").hidden = !c;
  const st = !!(c && c.billing === "stripe");
  $("stripeBox").hidden = !st;
  $("blockBox").hidden = !(c && c.blocked);
  if (c && c.blocked) $("blockInfo").textContent = "Blocked from signing up." + (c.lastRequest ? ` ${c.lastRequest.admin} asked to sign up again on ${niceDate(c.lastRequest.at.slice(0, 10))}; unblocking emails them that they're approved.` : "");
  $("confirmCancel").hidden = true; $("endNowBox").hidden = true; $("endRefund").checked = false; $("endBlock").checked = false;
  if (st) $("stripeInfo").textContent = `Pays by card through Stripe${data.stripeMode === "test" ? " (test mode)" : ""}. Changing the user count updates the subscription: added users are charged prorated on the next bill, removed users count from the next bill.${c.adminEmail ? " Signed up by " + c.adminEmail + "." : ""}`;
  $("f_rate").disabled = st; $("f_start").disabled = st;
  $("confirmRemove").hidden = true;
  $("formMsg").textContent = "";
  updateSetup();
  $("form").hidden = false;
  $("f_name").focus();
}

function updateSetup() {
  const tid = $("f_tid").value.trim();
  const ok = /^[0-9a-f-]{36}$/i.test(tid);
  $("setup").hidden = !ok;
  if (!ok) return;
  const consent = `https://login.microsoftonline.com/${tid}/adminconsent?client_id=${clientId}&redirect_uri=${encodeURIComponent(OFFICE + "/office/admin")}`;
  $("consentLink").href = consent;
  $("manifestUrl").textContent = OFFICE + "/office/addin/manifest.xml";
}

async function save(ev) {
  ev.preventDefault();
  $("formMsg").textContent = "Saving…";
  const d = await api("/api/office/clients", {
    tid: $("f_tid").value.trim(), name: $("f_name").value, users: Number($("f_users").value || 0),
    rate: Number($("f_rate").value), start: $("f_start").value, active: $("f_active").checked,
  });
  if (d.error) { $("formMsg").textContent = d.error; return; }
  $("form").hidden = true;
  render(d);
}

async function removeClient() {
  const d = await api("/api/office/clients", { tid: $("f_tid").value.trim(), remove: true });
  if (d.error) { $("formMsg").textContent = d.error; return; }
  $("form").hidden = true;
  render(d);
}

async function cancelStripe() {
  $("formMsg").textContent = "Canceling…";
  const d = await api("/api/office/clients", { tid: $("f_tid").value.trim(), cancelStripe: true });
  if (d.error) { $("formMsg").textContent = d.error; return; }
  $("form").hidden = true;
  render(d);
}

async function endNowClient() {
  $("formMsg").textContent = "Ending…";
  const d = await api("/api/office/clients", { tid: $("f_tid").value.trim(), endNow: true, refund: $("endRefund").checked, block: $("endBlock").checked });
  if (d.error) { $("formMsg").textContent = d.error; return; }
  $("form").hidden = true;
  render(d);
  const r = d.ended && d.ended.refunded;
  $("status").textContent = "Subscription ended." + (r ? ` Refunded ${money(r.amount)}.` : $("endRefund").checked ? " No payment was found to refund." : "");
}

async function sendNow() {
  $("sendMsg").textContent = "Sending…";
  const d = await api("/api/office/billing", { month: data.month, send: true });
  if (d.error) { $("sendMsg").textContent = d.error; return; }
  $("sendMsg").textContent = d.results.length ? d.results.map((r) => `${r.name}: ${r.status}`).join(" · ") : "Nothing to send.";
  $("confirmSend").hidden = true;
  loadClients();
}

// ---------- Costs ----------
const usd = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 0.1 ? 3 : 2 });
async function loadCosts() {
  const d = await api("/api/office/costs?month=" + encodeURIComponent($("month").value));
  if (d.error) { $("costs").innerHTML = `<p class="none">${esc(d.error)}</p>`; return; }
  const pct = Math.min(100, d.totals.creditUsedPct);
  const officeCost = d.office.reduce((a, o) => a + o.aiCost, 0);
  const rows = d.office.map((o) => `<tr><td>${esc(o.name)}</td><td class="num">${o.checks}</td><td class="num">${usd(o.aiCost)}</td>
    <td class="num">${o.billed ? usd(o.revenue) : "—"}</td><td class="num">${o.billed ? usd(o.revenue - o.aiCost) : "—"}</td></tr>`).join("");
  $("costs").innerHTML = `
    <div class="kpis">
      <div class="kpi"><span>AI cost this month</span><b>${usd(d.totals.aiCost)}</b><span>${d.totals.creditUsedPct}% of the $${d.monthlyCredit} monthly credit</span><div class="meter"><i style="width:${pct}%"></i></div></div>
      <div class="kpi"><span>Free site (fakes.com)</span><b>${usd(d.web.aiCost)}</b><span>${d.web.checks} checks${d.web.perCheck != null ? ` · about ${usd(d.web.perCheck)} each` : ""}</span></div>
      <div class="kpi"><span>Office clients</span><b>${usd(officeCost)}</b><span>charged ${usd(d.totals.officeRevenue)} for this month</span></div>
    </div>
    ${d.office.length ? `<div class="scroll"><table><thead><tr><th>Client</th><th class="num">Checks</th><th class="num">AI cost</th><th class="num">Charged</th><th class="num">Left over</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="none">No office clients yet.</p>`}
    <details><summary>Other running costs</summary><ul>${d.other.map((x) => `<li>${esc(x.name)}: ${esc(x.cost)}</li>`).join("")}</ul></details>
    ${$("month").value <= d.trackingSince.slice(0, 7) ? `<p class="muted">Cost tracking started ${esc(d.trackingSince)}; earlier checks aren't included.</p>` : ""}`;
}

// ---------- Usage ----------
async function loadUsage() {
  const d = await api("/api/office/usage?month=" + encodeURIComponent($("month").value));
  if (d.error) { $("usage").innerHTML = `<p class="none">${esc(d.error)}</p>`; return; }
  $("usageSummary").textContent = `${d.total_users} user${d.total_users === 1 ? "" : "s"}, ${d.total_checks} check${d.total_checks === 1 ? "" : "s"}.`;
  $("usage").innerHTML = d.organizations.map((o) => `
    <section class="org"><h3>${esc(o.org)} <span>${o.users} user${o.users === 1 ? "" : "s"} · ${o.checks} checks</span></h3>
    ${o.people.length ? `<div class="scroll"><table><thead><tr><th>Person</th><th class="num">Checks</th></tr></thead><tbody>${o.people.map((p) => `<tr><td>${esc(p.who)}</td><td class="num">${p.checks}</td></tr>`).join("")}</tbody></table></div>` : `<p class="none">No use this month.</p>`}
    </section>`).join("") || `<p class="none">No use this month.</p>`;
}

$("signin").addEventListener("click", signIn);
$("add").addEventListener("click", () => edit(null));
$("cancel").addEventListener("click", () => { $("form").hidden = true; });
$("form").addEventListener("submit", save);
$("f_tid").addEventListener("input", updateSetup);
$("remove").addEventListener("click", () => { $("confirmRemove").hidden = false; });
$("removeYes").addEventListener("click", removeClient);
$("removeNo").addEventListener("click", () => { $("confirmRemove").hidden = true; });
$("unblockBtn").addEventListener("click", async () => {
  const d = await api("/api/office/clients", { tid: $("f_tid").value.trim(), unblock: true });
  if (d.error) { $("formMsg").textContent = d.error; return; }
  $("form").hidden = true; render(d);
  $("status").textContent = "Unblocked." + (d.notified ? ` We emailed ${d.notified} that they're approved.` : "");
});
$("t_go").addEventListener("click", async () => {
  $("t_out").textContent = "Creating…";
  const d = await api("/api/office/clients", { testFlow: true, email: $("t_email").value.trim(), showTo: $("t_show").value.trim() });
  if (d.error) { $("t_out").textContent = d.error; return; }
  $("t_out").innerHTML = `Open this as the employee (it's their personal link): <a href="${esc(d.link)}" target="_blank" rel="noopener">${esc(d.link)}</a>`;
});
$("endNowBtn").addEventListener("click", () => { $("endNowBox").hidden = false; $("confirmCancel").hidden = true; });
$("endNo").addEventListener("click", () => { $("endNowBox").hidden = true; });
$("endYes").addEventListener("click", endNowClient);
$("cancelSub").addEventListener("click", () => { $("confirmCancel").hidden = false; });
$("cancelYes").addEventListener("click", cancelStripe);
$("cancelNo").addEventListener("click", () => { $("confirmCancel").hidden = true; });
$("month").addEventListener("change", () => { if (token || CONSOLE) { loadUsage(); loadCosts(); } });
init().catch((e) => { $("status").textContent = "Couldn't start: " + e.message; });
