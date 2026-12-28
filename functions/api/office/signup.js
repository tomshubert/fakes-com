// /api/office/signup: self-serve sign-up for the office plan (inbox.fakes.com/signup).
// The customer's Microsoft 365 admin signs in on the page; their Exchange Online token comes here in the
// Authorization header and is used only during this request, then forgotten (never stored).
//   {action:"quote"}               count their user mailboxes and price it
//   {action:"checkout", accept}    start Stripe Checkout for that count (terms must be accepted)
//   {action:"activate", session}   after payment: install the Outlook button for everyone and enroll the office
//   {action:"update"}              already subscribed: re-count users and update the subscription
//   {action:"install"}             already subscribed: install (or re-install) the Outlook button
//   {action:"status"}              the account page (inbox.fakes.com/account): subscription status
//   {action:"portal"}              Stripe's page to update the card, see invoices or cancel
//   {action:"cancel"} / "resume"   cancel at the end of the paid month, or undo that
// Only Microsoft 365 admins get anywhere: every action first calls Exchange's admin service with their sign-in.
import { exchangeTokenOk, claimsOf, countUserMailboxes, listUserMailboxes, orgName, installForEveryone } from "../../../lib/exchange.js";
import { loadClients, saveClients, pacificToday, PERSONAL_ORG_MAX } from "../../../lib/office-clients.js";
import { stripe, stripeMode } from "../../../lib/stripe.js";
import { addSubscriber } from "../../../lib/subscribe.js";
import { sendReferrals } from "../../../lib/referrals.js";
import { byToken } from "../../../lib/flow.js";
import { appToken } from "../../../lib/apptoken.js";
import { sendMail } from "../../../lib/mail.js";
import { brandedEmail, esc } from "../../../lib/email-template.js";
import { quoteFor, createCheckout, applySubscription, changeStripeUsers, billable, billingPortalUrl, cancelAtPeriodEnd, resumeSubscription, newRefCode, syncCardFee, cardFeeOn, cardFeeFrom, cardFeeRate, taxOn } from "../../../lib/office-signup.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function friendly(e) {
  const m = String((e && e.message) || e);
  if (e && (e.status === 401 || e.status === 403) || /access denied|not authorized|isn't allowed|permission|RBAC|role/i.test(m))
    return "Your account doesn't have Exchange admin rights. Sign in as a Global Administrator or Exchange Administrator.";
  return "Microsoft 365 answered: " + m.slice(0, 200);
}

