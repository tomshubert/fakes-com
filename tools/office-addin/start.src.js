// inbox.fakes.com/start?t=... : the personal page behind every link in our sign-up emails (lib/flow.js).
// What it shows depends on who the link belongs to (the person signing up, or their Global Admin) and how far
// along they are: choose admin / not admin -> approval -> price and payment -> all set.
import { PublicClientApplication } from "@azure/msal-browser";
import { openReferral } from "./refer-ui.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
const money = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const q = new URLSearchParams(location.search);
const T = q.get("t") || "";
const GRAPH = ["https://graph.microsoft.com/RoleManagement.ReadWrite.Directory"];
let S = null, pca = null;

const api = (body, token) => fetch("/api/office/flow", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify({ t: T, ...body }) })
  .then(async (r) => { const t = await r.text(); try { return JSON.parse(t); } catch { return { error: `Something went wrong (code ${r.status}). Please try again in a minute, or email hello@fakes.com.` }; } })
  .catch(() => ({ error: "We couldn't reach Fakes.com. Check your connection and try again." }));
function view(html, h1) { $("view").innerHTML = html; if (h1) $("h1").textContent = h1; const f = $("view").querySelector("h2,button,a.btn"); }
const wait = (text) => `<div class="wait" role="status"><span class="spin" aria-hidden="true"></span><span>${text}</span></div>`;
function cleanUrl() { history.replaceState(null, "", "/start?t=" + T); }

async function init() {
  view(wait("Loading…"));
  if (!/^[0-9a-f]{36}$/.test(T)) return view(`<p>This link isn't complete. Please open it straight from your email, or <a href="/">start again</a>.</p>`);
  S = await api({ action: "state" });
  if (S.error) return view(`<p>${esc(S.error)}</p><p><a class="btn" href="/">Start again</a></p>`);
  if (q.get("paid")) return activate(q.get("paid"));
  if (q.get("consent")) return afterConsent();
  if (q.get("notapproved")) { cleanUrl(); return render(`<p class="msg">The approval wasn't completed on Microsoft's page. You can try again below.</p>`); }
  if (q.get("canceled")) { cleanUrl(); }
  render();
}

function render(extra = "") {
  const d = S.domain;
  if (S.test && !extra.includes("TEST RUN")) extra = `<p class="note"><b>TEST RUN.</b> Emails go to hello@fakes.com only${S.kind === "google" ? "" : S.test.everyone ? "; the button installs for everyone in this tenant" : `; the button installs for ${esc(S.test.showTo)} only`}.</p>` + extra;
  if (S.role === "admin") return renderAdmin(extra);
  switch (S.stage) {
    case "verified":
      return view(`${extra}<p class="label">Step 1 of 3</p><h2>You and your domain have been verified</h2>
        <p><b>${esc(S.email)}</b> is confirmed, and <b>${esc(d)}</b> uses Microsoft 365. Let's continue the subscription.</p>
        <p>The service needs a one-time approval from your organization's Microsoft 365 <b>Global Administrator</b>. Which is you?</p>
        <div class="paths">
          <button type="button" class="btn big" id="iam">I am the Global Administrator for ${esc(d)}</button>
          <button type="button" class="btn big" id="iamnot">I am NOT the Global Administrator for ${esc(d)}</button>
        </div>
        <p class="muted">Not sure? Choose "I am NOT". We'll ask your admin for you.</p>`, "Let's continue your subscription")
        || wireChoices();
    case "admin-asked":
      return view(`${extra}<h2>We've asked ${esc(S.admin.name)} to approve</h2>
        <p>We emailed <b>${esc(S.admin.email)}</b> your note. As soon as they approve, we'll email you a link to finish your subscription. Nothing is charged until then.</p>
        <p class="muted">Sent it to the wrong person? <button type="button" class="linkish" id="askAgain">Ask someone else</button></p>`, "Waiting for your admin") || wireAskAgain();
    case "review":
      return view(`${extra}<h2>We're checking your request</h2><p>${esc(S.admin.email)} isn't in the same Microsoft 365 organization as you, so Fakes.com is checking the request before anything is sent. We'll be in touch, usually within one business day.</p>`, "Request received");
    case "declined":
      return view(`<h2>Your admin said no thanks</h2><p>${esc(S.admin ? S.admin.name : "Your admin")} decided not to approve the service, so we won't contact them again. You can still check any suspicious message for free at <a href="https://fakes.com/check">fakes.com/check</a>.</p>`, "Not approved");
    case "approved":
    case "paid":
      return quote(extra);
    default:
      return view(`<p>Please open the link from your email to continue.</p>`);
  }
}
function wireChoices() {
  $("iam").addEventListener("click", () => { location.href = S.consentUrl; });
  $("iamnot").addEventListener("click", openAsk);
}
function wireAskAgain() { $("askAgain").addEventListener("click", openAsk); }

