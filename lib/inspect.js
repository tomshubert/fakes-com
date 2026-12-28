// Evidence gathering for the checker: links and saved emails.
// Everything here runs on Fakes.com's server (Cloudflare), never on the visitor's computer.

import { analyzeLoader } from "./htmlkit.js";

const UA = "FakesComChecker/1.0 (+https://fakes.com/check)";
const SOCIAL = ["facebook.com", "fb.com", "fb.watch", "instagram.com", "tiktok.com", "x.com", "twitter.com", "threads.net", "snapchat.com", "linkedin.com"];
const MULTI_PART_TLDS = ["co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "com.br", "com.mx", "co.in", "co.za", "com.cn", "com.hk", "com.sg", "com.tr"];

export function findUrls(text, max = 2) {
  const out = [];
  const re = /\b((?:https?:\/\/|www\.)[^\s<>"')\]]+|(?:[a-z0-9-]+\.)+(?:com|net|org|info|biz|co|us|io|app|shop|store|online|site|xyz|top|live|click|link|support|help|me|cc|vip|icu)(?:\/[^\s<>"')\]]*)?)/gi;
  let m;
  while ((m = re.exec(text)) && out.length < max) {
    let u = m[1].replace(/[.,;:!?]+$/, "");
    if (/@/.test(text.slice(Math.max(0, m.index - 1), m.index))) continue; // part of an email address
    if (!/^https?:\/\//i.test(u)) u = "https://" + u;
    try { const parsed = new URL(u); if (!out.some(x => x.hostname === parsed.hostname)) out.push(parsed); } catch {}
  }
  return out;
}

export function senderDomainOf(raw) {
  const { headers } = splitHeaders(String(raw || "").slice(0, 200000));
  return ((header(headers, "from").match(/@([A-Za-z0-9.-]+)/) || [])[1] || "").toLowerCase();
}
export function registrable(host) {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  const last2 = parts.slice(-2).join(".");
  return MULTI_PART_TLDS.includes(last2) ? parts.slice(-3).join(".") : last2;
}

function isSocial(host) {
  const h = host.toLowerCase();
  return SOCIAL.some(s => h === s || h.endsWith("." + s));
}

async function timed(promise, ms) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error("timeout")), ms); });
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(t); }
}

async function webRisk(env, url) {
  if (!env.WEB_RISK_API_KEY) return "not checked (Google Web Risk is not set up)";
  const q = new URLSearchParams({ uri: url, key: env.WEB_RISK_API_KEY });
  for (const t of ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE"]) q.append("threatTypes", t);
  try {
    const r = await timed(fetch("https://webrisk.googleapis.com/v1/uris:search?" + q), 4000);
    if (!r.ok) return "check failed";
    const d = await r.json();
    const types = d.threat && d.threat.threatTypes;
    return types && types.length ? "FLAGGED by Google as: " + types.join(", ") : "not on Google's list of known dangerous sites";
  } catch { return "check failed"; }
}

// abuse.ch URLhaus: a free, community-run list of links that spread malware. Needs a free Auth-Key
// (auth.abuse.ch) in the setting URLHAUS_AUTH_KEY; without it this check is skipped.
async function urlhaus(env, url) {
  if (!env.URLHAUS_AUTH_KEY) return "";
  try {
    const r = await timed(fetch("https://urlhaus-api.abuse.ch/v1/url/", { method: "POST",
      headers: { "Auth-Key": env.URLHAUS_AUTH_KEY, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ url }) }), 4000);
    if (!r.ok) return "check failed";
    const d = await r.json();
    if (d.query_status === "ok") return `LISTED by URLhaus as spreading malware${d.threat ? ` (${String(d.threat).replace(/_/g, " ")})` : ""}${d.url_status ? `, currently ${d.url_status}` : ""}`;
    return d.query_status === "no_results" ? "not on URLhaus's list of malware links" : "check failed";
  } catch { return "check failed"; }
}
const flaggedBy = (google, uh) => [/^FLAGGED/.test(google) ? "Google" : "", /^LISTED/.test(uh) ? "URLhaus" : ""].filter(Boolean);

