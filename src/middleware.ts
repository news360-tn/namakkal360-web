/** Every request: who is asking (the public Pages address or the workers.dev duplicate), the edge cache of the news list
 *  pages ("/", district, taluk and search pages - 2 minutes) and the security headers. */
import { defineMiddleware } from "astro:middleware";
import { env } from "cloudflare:workers";
import { isDirectWorker } from "./lib/site";
import { withSecurity, PAGE_TTL } from "./lib/http";
import { keyOf, pageCacheControl, storable, edgeCache } from "./lib/cache";

export const onRequest = defineMiddleware(async (ctx, next) => {
  const req = ctx.request, url = ctx.url, cookie = req.headers.get("cookie");
  const direct = await isDirectWorker(req, (env as any).PROXY_SECRET as string | undefined);
  ctx.locals.direct = direct;
  // the workers.dev copy carries "noindex": it is cached apart from the public pages
  const key = req.method === "GET" ? keyOf(url, cookie, direct ? "direct" : "") : null;
  const cache = key ? edgeCache() : undefined;
  const headersOf = (r: Response, state: string) => {
    const out = new Response(r.body, r);
    out.headers.set("cache-control", pageCacheControl(url, cookie));
    out.headers.set("vary", "Cookie");
    out.headers.set("x-page-cache", state);
    return out;
  };
  if (key && cache) {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) return withSecurity(headersOf(hit, "hit"));
  }
  let res = await next();
  if (key) {
    res = headersOf(res, "miss");
    if (cache && storable(res)) {
      const copy = res.clone();
      copy.headers.set("cache-control", `public, s-maxage=${PAGE_TTL}`);      // the Cache API keeps it this long (it has no stale-while-revalidate)
      const put = cache.put(key, copy).catch(() => {});
      const wait = (ctx.locals as any).cfContext?.waitUntil?.bind((ctx.locals as any).cfContext);
      if (wait) wait(put); else await put;
    }
  }
  return withSecurity(res);
});