// ----- "I am NOT the Global Admin": the note to the admin, previewed live -----
function note() {
  const me = $("a_me").value.trim() || "[your name]", title = $("a_title").value.trim(), phone = $("a_phone").value.trim();
  const admin = $("a_admin").value.trim() || "[admin's name]";
  const contact = [phone ? `call me at <b>${esc(phone)}</b>` : "", `email me at <b>${esc(S.email)}</b>`].filter(Boolean).join(" or ");
  return `<p>Hello ${esc(admin)},</p><p>This is <b>${esc(me)}</b>${title ? ` (${esc(title)})` : ""}. I'd like our company to start using Fakes.com's <b>Check with Fakes</b> service: a button in Outlook that lets any of us check a suspicious email with one click and get a plain-English answer about whether it's a scam.</p>
    <p>You'll only be asked to <b>approve</b> the service for our Microsoft 365. Once you do, I'll get a follow-up email from Fakes.com to finish the subscription and enter a payment method.</p>
    <p>Please ${contact} if you have any questions before approving this. Any wise person would check first, since an email like this could be a fake.</p><p>Thank you,<br>${esc(me)}</p>`;
}
function openAsk() {
  const d = $("askDlg");
  if (S.requester) { $("a_me").value = S.requester.name || ""; $("a_title").value = S.requester.title || ""; $("a_phone").value = S.requester.phone || ""; }
  if (S.admin) { $("a_admin").value = S.admin.name || ""; $("a_adminEmail").value = S.admin.email || ""; }
  $("preview").innerHTML = note(); $("askMsg").textContent = "";
  d.showModal(); $("a_me").focus();
}
for (const id of ["a_me", "a_title", "a_phone", "a_admin"]) $(id).addEventListener("input", () => { $("preview").innerHTML = note(); });
$("askClose").addEventListener("click", () => $("askDlg").close());
$("askForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = { action: "askadmin", me: { name: $("a_me").value, title: $("a_title").value, phone: $("a_phone").value }, admin: { name: $("a_admin").value, email: $("a_adminEmail").value } };
  if (!body.me.name.trim() || !body.admin.name.trim() || !body.admin.email.includes("@")) { $("askMsg").textContent = "Please fill in your name and your admin's name and email."; return; }
  $("askSend").disabled = true; $("askMsg").textContent = "Sending…";
  const r = await api(body);
  $("askSend").disabled = false;
  if (r.error) { $("askMsg").textContent = r.error; return; }
  $("askDlg").close();
  S = await api({ action: "state" });
  render(r.review ? "" : `<p class="note">Thank you! Your note is on its way. We'll email you as soon as ${esc(S.admin.name)} approves, so you can finish your subscription.</p>`);
});

// ----- The Global Admin's view -----
function renderAdmin(extra = "") {
  const who = S.requester ? esc(S.requester.name) : esc(S.email);
  if (S.stage === "approved" || S.stage === "paid")
    return view(`${extra}<h2>Thank you, it's approved</h2><p>We've let ${who} know so they can finish the subscription. You don't need to do anything else.</p><p class="muted">You can remove Fakes.com from your Microsoft 365 at any time: in the Microsoft Entra admin center, open Enterprise applications, choose Fakes.com Check and click Delete.</p>`, "Approved");
  if (S.stage === "declined")
    return view(`<h2>You said no thanks</h2><p>We've let ${who} know, and we won't contact you about this again.</p>`, "Not approved");
  view(`${extra}<p class="label">Approval requested</p><h2>${who} asked you to approve Check with Fakes</h2>
    <div class="note">${(S.note || []).map((p) => `<p>${p}</p>`).join("")}</div>
    <h3>What approving does</h3>
    <ul><li>You sign in on Microsoft's own page with a Global Administrator account for ${esc(S.domain)} (it doesn't need to match the address this came to; we never see your password) and approve the <b>Fakes.com Check</b> app.</li>
    <li>The app gets the Exchange rights it needs to add the Check with Fakes button to Outlook for everyone, and to count your mailboxes for billing.</li>
    <li>${who} then finishes the subscription and pays. Nothing is charged to you.</li>
    <li>You can remove the app at any time, in one click, from your Microsoft Entra admin center.</li></ul>
    <p class="paths"><button type="button" class="btn big" id="approve">Approve for ${esc(S.domain)}</button> <button type="button" class="btn ghost" id="decline">No thanks</button></p>
    <div id="declineBox" hidden class="note"><p>Say no thanks? We'll let ${who} know, and we won't send you this request again.</p><p><button type="button" class="btn" id="declineYes">Yes, no thanks</button> <button type="button" class="btn ghost" id="declineNo">Go back</button></p></div>
    <p class="msg" id="aMsg" role="status"></p>`, "Approval requested");
  $("approve").addEventListener("click", () => { location.href = S.consentUrl; });
  $("decline").addEventListener("click", () => { $("declineBox").hidden = false; $("declineYes").focus(); });
  $("declineNo").addEventListener("click", () => { $("declineBox").hidden = true; });
  $("declineYes").addEventListener("click", async () => {
    const r = await api({ action: "decline" });
    if (r.error) { $("aMsg").textContent = r.error; return; }
    S = await api({ action: "state" }); render();
  });
}

