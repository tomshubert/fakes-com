// Exchange Online admin API: the same service the Exchange PowerShell module uses (as in Tom's
// console.tomshubert.com). Called with the subscribing admin's own sign-in (delegated Exchange.Manage),
// only during sign-up, to count their mailboxes and install the Outlook button for everyone.

export async function exo(token, tid, cmdlet, params = {}) {
  const rows = [];
  const c = claimsOf(token);
  const anchorUpn = c.upn || c.unique_name || c.preferred_username || "";
  let url = `https://outlook.office365.com/adminapi/beta/${tid}/InvokeCommand`;
  for (let page = 0; page < 50 && url; page++) {
    const r = await fetch(url, {
      method: page ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-ResponseFormat": "json", "X-AnchorMailbox": anchorUpn ? `UPN:${anchorUpn}` : `APP:SystemMailbox{bb558c35-97f1-4cb9-8ff7-d53741dc928c}@${tid}` },
      body: page ? undefined : JSON.stringify({ CmdletInput: { CmdletName: cmdlet, Parameters: params } }),
    });
    const t = await r.text(); let j = null;
    try { j = t ? JSON.parse(t) : null; } catch {}
    if (!r.ok) {
      const msg = (j && ((j.error && j.error.details && j.error.details[0] && j.error.details[0].message) || (j.error && j.error.message))) || t.slice(0, 200) || `HTTP ${r.status}`;
      const e = new Error(String(msg).replace(/\|.*$/s, "").trim()); e.status = r.status; throw e;
    }
    rows.push(...((j && j.value) || []));
    url = j && j["@odata.nextLink"];
  }
  return rows;
}

// Decode (not verify) a token's claims; Exchange itself verifies the token, we only read which tenant it is for.
export function claimsOf(token) {
  try {
    const p = token.split(".")[1];
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((p.length + 3) % 4)), (c) => c.charCodeAt(0))));
  } catch { return {}; }
}

export const ADDIN_ID = "42f10caf-5349-4dfb-be14-1c59db3e081f";   // Id in office/addin/manifest.xml
export const MANIFEST_URL = "https://office.fakes.com/office/addin/manifest.xml";

// Count licensed user mailboxes (shared, room and other mailboxes don't count).
export async function listUserMailboxes(token, tid) {
  const rows = await exo(token, tid, "Get-Mailbox", { RecipientTypeDetails: "UserMailbox", ResultSize: "Unlimited" });
  return rows.map((r) => ({ name: String(r.DisplayName || r.Name || "").slice(0, 120), email: String(r.PrimarySmtpAddress || r.WindowsEmailAddress || "").toLowerCase(), upn: String(r.UserPrincipalName || "").toLowerCase() })).filter((m) => m.email);
}
export async function countUserMailboxes(token, tid) {
  return (await listUserMailboxes(token, tid)).length;
}

// True when the token is for Exchange Online and still valid (Exchange checks the signature itself).
export function exchangeTokenOk(token) {
  const c = claimsOf(token);
  const aud = String(c.aud || "");
  return !!c.tid && /^[0-9a-f-]{36}$/i.test(c.tid) && (aud === "https://outlook.office365.com" || aud === "00000002-0000-0ff1-ce00-000000000000" || aud.startsWith("https://outlook.office365.com")) && c.exp > Date.now() / 1000;
}

export async function orgName(token, tid) {
  const [o] = await exo(token, tid, "Get-OrganizationConfig");
  return (o && (o.DisplayName || o.Name)) || "";
}

// Take the Outlook button back out (subscription ended).
export async function uninstallForEveryone(token, tid) {
  const apps = await exo(token, tid, "Get-App", { OrganizationApp: true });
  if (!apps.find((a) => String(a.AppId || a.Identity || "").toLowerCase().includes(ADDIN_ID))) return "not installed";
  await exo(token, tid, "Remove-App", { Identity: ADDIN_ID, OrganizationApp: true, Confirm: false });
  return "removed";
}

// Install the Outlook button for everyone in the organization (or turn it back on), enabled by default.
export async function installForEveryone(token, tid, onlyFor) {
  const who = onlyFor ? { ProvidedTo: "SpecificUsers", UserList: [onlyFor] } : { ProvidedTo: "Everyone" };
  const apps = await exo(token, tid, "Get-App", { OrganizationApp: true });
  const mine = apps.find((a) => String(a.AppId || a.Identity || "").toLowerCase().includes(ADDIN_ID));
  if (mine) {
    await exo(token, tid, "Set-App", { Identity: ADDIN_ID, OrganizationApp: true, Enabled: true, ...who, DefaultStateForUser: "Enabled" });
    return "updated";
  }
  await exo(token, tid, "New-App", { OrganizationApp: true, Url: MANIFEST_URL, ...who, DefaultStateForUser: "Enabled" });
  return "installed";
}
