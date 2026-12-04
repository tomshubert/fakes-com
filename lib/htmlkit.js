// Reads phishing HTML attachments as text, without ever running them.
// Modern phishing attachments are often "loaders": a small file that unscrambles a hidden web address
// (base64, sometimes AES-encrypted with CryptoJS), downloads the real fake sign-in page from it and
// writes it into the browser with document.write. Many also carry the recipient's email address, so the
// fake page opens with it already filled in. This file spots that pattern and, when it can, undoes the
// scrambling to show where the file would really go. Nothing is fetched or executed here.

const URL_RE = /https?:\/\/[^\s"'`<>\\)]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}/g;
// Library and standards addresses that show up in ordinary HTML and mean nothing.
const IGNORE_HOSTS = /(^|\.)(w3\.org|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|code\.jquery\.com|ajax\.googleapis\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|schema\.org|xmlsoap\.org|openxmlformats\.org)$/i;
const MAX_ATTEMPTS = 400;
const TIME_BUDGET_MS = 1500;

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } };
const printable = (s) => s.length > 0 && (s.match(/[\x20-\x7e\r\n\t]/g) || []).length / s.length > 0.95;

function b64ToBytes(s) {
  try {
    let t = s.replace(/[\s\\]/g, "").replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) t += "=";
    const bin = atob(t);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch { return null; }
}
const bytesToStr = (b) => { try { return new TextDecoder("utf-8", { fatal: false }).decode(b); } catch { return ""; } };
const hexToBytes = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const isHex = (s) => /^[0-9a-f]+$/i.test(s) && s.length % 2 === 0;