// ----- Back from Microsoft's approval page: one sign-in so we can give our app its Exchange role -----
async function getPca() {
  if (pca) return pca;
  const cfg = await (await fetch("/api/office/config", { cache: "no-store" })).json();
  pca = new PublicClientApplication({ auth: { clientId: cfg.clientId, authority: `https://login.microsoftonline.com/${S.tid}`, redirectUri: location.origin + "/office/admin" }, cache: { cacheLocation: "sessionStorage" } });
  await pca.initialize();
  return pca;
}
function afterConsent() {
  cleanUrl();
  view(`<p class="label">Almost done</p><h2>Microsoft has approved the app</h2>
    <p>One last step: sign in once more as the Global Administrator so we can finish setting up permissions for ${esc(S.domain)}.</p>
    <p><button type="button" class="btn big" id="finishApprove">Sign in to finish approval</button></p><p class="msg" id="fMsg" role="status"></p>`, "Finish approval");
  $("finishApprove").addEventListener("click", finishApprove);
}
// What the admin reads while we keep checking with Microsoft: plain about what's happening, with a wink at what
// we do for a living (Tom asked for our own wording with a double meaning, Dec 23, 2026).
const WAIT_STEPS = [
  "Checking that Microsoft's approval is the real thing. We never take anyone's word for it, not even Microsoft's.",
  "Still verifying. Trust, but verify: it's kind of our whole thing.",
  "Microsoft is taking its time. Unlike a scammer, we'd never rush you.",
  "Looking closer… (it's in our motto). Microsoft usually finishes within a minute or two.",
  "Almost there. Real approvals take a moment. Only fake ones are instant.",
];
async function finishApprove() {
  const btn = $("finishApprove"), msg = $("fMsg");
  btn.disabled = true; msg.textContent = "Signing in…";
  let tok;
  try { const p = await getPca(); const r = await p.loginPopup({ scopes: GRAPH, prompt: "select_account" }); tok = r.accessToken; }
  catch (e) { btn.disabled = false; msg.textContent = e && e.errorCode === "user_cancelled" ? "Sign-in was closed before it finished." : "Sign-in didn't finish: " + esc((e && (e.errorMessage || e.message)) || e).slice(0, 160); return; }
  // Right after approval Microsoft can take a minute or two to catch up (Dec 23, 2026). Keep the spinner up and
  // retry quietly for about 2 minutes while the server answers "not ready yet" (retry), then show what it said.
  btn.hidden = true;
  msg.innerHTML = wait("Setting up Check with Fakes in your Microsoft 365…");
  let r, tries = 0;
  const started = Date.now();
  for (;;) {
    r = await api({ action: "approve" }, tok);
    tries++;
    if (!r.error || !r.retry || r.notAdmin || Date.now() - started > 120000) break;
    msg.innerHTML = wait(WAIT_STEPS[Math.min(tries - 1, WAIT_STEPS.length - 1)]) + `<p class="note">Nothing for you to do: we're checking with Microsoft in the background and this page will update on its own. Please keep it open.</p>`;
    await new Promise((res) => setTimeout(res, 10000));
  }
  btn.hidden = false; btn.disabled = false;
  if (r.error) {
    if (r.notAdmin && S.role === "requester") {
      view(`<h2>That account isn't a Global Administrator</h2><p>No problem: we'll ask your Global Admin for you.</p><p><button type="button" class="btn big" id="askNow">Ask my Global Admin</button></p>`, "Let's ask your admin");
      $("askNow").addEventListener("click", openAsk); return;
    }
    msg.textContent = r.error; return;
  }
  S = await api({ action: "state" });
  if (S.role === "admin") return render();
  quote(`<p class="note">Approved. Now let's set up your subscription.</p>`);
}