export async function onRequestPost({ request, env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  if (!env.STRIPE_SECRET_KEY) return json({ error: "Sign-up isn't open yet. Email hello@fakes.com." }, 503);
  let b; try { b = await request.json(); } catch { b = {}; }
  // Two ways in: a Microsoft 365 admin's own Exchange sign-in, or the subscriber's personal link from our
  // emails (b.t), in which case our app acts in their tenant with its own rights (lib/apptoken.js).
  let token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  let c, tid, email;
  if (b.t) {
    const f = await byToken(env, b.t);
    if (!f || f.role !== "requester" || f.rec.stage !== "paid") return json({ error: "This link has expired. Use the account link in your latest email from us, or email hello@fakes.com." }, 401);
    tid = f.rec.tid; email = f.rec.email; c = { name: (f.rec.requester && f.rec.requester.name) || "", upn: email };
    // Google offices: the personal link is the only key; there's no Microsoft tenant to act in.
    if (tid.startsWith("g:")) token = null;
    else try { token = await appToken(env, tid); } catch (e) { return json({ error: "Microsoft 365 isn't answering right now. Please try again shortly." }, 503); }
  } else {
    if (!exchangeTokenOk(token)) return json({ error: "Please sign in with your Microsoft 365 admin account." }, 401);
    c = claimsOf(token); tid = c.tid.toLowerCase(); email = c.upn || c.unique_name || c.email || "";
    // The token is only decoded above; one Exchange call proves it's a real admin sign-in for this
    // organization before anything is saved or emailed (security review, Dec 28, 2026).
    try { await countUserMailboxes(token, tid); } catch (e) { return json({ error: "Please sign in with your Microsoft 365 admin account." }, 401); }
  }
  const origin = new URL(request.url).origin;
  const clients = await loadClients(env);
  const existing = clients[tid];
  const mode = stripeMode(env);

  if (existing && existing.blocked && (b.action === "quote" || b.action === "checkout")) {
    // A blocked organization tried again: tell Tom (once a day per organization) and let them know it's under review.
    const day = new Date().toISOString().slice(0, 10), key = `office:blockreq:${tid}:${day}`;
    if (!(await env.LIMITS.get(key))) {
      await env.LIMITS.put(key, "1", { expirationTtl: 172800 });
      clients[tid] = { ...existing, lastRequest: { admin: email, at: new Date().toISOString() } };
      await saveClients(env, clients);
      let users = null; try { users = await countUserMailboxes(token, tid); } catch {}
      const text = `A blocked organization tried to sign up again.\n\nOrganization: ${existing.name}\nTenant: ${tid}\nAdmin signing in: ${email}\nUser mailboxes: ${users ?? "unknown"}\nEnded: ${existing.endedAt || "?"}\n\nTo let them sign up, open console.fakes.com, edit ${existing.name} and click Unblock. They'll get an email saying they're approved. To keep them blocked, do nothing.`;
      try {
        await sendMail(env, { to: "hello@fakes.com", subject: `[Office review] Blocked organization tried to sign up: ${existing.name}`, text,
          html: brandedEmail({ kicker: "Needs your review", title: `${existing.name} tried to sign up again`,
            paras: [`This organization is blocked, and its admin <b>${esc(email)}</b> just tried to sign up${users != null ? ` (${users} user mailboxes)` : ""}.`,
              `To let them sign up, edit <b>${esc(existing.name)}</b> in the console and click <b>Unblock</b>. They'll get an email saying they're approved. To keep them blocked, do nothing.`],
            button: { label: "Open the console", url: "https://console.fakes.com/" }, label: "Office review" }), fromName: "Check with Fakes" });
      } catch (e) { console.error("blocked notice", e.message); }
    }
    return json({ status: "restricted", org: existing.name, admin: email }, 200);
  }

  if (b.action === "quote") {
    let users, org;
    try { [users, org] = await Promise.all([countUserMailboxes(token, tid), orgName(token, tid)]); }
    catch (e) { return json({ error: friendly(e) }, 400); }
    const status = !existing ? "new" : existing.billing === "stripe" ? (existing.active ? "subscribed" : "lapsed") : "managed";
    return json({ org, tid, admin: email, mode, status, current: existing ? { users: existing.users, installed: !!existing.installed } : null, quote: quoteFor(users) });
  }

  if (b.action === "checkout") {
    if (!b.accept) return json({ error: "Please read and accept the terms first." }, 400);
    if (existing && existing.billing !== "stripe") return json({ error: "Your office is already set up with Fakes.com. Email hello@fakes.com for changes." }, 409);
    if (existing && existing.active) return json({ error: "Your office already has a subscription." }, 409);
    let users, org;
    try { [users, org] = await Promise.all([countUserMailboxes(token, tid), orgName(token, tid)]); }
    catch (e) { return json({ error: friendly(e) }, 400); }
    const ref = /^[a-z0-9]{7}$/.test(String(b.ref || "")) ? b.ref : "";
    if (!users) return json({ error: "We didn't find any Microsoft 365 (Exchange Online) mailboxes in your organization. The Check with Fakes button works in Outlook with Microsoft 365 email, so there's nothing to install it on yet." }, 400);
    if (b.newsletter && email) await addSubscriber(env, email, "office-signup");
    const s = await createCheckout(env, { tid, org: org || "Office", users, email, origin, ref });
    return json({ url: s.url });
  }

  if (b.action === "activate") {
    const id = String(b.session || "");
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: "Bad request." }, 400);
    const s = await stripe(env, `checkout/sessions/${id}`, { expand: ["subscription"] }, "GET");
    if (s.client_reference_id !== tid) return json({ error: "This payment belongs to a different Microsoft 365 organization. Sign in with the admin account you used to subscribe." }, 403);
    if (s.status !== "complete" || !s.subscription) return json({ error: "The payment hasn't gone through yet. Try again in a minute." }, 409);
    const users = Number((s.metadata && s.metadata.users) || 0);
    applySubscription(clients, s.subscription, { users, name: (s.metadata && s.metadata.org) || "Office", adminEmail: email, start: (existing && existing.start) || pacificToday() });
    let install = "installed", note = "";
    try { install = await installForEveryone(token, tid); } catch (e) { install = "failed"; note = friendly(e); }
    clients[tid].installed = install !== "failed";
    if (!clients[tid].refCode) clients[tid].refCode = newRefCode();
    const ref = s.metadata && s.metadata.ref;
    if (ref && !clients[tid].referredBy) {
      const by = Object.entries(clients).find(([t, x]) => x.refCode === ref && t !== tid);
      if (by) clients[tid].referredBy = by[0];
    }
    clients[tid].installNote = note || null;
    try { const p = await syncCardFee(env, clients[tid]); if (p) { clients[tid].pay = { funding: p.funding, cardFee: p.fee, taxNote: p.taxNote, checked: new Date().toISOString() }; if (p.firstFee) clients[tid].firstCardFee = p.firstFee; } } catch (e) { console.error("card fee", e.message); }
    await saveClients(env, clients);
    return json({ ok: true, install, note, org: clients[tid].name, users, billed: billable(users), refCode: clients[tid].refCode });
  }

  const nameOf = () => (tid.startsWith("g:") ? Promise.resolve((existing && existing.name) || tid.slice(2)) : orgName(token, tid));
  const google = tid.startsWith("g:");
  if (google && ["quote", "checkout", "activate", "update", "install"].includes(b.action))
    return json({ error: b.action === "update" ? "For Gmail offices, the number of people is set by how many use the button. To change it, email hello@fakes.com." : "Not available for Gmail offices." }, 400);

  if (b.action === "status") {
    let org;
    try { org = await nameOf(); } catch (e) { return json({ error: friendly(e) }, 400); }
    if (!existing) return json({ org, admin: email, status: "none" });
    if (existing.billing !== "stripe") return json({ org: existing.name, admin: email, status: "managed", active: !!existing.active });
    if (!existing.refCode) { existing.refCode = newRefCode(); clients[tid] = existing; await saveClients(env, clients); }
    let sub = null;
    try { sub = await stripe(env, `subscriptions/${existing.stripe.subscription}`, null, "GET"); } catch {}
    const item = sub && sub.items && sub.items.data && sub.items.data[0];
    const periodEnd = (sub && sub.current_period_end) || (item && item.current_period_end) || null;
    const referred = Object.values(clients).filter((x) => x.referredBy === tid).length;
    let personal = null;
    if (existing.plan === "personal") {
      let boxes = [];
      try { boxes = await listUserMailboxes(token, tid); } catch (e) { console.error("status mailboxes", e.message); }
      personal = { price: 25, max: PERSONAL_ORG_MAX, people: existing.people || [], mailboxes: boxes.map((m) => ({ name: m.name, email: m.email })), total: boxes.length };
    }
    return json({ plan: existing.plan === "personal" ? "personal" : "enterprise", personal,
      org: existing.name, admin: email, status: sub ? sub.status : (existing.stripe.status || "unknown"), active: !!existing.active, mode,
      users: existing.users, billed: billable(existing.users), monthly: quoteFor(existing.users).monthly,
      nextBill: sub && !sub.cancel_at_period_end ? periodEnd : null, endsOn: sub && sub.cancel_at_period_end ? (sub.cancel_at || periodEnd) : null,
      kind: google ? "google" : "microsoft", installUrl: google ? env.GMAIL_INSTALL_URL || null : undefined,
      installed: existing.installed !== false, refCode: existing.refCode, referred,
      pay: existing.pay ? { funding: existing.pay.funding, cardFee: !!existing.pay.cardFee } : null, tax: taxOn(env),
      cardFee: cardFeeFrom(env) ? { from: cardFeeFrom(env), on: cardFeeOn(env), percent: Math.round(cardFeeRate(existing.users) * 1000) / 10 } : null,
    });
  }

  if (!existing || existing.billing !== "stripe") return json({ error: "No subscription found for your organization." }, 404);

  if (b.action === "refer") {
    try { await nameOf(); } catch (e) { return json({ error: friendly(e) }, 400); }
    const r = await sendReferrals(env, { tid, client: existing, fromName: c.name || "", fromEmail: email, to: b.emails });
    return json(r, r.error ? 400 : 200);
  }

  if (b.action === "portal") {
    try { await nameOf(); } catch (e) { return json({ error: friendly(e) }, 400); }
    try { return json({ url: await billingPortalUrl(env, existing.stripe.customer, origin + "/account") }); }
    catch (e) { return json({ error: "Stripe: " + e.message }, 503); }
  }
  if (b.action === "cancel" || b.action === "resume") {
    try { await nameOf(); } catch (e) { return json({ error: friendly(e) }, 400); }
    try {
      const sub = b.action === "cancel" ? await cancelAtPeriodEnd(env, existing) : await resumeSubscription(env, existing);
      clients[tid] = { ...existing, stripe: { ...existing.stripe, cancelAt: b.action === "cancel" ? (sub && sub.cancel_at) : null } };
      await saveClients(env, clients);
      return json({ ok: true });
    } catch (e) { return json({ error: "Stripe: " + e.message }, 503); }
  }

  // Personal plan: change who's covered (1 to 4 people from the organization's mailboxes). Added people are
  // charged now for the rest of the year (prorated); removed people stop at once with no refund.
  if (b.action === "people") {
    if (existing.plan !== "personal") return json({ error: "This is for the Personal plan." }, 400);
    let boxes;
    try { boxes = await listUserMailboxes(token, tid); } catch (e) { return json({ error: friendly(e) }, 400); }
    const byEmail = new Map(boxes.map((m) => [m.email, m]));
    const people = [...new Set((Array.isArray(b.people) ? b.people : []).map((e) => String(e).toLowerCase()))].filter((e) => byEmail.has(e));
    if (!people.length) return json({ error: "Choose at least one person. To stop completely, cancel the subscription instead." }, 400);
    if (people.length > PERSONAL_ORG_MAX) return json({ error: `The Personal plan covers up to ${PERSONAL_ORG_MAX} people. To cover more, switch to Enterprise.` }, 400);
    try { await changeStripeUsers(env, existing, people.length); } catch (e) { return json({ error: "Stripe: " + e.message }, 503); }
    const covered = [...new Set([...people, ...people.map((e) => byEmail.get(e).upn).filter(Boolean)])];
    const today = pacificToday(), history = [...(existing.history || [])];
    const i = history.findIndex((h) => h.date === today);
    if (i >= 0) history[i].users = people.length; else history.push({ date: today, users: people.length });
    clients[tid] = { ...existing, people, covered, users: people.length, history: history.slice(-60), updated: new Date().toISOString() };
    await saveClients(env, clients);
    return json({ ok: true, people });
  }

  if (b.action === "update") {
    if (existing.plan === "personal") return json({ error: "On the Personal plan you choose who's covered instead." }, 400);
    let users;
    try { users = await countUserMailboxes(token, tid); } catch (e) { return json({ error: friendly(e) }, 400); }
    if (users !== Number(existing.users)) {
      await changeStripeUsers(env, existing, users);
      const today = pacificToday();
      const history = [...(existing.history || [])];
      const i = history.findIndex((h) => h.date === today);
      if (i >= 0) history[i].users = users; else history.push({ date: today, users });
      clients[tid] = { ...existing, users, history: history.slice(-60), updated: new Date().toISOString() };
      await saveClients(env, clients);
    }
    return json({ ok: true, users, billed: billable(users), quote: quoteFor(users) });
  }

  if (b.action === "install") {
    try {
      const r = await installForEveryone(token, tid);
      clients[tid] = { ...existing, installed: true, installNote: null };
      await saveClients(env, clients);
      return json({ ok: true, install: r });
    } catch (e) { return json({ error: friendly(e) }, 400); }
  }
  return json({ error: "Bad request." }, 400);
}