// Checks more links (up to 8) against the lists of known dangerous sites only: nothing is loaded, so a
// personalized link isn't "clicked". Returns the evidence text; pushes blocklisted links to facts.
// Security review, Dec 28, 2026: one link per website, up to 25 websites (not just the first 8 links, which
// a scammer could fill with harmless ones), and websites that aren't the sender's own come first.
export async function blocklistLinks(env, links, skip = [], facts = [], senderDomain = "") {
  const sd = senderDomain ? registrable(senderDomain) : "";
  const all = [];
  for (const l of links) {
    try {
      const u = new URL(unwrapSecurityLink(l));
      if (!/^https?:$/.test(u.protocol) || skip.includes(u.href) || isSocial(u.hostname) || all.some((x) => x.hostname === u.hostname)) continue;
      all.push(u);
    } catch {}
    if (all.length >= 200) break;
  }
  const urls = [...all.filter((u) => registrable(u.hostname) !== sd), ...all.filter((u) => registrable(u.hostname) === sd)].slice(0, 25);
  if (!urls.length || (!env.WEB_RISK_API_KEY && !env.URLHAUS_AUTH_KEY)) return "";
  const rows = await Promise.all(urls.map(async (u) => {
    const [g, uh] = await Promise.all([webRisk(env, u.href), urlhaus(env, u.href)]);
    const by = flaggedBy(g, uh);
    if (by.length) facts.push({ kind: "blocklisted", domain: registrable(u.hostname), by });
    return `- ${u.hostname}: Google Web Risk ${g}${uh ? `; URLhaus ${uh}` : ""}`;
  }));
  return "OTHER LINKS, checked only against lists of known dangerous sites (not opened):\n" + rows.join("\n");
}

async function domainAge(domain) {
  try {
    const r = await timed(fetch("https://rdap.org/domain/" + domain, { headers: { accept: "application/rdap+json" } }), 4000);
    if (!r.ok) return "unknown";
    const d = await r.json();
    const ev = (d.events || []).find(e => e.eventAction === "registration");
    if (!ev || !ev.eventDate) return "unknown";
    const days = Math.floor((Date.now() - Date.parse(ev.eventDate)) / 86400000);
    return `registered ${ev.eventDate.slice(0, 10)} (${days} days ago)`;
  } catch { return "unknown"; }
}

export function textOf(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}

// Never open our own sites, raw IP addresses, local names or unusual ports, on the first hop or any redirect
// (security review, Dec 28, 2026).
function openable(href) {
  try {
    const u = new URL(href), h = u.hostname.toLowerCase();
    if (!/^https?:$/.test(u.protocol) || (u.port && u.port !== "80" && u.port !== "443")) return false;
    if (/^\[|^\d+\.\d+\.\d+\.\d+$|^\d+$|^0x/i.test(h) || !h.includes(".") || /(^|\.)(localhost|local|internal|lan|home|corp)$/.test(h)) return false;
    if (/(^|\.)fakes\.com$|(^|\.)pages\.dev$|(^|\.)workers\.dev$/.test(h)) return false;
    return true;
  } catch { return false; }
}
async function fetchPage(url) {
  const chain = [url.href];
  let current = url.href, res;
  if (!openable(current)) return { ok: false, chain, note: "not opened (Fakes.com doesn't open raw IP addresses, unusual ports or its own sites)" };
  try {
    for (let hop = 0; hop < 5; hop++) {
      res = await timed(fetch(current, { redirect: "manual", headers: { "user-agent": UA, accept: "text/html,*/*" } }), 5000);
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        current = new URL(loc, current).href; chain.push(current);
        if (!openable(current)) return { ok: false, chain, note: "it redirects to an address Fakes.com doesn't open (a raw IP address, unusual port or local name)" };
        continue;
      }
      break;
    }
  } catch { return { ok: false, chain, note: "the page could not be loaded (it may be down, slow, or blocking automated visits)" }; }
  const type = res.headers.get("content-type") || "";
  if (!type.includes("html")) return { ok: true, chain, status: res.status, note: `not a web page (content type: ${type || "unknown"})` };
  // Read at most ~150 KB of the page.
  const reader = res.body.getReader(); const chunks = []; let size = 0;
  while (size < 150000) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; }
  try { reader.cancel(); } catch {}
  const all = new Uint8Array(size); let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.length; }
  const html = new TextDecoder().decode(all);
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const desc = (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i) || [])[1];
  const asksPassword = /<input[^>]+type=["']?password/i.test(html);
  const asksCard = /(card ?number|cvv|cvc|security code|expir(y|ation) date|cc-number)/i.test(html);
  const asksCode = /(verification code|one[- ]time (pass)?code|otp)/i.test(html);
  return {
    ok: true, chain, status: res.status,
    title: title ? textOf(title).slice(0, 200) : "",
    description: desc ? desc.slice(0, 300) : "",
    asksPassword, asksCard, asksCode,
    text: textOf(html).slice(0, 3000),
  };
}

