// Fakes.com mail sender. A Google Apps Script owned by the fakes.com Google Workspace account that has the
// hello@fakes.com alias (it sends "from" hello@fakes.com when Gmail lists it under Send mail as), deployed as a web app
// ("Execute as: me", "Who has access: Anyone"). Its /exec address is the MAIL_WEBHOOK setting in Cloudflare.
// It receives only a random id, collects that one message from fakes.com's outbox, and sends it with Gmail
// as hello@fakes.com. It can't send anything fakes.com didn't queue in the last 10 minutes. See lib/mail.js.
function doPost(e) {
  var id = (e && e.parameter && e.parameter.id) || "";
  if (!/^[0-9a-f]{40}$/.test(id)) return say("bad");
  var r = UrlFetchApp.fetch("https://fakes.com/api/mail/outbox?id=" + id, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) return say("none");
  var m = JSON.parse(r.getContentText());
  var opts = { name: m.fromName || "Fakes.com" };
  if (m.replyTo) opts.replyTo = m.replyTo;
  if (m.html) opts.htmlBody = m.html;
  if (GmailApp.getAliases().indexOf("hello@fakes.com") >= 0) opts.from = "hello@fakes.com";
  GmailApp.sendEmail(m.to, m.subject, m.text || "This message needs an email program that shows HTML.", opts);
  return say("sent");
}
function doGet() { return say("ok"); }
function say(t) { return ContentService.createTextOutput(t); }
