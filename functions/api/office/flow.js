// /api/office/flow: the office sign-up journey (see lib/flow.js for the steps). Everything after "begin" is
// authorized by the personal link token (t) from our emails; approving also needs the admin's own Microsoft
// sign-in (Graph token in the Authorization header, used only during that request).
import { TERMS_VERSION } from "../../../lib/terms.js";
import { tenantOf } from "../../../lib/tenant.js";
import { isGoogleWorkspace, isPersonalGmail } from "../../../lib/gworkspace.js";
import { newFlow, saveFlow, byToken, adminTokenFor, log, sendVerify, sendAdminRequest, sendApproved, sendDeclined, sendWelcome, adminNote, START, forRecord } from "../../../lib/flow.js";
import { appToken, appReady, grantExchangeRole } from "../../../lib/apptoken.js";
import { listUserMailboxes, orgName, installForEveryone, claimsOf } from "../../../lib/exchange.js";
import { loadClients, saveClients, pacificToday, PERSONAL_ORG_MAX } from "../../../lib/office-clients.js";
import { stripe, stripeMode } from "../../../lib/stripe.js";
import { quoteFor, createCheckout, createPersonalOrgCheckout, applySubscription, billable, newRefCode, syncCardFee, cardFeeFrom, cardFeeRate, taxOn } from "../../../lib/office-signup.js";
import { addSubscriber } from "../../../lib/subscribe.js";
import { sendMail } from "../../../lib/mail.js";
import { cleanCode, checkCode, recordUse } from "../../../lib/promos.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i;
const clean = (s, n) => String(s || "").replace(/[\r\n\t<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const CLIENT_ID = "cba71fe9-c223-42f6-acc9-d9355b862dbe";

async function flowDiag(env, entry) {
  try {
    const list = JSON.parse((await env.LIMITS.get("flowdiag")) || "[]");
    list.unshift({ at: new Date().toISOString(), ...entry });
    await env.LIMITS.put("flowdiag", JSON.stringify(list.slice(0, 40)), { expirationTtl: 60 * 86400 });
  } catch {}
}
async function bump(env, key, max) {
  const n = Number((await env.LIMITS.get(key)) || 0);
  if (n >= max) return false;
  await env.LIMITS.put(key, String(n + 1), { expirationTtl: 172800 });
  return true;
}
function friendlyApp(e) {
  const m = String((e && e.message) || e);
  if (/AADSTS7000215|invalid_client|secret/i.test(m)) return "Our sign-up system needs attention. Please try again later or email hello@fakes.com.";
  if (e && (e.status === 401 || e.status === 403) || /AADSTS700016|AADSTS65001|unauthorized|access denied|role/i.test(m))
    return "Microsoft is still finishing the approval (it can take a few minutes). Please try again shortly.";
  return "Microsoft 365 answered: " + m.slice(0, 160);
}

export async function onRequestPost({ request, env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const origin = "https://inbox.fakes.com";

  // 1. Start: work email -> Microsoft 365 check -> personal link by email.
  if (b.action === "begin") {
    if (b.website) return json({ ok: true });
    const email = clean(b.email, 254).toLowerCase();
    if (!EMAIL.test(email)) return json({ error: "Please enter your work email address." }, 400);
    const domain = email.split("@")[1];
    // Microsoft 365 offices get the Outlook button; Google Workspace offices (key "g:<domain>") the Gmail one.
    // Mail on Google (MX) wins: a domain can have a Microsoft 365 tenant while its email runs on Gmail.
    let tid = null, kind = "microsoft";
    if (await isGoogleWorkspace(domain)) { tid = "g:" + domain; kind = "google"; }
    else tid = await tenantOf(domain);
    // Personal addresses (Gmail, Outlook.com, Hotmail, ...) go on to the one-person Personal plan (/api/personal begin).
    if (!tid && (isPersonalGmail(domain) || /^(outlook|hotmail|live|msn)\./.test(domain))) return json({ personalAddr: true, email });
    if (!tid) return json({ error: /^(yahoo|aol|icloud|me|mac|ymail|proton|protonmail)\./.test(domain)
      ? "The button works in Gmail and Outlook (including Outlook.com and Hotmail). That address isn't on either, so the button can't be added there. Please use an address you read in Gmail or Outlook."
      : `${domain} doesn't seem to use Microsoft 365 or Google Workspace for email, so the button can't be added there. Please use an address you read in Gmail or Outlook, or email hello@fakes.com.`, notM365: true }, 400);
    const ip = request.headers.get("CF-Connecting-IP") || "?", day = new Date().toISOString().slice(0, 10);
    if (!(await bump(env, `flow:ip:${day}:${ip}`, 5)) || !(await bump(env, `flow:site:${day}`, 100))) return json({ error: "Too many requests today. Please try again tomorrow or email hello@fakes.com." }, 429);
    const clients = await loadClients(env), c = clients[tid];
    if (c && c.blocked) return json({ error: "Sign-up for your organization is restricted. Please email hello@fakes.com.", restricted: true }, 403);
    if (c && c.active) return json({ error: "Your organization already subscribes. To manage it, use the account link from your welcome email, or email hello@fakes.com.", already: true }, 409);
    const rec = await newFlow(env, { email, domain, tid, kind, ref: /^[a-z0-9]{7}$/.test(b.ref || "") ? b.ref : "", newsletter: b.newsletter !== false, ...(cleanCode(b.code) ? { promo: cleanCode(b.code) } : {}) });
    log(rec, "started"); await saveFlow(env, rec);
    try { await sendVerify(env, rec); } catch (e) { console.error("verify mail", e.message); return json({ error: "We couldn't send the email just now. Please try again." }, 503); }
    return json({ ok: true, email, domain, kind });
  }

  const found = await byToken(env, b.t);
  if (!found) return json({ error: "This link has expired or isn't valid. Please start again at inbox.fakes.com.", expired: true }, 404);
  const { rec, role } = found;
  forRecord(rec);
  const clients = await loadClients(env), client = clients[rec.tid];

  // 2. Opening a personal link: where are we?
  if (b.action === "state") {
    if (role === "requester" && rec.stage === "verify") {
      // Google offices need no app approval from us: their admin installs the add-on from Google's Marketplace.
      rec.stage = rec.kind === "google" ? "approved" : "verified"; rec.verifiedAt = new Date().toISOString(); log(rec, "email verified"); await saveFlow(env, rec);
      if (rec.newsletter) await addSubscriber(env, rec.email, "office-start");
    }
    return json({
      role, kind: rec.kind || "microsoft", stage: rec.stage, email: rec.email, domain: rec.domain, tid: rec.tid, mode: stripeMode(env),
      requester: rec.requester || null, admin: rec.admin || null, approvedBy: rec.approvedBy || null,
      org: rec.org || (client && client.name) || null, clientActive: !!(client && client.active && !(rec.test && !client.test)), test: rec.test || null,
      note: role === "admin" && rec.requester ? adminNote(rec, true) : null,
      consentUrl: `https://login.microsoftonline.com/${rec.tid}/adminconsent?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(origin + "/office/admin")}&state=${b.t}`,
    });
  }

  // 3b. Not the admin: send the note to the Global Admin.
  if (b.action === "askadmin") {
    if (role !== "requester") return json({ error: "Bad request." }, 400);
    if (rec.stage === "approved" || rec.stage === "paid") return json({ error: "Your organization is already approved." }, 409);
    const me = { name: clean(b.me && b.me.name, 80), title: clean(b.me && b.me.title, 80), phone: clean(b.me && b.me.phone, 40) };
    const admin = { name: clean(b.admin && b.admin.name, 80), email: clean(b.admin && b.admin.email, 254).toLowerCase() };
    if (!me.name || !admin.name) return json({ error: "Please fill in your name and your admin's name." }, 400);
    if (!EMAIL.test(admin.email)) return json({ error: "Please check your admin's email address." }, 400);
    if (admin.email === rec.email) return json({ error: "That's your own address. Enter your Global Admin's email." }, 400);
    if (await env.LIMITS.get(`invite:declined:${admin.email}`)) return json({ error: "That admin has asked us not to send them requests. Please talk to them directly, or email hello@fakes.com." }, 400);
    if (!(await bump(env, `flow:ask:${rec.id}:${new Date().toISOString().slice(0, 10)}`, 3))) return json({ error: "You've sent this a few times today. Please try again tomorrow." }, 429);
    rec.requester = me; rec.admin = admin;
    // The admin's address can be anywhere: outside IT people often run an office's Microsoft 365 from an
    // unlicensed admin account and use their own email. Approving still needs a Global Admin sign-in in this
    // organization, so the address only decides where the request goes. Each address gets at most 3 a day.
    if (!(await bump(env, `flow:askto:${admin.email}:${new Date().toISOString().slice(0, 10)}`, 3))) return json({ error: "That address has had a few requests today already. Please try again tomorrow." }, 429);
    const inside = (await tenantOf(admin.email.split("@")[1]).catch(() => null)) === rec.tid;
    rec.stage = "admin-asked"; log(rec, `asked ${admin.email} to approve${inside ? "" : " (address outside the organization)"}`); await saveFlow(env, rec);
    const at = await adminTokenFor(env, rec);
    try { await sendAdminRequest(env, rec, at); } catch (e) { console.error("admin mail", e.message); return json({ error: "We couldn't send the email just now. Please try again." }, 503); }
    return json({ ok: true });
  }

  // Admin says no thanks.
  if (b.action === "decline") {
    if (role !== "admin") return json({ error: "Bad request." }, 400);
    if (rec.stage === "approved" || rec.stage === "paid") return json({ error: "This was already approved." }, 409);
    rec.stage = "declined"; rec.declinedAt = new Date().toISOString(); log(rec, "admin declined"); await saveFlow(env, rec);
    if (rec.admin) await env.LIMITS.put(`invite:declined:${rec.admin.email}`, rec.declinedAt, { expirationTtl: 60 * 60 * 24 * 180 });
    await sendDeclined(env, rec).catch(() => {});
    return json({ ok: true });
  }

  // 3. Approve: after Microsoft's approval page, the admin signs in once (Graph) and we give our app its role.
  if (b.action === "approve") {
    // Every try is noted in KV "flowdiag" (domain, steps, Microsoft's answer; no tokens), readable in the console at
    // /api/office/gmaildiag?flow=1, and expected failures answer 4xx JSON (never 5xx, which can come back as a page).
    const steps = [];
    const note = (s) => steps.push(s);
    const done = async (outcome, body, status) => { await flowDiag(env, { domain: rec.domain, role, outcome, steps }); return json(body, status); };
    try {
      const graph = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const cl = claimsOf(graph);
      note(`signed in: ${cl.tid ? (cl.tid.toLowerCase() === rec.tid ? "same org" : "other org") : "no token"}; roles ${(cl.wids || []).length}`);
      if (!cl.tid || cl.tid.toLowerCase() !== rec.tid) return await done("wrong org", { error: `Please sign in with an admin account from ${rec.domain}'s Microsoft 365.` }, 403);
      try { await grantExchangeRole(graph, note); }
      catch (e) {
        const notAdmin = e.status === 403 || /Authorization_RequestDenied|Insufficient privileges/i.test(e.message);
        const wait = e.code === "sp_not_found";
        const error = notAdmin ? "That account isn't a Global Administrator, so it can't approve this."
          : wait ? "Microsoft is still finishing your approval. Please wait a minute, then click the button again."
          : "Microsoft answered: " + e.message.slice(0, 200);
        return await done(notAdmin ? "not admin" : wait ? "not ready" : "graph error", { error, notAdmin, retry: !notAdmin }, notAdmin ? 403 : 424);
      }
      const who = { name: cl.name || "", email: (cl.upn || cl.preferred_username || cl.unique_name || "").toLowerCase(), at: new Date().toISOString() };
      rec.approvedBy = who; rec.stage = "approved"; log(rec, `approved by ${who.email}`); await saveFlow(env, rec);
      if (role === "admin" || who.email !== rec.email) { try { await sendApproved(env, rec); } catch (e) { note("approved email failed: " + String(e.message).slice(0, 80)); } }
      return await done("approved", { ok: true, selfAdmin: role === "requester" }, 200);
    } catch (e) {
      note("crash: " + String((e && e.message) || e).slice(0, 200));
      return await done("crash", { error: "Something went wrong on our side. Please try again in a minute, or email hello@fakes.com.", retry: true }, 409);
    }
  }

  // 4. Price, payment, install: the requester's link only, after approval.
  if (role !== "requester") return json({ error: "Bad request." }, 400);
  if (!["approved", "paid"].includes(rec.stage)) return json({ error: "Your organization hasn't approved the app yet." }, 409);

  // Coupon code on the price step (lib/promos.js). {code, plan}: check it for this person and remember it;
  // {code:""} clears it. The quote answers carry the remembered code too (promo).
  if (b.action === "code") {
    if (!cleanCode(b.code)) { rec.promo = null; await saveFlow(env, rec); return json({ ok: true, cleared: true }); }
    const r = await checkCode(env, b.code, { email: rec.email, plan: b.plan === "personal" ? "personal" : "enterprise" });
    if (r.error) return json({ error: r.error }, 400);
    rec.promo = r.code; await saveFlow(env, rec);
    return json({ ok: true, code: r.code, text: r.text });
  }
  const promoFor = async (plan) => { if (!rec.promo) return null; const r = await checkCode(env, rec.promo, { email: rec.email, plan }); return r.ok ? { code: r.code, text: r.text } : { code: rec.promo, error: r.error }; };

  if (b.action === "quote" && rec.kind === "google") {
    // Google offices choose how many people will use it (5-user minimum); the daily check raises the count
    // if more people than that use the button (lib/office-signup.js recountAll).
    if (b.users != null) { const n = Math.floor(Number(b.users)); if (!(n >= 1 && n <= 500)) return json({ error: "Please enter how many people will use it (1 to 500). More than 500? Email hello@fakes.com." }, 400); rec.users = n; }
    if (b.org != null) rec.org = clean(b.org, 120);
    if (!rec.users) rec.users = 5;
    if (!rec.org) rec.org = "";
    await saveFlow(env, rec);
    return json({ google: true, org: rec.org, domain: rec.domain, users: rec.users, quote: quoteFor(rec.users), mode: stripeMode(env), paid: rec.stage === "paid",
      tax: taxOn(env), pk: env.STRIPE_PUBLISHABLE_KEY || null, cardFee: cardFeeFrom(env) ? { from: cardFeeFrom(env), percent: Math.round(cardFeeRate(rec.users) * 1000) / 10 } : null,
      promo: await promoFor("enterprise") });
  }

  if (b.action === "quote") {
    if (!appReady(env)) return json({ error: "Our sign-up system needs attention. Please try again later." }, 503);
    let boxes, org;
    try { const tok = await appToken(env, rec.tid); [boxes, org] = await Promise.all([listUserMailboxes(tok, rec.tid), orgName(tok, rec.tid)]); }
    catch (e) { console.error("quote", e.status, e.message); return json({ error: friendlyApp(e), retry: true, detail: String(e.message).slice(0, 200) }, 503); }
    const users = boxes.length;
    rec.users = users; rec.org = org || rec.domain;
    // 1-4 mailboxes: they may choose the Personal plan ($25 per chosen person per year) instead of Enterprise.
    rec.mailboxes = users >= 1 && users <= PERSONAL_ORG_MAX ? boxes : null;
    await saveFlow(env, rec);
    return json({ org: rec.org, users, quote: quoteFor(users), mode: stripeMode(env), paid: rec.stage === "paid",
      personal: rec.mailboxes ? { price: 25, mailboxes: rec.mailboxes.map((m) => ({ name: m.name, email: m.email })) } : null,
      tax: taxOn(env), pk: env.STRIPE_PUBLISHABLE_KEY || null, cardFee: cardFeeFrom(env) ? { from: cardFeeFrom(env), percent: Math.round(cardFeeRate(users) * 1000) / 10 } : null,
      promo: await promoFor(null) });
  }

  if (b.action === "checkout") {
    if (!b.accept) return json({ error: "Please read and accept the terms first." }, 400);
    rec.terms = { version: TERMS_VERSION, at: new Date().toISOString() }; // copied to the client record at activation
    if (client && client.active) return json({ error: "Your organization already subscribes." }, 409);
    if (rec.kind === "google" && !rec.org) return json({ error: "Please enter your company's name." }, 400);
    if (!rec.users) return json({ error: "We didn't find any Microsoft 365 mailboxes in your organization, so there's nothing to install the button on yet." }, 400);
    let promo = null;
    if (rec.promo) {
      const r = await checkCode(env, rec.promo, { email: rec.email, plan: b.plan === "personal" ? "personal" : "enterprise" });
      if (r.error) return json({ error: `Code ${rec.promo}: ${r.error} Remove it to continue without it.`, badCode: true }, 400);
      promo = { coupon: r.promo.coupon.id, code: r.code };
    }
    if (b.plan === "personal") {
      if (rec.kind === "google" || !rec.mailboxes) return json({ error: "The Personal plan is for organizations with 1 to 4 mailboxes." }, 400);
      const allowed = new Set(rec.mailboxes.map((m) => m.email));
      const people = [...new Set((Array.isArray(b.people) ? b.people : []).map((e) => String(e).toLowerCase()))].filter((e) => allowed.has(e));
      if (!people.length) return json({ error: "Choose at least one person to cover." }, 400);
      rec.plan = "personal"; rec.people = people; await saveFlow(env, rec);
      let ps;
      try {
        ps = await createPersonalOrgCheckout(env, { tid: rec.tid, org: rec.org || rec.domain, people, email: rec.email, flow: rec.id, ...(promo || {}),
          successUrl: `${START}${b.t}&paid={CHECKOUT_SESSION_ID}`, cancelUrl: `${START}${b.t}&canceled=1`,
          embedded: !!(b.embedded && env.STRIPE_PUBLISHABLE_KEY), returnUrl: `${START}${b.t}&paid={CHECKOUT_SESSION_ID}` });
      } catch (e) { console.error("checkout personal", e.message); return json({ error: "We couldn't open the payment page just now. Please try again in a minute, or email hello@fakes.com." }, 503); }
      return ps.client_secret ? json({ clientSecret: ps.client_secret }) : json({ url: ps.url });
    }
    rec.plan = "enterprise"; rec.people = null;
    let s;
    try {
      s = await createCheckout(env, { tid: rec.tid, org: rec.org || rec.domain, users: rec.users, email: rec.email, origin, ref: rec.ref, flow: rec.id, ...(promo || {}),
        successUrl: `${START}${b.t}&paid={CHECKOUT_SESSION_ID}`, cancelUrl: `${START}${b.t}&canceled=1`,
        embedded: !!(b.embedded && env.STRIPE_PUBLISHABLE_KEY), returnUrl: `${START}${b.t}&paid={CHECKOUT_SESSION_ID}` });
    } catch (e) { console.error("checkout", e.message); return json({ error: "We couldn't open the payment page just now. Please try again in a minute, or email hello@fakes.com." }, 503); }
    return s.client_secret ? json({ clientSecret: s.client_secret }) : json({ url: s.url });
  }

  if (b.action === "testfree") {
    // Our own test tenant only (console test with "Install for everyone"): enroll without Stripe, never billed.
    if (!rec.test || !rec.test.everyone || rec.kind === "google") return json({ error: "Bad request." }, 400);
    if (!rec.users) return json({ error: "Count the mailboxes first (reload this page)." }, 400);
    const prev = clients[rec.tid] || {};
    if (prev.billing === "stripe" || (prev.name && !prev.test)) return json({ error: "That tenant is a real client." }, 400);
    const today = pacificToday();
    clients[rec.tid] = { ...prev, name: "TEST: " + (rec.org || rec.domain), users: rec.users, rate: 0, start: prev.start || today, active: true, billing: "test",
      appApproved: true, adminEmail: rec.approvedBy ? rec.approvedBy.email : prev.adminEmail || rec.email, flow: rec.id, termsAccepted: rec.terms || null,
      contacts: { subscriber: { email: rec.email, verifiedAt: rec.verifiedAt }, admin: null, approvedBy: rec.approvedBy || null },
      test: { showTo: "", everyone: true, at: new Date().toISOString() }, history: prev.history || [{ date: today, users: rec.users }],
      added: prev.added || new Date().toISOString(), updated: new Date().toISOString() };
    let install = "installed", note = "";
    try { install = await installForEveryone(await appToken(env, rec.tid), rec.tid); } catch (e) { install = "failed"; note = friendlyApp(e); console.error("testfree install", e.message); }
    clients[rec.tid].installed = install !== "failed"; clients[rec.tid].installNote = note || null;
    await saveClients(env, clients);
    rec.stage = "paid"; rec.paidAt = rec.paidAt || new Date().toISOString(); log(rec, `test (no charge); button ${install}`); await saveFlow(env, rec);
    return json({ ok: true, install, note, org: clients[rec.tid].name, billed: 0 });
  }

  if (b.action === "activate") {
    const id = String(b.session || "");
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: "Bad request." }, 400);
    const s = await stripe(env, `checkout/sessions/${id}`, { expand: ["subscription"] }, "GET");
    if (!s.metadata || s.metadata.flow !== rec.id) return json({ error: "This payment doesn't match your sign-up." }, 403);
    if (s.status !== "complete" || !s.subscription) return json({ error: "The payment hasn't gone through yet. Try again in a minute." }, 409);
    const prev = clients[rec.tid] || {};
    const personal = s.metadata.plan === "personal";
    let covered = null;
    if (personal) {
      const people = String(s.metadata.people || "").split(",").filter(Boolean);
      // Cover each chosen person by both their email address and their Microsoft sign-in name.
      covered = [...new Set([...people, ...(rec.mailboxes || []).filter((m) => people.includes(m.email) && m.upn).map((m) => m.upn)])];
      rec.people = people;
    }
    applySubscription(clients, s.subscription, {
      ...(personal ? { plan: "personal", covered, people: rec.people, rate: 25 / 12, users: rec.people.length } : { plan: "enterprise", covered: null, people: null, users: rec.users }),
      name: rec.org || rec.domain, start: prev.start || pacificToday(), appApproved: true,
      contacts: { subscriber: { ...(rec.requester || {}), email: rec.email, verifiedAt: rec.verifiedAt }, admin: rec.admin || null, approvedBy: rec.approvedBy || null },
      flow: rec.id, termsAccepted: rec.terms || null, adminEmail: rec.approvedBy ? rec.approvedBy.email : prev.adminEmail,
      ...(rec.test ? { test: { showTo: rec.test.showTo, ...(rec.test.everyone ? { everyone: true } : {}), at: new Date().toISOString() }, name: "TEST: " + (rec.org || rec.domain) } : { test: null }),
    });
    let install = "installed", note = "";
    if (rec.kind === "google") install = "google";
    else try { install = await installForEveryone(await appToken(env, rec.tid), rec.tid, rec.test && !rec.test.everyone ? rec.test.showTo : undefined); } catch (e) { install = "failed"; note = friendlyApp(e); }
    if (rec.kind === "google") { clients[rec.tid].kind = "google"; clients[rec.tid].appApproved = false; }
    clients[rec.tid].installed = install !== "failed" && install !== "google"; clients[rec.tid].installNote = note || null;
    if (!clients[rec.tid].refCode) clients[rec.tid].refCode = newRefCode();
    try { const p = await syncCardFee(env, clients[rec.tid]); if (p) { clients[rec.tid].pay = { funding: p.funding, cardFee: p.fee, taxNote: p.taxNote, checked: new Date().toISOString() }; if (p.firstFee) clients[rec.tid].firstCardFee = p.firstFee; } } catch (e) { console.error("card fee", e.message); }
    if (rec.ref && !clients[rec.tid].referredBy) { const by = Object.entries(clients).find(([t, x]) => x.refCode === rec.ref && t !== rec.tid); if (by) clients[rec.tid].referredBy = by[0]; }
    await saveClients(env, clients);
    const first = rec.stage !== "paid";
    rec.stage = "paid"; rec.paidAt = rec.paidAt || new Date().toISOString(); log(rec, `paid; button ${install}`); await saveFlow(env, rec);
    if (first) await sendWelcome(env, rec, clients[rec.tid]);
    if (s.metadata.code) await recordUse(env, s.metadata.code, { email: rec.email, org: rec.org || rec.domain, plan: personal ? "personal" : "enterprise", session: s.id }).catch((e) => console.error("promo use", e.message));
    return json({ ok: true, install, note, org: clients[rec.tid].name, billed: personal ? rec.people.length : billable(rec.users), plan: personal ? "personal" : "enterprise", refCode: clients[rec.tid].refCode,
      installUrl: rec.kind === "google" ? env.GMAIL_INSTALL_URL || null : undefined });
  }

  return json({ error: "Bad request." }, 400);
}
