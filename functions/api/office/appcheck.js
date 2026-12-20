// GET /api/office/appcheck (console only): can our app get its own Microsoft token? Proves OFFICE_APP_SECRET works.
import { isAdmin } from "../../../lib/office-clients.js";
import { appToken } from "../../../lib/apptoken.js";
export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return Response.json({ error: "Sign in." }, { status: 401 });
  try { await appToken(env, "fafe5285-5a1b-465e-9090-3be6a6e45243"); return Response.json({ ok: true }); }
  catch (e) { return Response.json({ ok: false, error: e.message.slice(0, 200) }); }
}
