/** Small HTTP helpers shared by the middleware and the API doors: secret checks, security headers, page cache. */

const enc = new TextEncoder();
const sha256 = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));

/** constant-time check of a secret: both sides are hashed first, so neither the length nor the first wrong letter shows in the timing */
export async function sameSecret(given: string, secret: string | undefined): Promise<boolean> {
  if (!secret) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
/** the pipeline doors (/api/ingest, /api/links, /api/thumbs): Authorization: Bearer <INGEST_KEY> */
export const authorized = (req: Request, key: string | undefined) => sameSecret(req.headers.get("authorization") ?? "", key ? `Bearer ${key}` : undefined);

/** what the pages load: own files, Google Fonts (CSS + font files), inline theme/menu scripts and the pictures' inline fallbacks */
export const CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: https://*.r2.dev https://res.cloudinary.com", "connect-src 'self'", "manifest-src 'self'",
  "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "upgrade-insecure-requests",
].join("; ");
export const SECURITY_HEADERS: Record<string, string> = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
};
/** security headers on every answer; the content policy only on pages (HTML) */
export function withSecurity(res: Response): Response {
  const html = /text\/html/.test(res.headers.get("content-type") ?? "");
  const set = (h: Headers) => { for (const [k, v] of Object.entries(SECURITY_HEADERS)) h.set(k, v); if (html) h.set("content-security-policy", CSP); };
  try { set(res.headers); return res; }
  catch { const r = new Response(res.body, res); set(r.headers); return r; }      // a cached answer has fixed headers
}

/** news list pages are kept 2 minutes at the edge, then served stale for up to 10 more while a fresh copy is made */
export const PAGE_TTL = 120, PAGE_STALE = 600;
export const PUBLIC_PAGE_CACHE = `public, max-age=0, s-maxage=${PAGE_TTL}, stale-while-revalidate=${PAGE_STALE}`;
