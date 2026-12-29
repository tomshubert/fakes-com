// /api/office/billing?tick=1: called several times a day by .github/workflows/office-billing.yml.
// Offices pay by card through Stripe, so this only re-reads Stripe subscriptions (lib/office-signup.js
// syncStripe): offices whose payment lapsed or who canceled lose the button, paid ones get it. No key needed;
// it answers with a count only and runs at most every 20 minutes. (The old monthly charge emails to Tom's costs inbox were retired Dec 19, 2026.)
import { syncStripe, recountAll, syncCardFees, finishUnactivated } from "../../../lib/office-signup.js";
import { sendRenewalReminders } from "../../../lib/renewals.js";
import { syncPersonal } from "../../../lib/personal.js";
import { pacificToday } from "../../../lib/office-clients.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Anyone can call this address, so it runs at most once every 20 minutes; extra calls just say "skipped"
// (security review, Dec 28, 2026: repeated calls could hit Stripe's limits and race on the client list).
const MIN_GAP_MS = 20 * 60 * 1000;
export async function onRequestGet({ env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  const last = Number((await env.LIMITS.get("billing:lastTick")) || 0);
  if (Date.now() - last < MIN_GAP_MS) return json({ skipped: true, today: pacificToday() });
  await env.LIMITS.put("billing:lastTick", String(Date.now()), { expirationTtl: 60 * 60 * 24 * 7 });
  let stripeSync = null;
  try { stripeSync = (await syncStripe(env)).synced; } catch (e) { console.error("stripe sync", e.message); stripeSync = "failed"; }
  let finished = null;
  try { finished = (await finishUnactivated(env)).finished; } catch (e) { console.error("finish", e.message); finished = "failed"; }
  let renewals = null;
  try { renewals = (await sendRenewalReminders(env)).sent; } catch (e) { console.error("renewals", e.message); renewals = "failed"; }
  let recount = null;
  try { recount = (await recountAll(env)).recounted; } catch (e) { console.error("recount", e.message); recount = "failed"; }
  let cardFee = null;
  try { cardFee = (await syncCardFees(env)).checked; } catch (e) { console.error("card fee", e.message); cardFee = "failed"; }
  let personal = null;
  try { personal = (await syncPersonal(env)).personal; } catch (e) { console.error("personal sync", e.message); personal = "failed"; }
  return json({ today: pacificToday(), stripeSync, finished, renewals, recount, cardFee, personal });
}
