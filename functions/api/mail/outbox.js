// GET /api/mail/outbox?id=...: the Google Apps Script that sends hello@fakes.com's mail collects one queued
// message here (see lib/mail.js). Each message can be collected once, within 10 minutes of being queued.
export async function onRequestGet({ request, env }) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^[0-9a-f]{40}$/.test(id) || !env.LIMITS) return new Response("not found", { status: 404 });
  const key = `mail:out:${id}`;
  const m = await env.LIMITS.get(key);
  if (!m) return new Response("not found", { status: 404 });
  await env.LIMITS.delete(key);
  return new Response(m, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
