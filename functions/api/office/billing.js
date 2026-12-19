// /api/office/billing: monthly office plan charges, emailed to OFFICE_BILLING_EMAIL (Tom's costs inbox).
// GET ?tick=1 also re-reads Stripe subscriptions (lib/office-signup.js syncStripe). It is called several times a day by .github/workflows/office-billing.yml. It does nothing except
// on the last day of the month (Pacific time), and each client's charge is sent only once per month, so it
// needs no key. POST (Fakes.com admin only) previews or sends a run by hand: {month, send}. Already-billed months are skipped.
import { syncStripe } from "../../../lib/office-signup.js";
import { isAdmin, sendCharges, chargesFor, loadClients, billedLookup, pacificToday, lastDayOf } from "../../../lib/office-clients.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  const today = pacificToday(), month = today.slice(0, 7), last = lastDayOf(month);
  // Every tick: Stripe-billed offices whose payment lapsed or who canceled lose the button, and paid ones get it.
  let stripeSync = null;
  try { stripeSync = (await syncStripe(env)).synced; } catch (e) { console.error("stripe sync", e.message); stripeSync = "failed"; }
  if (today !== last) return json({ ran: false, today, chargesGoOutOn: last, stripeSync });
  const r = await sendCharges(env, month);
  if (r.error) return json({ ran: false, error: r.error }, 500);
  // Counts only: client names are never shown on a public address.
  return json({ ran: true, month, sent: r.results.filter((x) => x.status === "sent").length, alreadySent: r.results.filter((x) => x.status === "already sent").length, failed: r.results.filter((x) => x.status.startsWith("failed")).length });
}

export async function onRequestPost({ request, env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  if (!(await isAdmin(request, env))) return json({ error: "Sign in with the Fakes.com admin account." }, 401);
  let b; try { b = await request.json(); } catch { b = {}; }
  const month = /^\d{4}-\d{2}$/.test(b.month || "") ? b.month : pacificToday().slice(0, 7);
  if (!b.send) { const c = await loadClients(env); return json({ month, charges: chargesFor(c, month, await billedLookup(env, c, month)) }); }
  return json(await sendCharges(env, month));
}