// Builds a plain-text evidence report about up to two links found in the text.
// "priority" links (for example where a login form sends passwords) are checked first.
// facts (optional): checks with a clear-cut result are pushed here, so the checker can apply safety floors.
export async function inspectLinks(env, text, priority = [], facts = []) {
  const urls = [];
  for (const p of priority) { try { const u = new URL(unwrapSecurityLink(p)); if (/^https?:$/.test(u.protocol) && !urls.some(x => x.hostname === u.hostname)) urls.push(u); } catch {} }
  for (const u0 of findUrls(text || "")) { let u = u0; try { u = new URL(unwrapSecurityLink(u0.href)); } catch {} if (urls.length < 2 && !urls.some(x => x.hostname === u.hostname)) urls.push(u); }
  urls.splice(2);
  if (!urls.length) return "";
  const reports = await Promise.all(urls.map(async (u) => {
    const host = u.hostname;
    if (isSocial(host)) return `LINK: ${u.href}\n- This is a social media link (${host}). Fakes.com cannot open social media pages; judge only what the person pasted or screenshotted.`;
    const domain = registrable(host);
    const [risk, uh, age, page] = await Promise.all([webRisk(env, u.href), urlhaus(env, u.href), domainAge(domain), fetchPage(u)]);
    const lines = [`LINK: ${u.href}`, `- Google Web Risk: ${risk}`, ...(uh ? [`- URLhaus: ${uh}`] : []), `- Domain ${domain}: ${age}`];
    const by = flaggedBy(risk, uh);
    if (by.length) facts.push({ kind: "blocklisted", domain, by });
    const days = Number((age.match(/\((\d+) days ago\)/) || [])[1]);
    if (Number.isFinite(days) && /registered/.test(age) && days < 30) facts.push({ kind: "new_domain", domain, days });
    if (page.chain.length > 1) lines.push(`- Redirects: ${page.chain.join(" -> ")}`);
    if (!page.ok || page.note) lines.push(`- Page: ${page.note}`);
    if (page.ok && !page.note) {
      lines.push(`- Page status: ${page.status}`);
      if (page.title) lines.push(`- Page title: ${page.title}`);
      if (page.description) lines.push(`- Page description: ${page.description}`);
      lines.push(`- Asks for a password: ${page.asksPassword ? "yes" : "no"}; mentions card details: ${page.asksCard ? "yes" : "no"}; mentions one-time codes: ${page.asksCode ? "yes" : "no"}`);
      if (page.text) lines.push(`- Visible page text (start): ${page.text}`);
    }
    return lines.join("\n");
  }));
  return reports.join("\n\n");
}

// ---------- Saved emails (.eml) ----------

function decodeQP(s) {
  return s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
function decodeB64(s) {
  try { const bin = atob(s.replace(/\s+/g, "")); return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))); } catch { return ""; }
}
function splitHeaders(raw) {
  const i = raw.search(/\r?\n\r?\n/);
  const head = i === -1 ? raw : raw.slice(0, i);
  const body = i === -1 ? "" : raw.slice(i).replace(/^\r?\n\r?\n/, "");
  const headers = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length) headers[headers.length - 1][1] += " " + line.trim();
    else { const k = line.indexOf(":"); if (k > 0) headers.push([line.slice(0, k).trim(), line.slice(k + 1).trim()]); }
  }
  return { headers, body };
}
function header(headers, name) { const h = headers.find(([k]) => k.toLowerCase() === name); return h ? h[1] : ""; }
function bodyText(headers, body, depth = 0) {
  const rawType = header(headers, "content-type");
  const type = rawType.toLowerCase();
  const enc = header(headers, "content-transfer-encoding").toLowerCase();
  const boundary = (rawType.match(/boundary="?([^";]+)"?/i) || [])[1];
  if (boundary && depth < 3) {
    const parts = body.split("--" + boundary).slice(1).filter(p => !p.startsWith("--"));
    let plain = "", html = "";
    for (const p of parts) {
      const sub = splitHeaders(p.replace(/^\r?\n/, ""));
      const t = bodyText(sub.headers, sub.body, depth + 1);
      const st = header(sub.headers, "content-type").toLowerCase();
      if (st.startsWith("text/plain") && !plain) plain = t;
      else if (!html && t) html = t;
    }
    return plain || html;
  }
  let text = enc.includes("base64") ? decodeB64(body) : enc.includes("quoted-printable") ? decodeQP(body) : body;
  if (type.includes("text/html")) text = textOf(text);
  return type.startsWith("text/") || !type ? text : "";
}

