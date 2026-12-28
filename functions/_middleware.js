// Runs for the paths listed in /_routes.json (pages; images, styles and scripts in /assets are served directly).
// 0. Sends visitors on www.fakes.com and Cloudflare's own fakes-com.pages.dev address to fakes.com, so the site
//    has one address. Preview builds (<id>.fakes-com.pages.dev) are left alone.
// 1. Keeps the repository's private working files (notes, build scripts, source) from being served as web pages.
// 2. Serves Check with Fakes (inbox.fakes.com; office.fakes.com forwards) from the /office/ folder.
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
  // Also catch disguised spellings of a private path (%-encoding, doubled slashes, backslashes, ./) that the
  // file server might still map to the same file (security review, Dec 28, 2026).
  let norm = path;
  for (let i = 0; i < 3; i++) { try { const d = decodeURIComponent(norm); if (d === norm) break; norm = d; } catch { break; } }
  norm = norm.replace(/\\/g, "/").replace(/\/\.(?=\/|$)/g, "").replace(/\/{2,}/g, "/");
  if (PRIVATE.some(re => re.test(path) || re.test(norm))) {
    const page = await ctx.env.ASSETS.fetch(new URL("/404.html", url));
    return new Response(page.body, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (url.hostname === "console.fakes.com") {
    if (!(await accessEmail(ctx.request, ctx.env))) return new Response("Sign in required.", { status: 403, headers: { "content-type": "text/plain" } });
    if (path === "/" || path === "/index.html") return ctx.env.ASSETS.fetch(new URL("/office/admin.html", url));
    if (path.startsWith("/api/office/") || path.startsWith("/office/") || path === "/favicon.svg") return ctx.next();
    return Response.redirect("https://console.fakes.com/", 302);
  }
  // Check with Fakes lives at inbox.fakes.com (Tom, Dec 21, 2026): / is the landing page (office/inbox.html; PREVIEW
  // until Tom says it's live: noindex, not linked from fakes.com), /get-started the sign-up start (office/index.html),
  // and the short pages below. office.fakes.com forwards its pages here but still serves what Microsoft, Google and
  // installed offices call by address: /office/addin/* (manifest, task pane, icons), /api/*, and /office/admin.
  const office = url.hostname === "office.fakes.com", inbox = url.hostname === "inbox.fakes.com";
  const SHORT = ["/signup", "/terms", "/account", "/optout", "/start", "/personal", "/privacy"];
  // The sign-in return page: Microsoft's approval page and sign-in pop-ups come back here (office/auth.html).
  if ((office || inbox) && (path === "/office/admin" || path === "/office/admin.html")) {
    return ctx.env.ASSETS.fetch(new URL("/office/auth.html", url));
  }
  if (office && (method === "GET" || method === "HEAD")) {
    if (path === "/") return Response.redirect("https://inbox.fakes.com/get-started" + url.search, 301);
    if (path === "/inbox") return Response.redirect("https://inbox.fakes.com/", 301);
    if (SHORT.includes(path)) return Response.redirect("https://inbox.fakes.com" + path + url.search, 301);
    if (path === "/office/signup" || path === "/office/terms") return Response.redirect("https://inbox.fakes.com" + path.slice(7) + url.search, 301);
  }
  if (inbox) {
    if (path === "/" || path === "/index.html") return ctx.env.ASSETS.fetch(new URL("/office/inbox.html", url));
    if (path === "/get-started") return ctx.env.ASSETS.fetch(new URL("/office/" + url.search, url));
    if (SHORT.includes(path)) return ctx.env.ASSETS.fetch(new URL("/office" + path + url.search, url));
    if (path === "/inbox") return Response.redirect("https://inbox.fakes.com/", 301);
    // "Add to Gmail": the Google Workspace Marketplace listing (plain setting GMAIL_INSTALL_URL, approved Dec 23, 2026);
    // until it's set, the normal sign-up start.
    if (path === "/add-to-gmail") return Response.redirect(/^https:\/\/workspace\.google\.com\//.test(ctx.env.GMAIL_INSTALL_URL || "") ? ctx.env.GMAIL_INSTALL_URL : "https://inbox.fakes.com/get-started?go=1", 302);
    if (!(path === "/favicon.svg" || path.startsWith("/office/") || path.startsWith("/api/") || path.startsWith("/assets/"))) {
      return Response.redirect("https://inbox.fakes.com/", 302);
    }
  }
  return ctx.next();
}
