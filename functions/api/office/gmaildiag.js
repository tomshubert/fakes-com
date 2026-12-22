// Console only: the last 40 Gmail add-on calls as Google sent them (no tokens, no email content). See diag() in
// functions/api/gmail/[fn].js.
import { isAdmin } from "../../../lib/office-clients.js";
const json = (obj, status = 200) => new Response(JSON.stringify(obj, null, 1), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  return json(JSON.parse((await env.LIMITS.get("gmaildiag")) || "[]"));
}