// Every decoded text part of an email (plain and HTML), used to find where its links really go.
function textParts(headers, body, depth = 0, out = []) {
  const rawType = header(headers, "content-type");
  const type = rawType.toLowerCase();
  const enc = header(headers, "content-transfer-encoding").toLowerCase();
  const boundary = (rawType.match(/boundary="?([^";]+)"?/i) || [])[1];
  if (boundary && depth < 3) {
    for (const p of body.split("--" + boundary).slice(1).filter(p => !p.startsWith("--"))) {
      const sub = splitHeaders(p.replace(/^\r?\n/, ""));
      textParts(sub.headers, sub.body, depth + 1, out);
    }
    return out;
  }
  const disp = header(headers, "content-disposition").toLowerCase();
  if (disp.startsWith("attachment") || /\bname=/.test(rawType.toLowerCase()) && !type.startsWith("text/plain")) return out;
  if (type.startsWith("text/") || !type) {
    out.push({ html: type.includes("text/html"), text: enc.includes("base64") ? decodeB64(body) : enc.includes("quoted-printable") ? decodeQP(body) : body });
  }
  return out;
}

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };

// Where the email's links and images actually point (from the HTML, or the plain text if there is no HTML).
// Email security services (Proofpoint URL Defense, Microsoft Safe Links, Avanan / Check Point click-time
// protection) rewrite every link to pass through their own servers. Unwrap them so we inspect the real
// destination, and so the rewrite itself is never mistaken for a scam sign.
export function unwrapSecurityLink(href) {
  try {
    const u = new URL(href);
    const h = u.hostname.toLowerCase();
    if (h.endsWith("safelinks.protection.outlook.com") && u.searchParams.get("url")) return u.searchParams.get("url");
    if (h === "urldefense.proofpoint.com" && u.pathname.startsWith("/v2/") && u.searchParams.get("u"))
      return decodeURIComponent(u.searchParams.get("u").replace(/-/g, "%").replace(/_/g, "/"));
    if (h === "urldefense.com" || h === "urldefense.proofpoint.com") {
      const m = href.match(/\/v3\/__(.+?)__;/);
      if (m) return m[1].replace(/\*\*/g, "/").replace(/\*/g, "");
    }
    if (h.endsWith("avanan.click") || h.endsWith("checkpoint.com")) {
      const m = href.match(/___(https?:\/\/.+?)___/);
      if (m) return decodeURIComponent(m[1]);
    }
  } catch {}
  return href;
}

export function emailLinks(raw) {
  const { headers, body } = splitHeaders(raw.slice(0, 400000));
  const parts = textParts(headers, body);
  const htmls = parts.filter(p => p.html).map(p => p.text);
  const links = [], images = [];
  for (const h of htmls) {
    for (const m of h.matchAll(/<a\b[^>]*\shref\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi)) links.push(m[1].replace(/&amp;/g, "&"));
    for (const m of h.matchAll(/<img\b[^>]*\ssrc\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi)) images.push(m[1].replace(/&amp;/g, "&"));
  }
  if (!htmls.length) for (const p of parts) for (const m of p.text.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) links.push(m[0]);
  return { links: [...new Set(links.map(unwrapSecurityLink))], images: [...new Set(images)] };
}

// Attachments inside a saved email (name, type and decoded text), so HTML attachments can be read.
export function emailAttachments(raw, max = 4) {
  const out = [];
  const walk = (headers, body, depth) => {
    const rawType = header(headers, "content-type");
    const boundary = (rawType.match(/boundary="?([^";]+)"?/i) || [])[1];
    if (boundary && depth < 5) {
      for (const p of body.split("--" + boundary).slice(1).filter((p) => !p.startsWith("--"))) {
        const sub = splitHeaders(p.replace(/^\r?\n/, ""));
        walk(sub.headers, sub.body, depth + 1);
      }
      return;
    }
    const disp = header(headers, "content-disposition");
    const name = ((disp + ";" + rawType).match(/(?:filename|name)\*?=(?:UTF-8'')?"?([^";\r\n]+)/i) || [])[1];
    if (!name || out.length >= max) return;
    const enc = header(headers, "content-transfer-encoding").toLowerCase();
    let text = enc.includes("base64") ? decodeB64(body) : enc.includes("quoted-printable") ? decodeQP(body) : body;
    let fname = name.trim(); try { fname = decodeURIComponent(fname); } catch {}
    out.push({ name: fname, type: rawType.split(";")[0].trim().toLowerCase(), text: text.slice(0, 1000000) });
  };
  const { headers, body } = splitHeaders(raw.slice(0, 1200000));
  walk(headers, body, 0);
  return out;
}
export function emailRecipients(raw) {
  const { headers } = splitHeaders(raw.slice(0, 200000));
  const v = headers.filter(([k]) => /^(to|cc|delivered-to|x-original-to|envelope-to)$/i.test(k)).map(([, x]) => x).join(" ");
  return [...new Set([...v.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0].toLowerCase()))].slice(0, 20);
}
export const isHtmlFile = (a) => /\.(s?html?|xhtml|svg|hta|mht|shtml)$/i.test(a.name) || /text\/html|image\/svg|xhtml/.test(a.type);

