// /api/office/billing?tick=1: called several times a day by .github/workflows/office-billing.yml.
// Offices pay by card through Stripe, so this only re-reads Stripe subscriptions (lib/office-signup.js
// syncStripe): offices whose payment lapsed or who canceled lose the button, paid ones get it. No key needed;
// it answers with a count only. (The old monthly charge emails to Tom's costs inbox were retired Dec 19, 2026.)
import { syncStripe, recountAll, syncCardFees } from "../../../lib/office-signup.js";
import { syncPersonal } from "../../../lib/personal.js";
import { pacificToday } from "../../../lib/office-clients.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ env }) {
  if (!env.LIMITS) return json({ error: "not configured" }, 503);
  let stripeSync = null;
  try { stripeSync = (await syncStripe(env)).synced; } catch (e) { console.error("stripe sync", e.message); stripeSync = "failed"; }
  let recount = null;
  try { recount = (await recountAll(env)).recounted; } catch (e) { console.error("recount", e.message); recount = "failed"; }
  let cardFee = null;
  try { cardFee = (await syncCardFees(env)).checked; } catch (e) { console.error("card fee", e.message); cardFee = "failed"; }
  let personal = null;
  try { personal = (await syncPersonal(env)).personal; } catch (e) { console.error("personal sync", e.message); personal = "failed"; }
  return json({ today: pacificToday(), stripeSync, recount, cardFee, personal });
}
