import { sameSecret } from "./http";
/** owner 26 Nov: the public address is news360-tn.pages.dev (Astro "site"); canonical links, sitemaps and shared links use it even
 *  when a page is served through the worker's own workers.dev address. */
export const SITE = (import.meta.env.SITE as string | undefined)?.replace(/\/$/, "") || "";
export const siteOrigin = (u: URL) => SITE || u.origin;

/** owner 26 Nov (SEO): the worker's own address (www.namakkal360.workers.dev) is a duplicate of the public site - it must not be indexed.
 *  The public Pages proxy (pages/_worker.js) adds the shared secret PROXY_SECRET in this header; a visitor cannot fake it (unlike
 *  x-forwarded-host). Until PROXY_SECRET is set on the worker, the old x-forwarded-host check stays, so the public site is never
 *  marked noindex by a deploy that runs before the secret exists. */
export const PROXY_HEADER = "x-proxy-secret";
export async function isDirectWorker(req: Request, proxySecret?: string): Promise<boolean> {
  if (!/\.workers\.dev$/.test(new URL(req.url).hostname)) return false;
  if (!proxySecret) return !req.headers.get("x-forwarded-host");
  return !(await sameSecret(req.headers.get(PROXY_HEADER) ?? "", proxySecret));
}

/** JSON-LD inside <script>: a "<" in a headline can never close the script tag */
export const jsonLd = (j: unknown) => JSON.stringify(j).replace(/</g, "\\u003c");
