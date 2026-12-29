// The office sign-up journey (Tom's design, Dec 19, 2026). One record per person who starts it:
//   1. "Get started": they give their work email; we check its domain is a real Microsoft 365 organization
//      and email them a personal link (stage "verify").
//   2. The link proves the address ("verified") and asks: are you the Global Administrator?
//   3a. Yes: Microsoft's approval page, then one sign-in so we can give our app the Exchange Administrator
//       role in their tenant ("approved"); they continue to the price and payment.
//   3b. No: they name their Global Admin (same Microsoft 365 organization) and we email the admin a note in
//       the requester's words with the admin's own personal link ("admin-asked"). The admin approves the same
//       way ("approved") or says no thanks ("declined"). On approval the requester gets an email with their
//       link to finish.
//   4. Price (counted by our app on its own), terms, Stripe payment; then our app installs the button for
//      everyone and the office is enrolled ("paid").
// KV: flow:<id> (record, 60 days), flowtok:<token> -> {id, role: "requester" | "admin"} (60 days).
import { sendMail } from "./mail.js";
import { brandedEmail, esc } from "./email-template.js";

const TTL = 60 * 60 * 24 * 60;
export const rand = (n = 18) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");
export const START = "https://inbox.fakes.com/start?t=";

export async function newFlow(env, data) {
  const id = rand(12), t = rand();
  const rec = { id, stage: "verify", created: new Date().toISOString(), requesterToken: t, history: [], ...data };
  await saveFlow(env, rec);
  await env.LIMITS.put(`flowtok:${t}`, JSON.stringify({ id, role: "requester" }), { expirationTtl: TTL });
  return rec;
}
export async function saveFlow(env, rec) { await env.LIMITS.put(`flow:${rec.id}`, JSON.stringify(rec), { expirationTtl: TTL }); }
export async function byToken(env, t) {
  if (!/^[0-9a-f]{36}$/.test(String(t || ""))) return null;
  const tk = await env.LIMITS.get(`flowtok:${t}`); if (!tk) return null;
  const { id, role } = JSON.parse(tk);
  const raw = await env.LIMITS.get(`flow:${id}`); if (!raw) return null;
  return { rec: JSON.parse(raw), role };
}
export async function adminTokenFor(env, rec) {
  const t = rand();
  await env.LIMITS.put(`flowtok:${t}`, JSON.stringify({ id: rec.id, role: "admin" }), { expirationTtl: TTL });
  return t;
}
export const log = (rec, what) => { rec.history = [...(rec.history || []), { at: new Date().toISOString(), what }].slice(-40); };

const FOOT = "\n\nFakes.com\nFAKES.COM, PO Box 8922, Calabasas, CA 91372-8922";
const send = (env, to, subject, text, html, replyTo) => sendMail(env, { to, subject, text: text + FOOT, html, replyTo, fromName: "Check with Fakes" });
// In a silent test run (rec.test, started from the console) every email goes to hello@fakes.com instead.
const sendR = (rec, env, to, subject, text, html, replyTo) => rec && rec.test
  ? send(env, "hello@fakes.com", `[TEST → ${to}] ${subject}`, text, html)
  : send(env, to, subject, text, html, replyTo);
export function forRecord() {}

export function sendVerify(env, rec) {
  const url = START + rec.requesterToken;
  return sendR(rec, env, rec.email, "Confirm your email to continue with Check with Fakes",
    `Hi,\n\nThanks for your interest in the Check with Fakes button for ${rec.kind === "google" ? "Gmail" : "Outlook"}. Please confirm this is your email address to continue:\n\n${url}\n\nThis link is just for you and works for 60 days. Didn't ask for this? Ignore this email.`,
    brandedEmail({ preheader: "Confirm your email to continue.", kicker: "One quick step", title: "Please confirm your email",
      paras: ["Hi,", `Thanks for your interest in the <b>Check with Fakes</b> button for ${rec.kind === "google" ? "Gmail" : "Outlook"}. Please confirm that <b>${esc(rec.email)}</b> is your email address to continue.`],
      button: { label: "Confirm and continue", url }, note: "This link is just for you and works for 60 days. Didn't ask for this? Ignore this email and nothing happens." }));
}