// ---------- Sender authentication ----------
// Mail filters (Proofpoint, Mimecast, Avanan, Barracuda...) receive the email first and then relay it to
// Microsoft 365 or Google. The last hop's SPF/DKIM/DMARC then judge the FILTER's server, so they often show
// softfail or none even for real mail. The receiving system records the original results in ARC (i=1) or
// Authentication-Results-Original; those are what describe the real sender.
const KNOWN_AUTHSERV = /(pphosted\.com|ppops\.net|ppe-hosted\.com|proofpoint|mimecast|mx\.microsoft\.com|\.microsoft\.com$|outlook\.com|mx\.google\.com|google\.com$|avanan|checkpoint|barracuda|messagelabs|iphmx|sophos|mailcontrol|forcepoint|trendmicro|mailgun|zoho|yahoo|aol|icloud|apple\.com|fastmail|amazonses|spamtitan|appriver|zixmail|hornetsecurity|libraesva)/i;
// Email filters whose ARC seal we accept as describing the original sender, but only when the receiving
// mailbox system itself verified the ARC chain (arc=pass in its own topmost Authentication-Results).
const GATEWAY_SEALERS = /(^|\.)(pphosted\.com|ppops\.net|ppe-hosted\.com|proofpoint\.com|mimecast\.com|mimecast\.co\.uk|mimecast-offshore\.com|avanan\.net|avanan\.com|checkpoint\.com|barracuda\.com|barracudanetworks\.com|cudamail\.com|messagelabs\.com|iphmx\.com|cisco\.com|sophos\.com|mailcontrol\.com|forcepoint\.com|trendmicro\.com|tmes\.trendmicro\.com|hornetsecurity\.com|spamtitan\.com|appriver\.com|zixmail\.net|libraesva\.com|google\.com|microsoft\.com|outlook\.com)$/i;
function parseAuth(v) {
  const r = { authserv: "", spf: "", dkim: [], dmarc: "", fromDomain: "", arc: "", compauth: "", raw: v };
  const arcR = v.match(/\barc=(\w+)/i); if (arcR) r.arc = arcR[1].toLowerCase();
  const comp = v.match(/\bcompauth=(\w+)/i); if (comp) r.compauth = comp[1].toLowerCase();
  // Comments in parentheses (Gmail writes "arc=pass (i=1 ... dmarc=pass ...)") are not this header's own results.
  const body = v.replace(/^\s*i=\d+\s*;\s*/i, "").replace(/\([^()]*\)/g, " ");
  const first = (body.match(/^\s*([^;\s]+)/) || [])[1] || "";
  r.authserv = first.includes("=") ? "" : first; // Microsoft's own header starts straight with spf=...
  const spf = body.match(/\bspf=(\w+)/i); if (spf) r.spf = spf[1].toLowerCase();
  for (const m of body.matchAll(/\bdkim=(\w+)([^;]*)/gi)) r.dkim.push({ result: m[1].toLowerCase(), domain: ((m[2].match(/header\.(?:d|i)=@?([^\s;]+)/i) || [])[1] || "").toLowerCase() });
  const dm = body.match(/\bdmarc=(\w+)([^;]*)/i);
  if (dm) { r.dmarc = dm[1].toLowerCase(); r.fromDomain = ((dm[2].match(/header\.from=([^\s;]+)/i) || [])[1] || "").toLowerCase(); }
  return r;
}
const fmtAuth = (a) => `SPF ${a.spf || "not recorded"}, DKIM ${a.dkim.length ? a.dkim.map((d) => d.result + (d.domain && d.domain !== "none" ? ` (${d.domain})` : "")).join(" / ") : "not recorded"}, DMARC ${a.dmarc || "not recorded"}${a.fromDomain ? ` for ${a.fromDomain}` : ""} (recorded by ${a.authserv || "the receiving mail system"})`;
const allPass = (a) => a.spf === "pass" && a.dkim.some((d) => d.result === "pass") && a.dmarc === "pass";