// ----- Coupon code (lib/promos.js): shown on every price step -----
let PROMO = null; // { code, text } when one is applied, { code, error } when the remembered one no longer works
function codeBox() {
  const on = PROMO && !PROMO.error;
  return `<div class="codebox"><p id="codeShow" role="status">${on ? `<b>Code ${esc(PROMO.code)}:</b> ${esc(PROMO.text)}. <button type="button" class="btn" id="codeRm">Remove</button>` : ""}</p>
    <details id="codeD"${PROMO && PROMO.error ? " open" : ""}${on ? " hidden" : ""}><summary>Have a code?</summary>
    <p><label for="codeIn">Code</label> <input id="codeIn" type="text" maxlength="30" autocomplete="off" style="text-transform:uppercase;width:12em" value="${PROMO ? esc(PROMO.code) : ""}"> <button type="button" class="btn" id="codeGo">Apply</button></p>
    <p class="msg" id="codeMsg" role="status">${PROMO && PROMO.error ? esc(PROMO.error) : ""}</p></details></div>`;
}
function wireCode() {
  const redraw = () => { const box = document.querySelector(".codebox"); if (box) { box.outerHTML = codeBox(); wireCode(); } };
  const go = async () => {
    const r = await api({ action: "code", code: $("codeIn").value, plan: PLAN.plan });
    if (r.error) { $("codeMsg").textContent = r.error; return; }
    PROMO = r.cleared ? null : { code: r.code, text: r.text }; redraw();
  };
  if ($("codeGo")) { $("codeGo").addEventListener("click", go); $("codeIn").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } }); }
  if ($("codeRm")) $("codeRm").addEventListener("click", async () => { await api({ action: "code", code: "" }); PROMO = null; redraw(); });
}

