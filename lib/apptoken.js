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
export async function grantExchangeRole(graphToken) {
  const g = (path, init = {}) => fetch("https://graph.microsoft.com/v1.0" + path, { ...init, headers: { Authorization: "Bearer " + graphToken, "content-type": "application/json", ...(init.headers || {}) } });
  const sp = await (await g(`/servicePrincipals?$filter=appId eq '${CLIENT_ID}'&$select=id`)).json();
  const spId = sp.value && sp.value[0] && sp.value[0].id;
  if (!spId) throw new Error("Our app isn't approved in your Microsoft 365 yet.");
  const have = await (await g(`/roleManagement/directory/roleAssignments?$filter=principalId eq '${spId}' and roleDefinitionId eq '${EXCHANGE_ADMIN_ROLE}'`)).json();
  if (have.value && have.value.length) return { spId, already: true };
  const r = await g("/roleManagement/directory/roleAssignments", { method: "POST", body: JSON.stringify({ principalId: spId, roleDefinitionId: EXCHANGE_ADMIN_ROLE, directoryScopeId: "/" }) });
  if (!r.ok) { const t = await r.text(); const e = new Error(t.slice(0, 300)); e.status = r.status; throw e; }
  return { spId, already: false };
}
