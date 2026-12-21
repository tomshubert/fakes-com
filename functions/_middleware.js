// Runs for the paths listed in /_routes.json (pages; images, styles and scripts in /assets are served directly).
// 0. Sends visitors on www.fakes.com and Cloudflare's own fakes-com.pages.dev address to fakes.com, so the site
//    has one address. Preview builds (<id>.fakes-com.pages.dev) are left alone.
// 1. Keeps the repository's private working files (notes, build scripts, source) from being served as web pages.
// 2. Serves the office app (office.fakes.com) from the /office/ folder.
// 3. console.fakes.com is Tom's admin console. Cloudflare Access (policy "Tom only") sits in front of it;
//    as a second lock every request there must carry a valid Access sign-in (lib/access.js).
const PRIVATE = [/^\/claude\.md$/i, /^\/readme\.md$/i, /^\/build\.py$/i, /^\/_routes\.json$/i,
  /^\/(tools|lib|content|functions|\.github)(\/|$)/i];

import { accessEmail } from "../lib/access.js";

export async function onRequest(ctx) {
  const url = new URL(ctx.request.url);
  const path = url.pathname;
  const method = ctx.request.method;
  if ((url.hostname === "www.fakes.com" || url.hostname === "fakes-com.pages.dev") && (method === "GET" || method === "HEAD")) {
    return Response.redirect("https://fakes.com" + path + url.search, 301);
  }
  if (PRIVATE.some(re => re.test(path))) {
    const page = await ctx.env.ASSETS.fetch(new URL("/404.html", url));
    return new Response(page.body, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (url.hostname === "console.fakes.com") {
    if (!(await accessEmail(ctx.request, ctx.env))) return new Response("Sign in required.", { status: 403, headers: { "content-type": "text/plain" } });
    if (path === "/" || path === "/index.html") return ctx.env.ASSETS.fetch(new URL("/office/admin.html", url));
    if (path.startsWith("/api/office/") || path.startsWith("/office/") || path === "/favicon.svg") return ctx.next();
    return Response.redirect("https://console.fakes.com/", 302);
  }
  // inbox.fakes.com: the Check with Fakes landing page (office/inbox.html). PREVIEW until Tom says it's live:
  // not linked from fakes.com and noindex (custom domain attached Dec 20, 2026; office.fakes.com/inbox shows it too).
  if (url.hostname === "inbox.fakes.com") {
    if (path === "/" || path === "/index.html") return ctx.env.ASSETS.fetch(new URL("/office/inbox.html", url));
    if (path === "/favicon.svg" || path.startsWith("/office/img/")) return ctx.next();
    return Response.redirect("https://inbox.fakes.com/", 302);
  }
  const office = url.hostname === "office.fakes.com";
  // The old console address: sign-in pop-ups and Microsoft's approval page come back here, so it stays,
  // but people are sent on (office/auth.html).
  if (office && (path === "/office/admin" || path === "/office/admin.html")) {
    return ctx.env.ASSETS.fetch(new URL("/office/auth.html", url));
  }
  // Short addresses on office.fakes.com: /signup, /start, /terms, /account and /optout.
  if (office && (path === "/signup" || path === "/terms" || path === "/account" || path === "/optout" || path === "/start" || path === "/personal" || path === "/inbox" || path === "/privacy")) {
    return ctx.env.ASSETS.fetch(new URL("/office" + path + url.search, url));
  }
  if (office && (path === "/office/signup" || path === "/office/terms")) {
    return Response.redirect("https://office.fakes.com" + path.slice(7) + url.search, 301);
  }
  if (office && path === "/") {
    return ctx.env.ASSETS.fetch(new URL("/office/", url));
  }
  return ctx.next();
}