// Security review, Dec 28, 2026: only the receiving mailbox system's own result can be trusted. It is the
// topmost Authentication-Results header, added last (above anything the sender wrote). Every other
// authentication header (older Authentication-Results, Authentication-Results-Original, ARC results) can be
// written by the sender. An earlier ARC result from an email filter replaces the top result only when the
// receiving system itself verified the ARC chain (arc=pass in its top header) and the seal was made by a
// known email filter, not the sender's own domain. Microsoft's composite verdict (compauth=pass) already
// accounts for trusted relays, so it cancels a DMARC fail.
export function senderAuth(headers, gateways, facts = []) {
  const lines = [];
  const fromDomain = ((header(headers, "from").match(/@([A-Za-z0-9.-]+)/) || [])[1] || "").toLowerCase();
  const ar = headers.filter(([k]) => /^authentication-results$/i.test(k)).map(([, v]) => parseAuth(v));
  const arc = headers.filter(([k]) => /^arc-authentication-results$/i.test(k))
    .map(([, v]) => ({ i: Number((v.match(/^\s*i=(\d+)/i) || [])[1] || 99), ...parseAuth(v) })).sort((a, b) => a.i - b.i);
  const seals = headers.filter(([k]) => /^arc-seal$/i.test(k))
    .map(([, v]) => ({ i: Number((v.match(/\bi=(\d+)/i) || [])[1] || 99), d: ((v.match(/\bd=([^;\s]+)/i) || [])[1] || "").toLowerCase() }));
  const top = ar[0];
  const ownDomain = (d) => fromDomain && (d === fromDomain || d.endsWith("." + fromDomain) || fromDomain.endsWith("." + d));
  let relay = null;
  if (top && top.arc === "pass") {
    relay = arc.find((a) => { const s = seals.find((x) => x.i === a.i); return s && GATEWAY_SEALERS.test(s.d) && !ownDomain(s.d); }) || null;
    if (relay && relay.i === Math.max(...arc.map((a) => a.i)) && relay.authserv && top.authserv && relay.authserv === top.authserv) relay = null; // the receiver's own copy of its result
  }
  const unverified = ar.length > 1 || headers.some(([k]) => /^authentication-results-original$/i.test(k)) || (arc.length && !relay);
  if (!top) {
    lines.push("- No authentication results from the receiving mail system were found in this file.");
    if (unverified) lines.push("- Other authentication notes inside the email can't be verified (a sender can write them), so they were ignored.");
    return lines;
  }
  if (relay) {
    lines.push(`- ORIGINAL sender checks, recorded by the company's email filter when the email first arrived (the receiving mail system verified this record): ${fmtAuth(relay)}.`);
    lines.push(`- Final checks by the receiving mail system after the filter relayed it: ${fmtAuth(top)}. These judge the filter's own server, so SPF softfail/none or missing DKIM here is caused by the relay and is NOT a red flag. Use the ORIGINAL checks above.`);
  } else {
    lines.push(`- Sender checks by the receiving mail system: ${fmtAuth(top)}${top.compauth ? `; Microsoft's overall sender verdict: ${top.compauth}` : ""}.`);
  }
  if (unverified) lines.push("- Other authentication notes inside the email can't be verified (a sender can write them), so they were ignored. Use only the checks above.");
  const main = relay || top;
  const compPass = /^(pass|softpass)$/.test(top.compauth);
  const aligned = main.dmarc === "pass" && (!main.fromDomain || !fromDomain || main.fromDomain === fromDomain);
  // DMARC fail means the email failed the From domain's own published rules: a strong sign it's forged.
  if (main.dmarc === "fail" && !compPass) facts.push({ kind: "auth_fail", domain: main.fromDomain || fromDomain });
  if (allPass(main) && aligned) {
    lines.push(`- SENDER IS GENUINE: SPF, DKIM and DMARC all passed for ${main.fromDomain || fromDomain}, so this really came from an email account at ${main.fromDomain || fromDomain}. That does not make the message safe. If its content is a phishing lure, the sender's real account has probably been hacked and is being used to send it.`);
  }
  return lines;
}

// Returns a plain-text summary of a raw .eml file: key headers, authentication results and the body.
// opts.fromMailbox: the Outlook or Gmail button sent the original message straight from the mailbox, so its
// authentication results describe whoever really sent it, even if the subject says "Fwd:" (a sender can
// type that). opts.partial: rebuilt on a phone without routing or authentication headers.
export function summarizeEmail(raw, facts = [], opts = {}) {
  const { headers, body } = splitHeaders(raw.slice(0, 400000));
  const pick = ["from", "reply-to", "return-path", "to", "subject", "date", "message-id"];
  const lines = ["SAVED EMAIL (from the .eml file)"];
  for (const k of pick) { const v = header(headers, k); if (v) lines.push(`- ${k}: ${v.slice(0, 300)}`); }
  const dkim = headers.filter(([k]) => k.toLowerCase() === "dkim-signature").map(([, v]) => (v.match(/\bd=([^;\s]+)/) || [])[1]).filter(Boolean);
  if (dkim.length) lines.push(`- DKIM signed by: ${dkim.join(", ")}`);
  const received = headers.filter(([k]) => k.toLowerCase() === "received").length;
  lines.push(`- Number of servers it passed through: ${received}`);
  const names = [...raw.matchAll(/(?:filename|name)\*?=(?:UTF-8'')?"?([^";\r\n]+)/gi)].map(m => decodeURIComponent(m[1].trim())).filter(n => /\.[a-z0-9]{2,5}$/i.test(n));
  const uniq = [...new Set(names)].slice(0, 10);
  if (uniq.length) {
    const risky = uniq.filter(n => DANGEROUS_EXT.includes(n.split(".").pop().toLowerCase()) || /\.(pdf|docx?|xlsx?|jpe?g|png)\.[a-z0-9]{2,4}$/i.test(n));
    lines.push(`- Attachments: ${uniq.join(", ")}`);
    if (risky.length) lines.push(`- DANGEROUS attachment types (can run programs or hide malware): ${risky.join(", ")}`);
  }
  const gw = [];
  if (headers.some(([k]) => /^x-proofpoint-/i.test(k))) gw.push("Proofpoint");
  if (headers.some(([k]) => /^x-cloud-sec-av-|^x-avanan/i.test(k))) gw.push("Avanan (Check Point)");
  if (headers.some(([k]) => /^x-mimecast-/i.test(k))) gw.push("Mimecast");
  if (headers.some(([k]) => /^x-barracuda-/i.test(k))) gw.push("Barracuda");
  if (headers.some(([k]) => /^x-ess-|^x-sophos-/i.test(k))) gw.push("Sophos");
  const authFacts = [];
  if (opts.partial) lines.push("- Rebuilt on a phone: no routing or authentication headers are available, so sender checks couldn't be done.");
  else lines.push(...senderAuth(headers, gw, authFacts));
  if (gw.length) lines.push(`- This message passed through the company's email security service (${gw.join(", ")}) and was delivered. Those services rewrite links (urldefense.com, safelinks, avanan.click and similar) and may add warning banners; the rewriting is normal and is NOT a scam sign. Delivery does not prove the email is safe: judge the original message.`);
  const spam = header(headers, "x-forefront-antispam-report");
  const scl = (spam.match(/SCL:(-?\d+)/) || [])[1], sfv = (spam.match(/SFV:([A-Z]+)/) || [])[1];
  if (sfv === "SPM" || (scl && Number(scl) >= 5)) lines.push(`- Microsoft's spam filter marked this message as SPAM (spam score ${scl ?? "high"} out of 9).`);

  const text = bodyText(headers, body).replace(/\s+/g, " ").trim();
  const subject = header(headers, "subject");
  const fwd = /^\s*(fwd?|fw)\s*:/i.test(subject) || /(begin forwarded message|-+ ?forwarded message ?-+|-+ ?original message ?-+)/i.test(text);
  // A saved file that was forwarded: its checks describe the forwarder, not the original sender. From the
  // mailbox buttons the message is the original, so its checks always count, whatever the subject says.
  if (!fwd || opts.fromMailbox) facts.push(...authFacts);
  if (fwd && opts.fromMailbox) {
    lines.push("- The subject or body mentions forwarding, but this is the message exactly as it arrived in the mailbox, so the authentication results above describe whoever actually sent it. If they failed, that is still a red flag. If a coworker or friend forwarded it, also judge the original message inside the body.");
  } else if (fwd) {
    const orig = (text.match(/(?:begin forwarded message|forwarded message|original message)[^]*?from:\s*([^\n]{0,160}?)(?=\s+(?:date|sent|to|subject|cc):)/i) || [])[1];
    lines.push(`- THIS EMAIL WAS FORWARDED. The From address and the authentication results above belong to the person who forwarded it, NOT to the original sender, so they say nothing about whether the original message is genuine. Judge the original message inside the body.${orig ? ` The original message claims to be from: ${orig.trim()}` : ""}`);
  }

  const { links, images } = emailLinks(raw);
  const count = (arr) => { const c = {}; for (const u of arr) { const h = hostOf(u); if (h) c[h] = (c[h] || 0) + 1; } return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([h, n]) => `${h} (${n})`).join(", "); };
  if (links.length) lines.push(`- Where the links in the email REALLY go (website, number of links): ${count(links)}`);
  else lines.push("- No clickable links were found in the email.");
  if (images.length) lines.push(`- Images loaded from (remote images can tell the sender you opened the email): ${count(images)}`);

  lines.push(`- Body (start): ${text.slice(0, 5000)}`);
  return lines.join("\n");
}

