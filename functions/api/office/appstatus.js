// GET /api/office/appstatus?tid=... (console only): what Exchange says about our Outlook add-in in that
// office (installed, enabled, who it's provided to). Read only.
import { isAdmin, loadClients } from "../../../lib/office-clients.js";
import { exo, ADDIN_ID, uninstallForEveryone, installForEveryone } from "../../../lib/exchange.js";
import { appToken } from "../../../lib/apptoken.js";

const TEST_ADDIN_ID = "d2ba9fb6-a668-4f35-9442-82e9827cbebf";   // Id in office/addin/manifest-test.xml
const TEST_MANIFEST_URL = "https://office.fakes.com/office/addin/manifest-test.xml";
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  const tid = (new URL(request.url).searchParams.get("tid") || "").toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(tid)) return json({ error: "Bad tenant." }, 400);
  try {
    const tok = await appToken(env, tid);
    const apps = await exo(tok, tid, "Get-App", { OrganizationApp: true });
    const mine = apps.filter((a) => String(a.AppId || a.Identity || "").toLowerCase().includes(ADDIN_ID));
    // ?mailbox=: what Exchange says that person's mailbox gets (every add-in, including ours if it reached them).
    const mbx = new URL(request.url).searchParams.get("mailbox");
    let forMailbox;
    if (mbx && /^[^\s@]+@[^\s@]+$/.test(mbx)) {
      try { forMailbox = (await exo(tok, tid, "Get-App", { Mailbox: mbx })).map((a) => ({ name: a.DisplayName, enabled: a.Enabled, type: a.Type, providedTo: a.ProvidedTo, userList: a.UserList, id: a.AppId })); }
      catch (e) { forMailbox = "error: " + String(e.message).slice(0, 300); }
    }
    return json({ ok: true, count: apps.length, forMailbox, all: apps.map((a) => ({ name: a.DisplayName, providedTo: a.ProvidedTo, userList: a.UserList, type: a.Type, enabled: a.Enabled })), fakes: mine.map((a) => ({ name: a.DisplayName, enabled: a.Enabled, providedTo: a.ProvidedTo, userList: a.UserList, defaultState: a.DefaultStateForUser, version: a.AppVersion, type: a.Type })) });
  } catch (e) { return json({ ok: false, error: String(e.message).slice(0, 400) }); }
}

// POST {tid, addUser} (console only, TEST offices only): also show the button to another mailbox in that
// office, e.g. the person running the test, who may be viewing someone else's mailbox with delegate access
// (an add-in shows for the signed-in person, not for the mailbox they've opened).
export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  let b; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const tid = String(b.tid || "").toLowerCase(), user = String(b.addUser || "").trim().toLowerCase();
  // {tid, remove:true}: take our Exchange-installed copy out of a TEST office (e.g. to install it through
  // Integrated Apps instead, which won't take an add-in Exchange already has).
  if (b.remove) {
    if (!/^[0-9a-f-]{36}$/.test(tid)) return json({ error: "Bad request." }, 400);
    const c0 = (await loadClients(env))[tid];
    if (!c0 || !c0.test) return json({ error: "Only for TEST offices." }, 400);
    try { await uninstallForEveryone(await appToken(env, tid), tid); return json({ ok: true, removed: true }); }
    catch (e) { return json({ ok: false, error: String(e.message).slice(0, 300) }); }
  }
  // {tid, reinstall:true}: remove and re-add our button in a TEST office installed for everyone (test.everyone),
  // so it picks up the current manifest (Exchange keeps the copy it had at install time).
  if (b.reinstall) {
    if (!/^[0-9a-f-]{36}$/.test(tid)) return json({ error: "Bad request." }, 400);
    const c1 = (await loadClients(env))[tid];
    if (!c1 || !c1.test || !c1.test.everyone) return json({ error: "Only for our own test tenant." }, 400);
    try { const tok = await appToken(env, tid); await uninstallForEveryone(tok, tid); return json({ ok: true, result: await installForEveryone(tok, tid) }); }
    catch (e) { return json({ ok: false, error: String(e.message).slice(0, 300) }); }
  }
  // {tid, installTest:true}: install the TEST copy of the button (office/addin/manifest-test.xml: "Check with Fakes
  // (Test)", with Outlook phone support) for everyone in our own test tenant only, next to the store copy.
  // {tid, removeTest:true} takes it out again. Exchange checks the manifest when it installs it.
  if (b.installTest || b.removeTest) {
    if (!/^[0-9a-f-]{36}$/.test(tid)) return json({ error: "Bad request." }, 400);
    const c2 = (await loadClients(env))[tid];
    if (!c2 || !c2.test || !c2.test.everyone) return json({ error: "Only for our own test tenant." }, 400);
    try {
      const tok = await appToken(env, tid);
      const apps = await exo(tok, tid, "Get-App", { OrganizationApp: true });
      const have = apps.find((a) => String(a.AppId || a.Identity || "").toLowerCase().includes(TEST_ADDIN_ID));
      if (b.removeTest) { if (have) await exo(tok, tid, "Remove-App", { Identity: TEST_ADDIN_ID, OrganizationApp: true, Confirm: false }); return json({ ok: true, removed: !!have }); }
      if (have) await exo(tok, tid, "Remove-App", { Identity: TEST_ADDIN_ID, OrganizationApp: true, Confirm: false });
      await exo(tok, tid, "New-App", { OrganizationApp: true, Url: TEST_MANIFEST_URL, ProvidedTo: "Everyone", DefaultStateForUser: "Enabled" });
      return json({ ok: true, installed: true, replaced: !!have });
    } catch (e) { return json({ ok: false, error: String(e.message).slice(0, 400) }); }
  }
  if (!/^[0-9a-f-]{36}$/.test(tid) || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(user)) return json({ error: "Bad request." }, 400);
  const c = (await loadClients(env))[tid];
  if (!c || !c.test) return json({ error: "Only for TEST offices." }, 400);
  try {
    const tok = await appToken(env, tid);
    let mbx;
    try { mbx = await exo(tok, tid, "Get-Mailbox", { Identity: user }); } catch (e) { return json({ ok: false, error: `${user} has no mailbox in this office: ` + String(e.message).slice(0, 200) }); }
    const apps = await exo(tok, tid, "Get-App", { OrganizationApp: true });
    const mine = apps.find((a) => String(a.AppId || a.Identity || "").toLowerCase().includes(ADDIN_ID));
    if (!mine) return json({ ok: false, error: "The button isn't installed in this office." });
    const list = b.replace ? [user] : [...new Set([...(mine.UserList || []).map(String), user])];
    await exo(tok, tid, "Set-App", { Identity: ADDIN_ID, OrganizationApp: true, ProvidedTo: "SpecificUsers", UserList: list, DefaultStateForUser: "Enabled" });
    return json({ ok: true, userList: list, mailbox: Array.isArray(mbx) ? (mbx[0] || {}).RecipientTypeDetails : mbx && mbx.RecipientTypeDetails });
  } catch (e) { return json({ ok: false, error: String(e.message).slice(0, 400) }); }
}
