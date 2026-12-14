/** Edge cache of the news list pages (Cloudflare Cache API). Keys: pages/cachekey.js (shared with the Pages proxy). */
// @ts-ignore - plain JavaScript module shared with the Pages proxy
import { pageCacheKey, langOfRequest } from "../../pages/cachekey.js";
import { PUBLIC_PAGE_CACHE } from "./http";

export { pageCacheKey, langOfRequest };
export const keyOf = pageCacheKey as (url: URL, cookieHeader: string | null, extra?: string) => string | null;

/** Cache-Control of a list page. A page whose language comes from the cookie (not from its address) is private: a shared cache
 *  keyed only by the address would hand it to readers of the other language. */
export const pageCacheControl = (url: URL, cookieHeader: string | null) =>
  !url.searchParams.has("lang") && /(?:^|;\s*)lang=/.test(cookieHeader ?? "") ? "private, max-age=0" : PUBLIC_PAGE_CACHE;

/** only a complete, plain page is kept: status 200, HTML, no cookie being set */
export const storable = (res: Response) =>
  res.status === 200 && /text\/html/.test(res.headers.get("content-type") ?? "") && !res.headers.has("set-cookie");

/** the Cache API (works on the site's own domain; on a workers.dev address it does nothing, the Pages proxy caches there) */
export const edgeCache = (): Cache | undefined => (globalThis as any).caches?.default;
