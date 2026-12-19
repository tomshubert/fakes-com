// Verifies the Cloudflare Access sign-in in front of console.fakes.com (Tom's Cloudflare login, "Tom only"
// policy). Access adds a signed token to every request it lets through (Cf-Access-Jwt-Assertion); we check
// its signature against the team's published keys, the console's audience tag and the expiry, so the header
// can't be faked by calling the site some other way. Settings: CF_ACCESS_TEAM, CF_ACCESS_AUD.
let cache = { at: 0, keys: [] };
const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const json = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

async function keys(env, force) {
  if (!force && cache.keys.length && Date.now() - cache.at < 3600 * 1000) return cache.keys;
  const r = await fetch(`https://${env.CF_ACCESS_TEAM}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("access certs " + r.status);
  cache = { at: Date.now(), keys: (await r.json()).keys || [] };
  return cache.keys;
}

function tokenFrom(request) {
  const h = request.headers.get("cf-access-jwt-assertion");
  if (h) return h;
  const m = (request.headers.get("cookie") || "").match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? m[1] : "";
}

// The signed-in email if the request carries a valid Access token for the console, else null.
export async function accessEmail(request, env) {
  if (!env.CF_ACCESS_TEAM || !env.CF_ACCESS_AUD) return null;
  const token = tokenFrom(request);
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const head = json(parts[0]), claims = json(parts[1]);
    if (head.alg !== "RS256") return null;
    let jwk = (await keys(env)).find((k) => k.kid === head.kid);
    if (!jwk) jwk = (await keys(env, true)).find((k) => k.kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const now = Math.floor(Date.now() / 1000);
    if (!ok || !aud.includes(env.CF_ACCESS_AUD) || !(claims.exp > now) || claims.iss !== `https://${env.CF_ACCESS_TEAM}`) return null;
    return claims.email || "access";
  } catch { return null; }
}