// The note to the Global Admin, in the requester's words (Tom's wording). Shown on the page before sending, too.
export function adminNote(rec, html = false) {
  const r = rec.requester, a = rec.admin, e = html ? esc : (x) => x, b = (x) => (html ? `<b>${x}</b>` : x);
  const outside = !!rec.adminOutside;  // no free-text title or phone to addresses outside the organization
  const who = `${b(e(r.name))}${r.title && !outside ? ` (${e(r.title)})` : ""}`;
  const contact = [r.phone && !outside ? `call me at ${b(e(r.phone))}` : "", `email me at ${b(e(rec.email))}`].filter(Boolean).join(" or ");
  return [
    `Hello ${e(a.name)},`,
    `This is ${who}. I'd like our company to start using Fakes.com's ${b("Check with Fakes")} service: a button in Outlook that lets any of us check a suspicious email with one click and get a plain-English answer about whether it's a scam.`,
    `You'll only be asked to ${html ? "<b>approve</b>" : "APPROVE"} the service for our Microsoft 365. Once you do, I'll get a follow-up email from Fakes.com to finish the subscription and enter a payment method.`,
    `Please ${contact} if you have any questions before approving this. Any wise person would check first, since an email like this could be a fake.`,
    `Thank you,${html ? "<br>" : "\n"}${e(r.name)}`,
  ];
}

export function sendAdminRequest(env, rec, adminToken) {
  const url = START + adminToken, r = rec.requester;
  return sendR(rec, env, rec.admin.email, `${r.name} asked you to approve Check with Fakes for Microsoft 365`.slice(0, 150),
    adminNote(rec).join("\n\n") + `\n\nTo review and approve (or say no thanks): ${url}\n\nTo approve, sign in on Microsoft's page with a Global Administrator account for ${rec.domain}'s Microsoft 365 (it doesn't need to match this email address).`,
    brandedEmail({ preheader: `${r.name} would like Check with Fakes in Outlook.`, kicker: "Approval requested", title: "Please approve Check with Fakes",
      paras: adminNote(rec, true), button: { label: "Review and approve", url },
      note: `To approve, sign in on Microsoft's own page with a Global Administrator account for ${esc(rec.domain)}'s Microsoft 365 (it doesn't need to match this email address). Not for us? Open the same link and choose <b>No thanks</b>; we'll let ${esc(r.name)} know. Fakes.com never asks for passwords, and you can remove the app from your Microsoft 365 at any time.` }),
    rec.email);
}

export function sendApproved(env, rec) {
  const url = START + rec.requesterToken;
  return sendR(rec, env, rec.email, "Approved: finish your Check with Fakes subscription",
    `Hi ${rec.requester.name},\n\n${rec.approvedBy.name || rec.admin.name} approved Check with Fakes for your Microsoft 365. You can now see your price and finish the subscription:\n\n${url}`,
    brandedEmail({ preheader: "Your admin approved it. Finish your subscription.", kicker: "Approved", title: "Your admin approved it",
      paras: [`Hi ${esc(rec.requester.name)},`, `<b>${esc(rec.approvedBy.name || rec.admin.name)}</b> approved Check with Fakes for your Microsoft 365. You can now see your price and finish the subscription. It only takes a minute.`],
      button: { label: "Finish my subscription", url } }));
}

export function sendDeclined(env, rec) {
  return sendR(rec, env, rec.email, "Your admin decided not to approve Check with Fakes",
    `Hi ${rec.requester.name},\n\n${rec.admin.name} decided not to approve Check with Fakes for your Microsoft 365, so we won't contact them about it again. You can still check any suspicious message for free at https://fakes.com/check.`,
    brandedEmail({ kicker: "Request update", title: "Your admin said no thanks",
      paras: [`Hi ${esc(rec.requester.name)},`, `<b>${esc(rec.admin.name)}</b> decided not to approve Check with Fakes for your Microsoft 365, so we won't contact them about it again.`, "You can still check any suspicious message for free at fakes.com."],
      button: { label: "Check a message free", url: "https://fakes.com/check" } }));
}

