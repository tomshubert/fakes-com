// The Fakes.com Check app acting on its own in a customer's Microsoft 365 (after their Global Admin approved it
// and gave it the Exchange Administrator role): client-credentials tokens, signed with the app secret
// OFFICE_APP_SECRET (created by Tom in Entra, pasted into Cloudflare; never in the repo). Cached for 50 minutes.
const CLIENT_ID = "cba71fe9-c223-42f6-acc9-d9355b862dbe";
const cache = new Map();

export const appReady = (env) => !!env.OFFICE_APP_SECRET;

export async function appToken(env, tid, scope = "https://outlook.office365.com/.default") {
  if (!env.OFFICE_APP_SECRET) throw new Error("The app secret isn't set up yet.");
  const key = tid + " " + scope, hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.token;
  const r = await fetch(`https://login.microsoftonline.com/${tid}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: env.OFFICE_APP_SECRET, scope, grant_type: "client_credentials" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const e = new Error((j.error_description || j.error || `token ${r.status}`).split("\r\n")[0]); e.code = j.error; throw e;
  }
  cache.set(key, { token: j.access_token, exp: Date.now() + 50 * 60 * 1000 });
  return j.access_token;
}

export const EXCHANGE_ADMIN_ROLE = "29232cdf-9323-42fd-ade2-1d097af3e4de";
export const APP_ID = CLIENT_ID;

// With the approving admin's own Graph sign-in (delegated RoleManagement.ReadWrite.Directory): give our app's
// service principal in their tenant the Exchange Administrator role, so it can install and count on its own.
export async function grantExchangeRole(graphToken, note = () => {}) {
  const g = (path, init = {}) => fetch("https://graph.microsoft.com/v1.0" + path, { ...init, headers: { Authorization: "Bearer " + graphToken, "content-type": "application/json", ...(init.headers || {}) } });
  const fail = async (r, step) => {
    const t = await r.text().catch(() => ""); let code = "", msg = t;
    try { const j = JSON.parse(t); code = (j.error && j.error.code) || ""; msg = (j.error && j.error.message) || t; } catch {}
    const e = new Error(`${step}: ${code ? code + ": " : ""}${String(msg).slice(0, 220)}`); e.status = r.status; e.code = code; note(`${step} ${r.status} ${code}`); throw e;
  };
  // Right after the admin approves, Microsoft can take a little while before our app's service principal shows up
  // in their directory (Dec 23, 2026: loansbyalan.com failed here). Look a few times before giving up.
  let spId = null;
  for (let i = 0; i < 6 && !spId; i++) {
    if (i) await new Promise((res) => setTimeout(res, 3000));
    const r = await g(`/servicePrincipals?$filter=appId eq '${CLIENT_ID}'&$select=id`);
    if (!r.ok) await fail(r, "find app");
    const sp = await r.json().catch(() => ({}));
    spId = sp.value && sp.value[0] && sp.value[0].id;
    note(`find app try ${i + 1}: ${spId ? "found" : "not yet"}`);
  }
  if (!spId) { const e = new Error("Our app isn't showing in your Microsoft 365 yet (Microsoft can take a few minutes after approval)."); e.code = "sp_not_found"; throw e; }
  const hr = await g(`/roleManagement/directory/roleAssignments?$filter=principalId eq '${spId}' and roleDefinitionId eq '${EXCHANGE_ADMIN_ROLE}'`);
  if (!hr.ok) await fail(hr, "check role");
  const have = await hr.json().catch(() => ({}));
  if (have.value && have.value.length) { note("role already there"); return { spId, already: true }; }
  const r = await g("/roleManagement/directory/roleAssignments", { method: "POST", body: JSON.stringify({ principalId: spId, roleDefinitionId: EXCHANGE_ADMIN_ROLE, directoryScopeId: "/" }) });
  if (!r.ok) await fail(r, "give role");
  note("role given");
  return { spId, already: false };
}