// ---------- HTML attachments ----------
// Many phishing emails attach an .html file that opens a fake login page locally.
// We never run it; we read it as text and pull out where it sends data.
export async function analyzeHtmlAttachment(name, html, recipients = []) {
  const src = html.slice(0, 1000000);
  const abs = (u) => { try { return new URL(u).href; } catch { return ""; } };
  const formTargets = [...src.matchAll(/<form[^>]*\saction=["']?([^"'\s>]+)/gi)].map(m => abs(m[1])).filter(Boolean);
  const scriptTargets = [...src.matchAll(/(?:fetch|open|\.post|\.ajax|action\s*=|location(?:\.href)?\s*=)\s*\(?\s*["'`](https?:\/\/[^"'`\s]+)/gi)].map(m => abs(m[1])).filter(Boolean);
  const links = [...src.matchAll(/href=["'](https?:\/\/[^"']+)/gi)].map(m => m[1]);
  const asksPassword = /<input[^>]+type=["']?password/i.test(src);
  const obfuscated = /(atob\(|unescape\(|eval\(|String\.fromCharCode|document\.write\()/i.test(src);
  const title = (src.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const targets = [...new Set([...formTargets, ...scriptTargets])].filter((u) => !/(^|\.)(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|code\.jquery\.com|ajax\.googleapis\.com)$/i.test((() => { try { return new URL(u).hostname; } catch { return ""; } })())).slice(0, 5);
  const lines = [`HTML ATTACHMENT: ${name}`];
  if (title) lines.push(`- Title: ${textOf(title).slice(0, 200)}`);
  lines.push(`- Asks for a password: ${asksPassword ? "yes" : "no"}`);
  lines.push(`- Sends form data to: ${targets.length ? targets.join(", ") : "no outside address found"}`);
  let L = null;
  try { L = await analyzeLoader(src, recipients); } catch (e) { console.error("loader analysis failed", e && e.message); }
  lines.push(`- Uses hidden or scrambled code: ${obfuscated || (L && (L.loader || L.layersFound)) ? "yes" : "no"}`);
  if (L) {
    if (L.loader) {
      lines.push(`- LOADER: this file is built to fetch a hidden web page and write it into the browser when opened. What its code does: ${L.signs.join("; ")}. Real businesses do not send attachments like this; it is a well-known way to deliver a fake sign-in page past email filters.`);
    } else if (L.signs.length) lines.push(`- Code in the file: ${L.signs.join("; ")}.`);
    if (L.scripts.length) lines.push(`- Loads code from: ${[...new Set(L.scripts.map((u) => { try { return new URL(u).hostname; } catch { return u; } }))].slice(0, 5).join(", ")}`);
    const mask = (u) => { let x = u; for (const e of [...recipients, ...L.emails]) { x = x.split(e).join("[recipient's email]"); try { x = x.split(encodeURIComponent(e)).join("[recipient's email]"); } catch {} } return x; };
    if (L.hiddenUrls.length) lines.push(`- HIDDEN ADDRESS, decoded by Fakes.com${L.decrypted ? " after undoing the file's encryption" : ""}: ${L.hiddenUrls.slice(0, 3).map(mask).join(", ")}. This is where the file really goes; it is not visible in the file.`);
    else if (L.loader && L.signs.some((x) => /decrypts|encryption/.test(x))) lines.push("- The hidden address is encrypted and Fakes.com could not decode it. That it is hidden at all is a red flag.");
    if (L.addressedToRecipient.length) lines.push("- ADDRESSED TO THE RECIPIENT: the file has the recipient's own email address built into it (one of the addresses this email was sent to). Phishing kits do this so the fake page opens with the person's address already filled in, which makes it look like their real sign-in. Say 'this file builds a hidden page addressed to you'; do not repeat the address.");
    else if (L.emails.length) lines.push(`- Email addresses written into the file: ${L.emails.length} (a fake sign-in page often has the target's address built in).`);
  }
  // Only each hidden site's home page is checked, never the address itself: it can carry the
  // recipient's email, and loading it would tell the scammer the file was opened.
  for (const u of (L ? L.hiddenUrls : []).slice(0, 3)) { try { targets.push(new URL(u).origin + "/"); } catch {} }
  if (links.length) lines.push(`- Links to: ${[...new Set(links.map(l => { try { return new URL(l).hostname; } catch { return l; } }))].slice(0, 8).join(", ")}`);
  lines.push(`- Visible text (start): ${textOf(src).slice(0, 2500)}`);
  return { summary: lines.join("\n"), targets, linksText: links.slice(0, 10).join(" ") };
}

export const DANGEROUS_EXT = ["exe","msi","bat","cmd","com","scr","pif","js","jse","vbs","vbe","wsf","wsh","ps1","jar","lnk","iso","img","vhd","vhdx","zip","rar","7z","gz","tar","cab","hta","reg","dll","apk","dmg","pkg","app","xll","docm","xlsm","pptm","dotm","xltm","one","svg"];
