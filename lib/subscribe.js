// Adds an address to the weekly scam-alert email list (KV sub:<email> plus Brevo list #2, like
// functions/api/subscribe.js). Someone who unsubscribed in Brevo stays unsubscribed.
export async function addSubscriber(env, email, source = "site") {
  email = String(email || "").trim().toLowerCase();
  if (!env.LIMITS || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return false;
  const key = `sub:${email}`;
  if (!(await env.LIMITS.get(key))) await env.LIMITS.put(key, JSON.stringify({ email, signed_up: new Date().toISOString(), source: String(source).slice(0, 40) }));
  if (env.BREVO_API_KEY) {
    try {
      const r = await fetch("https://api.brevo.com/v3/contacts", {
        method: "POST",
        headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ email, listIds: [Number(env.BREVO_LIST_ID || 2)], updateEnabled: true }),
      });
      if (!r.ok) console.log("brevo contact", r.status, (await r.text()).slice(0, 200));
    } catch (e) { console.log("brevo contact error", String(e)); }
  }
  return true;
}
