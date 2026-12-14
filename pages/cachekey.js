/**
 * Cache key of a news list page ("/", a district page, its taluk / town / type / date filters, a search), shared by the
 * Pages proxy (_worker.js) and the website worker (src/middleware.ts). Only the addresses' real filters count: anything else
 * (?r=123, tracking tags) gives the same key, so it cannot fill the cache or skip it. The language comes from ?lang=, else
 * from the reader's lang cookie (the same page address shows Tamil or English).
 */
export const LIST_PATH = /^\/(namakkal|coimbatore|salem|erode|karur|tirupur|trichy)?$/;
export const LIST_PARAMS = ["district", "taluk", "place", "type", "date", "q", "page"];

/** language of the request: ?lang= first, then the lang cookie, else Tamil */
export function langOfRequest(url, cookieHeader) {
  const p = url.searchParams.get("lang");
  if (p !== null) return p === "en" ? "en" : "ta";
  const m = /(?:^|;\s*)lang=([^;]*)/.exec(cookieHeader || "");
  return m && m[1] === "en" ? "en" : "ta";
}

/** "https://host/salem?lang=en&page=2&r=9" -> "https://host/salem?page=2&lang=en"; null for any other address */
export function pageCacheKey(url, cookieHeader, extra) {
  if (!LIST_PATH.test(url.pathname)) return null;
  const out = new URLSearchParams();
  for (const k of LIST_PARAMS) {
    const v = (url.searchParams.get(k) || "").trim().slice(0, 60);
    if (v) out.set(k, v);
  }
  out.set("lang", langOfRequest(url, cookieHeader));
  if (extra) out.set("v", extra);
  return `${url.origin}${url.pathname}?${out.toString()}`;
}