// Google Workspace offices: the button works for everyone at the domain once their Google admin installs the
// add-on from Google's Marketplace (GMAIL_INSTALL_URL). Until that link exists, Tom sends it by hand.
export function googleInstallSteps(env) {
  const url = env.GMAIL_INSTALL_URL || "";
  return url
    ? { url, text: `Your Google Workspace admin installs it once for everyone: open ${url}, click Install, choose "Everyone at your organization" and click Allow. It shows in Gmail's right-hand side panel (the shield icon) within a few minutes to a few hours.`,
        html: `Your Google Workspace admin installs it once for everyone: open the link below, click <b>Install</b>, choose <b>Everyone at your organization</b> and click <b>Allow</b>. The button shows in Gmail's right-hand side panel (the shield icon) within a few minutes to a few hours.` }
    : { url: "", text: "We'll email you the install link for your Google Workspace admin within one business day. Installing takes them about a minute.",
        html: "We'll email you the install link for your Google Workspace admin within one business day. Installing takes them about a minute." };
}
function sendWelcomeGoogle(env, rec, client) {
  const acct = "https://inbox.fakes.com/account?t=" + rec.requesterToken, g = googleInstallSteps(env);
  return Promise.allSettled([
    sendR(rec, env, rec.email, "You're all set: here's how to add Check with Fakes to Gmail",
      `Hi,\n\n${client.name} is subscribed to Check with Fakes for Gmail.\n\n${g.text}\n\nYour account (subscription, card, invoices, cancel): ${acct}`,
      brandedEmail({ kicker: "Welcome", title: "You're all set",
        paras: [`<b>${esc(client.name)}</b> is subscribed to <b>Check with Fakes</b> for Gmail.`, g.html, `Your account page shows your subscription, card and invoices, and lets you cancel. <a href="${acct}">Open my account</a>. Keep this email: that link is just for you.`],
        button: g.url ? { label: "Install for Google Workspace", url: g.url } : { label: "My account", url: acct } })),
    sendMail(env, { to: "hello@fakes.com", subject: `[Office] ${rec.test ? "TEST " : ""}New Gmail subscriber: ${client.name}${g.url ? "" : " (send install link)"}`, fromName: "Check with Fakes",
      text: `${client.name} (${rec.domain}) subscribed for Gmail: ${client.users} people (${Math.max(client.users, 5)} billed).\nSubscriber: <${rec.email}>\n${g.url ? "" : "GMAIL_INSTALL_URL isn't set yet: email them the install link.\n"}Console: https://console.fakes.com/` }),
  ]);
}

