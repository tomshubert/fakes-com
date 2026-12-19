// GET /api/office/emailcheck (console only): asks Brevo whether this site can use it, without sending anything.
import { isAdmin } from "../../../lib/office-clients.js";
export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return Response.json({ error: "Sign in." }, { status: 401 });
  if (!env.BREVO_API_KEY) return Response.json({ ok: false, error: "BREVO_API_KEY isn't set." });
  const r = await fetch("https://api.brevo.com/v3/account", { headers: { "api-key": env.BREVO_API_KEY, accept: "application/json" } });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch {}
  return Response.json({ ok: r.ok, status: r.status, message: j.message || null, plan: (j.plan || []).map((p) => ({ type: p.type, credits: p.credits })) }, { headers: { "cache-control": "no-store" } });
}