// Undo the common JavaScript escapes inside a string literal.
function unescapeJs(s) {
  return s.replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\(["'`\\\/])/g, "$1").replace(/\\n/g, "\n");
}

function stringLiterals(src) {
  const out = [];
  for (const m of src.matchAll(/(["'`])((?:\\[\s\S]|(?!\1)[^\\\r\n]){4,}?)\1/g)) {
    out.push(unescapeJs(m[2]));
    if (out.length > 3000) break;
  }
  // String pieces glued together with + ("aHR0" + "cHM6") are joined too.
  for (const m of src.matchAll(/(?:["'][A-Za-z0-9+/=_-]{2,}["']\s*\+\s*){2,}["'][A-Za-z0-9+/=_-]{2,}["']/g)) {
    out.push(m[0].replace(/["'\s+]/g, ""));
  }
  return out;
}

// ---- MD5, only for CryptoJS's "Salted__" passphrase format (OpenSSL EVP_BytesToKey), which WebCrypto lacks.
function md5(bytes) {
  const K = new Int32Array(64), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0;
  const len = bytes.length, n = (((len + 8) >> 6) + 1) * 16, w = new Int32Array(n);
  for (let i = 0; i < len; i++) w[i >> 2] |= bytes[i] << ((i % 4) * 8);
  w[len >> 2] |= 0x80 << ((len % 4) * 8);
  w[n - 2] = len * 8;
  let a = 0x67452301, b = 0xefcdab89 | 0, c = 0x98badcfe | 0, d = 0x10325476;
  for (let j = 0; j < n; j += 16) {
    let A = a, B = b, C = c, D = d;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const s = S[(i >> 4) * 4 + (i % 4)];
      const t = (A + F + K[i] + w[j + g]) | 0;
      A = D; D = C; C = B; B = (B + ((t << s) | (t >>> (32 - s)))) | 0;
    }
    a = (a + A) | 0; b = (b + B) | 0; c = (c + C) | 0; d = (d + D) | 0;
  }
  const out = new Uint8Array(16);
  [a, b, c, d].forEach((v, i) => { for (let k = 0; k < 4; k++) out[i * 4 + k] = (v >>> (k * 8)) & 255; });
  return out;
}
function evpKdf(pass, salt) {
  const p = new TextEncoder().encode(pass);
  let prev = new Uint8Array(0), out = new Uint8Array(0);
  while (out.length < 48) {
    const buf = new Uint8Array(prev.length + p.length + salt.length);
    buf.set(prev); buf.set(p, prev.length); buf.set(salt, prev.length + p.length);
    prev = md5(buf);
    const next = new Uint8Array(out.length + 16); next.set(out); next.set(prev, out.length); out = next;
  }
  return { key: out.slice(0, 32), iv: out.slice(32, 48) };
}

async function aesCbc(keyBytes, iv, ct) {
  if (!ct || ct.length < 16 || ct.length % 16 || iv.length !== 16 || ![16, 24, 32].includes(keyBytes.length)) return "";
  try {
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-CBC", false, ["decrypt"]);
    const plain = bytesToStr(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv }, key, ct)));
    return printable(plain.slice(0, 400)) ? plain : "";
  } catch { return ""; } // wrong key: the padding check fails
}
async function pbkdf2(pass, salt, iterations, hash, bytes) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash }, base, bytes * 8));
}

// Try to undo the AES layer, using only values found in the file itself.
async function tryDecrypt(src, lits, deadline) {
  const hashes = [];
  if (/sha-?512/i.test(src)) hashes.push("SHA-512");
  if (/sha-?256/i.test(src)) hashes.push("SHA-256");
  if (/sha-?1\b|sha1/i.test(src) || !hashes.length) hashes.push("SHA-1");
  const iters = [...new Set([...src.matchAll(/iterations?\s*[:=]\s*(\d{1,7})/gi)].map((m) => Number(m[1])).filter((n) => n > 0 && n <= 300000))];
  if (!iters.length) iters.push(1000, 1);
  const keySizes = [...new Set([...src.matchAll(/keySize\s*[:=]\s*(\d+)(?:\s*\/\s*(\d+))?/gi)].map((m) => (m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1])) * 4).filter((b) => [16, 24, 32].includes(b)))];
  if (!keySizes.length) keySizes.push(32, 16);

  const passes = [...new Set(lits.filter((s) => s.length >= 4 && s.length <= 128 && !/\s{2}|[<>{}]/.test(s) && !/^https?:/i.test(s)))].slice(0, 60);
  const hexes = [...new Set(lits.filter((s) => isHex(s) && [16, 24, 32, 48, 64].includes(s.length)))].slice(0, 20);
  const ivs = hexes.filter((h) => h.length === 32).map(hexToBytes);
  const salts = hexes.map(hexToBytes);
  const keys = hexes.filter((h) => [32, 48, 64].includes(h.length)).map(hexToBytes);

  // Candidate ciphertexts: long base64 or hex strings, or CryptoJS JSON {ct, iv, s}.
  const cts = [];
  for (const s of lits) {
    if (s.length < 24) continue;
    if (/^\s*\{[\s\S]*"ct"\s*:/.test(s)) {
      try { const j = JSON.parse(s); cts.push({ ct: b64ToBytes(j.ct), iv: j.iv && hexToBytes(j.iv), salt: j.s && hexToBytes(j.s) }); } catch {}
      continue;
    }
    if (isHex(s) && s.length >= 96) {
      const all = hexToBytes(s);
      cts.push({ ct: all });
      cts.push({ salt: all.slice(0, 16), iv: all.slice(16, 32), ct: all.slice(32) }); // salt + iv + data
      continue;
    }
    if (/^[A-Za-z0-9+/=_-]+$/.test(s.replace(/\s/g, "")) && s.length >= 44) {
      const b = b64ToBytes(s);
      if (!b) continue;
      if (bytesToStr(b.slice(0, 8)) === "Salted__") cts.push({ openssl: true, salt: b.slice(8, 16), ct: b.slice(16) });
      else {
        cts.push({ ct: b });
        if (b.length > 48) cts.push({ salt: b.slice(0, 16), iv: b.slice(16, 32), ct: b.slice(32) });
        const inner = bytesToStr(b);
        if (isHex(inner) && inner.length >= 96) {
          const all = hexToBytes(inner);
          cts.push({ salt: all.slice(0, 16), iv: all.slice(16, 32), ct: all.slice(32) });
        }
      }
    }
  }
  let attempts = 0;
  const found = [];
  const done = () => attempts >= MAX_ATTEMPTS || Date.now() > deadline || found.length;
  for (const c of cts.slice(0, 12)) {
    if (c.openssl) {
      for (const p of passes) {
        if (done()) break;
        attempts++;
        const { key, iv } = evpKdf(p, c.salt);
        const out = await aesCbc(key, iv, c.ct);
        if (out) found.push(out);
      }
      continue;
    }
    const ivList = c.iv ? [c.iv] : ivs;
    // A raw key written in the file as hex.
    for (const k of keys) for (const iv of ivList) { if (done()) break; attempts++; const out = await aesCbc(k, iv, c.ct); if (out) found.push(out); }
    // A passphrase run through PBKDF2.
    const saltList = c.salt ? [c.salt] : salts;
    for (const p of passes) for (const salt of saltList) for (const h of hashes) for (const it of iters) for (const ks of keySizes) {
      if (done()) break;
      attempts++;
      try {
        const derived = await pbkdf2(p, salt, it, h, ks + (ivList.length ? 0 : 16));
        const key = derived.slice(0, ks);
        for (const iv of ivList.length ? ivList : [derived.slice(ks, ks + 16)]) { const out = await aesCbc(key, iv, c.ct); if (out) found.push(out); }
      } catch {}
    }
    if (found.length) break;
  }
  return { plain: found[0] || "", attempts };
}

// Peel base64 layers off string literals (up to three deep) and collect anything readable.
function peelBase64(lits) {
  const out = [];
  let layer = lits.filter((s) => s.length >= 12);
  for (let depth = 0; depth < 3 && layer.length; depth++) {
    const next = [];
    for (const s of layer) {
      const t = s.replace(/\s/g, "");
      if (!/^[A-Za-z0-9+/=_-]{12,}$/.test(t) || isHex(t)) continue;
      const b = b64ToBytes(t);
      if (!b) continue;
      const str = bytesToStr(b);
      if (str.startsWith("Salted__") || !printable(str.slice(0, 300))) continue;
      out.push(str);
      next.push(...stringLiterals(str), str.trim());
    }
    layer = next.slice(0, 500);
  }
  return out;
}

const cleanUrl = (u) => u.replace(/[.,;:'"]+$/, "");
const realUrls = (text) => [...new Set([...text.matchAll(URL_RE)].map((m) => cleanUrl(m[0])).filter((u) => hostOf(u) && !IGNORE_HOSTS.test(hostOf(u))))];

// recipients: the addresses the email was sent to (lowercase), so we can say the file is addressed to them.
export async function analyzeLoader(src, recipients = []) {
  const lits = stringLiterals(src);
  const lowered = src.toLowerCase();
  const signs = [];
  const has = (re) => re.test(src);
  if (has(/\batob\s*\(/)) signs.push("unscrambles hidden text (atob)");
  if (has(/crypto-?js|CryptoJS\b/i)) signs.push("loads an encryption library (CryptoJS)");
  if (has(/AES\.decrypt|crypto\.subtle\.decrypt/)) signs.push("decrypts hidden content (AES)");
  if (has(/PBKDF2|deriveKey|deriveBits/)) signs.push("builds a decryption key (PBKDF2)");
  if (has(/document\.write\s*\(|\.innerHTML\s*=|document\.documentElement\.innerHTML|insertAdjacentHTML/)) signs.push("writes a new page into the browser (document.write or innerHTML)");
  if (has(/\bfetch\s*\(|XMLHttpRequest|\$\.(ajax|get|post)\s*\(|axios\./)) signs.push("downloads content from the internet (fetch)");
  if (has(/\beval\s*\(|new\s+Function\s*\(/)) signs.push("runs hidden code (eval)");
  if (has(/unescape\s*\(|String\.fromCharCode|decodeURIComponent\s*\(\s*escape/)) signs.push("decodes scrambled characters");
  if (has(/(?:window\.|document\.|top\.)?location(?:\.href)?\s*=|location\.(?:replace|assign)\s*\(/)) signs.push("sends the browser to another address");
  const scripts = [...src.matchAll(/<script[^>]+src=["']?([^"'\s>]+)/gi)].map((m) => m[1]);

  const bigBlob = lits.some((s) => s.length > 400 && /^[A-Za-z0-9+/=\s_-]+$/.test(s));
  const loader = (signs.length >= 3 && /fetch|writes a new page|decrypts|unscrambles/.test(signs.join(" "))) || (bigBlob && signs.length >= 2);

  // Readable layers: the file itself, base64 layers, and the AES layer if we can open it.
  const layers = peelBase64(lits);
  let decrypted = "", attempts = 0;
  if (/AES|crypto\.subtle|CryptoJS/i.test(src)) {
    const r = await tryDecrypt(src, [...lits, ...layers.map((l) => l.trim()), ...layers.flatMap(stringLiterals)], Date.now() + TIME_BUDGET_MS);
    decrypted = r.plain; attempts = r.attempts;
    if (decrypted) layers.push(decrypted, ...peelBase64(stringLiterals(decrypted).concat(decrypted.trim())));
  }
  const visibleUrls = realUrls(src);
  const hiddenUrls = realUrls(layers.join("\n")).filter((u) => !visibleUrls.includes(u));

  // Email addresses written into the file or its hidden layers. Look for base64-encoded recipients too.
  const allText = src + "\n" + layers.join("\n");
  const emails = new Set([...allText.matchAll(EMAIL_RE)].map((m) => m[0].toLowerCase()).filter((e) => !/\.(png|jpe?g|gif|svg|webp|css|js)$/.test(e) && !/@(example\.|w3\.org|sentry)/.test(e)));
  for (const r of recipients) {
    const enc = btoa(r).replace(/=+$/, "");
    if (lowered.includes(r) || src.includes(enc) || src.includes(enc.slice(0, -1))) emails.add(r);
  }
  const addressedToRecipient = [...emails].filter((e) => recipients.includes(e));

  return { loader, signs, scripts, hiddenUrls, visibleUrls, emails: [...emails].slice(0, 5), addressedToRecipient, decrypted: !!decrypted, triedDecrypt: attempts > 0, layersFound: layers.length };
}
