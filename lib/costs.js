// What each AI check costs, so Tom's office console can show what the service costs to run.
// Prices are the Claude API list prices for the model in lib/checker.js (Claude Sonnet 5.5, checked
// Dec 19, 2026 on platform.claude.com/docs/en/about-claude/pricing). Update them if the model or prices
// change. Amounts are kept in millionths of a dollar so they add up exactly. The Claude Console's Cost
// page is the exact bill; these are estimates from the token counts each answer reports.
export const PRICES = {                      // dollars per million tokens
  input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1,
  webSearch: 10 / 1000,                      // dollars per search
};

export function costOf(usage) {
  if (!usage) return 0;
  const tok = (usage.input_tokens || 0) * PRICES.input + (usage.output_tokens || 0) * PRICES.output
    + (usage.cache_creation_input_tokens || 0) * PRICES.cacheWrite + (usage.cache_read_input_tokens || 0) * PRICES.cacheRead;
  const searches = (usage.server_tool_use && usage.server_tool_use.web_search_requests) || 0;
  return Math.round(tok + searches * PRICES.webSearch * 1e6); // micro-dollars
}

// bucket: "web" (the free checker on fakes.com) or "office:<tenant id>". Kept 400 days.
export async function recordCost(env, bucket, micros) {
  if (!env.LIMITS || !micros) return;
  try {
    const now = new Date();
    const day = now.toISOString().slice(0, 10), month = day.slice(0, 7);
    const keys = bucket === "web" ? [`cost:web:${day}`, `cost:web:${month}`] : [`cost:${bucket}:${month}`];
    for (const k of keys) {
      const n = Number((await env.LIMITS.get(k)) || 0);
      await env.LIMITS.put(k, String(n + micros), { expirationTtl: 60 * 60 * 24 * 400 });
    }
  } catch (e) { console.error("cost record failed", e && e.message); }
}
