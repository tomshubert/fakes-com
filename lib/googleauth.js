// Verifies Google-signed ID tokens (JWT, RS256) sent with every Gmail add-on request:
// - the system ID token proves the request comes from Google's add-on service for our deployment
//   (audience = our endpoint URL, email = the add-on's Google service account);
// - the user ID token says who clicked (email, and hd = their Google Workspace domain).
const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
let cache = { at: 0, keys: [] };
const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const decodeJson = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

async function getKeys(force) {
  if (!force && cache.keys.length && Date.now() - cache.at < 6 * 3600 * 1000) return cache.keys;
  const r = await fetch(KEYS_URL);
  if (!r.ok) throw new Error("google keys " + r.status);
  cache = { at: Date.now(), keys: (await r.json()).keys || [] };
  return cache.keys;
}

export async function verifyGoogleIdToken(token, { aud } = {}) {
  if (!token) throw new Error("missing token");
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("bad token");
  const head = decodeJson(parts[0]), claims = decodeJson(parts[1]);
  if (head.alg !== "RS256") throw new Error("bad alg");
  let jwk = (await getKeys(false)).find((k) => k.kid === head.kid);
  if (!jwk) jwk = (await getKeys(true)).find((k) => k.kid === head.kid);
  if (!jwk) throw new Error("unknown key");
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) throw new Error("bad signature");
  if (!["https://accounts.google.com", "accounts.google.com"].includes(claims.iss)) throw new Error("wrong issuer");
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp < now - 60) throw new Error("expired");
  if (aud && claims.aud !== aud) throw new Error("wrong audience");
  return claims;
}