export function sendWelcome(env, rec, client) {
  if (rec.kind === "google") return sendWelcomeGoogle(env, rec, client);
  const acct = "https://inbox.fakes.com/account?t=" + rec.requesterToken;
  const personal = client.plan === "personal", who = (client.people || []).join(", ");
  const covers = personal ? `Check with Fakes Personal covers ${who}. The button is being added to Outlook` : "The Check with Fakes button is being added to Outlook for everyone";
  const jobs = [sendR(rec, env, rec.email, "You're all set: Check with Fakes is on its way",
    `Hi ${rec.requester ? rec.requester.name : ""},\n\n${client.name} is subscribed. ${covers}; Microsoft can take up to 24 hours to show it.\n\nYour account (subscription, card, invoices, ${personal ? "who's covered, " : ""}cancel, tell another office): ${acct}${personal ? `\n\nYour Personal plan is a 1-year subscription that renews automatically each year ($25 per person covered, plus any sales tax) until you cancel. We'll email a reminder before each renewal. To stop it renewing, cancel any time before your renewal date on your account page; the year you've paid for isn't refunded.` : ""}`,
    brandedEmail({ kicker: "Welcome", title: "You're all set",
      paras: [personal ? `<b>${esc(client.name)}</b> is subscribed to <b>Check with Fakes Personal</b> for ${esc(who)}. The button is being added to Outlook; Microsoft can take up to 24 hours to show it, and you may need to restart Outlook.` : `<b>${esc(client.name)}</b> is subscribed. The <b>Check with Fakes</b> button is being added to Outlook for everyone in your organization. Microsoft can take up to 24 hours to show it, and people may need to restart Outlook.`, `Your account page shows your subscription, card and invoices${personal ? ", lets you change who's covered (up to 4 people, $25 a year each)," : ""} and lets you cancel or tell another office about us. Keep this email: the button below is your personal link.`,
        ...(personal ? [`<b>Your Personal plan is a 1-year subscription that renews automatically</b> each year ($25 per person covered, plus any sales tax) until you cancel. We'll email a reminder before each renewal. To stop it renewing, cancel any time before your renewal date on your account page; the year you've paid for isn't refunded.`] : [])],
      button: { label: "My account", url: acct } }))];
  // The approving admin's notice goes to the address the requester gave for them (it already received the approval
  // request), not their Microsoft sign-in name: admin sign-ins are often xxx.onmicrosoft.com accounts with no mailbox
  // (Dec 23, 2026: tom@loansbyalan.onmicrosoft.com bounced).
  const adm = (rec.admin && rec.admin.email) || (rec.approvedBy && rec.approvedBy.email);
  const forWhom = personal ? `for ${who}` : "for everyone";
  if (adm && adm.toLowerCase() !== rec.email.toLowerCase()) jobs.push(sendR(rec, env, adm, "Check with Fakes has been installed for your organization",
    `Hello,\n\n${client.name} now subscribes to Check with Fakes (set up by ${rec.requester ? rec.requester.name : rec.email}). The button is being added to Outlook ${forWhom}; Microsoft can take up to 24 hours to show it. You can remove Fakes.com from your Microsoft 365 at any time in the Entra admin center under Enterprise applications.`,
    brandedEmail({ kicker: "For your records", title: "Check with Fakes is being installed",
      paras: ["Hello,", `<b>${esc(client.name)}</b> now subscribes to Check with Fakes${personal ? " Personal" : ""}, set up by ${esc(rec.requester ? rec.requester.name : rec.email)}. The button is being added to Outlook ${esc(forWhom)}; Microsoft can take up to 24 hours to show it.`, "You can remove Fakes.com from your Microsoft 365 at any time: in the Microsoft Entra admin center, open Enterprise applications, choose Fakes.com Check and click Delete."] })));
  jobs.push(sendMail(env, { to: "hello@fakes.com", subject: `[Office] ${rec.test ? "TEST " : ""}New subscriber: ${client.name}`, fromName: "Check with Fakes",
    text: `${client.name} subscribed: ${client.plan === "personal" ? `Personal, ${client.users} people at $25/year (${(client.people || []).join(", ")})` : `Enterprise, ${client.users} mailboxes (${Math.max(client.users, 5)} billed)`}.\nSubscriber: ${rec.requester ? `${rec.requester.name}${rec.requester.title ? ", " + rec.requester.title : ""}` : ""} <${rec.email}>${rec.requester && rec.requester.phone ? ", " + rec.requester.phone : ""}\nApproved by: ${rec.approvedBy ? `${rec.approvedBy.name} <${rec.approvedBy.email}>` : "?"}\nConsole: https://console.fakes.com/` }));
  return Promise.allSettled(jobs);
}

