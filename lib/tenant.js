// Is an email domain a real Microsoft 365 organization? Returns its tenant ID, or null.
const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad"; // personal Microsoft accounts (outlook.com, hotmail.com)

// The Microsoft 365 tenant ID for an email domain, or null if the domain isn't a real Microsoft 365
// organization. Two public Microsoft lookups: getuserrealm says whether the domain is "Managed" (or federated
// to the organization's own sign-in) and whether it's an unclaimed "viral" tenant; the OpenID page gives the
// tenant ID. Gmail, Outlook.com and similar come back federated to Microsoft's consumer service and are refused.
export async function tenantOf(domain) {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) return null;
  try {
    const realm = await (await fetch(`https://login.microsoftonline.com/getuserrealm.srf?login=${encodeURIComponent("x@" + domain)}&json=1`)).json();
    const org = (realm.NameSpaceType === "Managed" || (realm.NameSpaceType === "Federated" && String(realm.DomainName || "").toLowerCase() === domain.toLowerCase()))
      && !realm.IsViral && !/live\.com$/i.test(realm.DomainName || "");
    if (!org) return null;
    const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(domain)}/v2.0/.well-known/openid-configuration`);
    if (!r.ok) return null;
    const m = String((await r.json()).issuer || "").match(/microsoftonline\.com\/([0-9a-f-]{36})\//i);
    const tid = m && m[1].toLowerCase();
    return tid && tid !== CONSUMER_TENANT ? tid : null;
  } catch { return null; }
}

