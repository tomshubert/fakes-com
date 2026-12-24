// Console only: the last 40 Gmail add-on calls as Google sent them (no tokens, no email content). See diag() in
// functions/api/gmail/[fn].js.
import { isAdmin } from "../../../lib/office-clients.js";
const json = (obj, status = 200) => new Response(JSON.stringify(obj, null, 1), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return json({ error: "Sign in." }, 401);
  // ?checker=1: why recent checker answers couldn't be read (see lib/checker.js retry; counts only).
  if (new URL(request.url).searchParams.get("checker")) return json(JSON.parse((await env.LIMITS.get("checkerdiag")) || "[]"));
  // ?flow=1: the office sign-up approval step (functions/api/office/flow.js flowDiag; no tokens).
  if (new URL(request.url).searchParams.get("flow")) return json(JSON.parse((await env.LIMITS.get("flowdiag")) || "[]"));
  return json(JSON.parse((await env.LIMITS.get("gmaildiag")) || "[]"));
}
