// POST /api/office/optout {t}: the "never get these emails" link in a referral email (lib/referrals.js).
// The page office.fakes.com/optout asks for a click first, so mail scanners that open links don't opt people out.
import { optOut } from "../../../lib/referrals.js";
export async function onRequestPost({ request, env }) {
  let b = {}; try { b = await request.json(); } catch {}
  const addr = env.LIMITS ? await optOut(env, b.t) : null;
  return Response.json(addr ? { ok: true, email: addr } : { error: "That link has expired. Email hello@fakes.com and we'll take you off." }, { status: addr ? 200 : 404 });
}
