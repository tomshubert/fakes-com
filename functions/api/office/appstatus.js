// GET /api/office/appstatus?tid=... (console only): what Exchange says about our Outlook add-in in that
// office (installed, enabled, who it's provided to). Read only.
import { isAdmin } from "../../../lib/office-clients.js";
import { exo, ADDIN_ID } from "../../../lib/exchange.js";
import { appToken } from "../../../lib/apptoken.js";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  const tid = (new URL(request.url).searchParams.get("tid") || "").toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(tid)) return json({ error: "Bad tenant." }, 400);
  try {
    const tok = await appToken(env, tid);
    const apps = await exo(tok, tid, "Get-App", { OrganizationApp: true });
    const mine = apps.filter((a) => String(a.AppId || a.Identity || "").toLowerCase().includes(ADDIN_ID));
    return json({ ok: true, count: apps.length, fakes: mine.map((a) => ({ name: a.DisplayName, enabled: a.Enabled, providedTo: a.ProvidedTo, userList: a.UserList, defaultState: a.DefaultStateForUser, version: a.AppVersion, type: a.Type })) });
  } catch (e) { return json({ ok: false, error: String(e.message).slice(0, 400) }); }
}
