// Finishing a paid sign-up: record the office with the plan and people it bought, install the button,
// welcome email, coupon use. Run by the "all set" page after Stripe's checkout (flow.js action "activate"),
// and by the billing check for anyone who paid but closed the page before it finished (security review,
// Dec 28, 2026), so a payment always ends up with the right plan.
import { saveFlow, log, sendWelcome } from "./flow.js";
import { appToken } from "./apptoken.js";
import { installForEveryone } from "./exchange.js";
import { saveClients, pacificToday } from "./office-clients.js";
import { applySubscription, newRefCode, syncCardFee } from "./office-signup.js";
import { recordUse } from "./promos.js";

export function friendlyApp(e) {
  const m = String((e && e.message) || e);
  if (/AADSTS7000215|invalid_client|secret/i.test(m)) return "Our sign-up system needs attention. Please try again later or email hello@fakes.com.";
  if (e && (e.status === 401 || e.status === 403) || /AADSTS700016|AADSTS65001|unauthorized|access denied|role/i.test(m))
    return "Microsoft is still finishing the approval (it can take a few minutes). Please try again shortly.";
  return "Microsoft 365 answered: " + m.slice(0, 160);
}

// s: the Stripe checkout session (subscription expanded), already checked to belong to rec.
export async function activateFlow(env, rec, s, clients) {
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
  return { install, note, personal };
}