// ----- Price and payment (the person signing up) -----
let tries = 0;
// 1-4 mailboxes: choose Personal ($25 per chosen person per year) or Enterprise (everyone, monthly, 5-user minimum).
let planPicked = false, PLAN = { plan: "enterprise", people: null };
function pickPlan(r, extra) {
  const k = r.quote, p = r.personal;
  view(`${extra}<p class="label">Step 3 of 3</p><h2>Choose your plan</h2>
    <p>We found <b>${k.users}</b> Microsoft 365 ${k.users === 1 ? "mailbox" : "mailboxes"} at <b>${esc(r.org)}</b>.</p>
    <div class="plans">
      <section class="plan" aria-labelledby="pPers"><h3 id="pPers">Personal</h3>
        <p class="big"><b>${money(p.price)}</b> per person per year</p>
        <p>Cover only the people you choose (up to 4). A 1-year subscription that renews automatically each year until you cancel.</p>
        <fieldset><legend>Who's covered?</legend>${p.mailboxes.map((m, i) => `<label class="check"><input type="checkbox" name="ppl" value="${esc(m.email)}" id="ppl${i}"${p.mailboxes.length === 1 ? " checked" : ""}> <span>${m.name ? `${esc(m.name)} <span class="muted">${esc(m.email)}</span>` : esc(m.email)}</span></label>`).join("")}</fieldset>
        <p class="muted" id="pplTotal"></p>
        <p><button type="button" class="btn big" id="choosePers">Choose Personal</button></p></section>
      <section class="plan" aria-labelledby="pEnt"><h3 id="pEnt">Enterprise</h3>
        <p class="big"><b>${money(k.monthly)}</b> a month</p>
        <p>Everyone at ${esc(r.org)}, now and as you grow. ${money(k.rate)} per user per month, ${k.minUsers}-user minimum. Billed monthly, cancel any time.</p>
        <p><button type="button" class="btn big" id="chooseEnt">Choose Enterprise</button></p></section>
    </div>
    <p class="muted">${r.tax ? "Plus sales tax where it applies. " : ""}If your organization grows to 5 or more mailboxes, Personal moves to Enterprise at its renewal, with at least 30 days' notice.</p>
    <p class="msg" id="planMsg" role="status"></p>`, "Choose your plan");
  const sum = () => { const n = document.querySelectorAll('input[name="ppl"]:checked').length; $("pplTotal").textContent = n ? `${n} ${n === 1 ? "person" : "people"}: ${money(n * p.price)} a year.` : ""; };
  document.querySelectorAll('input[name="ppl"]').forEach((x) => x.addEventListener("change", sum)); sum();
  $("chooseEnt").addEventListener("click", () => { planPicked = true; PLAN = { plan: "enterprise", people: null }; quote(extra); });
  $("choosePers").addEventListener("click", () => {
    const people = [...document.querySelectorAll('input[name="ppl"]:checked')].map((x) => x.value);
    if (!people.length) { $("planMsg").textContent = "Tick at least one person to cover."; return; }
    planPicked = true; PLAN = { plan: "personal", people }; personalPrice(r, extra);
  });
}
function personalPrice(r, extra) {
  const p = r.personal, n = PLAN.people.length;
  const names = PLAN.people.map((e) => { const m = p.mailboxes.find((x) => x.email === e); return m && m.name ? `${m.name} (${e})` : e; });
  view(`${extra}<p class="label">Step 3 of 3</p><h2>Personal plan for ${esc(r.org)}</h2>
    <table class="price"><tbody>
    <tr><th scope="row">Covered</th><td>${names.map(esc).join("<br>")}</td></tr>
    <tr><th scope="row">Yearly</th><td>${n} × ${money(p.price)} = <b>${money(n * p.price)}</b></td></tr>
    <tr><th scope="row">Today</th><td><b>${money(n * p.price)}</b> for the first year</td></tr>
    </tbody></table>
    <div class="note"><p><b>This is a 1-year subscription that renews automatically.</b> You're charged ${money(n * p.price)}${r.tax ? " plus any sales tax" : ""} today and again every year on this date (${money(p.price)} for each person covered then) until you cancel. We'll email a reminder before each renewal. Cancel any time before the renewal date on your account page and you won't be charged again; the year you've paid for isn't refunded.</p></div>
    <p class="muted">Card only. You can add people later (up to 4).</p>
    ${r.mode === "test" ? `<p class="note">Test mode: no real card is charged.</p>` : ""}
    ${codeBox()}
    <label class="check"><input type="checkbox" id="renew"> <span>I understand this is a 1-year subscription that renews automatically each year at ${money(p.price)} per person${r.tax ? " plus any sales tax" : ""} until I cancel.</span></label>
    <label class="check"><input type="checkbox" id="accept"> <span>I'm authorized to buy this for my organization and I accept the <a href="/terms">terms</a>, including fair use (50 checks per person a month, shared).</span></label>
    <p><button type="button" class="btn big" id="pay">Continue to payment</button> <button type="button" class="btn" id="back">Back</button></p>
    <p class="muted">You pay on Stripe's secure page. Fakes.com never sees your card details.</p>
    <p class="msg" id="payMsg" role="status"></p>`, "Finish your subscription");
  $("pay").addEventListener("click", () => startPay(r));
  $("back").addEventListener("click", () => { planPicked = false; quote(extra); });
  wireCode();
}
async function quote(extra = "") {
  if (S.kind === "google") return quoteGoogle(extra);
  view(`${extra}<p class="label">Step 3 of 3</p><h2>Your price</h2>${wait("Counting your Microsoft 365 mailboxes…")}`, "Finish your subscription");
  const r = await api({ action: "quote" });
  if (r.error) {
    if (r.retry && tries++ < 45) { view(`${extra}<h2>Your price</h2>${wait("Microsoft is still finishing the approval. This can take a few minutes; please keep this page open and we'll continue automatically.")}<p class="muted">You can also close this page and come back later with the link in your email.</p>`); setTimeout(() => quote(extra), 20000); return; }
    return view(`${extra}<h2>Your price</h2><p class="msg">${esc(r.error)}</p><p><button type="button" class="btn" onclick="location.reload()">Try again</button></p>`);
  }
  if (r.paid || S.clientActive) return allSet({ org: r.org });
  if (r.promo !== undefined) PROMO = r.promo;
  const k = r.quote;
  if (k.users && r.personal && !planPicked) return pickPlan(r, extra);
  if (!k.users) return view(`<h2>No Microsoft 365 mailboxes found</h2><p>We didn't find any Microsoft 365 (Exchange Online) mailboxes in <b>${esc(r.org)}</b>. The Check with Fakes button works in Outlook with Microsoft 365 email, so there's nothing to install it on yet. Questions: <b>hello@fakes.com</b>.</p>`);
  view(`${extra}<p class="label">Step 3 of 3</p><h2>Enterprise for ${esc(r.org)}</h2>
    <table class="price"><tbody>
    <tr><th scope="row">User mailboxes found</th><td>${k.users}</td></tr>
    <tr><th scope="row">Billed users</th><td>${k.billed}${k.users < k.minUsers ? ` <span class="muted">(${k.minUsers}-user minimum)</span>` : ""}</td></tr>
    <tr><th scope="row">Monthly, from ${esc(k.renewsOn)}</th><td>${k.billed} × ${money(k.rate)} = <b>${money(k.monthly)}</b></td></tr>
    <tr><th scope="row">Today, for the rest of this month</th><td>about <b>${money(k.firstCharge)}</b> <span class="muted">(${k.daysLeft} of ${k.daysInMonth} days)</span></td></tr>
    </tbody></table>
    <p class="muted">${r.tax ? "Plus sales tax where it applies. " : ""}Pay from a bank account (ACH) or by card.${r.cardFee ? ` ${r.cardFee.from > new Date().toISOString().slice(0, 10) ? `Paying by credit card adds a ${r.cardFee.percent}% card fee to each monthly bill from ${esc(new Date(r.cardFee.from + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }))}, shown as its own line.` : `Paying by credit card adds a card fee of up to 3% to every charge, including today's: the fee on today's charge is added to your first monthly bill, and each monthly bill has its own fee line.`} There's no fee for bank accounts (ACH), debit or prepaid cards.` : ""}</p>
    ${k.users > 50 ? `<p class="note">More than 50 users? Email <b>hello@fakes.com</b> for a quote before you sign up.</p>` : ""}
    ${r.mode === "test" ? `<p class="note">Test mode: no real card is charged. Use Stripe's test card 4242 4242 4242 4242.</p>` : ""}
    ${codeBox()}
    <label class="check"><input type="checkbox" id="accept"> <span>I'm authorized to buy this for my organization and I accept the <a href="/terms">terms</a>, including fair use (40 checks per user a month, shared by everyone).</span></label>
    <p><button type="button" class="btn big" id="pay">Continue to payment</button></p>
    <p class="muted">You pay on Stripe's secure page. Fakes.com never sees your card or bank details.</p>
    <p class="msg" id="payMsg" role="status"></p>`, "Finish your subscription");
  $("pay").addEventListener("click", () => startPay(r));
  wireCode();
  if (S.test && S.test.everyone) {
    $("pay").insertAdjacentHTML("afterend", ` <button type="button" class="btn big" id="free">Finish test setup (no charge)</button>`);
    $("free").addEventListener("click", () => activate(null));
  }
}
async function startPay(r, before) {
    if ($("renew") && !$("renew").checked) { $("payMsg").textContent = "Please tick the box to confirm you understand it renews every year."; $("renew").focus(); return; }
    if (!$("accept").checked) { $("payMsg").textContent = "Please tick the box to accept the terms."; $("accept").focus(); return; }
    if (before && !(await before())) return;
    $("pay").disabled = true; $("payMsg").textContent = "Opening secure payment…";
    if (r.pk) { try { await payInPopup(r.pk); $("pay").disabled = false; $("payMsg").textContent = ""; return; } catch (e) { /* fall back to Stripe's own page */ } }
    const c = await api({ action: "checkout", accept: true, ...PLAN });
    if (c.error || !c.url) { $("pay").disabled = false; $("payMsg").textContent = c.error || "Couldn't start the payment."; return; }
    location.href = c.url;
}

// Google Workspace offices: they say how many people will use it (5-user minimum); it goes up on its own if
// more people use the button. Their Google admin installs the add-on after payment.
async function quoteGoogle(extra = "") {
  view(`${extra}<h2>Your price</h2>${wait("Loading…")}`, "Finish your subscription");
  const r = await api({ action: "quote" });
  if (r.error) return view(`${extra}<h2>Your price</h2><p class="msg">${esc(r.error)}</p><p><button type="button" class="btn" onclick="location.reload()">Try again</button></p>`);
  if (r.paid || S.clientActive) return allSet({ org: r.org, install: "google" });
  if (r.promo !== undefined) PROMO = r.promo;
  const k = r.quote;
  view(`${extra}<p class="label">Step 2 of 2</p><h2>Your price</h2>
    <p><b>${esc(S.email)}</b> is confirmed, and <b>${esc(r.domain)}</b> uses Google Workspace. The <b>Check with Fakes</b> button will work in Gmail for everyone at ${esc(r.domain)}.</p>
    <p><label for="g_org"><b>Company name</b></label><br><input id="g_org" type="text" maxlength="120" autocomplete="organization" value="${esc(r.org)}" required></p>
    <p><label for="g_users"><b>How many people will use it?</b></label><br><input id="g_users" type="number" min="1" max="500" step="1" inputmode="numeric" value="${r.users}" style="width:7em" required>
    <br><span class="muted">${k.minUsers}-user minimum. If more people than this use the button in a month, your count goes up to match from the next bill.</span></p>
    <table class="price"><tbody id="g_tbl"></tbody></table>
    <p class="muted">${r.tax ? "Plus sales tax where it applies. " : ""}Pay from a bank account (ACH) or by card.${r.cardFee ? ` ${r.cardFee.from > new Date().toISOString().slice(0, 10) ? `Paying by credit card adds a ${r.cardFee.percent}% card fee to each monthly bill from ${esc(new Date(r.cardFee.from + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }))}, shown as its own line.` : `Paying by credit card adds a card fee of up to 3% to every charge, including today's: the fee on today's charge is added to your first monthly bill, and each monthly bill has its own fee line.`} There's no fee for bank accounts (ACH), debit or prepaid cards.` : ""}</p>
    ${r.mode === "test" ? `<p class="note">Test mode: no real card is charged. Use Stripe's test card 4242 4242 4242 4242.</p>` : ""}
    ${codeBox()}
    <label class="check"><input type="checkbox" id="accept"> <span>I'm authorized to buy this for my organization and I accept the <a href="/terms">terms</a>, including fair use (40 checks per user a month, shared by everyone).</span></label>
    <p><button type="button" class="btn big" id="pay">Continue to payment</button></p>
    <p class="muted">You pay on Stripe's secure page. Fakes.com never sees your card or bank details.</p>
    <p class="msg" id="payMsg" role="status"></p>`, "Finish your subscription");
  const table = () => {
    const n = Math.max(1, Math.floor(Number($("g_users").value) || 0)), billed = Math.max(n, k.minUsers), monthly = billed * k.rate;
    $("g_tbl").innerHTML = `<tr><th scope="row">Billed users</th><td>${billed}${n < k.minUsers ? ` <span class="muted">(${k.minUsers}-user minimum)</span>` : ""}</td></tr>
      <tr><th scope="row">Monthly, from ${esc(k.renewsOn)}</th><td>${billed} × ${money(k.rate)} = <b>${money(monthly)}</b></td></tr>
      <tr><th scope="row">Today, for the rest of this month</th><td>about <b>${money(Math.round(monthly * k.daysLeft / k.daysInMonth * 100) / 100)}</b> <span class="muted">(${k.daysLeft} of ${k.daysInMonth} days)</span></td></tr>`;
  };
  table(); $("g_users").addEventListener("input", table);
  wireCode();
  $("pay").addEventListener("click", () => startPay(r, async () => {
    const org = $("g_org").value.trim(), users = Math.floor(Number($("g_users").value));
    if (!org) { $("payMsg").textContent = "Please enter your company's name."; $("g_org").focus(); return false; }
    if (!(users >= 1 && users <= 500)) { $("payMsg").textContent = "Please enter how many people will use it (1 to 500)."; $("g_users").focus(); return false; }
    const q2 = await api({ action: "quote", users, org });
    if (q2.error) { $("payMsg").textContent = q2.error; return false; }
    return true;
  }));
}

// Stripe's checkout inside a pop-up on our page (Stripe.js embedded checkout). When the payment is done,
// Stripe sends the page to our return address (?paid=<session>), which finishes setup as before.
let stripeJs;
function loadStripe() {
  if (window.Stripe) return Promise.resolve();
  return stripeJs || (stripeJs = new Promise((ok, no) => { const s = document.createElement("script"); s.src = "https://js.stripe.com/v3/"; s.onload = ok; s.onerror = () => { stripeJs = null; no(new Error("Stripe didn't load")); }; document.head.appendChild(s); }));
}
async function payInPopup(pk) {
  await loadStripe();
  const c = await api({ action: "checkout", accept: true, embedded: true, ...PLAN });
  if (c.error) { $("payMsg").textContent = c.error; throw new Error(c.error); }
  if (!c.clientSecret) throw new Error("no client secret");
  const dlg = $("payDlg"), box = $("payBox");
  box.innerHTML = "";
  const checkout = await window.Stripe(pk).initEmbeddedCheckout({ fetchClientSecret: async () => c.clientSecret });
  checkout.mount(box);
  const done = () => { try { checkout.destroy(); } catch {} };
  $("payClose").onclick = () => { dlg.close(); };
  dlg.addEventListener("close", done, { once: true });
  dlg.showModal();
}

async function activate(session) {
  view(`<h2>Finishing setup</h2>${wait(S.kind === "google" ? "Finishing your subscription…" : "Installing the button for everyone in your organization…")}`, "Almost there");
  const r = await api(session ? { action: "activate", session } : { action: "testfree" });
  cleanUrl();
  if (r.error) return view(`<h2>One moment</h2><p class="msg">${esc(r.error)}</p><p><button type="button" class="btn" onclick="location.reload()">Try again</button></p>`);
  allSet(r);
}
function allSet(r) {
  if (S.kind === "google") {
    const url = r.installUrl;
    view(`<p><b>${esc(r.org || S.org || S.domain)}</b> is subscribed. A welcome email with your account link is on its way to <b>${esc(S.email)}</b>.</p>
      <h2>Last step: add it to Gmail</h2>
      ${url ? `<p>Your Google Workspace admin installs it once for everyone (about a minute): open the install page, click <b>Install</b>, choose <b>Everyone at your organization</b> and click <b>Allow</b>.</p>
        <p><a class="btn big" href="${esc(url)}" target="_blank" rel="noopener">Open the install page</a></p>
        <p class="muted">Not the admin? Send them this link: <b>${esc(url)}</b></p>`
      : `<p>We'll email you the install link for your Google Workspace admin within one business day. Installing takes them about a minute.</p>`}
      <p>The button appears in Gmail's right-hand side panel (the shield icon). See your subscription, update your card or cancel any time at <a href="/account?t=${T}">your account page</a>.</p>`, "You're all set");
    return;
  }
  view(`<p><b>${esc(r.org || S.org || S.domain)}</b> is subscribed. A welcome email with your account link is on its way to <b>${esc(S.email)}</b>.</p>
    ${r.install === "failed" ? `<p class="note">We couldn't install the button automatically just now (${esc(r.note)}). We'll sort it out; email hello@fakes.com if it hasn't appeared within a day.</p>` : (r.plan === "personal" ? `<p>The <b>Check with Fakes</b> button is being added to Outlook. It checks emails for the people you chose; you can change who's covered (up to 4) on your account page. Microsoft can take up to 24 hours to show it, and you may need to restart Outlook.</p>` : `<p>The <b>Check with Fakes</b> button is being added to Outlook for ${S.test && S.test.showTo && !S.test.everyone ? `<b>${esc(S.test.showTo)}</b> only (test run)` : "everyone"}. Microsoft can take up to 24 hours to show it, and people may need to restart Outlook.</p>`)}
    <p>See your subscription, update your card or cancel any time at <a href="/account?t=${T}">your account page</a>.</p>
    ${r.refCode ? `<p><b>Know another office that would like this?</b> <button type="button" class="btn ghost" id="refer">Tell another office</button></p>` : ""}`, "You're all set");
  const rb = $("refer");
  if (rb) rb.addEventListener("click", () => openReferral({ api: (b) => fetch("/api/office/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...b, t: T }) }).then((x) => x.json()), link: `https://inbox.fakes.com/get-started?ref=${r.refCode}` }));
}

// terms open in a window over the page
document.addEventListener("click", async (e) => {
  const a = e.target.closest && e.target.closest("a[href^='/terms']");
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  try {
    const main = new DOMParser().parseFromString(await (await fetch("/terms")).text(), "text/html").querySelector("main");
    $("popBody").innerHTML = main ? main.innerHTML : "";
    $("popBody").querySelectorAll("[data-cfemail]").forEach((el) => { const x = el.getAttribute("data-cfemail"), k = parseInt(x.slice(0, 2), 16); let m = ""; for (let i = 2; i < x.length; i += 2) m += String.fromCharCode(parseInt(x.slice(i, i + 2), 16) ^ k); const b = document.createElement("b"); b.textContent = m; (el.closest("a.__cf_email__") || el).replaceWith(b); });
    const h = $("popBody").querySelector("h1"); if (h) h.id = "popTitle";
  } catch { window.open(a.href, "_blank", "noopener"); return; }
  $("pop").showModal(); $("popClose").focus();
});
$("popClose").addEventListener("click", () => $("pop").close());

init().catch((e) => view(`<p>Something went wrong loading this page: ${esc(e.message)}</p>`));
