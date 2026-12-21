// Branded HTML for the site's own emails (setup requests, confirmations, office alerts), in the same look as
// the weekly newsletter (tools/newsletter.py): navy header with the logo, white card, one blue button,
// footer with the mailing address. Email-safe: tables and inline styles only, no SVG, no web fonts.
const SITE = "https://fakes.com";
const NAVY = "#12365e", INK = "#0f1d30", INK2 = "#4a5c72", PAPER = "#f4f8fc", RULE = "#c2d4e8", BLUE = "#1f63a8";
const FONT = "font-family:Arial,Helvetica,sans-serif;";
const SERIF = "font-family:Georgia,'Times New Roman',serif;";
export const esc = (s) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));

// paras: array of HTML strings (escape any user text with esc). button: {label, url}. note: small print under the button.
export function brandedEmail({ preheader = "", kicker = "", title, paras = [], button, note = "", label = "Look closer. Stay safe." }) {
  const p = paras.map((x) => `<p style="${SERIF}font-size:16px;line-height:1.6;color:${INK};margin:0 0 14px">${x}</p>`).join("");
  const btn = button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 6px"><tr><td bgcolor="${BLUE}" style="background-color:${BLUE};border-radius:4px;padding:14px 26px"><a href="${esc(button.url)}" style="${FONT}color:#ffffff;font-weight:bold;font-size:16px;text-decoration:none">${esc(button.label)}</a></td></tr></table>` : "";
  const small = note ? `<p style="${FONT}font-size:13px;line-height:1.55;color:${INK2};margin:14px 0 0">${note}</p>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body bgcolor="${PAPER}" style="margin:0;padding:0;background-color:${PAPER}">
<div style="display:none;max-height:0;overflow:hidden">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PAPER}" style="background-color:${PAPER}"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px">
<tr><td bgcolor="${NAVY}" style="background-color:${NAVY};padding:20px 24px">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
  <td style="padding-right:10px"><img src="${SITE}/assets/logo-email.png" width="35" height="40" alt="Fakes.com" style="display:block;border:0"></td>
  <td><div style="${FONT}font-size:24px;font-weight:900;letter-spacing:.5px;color:#ffffff">FAKES<span style="color:#ff8a66">.</span>COM</div>
  <div style="${FONT}font-size:10px;letter-spacing:2px;text-transform:uppercase;color:#bcd2e8">${esc(label)}</div></td></tr></table>
</td></tr>
<tr><td bgcolor="#ffffff" style="background-color:#ffffff;border:1px solid ${RULE};border-top:0;padding:26px 26px 28px">
  ${kicker ? `<div style="${FONT}font-size:12px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:${BLUE};margin:0 0 8px">${esc(kicker)}</div>` : ""}
  <div style="${FONT}font-size:24px;line-height:1.25;font-weight:bold;color:${INK};margin:0 0 16px">${esc(title)}</div>
  ${p}${btn}${small}
</td></tr>
<tr><td style="padding:18px 4px 30px">
  <div style="${FONT}font-size:12px;line-height:1.6;color:${INK2}">Fakes.com will never ask for your password, card number or a payment by email. If an email claiming to be from us does, it's a fake.<br>
  <a href="${SITE}" style="color:${INK2}">fakes.com</a> · <a href="https://inbox.fakes.com/get-started" style="color:${INK2}">Check with Fakes</a><br>FAKES.COM · PO Box 8922 · Calabasas, CA 91372-8922</div>
</td></tr>
</table></td></tr></table></body></html>`;
}