// Subscription ended: tell both contacts the button was removed and how to remove the app completely.
export function sendEnded(env, client) {
  if (client.kind === "google") {
    const c = client.contacts || {}, to = c.subscriber && c.subscriber.email;
    if (!to) return Promise.resolve();
    return send(env, to, "Your Check with Fakes subscription has ended",
      `Hello,\n\nThe Check with Fakes subscription for ${client.name} has ended, so the button in Gmail no longer checks emails. Your Google Workspace admin can remove the add-on in the Google Admin console under Apps > Google Workspace Marketplace apps.\n\nThank you for using Fakes.com.`,
      brandedEmail({ kicker: "Subscription ended", title: "Your subscription has ended",
        paras: ["Hello,", `The Check with Fakes subscription for <b>${esc(client.name)}</b> has ended, so the button in Gmail no longer checks emails.`, "Your Google Workspace admin can remove the add-on in the Google Admin console under <b>Apps &gt; Google Workspace Marketplace apps</b>.", "Thank you for using Fakes.com."] }));
  }
  const c = client.contacts || {}, link = "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/StartboardApplicationsMenuBlade/~/AppAppsPreview";
  const to = [...new Set([c.subscriber && c.subscriber.email, (c.admin && c.admin.email) || (c.approvedBy && c.approvedBy.email)].filter(Boolean).map((x) => x.toLowerCase()))];
  return Promise.allSettled(to.map((addr) => send(env, addr, "Your Check with Fakes subscription has ended",
    `Hello,\n\nThe Check with Fakes subscription for ${client.name} has ended and the button has been removed from Outlook. To take Fakes.com out of your Microsoft 365 completely, a Global Administrator can open the Microsoft Entra admin center (${link}), choose "Fakes.com Check" under Enterprise applications, and click Delete. That removes every permission it had.\n\nThank you for using Fakes.com.`,
    brandedEmail({ kicker: "Subscription ended", title: "Your subscription has ended",
      paras: ["Hello,", `The Check with Fakes subscription for <b>${esc(client.name)}</b> has ended and the button has been removed from Outlook.`, `To take Fakes.com out of your Microsoft 365 completely, a Global Administrator can open Enterprise applications in the Microsoft Entra admin center, choose <b>Fakes.com Check</b> and click <b>Delete</b>. That removes every permission it had.`, "Thank you for using Fakes.com."],
      button: { label: "Open Enterprise applications", url: link } }))));
}

// Personal plan (1-4 people) when the organization grows to 5 or more mailboxes: the plan moves to Enterprise
// at the renewal date (at least 30 days after this notice) unless they cancel. Tom gets a copy.
export function sendGrowNotice(env, client, total, convertOn) {
  const c = client.contacts || {}, to = c.subscriber && c.subscriber.email;
  const when = new Date(convertOn + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const monthly = (Math.max(total, 5) * 1.5).toFixed(2);
  const text = `Hello,\n\n${client.name} now has ${total} Microsoft 365 mailboxes. The Personal plan covers up to 4 people, so on ${when} your plan moves to Check with Fakes Enterprise, which covers everyone: $1.50 per mailbox per month (${total} mailboxes, $${monthly} a month plus any sales tax), billed monthly to the same card, cancel any time.\n\nIf you'd rather not continue, cancel before ${when} on your account page and nothing more is charged. Questions or want to switch sooner? Reply to this email.`;
  const jobs = [];
  if (to) jobs.push(send(env, to, `Your Check with Fakes plan moves to Enterprise on ${when}`, text,
    brandedEmail({ kicker: "Plan change", title: `Moving to Enterprise on ${when}`,
      paras: ["Hello,", `<b>${esc(client.name)}</b> now has <b>${total}</b> Microsoft 365 mailboxes. The Personal plan covers up to 4 people, so on <b>${esc(when)}</b> your plan moves to <b>Check with Fakes Enterprise</b>, which covers everyone: $1.50 per mailbox per month (${total} mailboxes, $${monthly} a month plus any sales tax), billed monthly to the same card. Cancel any time.`,
        `If you'd rather not continue, cancel before ${esc(when)} on your account page and nothing more is charged. Questions, or want to switch sooner? Just reply to this email.`] }), "hello@fakes.com"));
  jobs.push(sendMail(env, { to: "hello@fakes.com", subject: `[Office] ${client.name}: Personal plan grew to ${total} mailboxes (moves to Enterprise ${convertOn})`, text, fromName: "Check with Fakes" }));
  return Promise.allSettled(jobs);
}

