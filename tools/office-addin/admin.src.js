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

async function loadAll() { await loadClients(); await loadUsage(); await loadCosts(); loadCodes(); loadComps(); }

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

// ----- One office's detail page (opened from the client list; address console.fakes.com/#office=<tenant>) -----
function showFromHash() {
  const m = location.hash.match(/^#office=([0-9a-f-]{36}|g:[a-z0-9.-]+)$/i);
  if (m) openDetail(m[1]); else { const s = $("detail"); if (s) s.hidden = true; }
}
window.addEventListener("hashchange", showFromHash);
const dt = (s) => s ? new Date(s.length <= 10 ? s + "T12:00:00Z" : s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
const monthName = (m) => new Date(m + "-15T12:00:00Z").toLocaleDateString("en-US", { month: "short", year: "numeric" });
let detailBusy = "";
async function openDetail(tid) {
  if (detailBusy === tid) return; detailBusy = tid;
  const box = $("detail"); box.hidden = false; box.innerHTML = "<p>Loading…</p>"; box.scrollIntoView({ block: "start" });
  const d = await api("/api/office/detail?tid=" + encodeURIComponent(tid));
  detailBusy = "";
  if (d.error) { box.innerHTML = `<p>${esc(d.error)}</p>`; return; }
  const c = d.client, k = c.contacts || {}, s = k.subscriber || {}, a = k.admin || {}, ap = k.approvedBy || {};
  const mail = (e) => e ? `<a href="mailto:${esc(e)}">${esc(e)}</a>` : "";
  const status = c.test ? "Test" : c.blocked ? "Blocked" : !c.active ? "Ended" : c.stripe && c.stripe.cancelAt ? "Canceling" : c.stripe && c.stripe.status === "past_due" ? "Payment failed" : "Active";
  const billed = c.active ? Math.max(Number(c.users) || 0, 5) : 0;
  const cur = d.byMonth[d.byMonth.length - 1] || {};
  const tot = d.byMonth.reduce((x, r) => ({ cost: x.cost + r.aiCost, income: x.income + r.income }), { cost: 0, income: 0 });
  box.innerHTML = `
    <p><a href="#" id="detailBack">← All offices</a></p>
    <h2 style="margin-top:0">${esc(c.name)} <span class="pill ${c.active ? "ok" : "off"}">${esc(status)}</span></h2>
    <p class="mono">${esc(d.tid)}</p>
    <div class="kpis">
      <div class="kpi"><b>${billed}</b><span>users billed</span></div>
      <div class="kpi"><b>${money(c.billing === "stripe" && c.active && !c.test ? billed * Number(c.rate || 1.5) : 0)}</b><span>a month</span></div>
      <div class="kpi"><b>${cur.checks || 0}</b><span>checks this month</span></div>
      ${d.fairUse ? `<div class="kpi"><b>${d.fairUse.used} / ${d.fairUse.allowance}</b><span>fair-use pool this month${d.fairUse.used >= d.fairUse.allowance * 0.75 ? " ⚠" : ""}</span></div>` : ""}
      <div class="kpi"><b>${(cur.found && (cur.found.likely_scam + cur.found.suspicious)) || 0}</b><span>scams or suspicious this month</span></div>
      <div class="kpi"><b>${money(tot.income - tot.cost)}</b><span>income minus AI cost, last 6 months</span></div>
    </div>
    <h3>Contacts</h3>
    <table><tbody>
      <tr><th scope="row">Subscriber</th><td>${!s.name && !s.email ? `<span class="muted">Not recorded${c.adminEmail ? `; signed up by ${esc(c.adminEmail)}` : ""}</span>` : ""}${esc(s.name || "")}${s.title ? `, ${esc(s.title)}` : ""}<br>${mail(s.email)}${s.phone ? ` · ${esc(s.phone)}` : ""}${s.verifiedAt ? `<br><span class="muted">email confirmed ${dt(s.verifiedAt)}</span>` : ""}</td></tr>
      <tr><th scope="row">Global Admin</th><td>${!a.name && !a.email && !ap.email ? `<span class="muted">Not recorded</span>` : ""}${esc(a.name || "")} ${mail(a.email)}${ap.email ? `<br><span class="muted">approved by ${esc(ap.name || "")} ${esc(ap.email)}, ${dt(ap.at)}</span>` : ""}</td></tr>
      ${d.referredBy ? `<tr><th scope="row">Referred by</th><td>${esc(d.referredBy)}</td></tr>` : ""}
      ${d.referred.length ? `<tr><th scope="row">Has referred</th><td>${d.referred.map((r) => esc(r.name)).join(", ")}</td></tr>` : ""}
    </tbody></table>
    <h3>Billing and button</h3>
    <table><tbody>
      <tr><th scope="row">Billing</th><td>${c.billing === "stripe" ? `Stripe${d.mode === "test" ? " (test)" : ""}, ${esc((c.stripe && c.stripe.status) || "")}${c.stripe && c.stripe.cancelAt ? `, ends ${dt(new Date(c.stripe.cancelAt * 1000).toISOString())}` : ""}${d.stripeUrl ? ` · <a href="${esc(d.stripeUrl)}" target="_blank" rel="noopener">open in Stripe</a>` : ""}` : "Not billed (added by hand)"}</td></tr>
      ${c.pay ? `<tr><th scope="row">Pays with</th><td>${esc({ credit: "Credit card", debit: "Debit card", prepaid: "Prepaid card", us_bank_account: "Bank account (ACH)", none: "Nothing on file" }[c.pay.funding] || c.pay.funding)}${c.pay.cardFee ? " · 3% card fee on" : ""}${c.pay.taxNote ? ` · <span class="muted">sales tax not on: ${esc(c.pay.taxNote)}</span>` : ""}</td></tr>` : ""}
      <tr><th scope="row">Mailboxes</th><td>${Number(c.users) || 0} now${(c.history || []).length > 1 ? ` · ${(c.history || []).slice(-6).map((h) => `${dt(h.date)}: ${h.users}`).join(" · ")}` : ""}</td></tr>
      <tr><th scope="row">Outlook button</th><td>${!c.active ? "Removed (office not active)" : c.installed === false ? `Not installed${c.installNote ? ` (${esc(c.installNote)})` : ""}` : c.test && c.test.everyone ? "Installed for everyone (test)" : c.test ? `Installed for ${esc(c.test.showTo)} only (test)` : "Installed for everyone"}</td></tr>
      <tr><th scope="row">Started</th><td>${dt(c.start)}${c.endedAt ? ` · ended ${dt(c.endedAt)}` : ""}</td></tr>
    </tbody></table>
    <p><button type="button" id="detailEdit">Edit, cancel or end…</button></p>
    <h3>Month by month</h3>
    <div class="scroll"><table><thead><tr><th>Month</th><th class="num">People</th><th class="num">Checks</th><th class="num">Likely scam</th><th class="num">Suspicious</th><th class="num">No red flags</th><th class="num">"Looked wrong"</th><th class="num">AI cost</th><th class="num">Income (expected)</th></tr></thead><tbody>
      ${d.byMonth.slice().reverse().map((r) => `<tr><td>${monthName(r.month)}</td><td class="num">${r.users}</td><td class="num">${r.checks}</td><td class="num">${r.found.likely_scam}</td><td class="num">${r.found.suspicious}</td><td class="num">${r.found.no_red_flags_found}</td><td class="num">${r.feedback.wrong}</td><td class="num">${money(r.aiCost)}</td><td class="num">${money(r.income)}</td></tr>`).join("")}
    </tbody></table></div>
    <p class="muted">What the button found is counted from Dec 20, 2026. Checks of the same email by coworkers are answered from memory and not counted.</p>
    <h3>People</h3>
    ${d.people.length ? `<div class="scroll"><table><thead><tr><th>Person</th><th class="num">This month</th>${d.months.slice(0, -1).reverse().map((m) => `<th class="num">${monthName(m)}</th>`).join("")}<th class="num">Flagged</th><th>Last used</th></tr></thead><tbody>
      ${d.people.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.thisMonth}</td>${d.months.slice(0, -1).reverse().map((m) => `<td class="num">${p.months[m] || 0}</td>`).join("")}<td class="num">${p.flagged}</td><td>${dt(p.last)}</td></tr>`).join("")}
    </tbody></table></div>` : "<p>Nobody has used the button yet.</p>"}
    <h3>History</h3>
    ${d.timeline.length ? `<ul>${d.timeline.slice().reverse().map((h) => `<li>${dt(h.at)}: ${esc(h.what)}</li>`).join("")}</ul>` : "<p>No history yet.</p>"}`;
  $("detailBack").addEventListener("click", (e) => { e.preventDefault(); history.replaceState(null, "", location.pathname); box.hidden = true; $("clients").scrollIntoView(); });
  $("detailEdit").addEventListener("click", () => edit(tid));
  box.focus();
}

function render(d) {
  data = d;
  $("status").textContent = "";
  $("app").hidden = false;
  $("stripeMode").textContent = d.stripeMode === "test" ? " (test mode: no real charges yet)" : d.stripeMode === "off" ? " (Stripe isn't set up)" : "";
  const sm = d.summary;
  $("billSummary").textContent = `Enterprise: ${sm.paying} paying office${sm.paying === 1 ? "" : "s"}, ${money(sm.monthly)} a month${sm.canceling ? `, ${sm.canceling} canceling` : ""}, next charge ${niceDate(d.nextBill)}.`;
  $("billSummary").dataset.orgPeople = sm.personalPeople || 0;
  loadPersonals();
  const rows = d.clients.map((c) => {
    return `<tr>
      <td><button type="button" class="link" data-open="${esc(c.tid)}" style="font-weight:700;font-size:inherit">${esc(c.name)}</button><br><span class="mono">${esc(c.tid)}</span>${contactsHtml(c)}</td>
      <td><span class="pill ${c.active ? "ok" : "off"}">${c.active ? "On" : "Off"}</span>${c.blocked ? ` <span class="pill off">blocked</span>` : ""}${c.billing === "stripe" && c.installed === false ? `<br><span class="pill off" title="${esc(c.installNote || "")}">not installed</span>` : ""}</td>
      <td>${c.billing === "stripe" ? `Stripe${d.stripeMode === "test" ? " (test)" : ""}${c.stripe && c.stripe.status && c.stripe.status !== "active" ? ` · ${esc(c.stripe.status)}` : ""}${c.stripe && c.stripe.cancelAt ? " · ends " + esc(new Date(c.stripe.cancelAt * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" })) : ""}` : "Not billed (added by hand)"}${c.referredBy ? `<br><span class="muted">referred by ${esc((d.clients.find((x) => x.tid === c.referredBy) || {}).name || "another office")}</span>` : ""}</td>
      <td class="num">${c.users}${c.plan === "personal" ? `<br><span class="muted">${c.users === 1 ? "person" : "people"}</span>` : ""}</td>
      <td class="num">${c.plan === "personal" ? `$25/yr<br><span class="muted">per person</span>` : `${money(c.rate)}${c.billing === "stripe" ? `<br><span class="muted">Enterprise</span>` : ""}`}</td>
      <td>${esc(niceDate(c.start))}</td>
      <td class="num">${c.billing === "stripe" && c.active && !(c.stripe && c.stripe.cancelAt) ? (c.plan === "personal" ? `${money(c.users * 25)}/yr` : `${money(Math.max(c.users, d.minUsers) * c.rate)}/mo`) : "—"}</td>
      <td><button type="button" class="link" data-edit="${esc(c.tid)}">Edit</button></td></tr>`;
  }).join("");
  $("clients").innerHTML = d.clients.length
    ? `<div class="scroll"><table><thead><tr><th>Client</th><th>Button</th><th>Billing</th><th class="num">Users</th><th class="num">Price</th><th>Started</th><th class="num">Charge</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p class="none">No clients yet. Add your first one below.</p>`;
  document.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => edit(b.dataset.edit)));
  document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => { location.hash = "office=" + b.dataset.open; }));
  showFromHash();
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
    <section class="org"><h3>${esc(o.org)} <span>${o.users} user${o.users === 1 ? "" : "s"} · ${o.checks} checks${o.fairUse ? ` · fair use ${o.fairUse.used} of ${o.fairUse.allowance} (${o.fairUse.pct}%), month-end pace ${o.fairUse.pace}${o.fairUse.watch ? " ⚠ watch" : ""}` : ""}</span></h3>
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
  const d = await api("/api/office/clients", { testFlow: true, email: $("t_email").value.trim(), showTo: $("t_show").value.trim(), everyone: $("t_all").checked });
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

// Coupon codes (functions/api/office/promos.js; rules in lib/promos.js) and free Personal plans (functions/api/office/comp.js).
let codes = [], sending = null;
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
function renderCodes(list) {
  codes = list;
  $("pc_list").innerHTML = !list.length ? '<p class="muted">No codes yet.</p>' : list.map((c) => `
    <div class="card" style="margin:10px 0${c.active ? "" : ";opacity:.6"}">
      <p style="margin:0 0 4px"><b style="font-size:1.1em">${esc(c.code)}</b> ${c.active ? "" : "<b>(off)</b>"} · ${esc(c.text)}${c.plan !== "any" ? ` · ${c.plan === "personal" ? "Personal" : "Enterprise"} only` : ""}${c.note ? ` · <span class="muted">${esc(c.note)}</span>` : ""}</p>
      <p style="margin:0 0 4px">Who: <b>${esc(c.who)}</b> · Used <b>${c.used}</b>${c.max ? ` of ${c.max}` : " (no limit)"}${c.expires ? ` · Last day ${esc(c.expires)}` : ""}${c.firstTime ? " · New customers only" : ""}</p>
      ${(c.uses || []).length ? `<p style="margin:0 0 4px" class="muted">Used by: ${c.uses.map((u) => `${esc(u.org ? u.org + " (" + u.email + ")" : u.email)}, ${esc(u.plan)}, ${esc(day(u.date))}`).join("; ")}</p>` : ""}
      ${(c.sent || []).length ? `<p style="margin:0 0 4px" class="muted">Emailed to: ${c.sent.map((x) => `${esc(x.name ? x.name + " <" + x.to + ">" : x.to)} on ${esc(day(x.date))}`).join("; ")}</p>` : ""}
      <p style="margin:6px 0 0">${c.active ? `<button type="button" data-send="${esc(c.code)}">Email this code</button> <button type="button" data-off="${esc(c.code)}">Switch off</button>` : `<button type="button" data-on="${esc(c.code)}">Switch back on</button>`}</p>
    </div>`).join("");
  $("pc_list").querySelectorAll("[data-off],[data-on]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true; const d = await api("/api/office/promos", { action: b.dataset.off ? "off" : "on", code: b.dataset.off || b.dataset.on });
    if (d.error) { $("pc_msg").textContent = d.error; b.disabled = false; return; } renderCodes(d.codes || []);
  }));
  $("pc_list").querySelectorAll("[data-send]").forEach((b) => b.addEventListener("click", () => openSend(b.dataset.send)));
}
function openSend(code) {
  const c = codes.find((x) => x.code === code); sending = code;
  $("ps_code").textContent = code; $("ps_msg").textContent = ""; $("ps_note").value = "";
  $("ps_to").value = c && c.lock && c.lock.type === "email" ? c.lock.value : ""; $("ps_name").value = "";
  $("pc_send").hidden = false; $("ps_name").focus();
}
async function loadCodes() { const d = await api("/api/office/promos"); if (d.error) { $("pc_list").textContent = d.error; return; } renderCodes(d.codes || []); }
function renderComps(list) {
  $("cp_list").innerHTML = !list.length ? '<p class="muted">Nobody yet.</p>' : `<table><thead><tr><th>Email</th><th>Since</th><th>Note</th><th></th></tr></thead><tbody>${list.map((c) =>
    `<tr${c.ended ? ' class="muted"' : ""}><td>${esc(c.email)}</td><td>${esc(String(c.since).slice(0, 10))}</td><td>${esc(c.note)}</td><td>${c.ended ? "Off since " + esc(c.ended.slice(0, 10)) : `<button type="button" data-rm="${esc(c.email)}">Switch off</button>`}</td></tr>`).join("")}</tbody></table>`;
  $("cp_list").querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", async () => {
    if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Click again to switch off"; return; }
    b.disabled = true; const d = await api("/api/office/comp", { email: b.dataset.rm, remove: true });
    if (d.error) { $("cp_msg").textContent = d.error; b.disabled = false; return; } renderComps(d.comps || []);
  }));
}
// Personal plan subscribers with their own address (lib/personal.js), paid or free.
async function loadPersonals() {
  const box = $("personals"); if (!box) return;
  const d = await api("/api/office/personals");
  if (d.error) { box.textContent = d.error; return; }
  const list = d.personals || [];
  const paid = list.filter((p) => p.kind === "paid" && p.active);
  const sum = $("billSummary");
  const people = paid.length + Number((sum && sum.dataset.orgPeople) || 0);
  if (sum && people && !sum.dataset.personal) { sum.dataset.personal = "1"; sum.textContent += ` Personal: ${people} ${people === 1 ? "person" : "people"} at $25 a year, ${money(people * 25)} a year (each renews on its own sign-up date).`; }
  box.innerHTML = !list.length ? '<p class="muted">Nobody yet.</p>' : `<div class="scroll"><table><thead><tr><th>Email</th><th>Plan</th><th>Status</th><th>Since</th><th>Renews</th><th class="num">Checks this month</th><th class="num">All time</th><th>Last use</th></tr></thead><tbody>${list.map((p) => `<tr${p.active ? "" : ' class="muted"'}>
    <td>${esc(p.email)}${p.note ? `<br><span class="muted">${esc(p.note)}</span>` : ""}</td>
    <td>${p.kind === "free" ? "Free (from you)" : "Paid, $25/yr"}</td>
    <td><span class="pill ${p.active ? "ok" : "off"}">${p.active ? (p.ending ? "Ending" : "Active") : "Off"}</span>${p.status && p.status !== "active" ? ` <span class="muted">${esc(p.status)}</span>` : ""}</td>
    <td>${p.since ? esc(niceDate(String(p.since).slice(0, 10))) : "—"}</td>
    <td>${p.renews ? esc(niceDate(p.renews)) : "—"}</td>
    <td class="num">${p.checksThisMonth}</td><td class="num">${p.checksAllTime}</td>
    <td>${p.lastUse ? esc(niceDate(p.lastUse)) : "—"}</td></tr>`).join("")}</tbody></table></div>`;
  const w = d.waitlist || [];
  box.insertAdjacentHTML("beforeend", `<h3>Outlook.com and Hotmail waiting list (${w.length})</h3><p class="muted">${d.outlookCom ? "Outlook.com sign-up is switched on." : "Outlook.com and Hotmail aren't supported yet, so those addresses join this list instead of paying. Email them when it's ready."}</p>${w.length ? `<ul>${w.map((x) => `<li>${esc(x.email)} <span class="muted">${esc(String(x.at || "").slice(0, 10))}</span></li>`).join("")}</ul>` : ""}`);
}
async function loadComps() { const d = await api("/api/office/comp"); if (d.error) { $("cp_list").textContent = d.error; return; } renderComps(d.comps || []); }
$("pc_dur").addEventListener("change", () => { $("pc_monthsL").hidden = $("pc_dur").value !== "repeating"; });
$("pc_lock").addEventListener("change", () => { const v = $("pc_lock").value; $("pc_lockL").hidden = v === "any"; $("pc_lockT").textContent = v === "domain" ? "Domain (like loansbyalan.com)" : "Email address"; });
$("pc_uses").addEventListener("change", () => { $("pc_maxL").hidden = $("pc_uses").value !== "many"; });
$("pc_go").addEventListener("click", async () => {
  $("pc_msg").textContent = "Creating…";
  const uses = $("pc_uses").value;
  const d = await api("/api/office/promos", { action: "create", code: $("pc_code").value, value: $("pc_value").value, kind: $("pc_kind").value, duration: $("pc_dur").value,
    months: $("pc_months").value, plan: $("pc_plan").value, lock: $("pc_lock").value, lockValue: $("pc_lockV").value,
    uses, max: uses === "many" ? $("pc_max").value : "", expires: $("pc_exp").value, note: $("pc_note").value, firstTime: $("pc_first").checked });
  if (d.error) { $("pc_msg").textContent = d.error; return; }
  $("pc_msg").textContent = `Created ${d.code.code}: ${d.code.text}, ${d.code.who}.`; $("pc_code").value = ""; $("pc_note").value = ""; $("pc_lockV").value = "";
  renderCodes(d.codes || []); openSend(d.code.code);
});
$("ps_x").addEventListener("click", () => { $("pc_send").hidden = true; sending = null; });
$("ps_go").addEventListener("click", async () => {
  if (!sending) return;
  $("ps_msg").textContent = "Sending…"; $("ps_go").disabled = true;
  const d = await api("/api/office/promos", { action: "send", code: sending, to: $("ps_to").value, name: $("ps_name").value, note: $("ps_note").value });
  $("ps_go").disabled = false;
  if (d.error) { $("ps_msg").textContent = d.error; return; }
  $("ps_msg").textContent = `Sent to ${$("ps_to").value.trim()}.`; renderCodes(d.codes || []);
});
$("cp_go").addEventListener("click", async () => {
  $("cp_msg").textContent = "Saving…";
  const d = await api("/api/office/comp", { email: $("cp_email").value, note: $("cp_note").value, give: true, welcome: $("cp_mail").checked });
  if (d.error) { $("cp_msg").textContent = d.error; return; }
  $("cp_msg").textContent = `Done: ${$("cp_email").value.trim()} has it free${d.mailed ? " and we've emailed them" : ""}.`; $("cp_email").value = ""; $("cp_note").value = ""; renderComps(d.comps || []);
});
init().catch((e) => { $("status").textContent = "Couldn't start: " + e.message; });
