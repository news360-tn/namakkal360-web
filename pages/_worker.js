/**
 * News360 public address: news360-tn.pages.dev  (Cloudflare Pages, free plan).
 * owner 26 Nov: the website itself is the Astro worker "www" (database, pages, news API). This small Pages site only puts the
 * news360-tn.pages.dev address in front of it - every request goes to that worker unchanged and the answer comes straight back.
 * It keeps no data. The link to the worker is a "service binding" (WWW, see wrangler.jsonc next to this file);
 * if the binding is missing it uses the worker's own public address.
 * Secret PROXY_SECRET (Pages project setting, the same value as the worker's secret) tells the worker that a request came through
 * this public address, so its pages may be indexed; without it the worker marks every page "noindex".
 * The news list pages ("/", districts, taluks, searches) are kept in the Cloudflare cache here for 2 minutes and served stale for up
 * to 10 more while a fresh copy is fetched, so most readers never reach the database.
 */
import { pageCacheKey } from "./cachekey.js";

const UPSTREAM = "https://www.namakkal360.workers.dev";
const TTL = 120, STALE = 600;      // seconds: fresh, then stale-while-revalidate

async function fromWorker(request, url, env) {
  const upstream = new Request(UPSTREAM + url.pathname + url.search, request);
  upstream.headers.set("x-forwarded-host", url.host);
  if (env.PROXY_SECRET) upstream.headers.set("x-proxy-secret", env.PROXY_SECRET);
  else upstream.headers.delete("x-proxy-secret");      // a visitor's own header never reaches the worker
  const res = env.WWW ? await env.WWW.fetch(upstream) : await fetch(upstream);
  // a redirect that names the worker's own address is sent back to this address
  const loc = res.headers.get("location");
  if (loc && loc.startsWith(UPSTREAM)) {
    const h = new Headers(res.headers);
    h.set("location", url.origin + loc.slice(UPSTREAM.length));
    return new Response(res.body, { status: res.status, headers: h });
  }
  return res;
}

/** only a complete list page the worker marked as one (x-page-cache), without a cookie being set */
const storable = (res) => res.status === 200 && res.headers.has("x-page-cache") && !res.headers.has("set-cookie")
  && /text\/html/.test(res.headers.get("content-type") || "");

async function store(cache, key, res) {
  const h = new Headers(res.headers);
  h.set("x-proxy-cc", h.get("cache-control") || "");      // what the reader gets back
  h.set("x-proxy-at", String(Date.now()));
  h.set("cache-control", `public, s-maxage=${TTL + STALE}`);      // how long the Cache API keeps it
  await cache.put(key, new Response(res.body, { status: 200, headers: h }));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const key = request.method === "GET" ? pageCacheKey(url, request.headers.get("cookie")) : null;
    const cache = key && globalThis.caches ? globalThis.caches.default : null;
    if (cache) {
      const hit = await cache.match(key).catch(() => undefined);
      if (hit) {
        const age = (Date.now() - Number(hit.headers.get("x-proxy-at") || 0)) / 1000;
        if (age > TTL) {      // stale: answered now, a fresh copy is fetched in the background
          ctx.waitUntil(fromWorker(request, url, env).then((r) => (storable(r) ? store(cache, key, r) : undefined)).catch(() => {}));
        }
        const h = new Headers(hit.headers);
        h.set("cache-control", h.get("x-proxy-cc") || "public, max-age=0");
        h.delete("x-proxy-cc"); h.delete("x-proxy-at");
        h.set("x-page-cache", age > TTL ? "stale" : "hit");
        return new Response(hit.body, { status: 200, headers: h });
      }
    }
    const res = await fromWorker(request, url, env);
    if (cache && storable(res)) {
      ctx.waitUntil(store(cache, key, res.clone()).catch(() => {}));
    }
    return res;
  },
};
