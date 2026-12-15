// 14 Dec 2026 site audit: pictures, database reads, page cache, security headers, paging, secrets
import { describe, it, expect, afterEach, vi } from "vitest";
import { toRow, sanitize, whereOf, list, districtStats, missingThumbs, picOf, picsOf, likeEscape, istDay, PAGE } from "../src/lib/news";
import { cardHtml, leadHtml } from "../src/lib/card";
import { DISTRICTS } from "../src/lib/geo";
import { sameSecret, authorized, withSecurity, CSP } from "../src/lib/http";
import { keyOf, pageCacheControl, storable } from "../src/lib/cache";
import { LIST_PATH } from "../pages/cachekey.js";
import { isDirectWorker, jsonLd } from "../src/lib/site";

const story = (o: Record<string, unknown> = {}) => ({ ...toRow({ story_id: "RN-50", headline_ta: "தலைப்பு", images: ["https://pub-x.r2.dev/a.jpg", "https://res.cloudinary.com/b.jpg"] } as any), ...o });

describe("pictures: only copies the website keeps", () => {
  it("an older story without a stored copy shows no picture at all (the type icon), never the pipeline's 24-hour link", () => {
    const n = story({ thumbs: 0, day: "2026-12-01", time: "10:00" });
    for (const html of [cardHtml(n, "ta"), leadHtml(n, "ta")]) { expect(html).not.toContain("<img"); expect(html).not.toContain("r2.dev"); expect(html).not.toContain("cloudinary"); }
  });
  it("a fresh story (under 20 hours) shows its own https link until the copy is stored", () => {
    const now = Date.UTC(2026, 11, 14, 12, 0);      // 17:30 IST
    const n = { id: "CBE-RN-9", thumbs: 0, images: ["https://pub-x.r2.dev/a.jpg", "http://x/b.jpg"], day: "2026-12-14", time: "16:00" };
    expect(picOf(n, 0, now)).toBe("https://pub-x.r2.dev/a.jpg");
    expect(picOf(n, 1, now)).toBe("");      // only https links
    expect(picOf({ ...n, day: "2026-12-13", time: "10:00" }, 0, now)).toBe("");      // older than 20 hours
    expect(picOf({ ...n, thumbs: 1 }, 0, now)).toBe("/img/CBE-RN-9/0");      // the stored copy wins
  });
  it("only the stored copies are listed, at most 3, even when the story has more pictures", () => {
    expect(picsOf({ id: "CBE-RN-1", thumbs: 3 })).toEqual(["/img/CBE-RN-1/0", "/img/CBE-RN-1/1", "/img/CBE-RN-1/2"]);
    expect(picsOf({ id: "KRR-RN-551", thumbs: 1 })).toEqual(["/img/KRR-RN-551/0"]);
    expect(picsOf({ id: "RN-1", thumbs: 9 })).toHaveLength(3);
    expect(picsOf({ id: "RN-1" })).toEqual([]);
    expect(picOf({ id: "RN-1", thumbs: 2 }, -1)).toBe("");
  });
  it("the sync's list: recent stories with fewer copies than pictures, newest first", async () => {
    let sql = "", args: unknown[] = [];
    const db = { prepare: (q: string) => ({ bind: (...a: unknown[]) => ({ all: async () => { sql = q; args = a; return { results: [{ id: "ERD-RN-753", images: '["https://pub-x.r2.dev/a.jpg"]', thumbs: 0 }, { id: "RN-9", images: "not json", thumbs: 0 }] }; } }) }) } as any;
    const now = Date.UTC(2026, 11, 14, 12, 0);
    const r = await missingThumbs(db, 2, now);
    expect(sql).toMatch(/thumbs < MIN\(/); expect(sql).toMatch(/json_array_length\(images\)/); expect(sql).toMatch(/ORDER BY day DESC, time DESC LIMIT \?/);
    expect(args).toEqual([istDay(-1, now), 300]);
    expect(r).toEqual([{ id: "ERD-RN-753", images: ["https://pub-x.r2.dev/a.jpg"], thumbs: 0 }, { id: "RN-9", images: [], thumbs: 0 }]);
  });
  it("ingest does not crash on pictures that are not a list", () => {
    expect(toRow({ story_id: "RN-51", headline_ta: "x", images: "https://a/b.jpg" } as any).images).toEqual([]);
    expect(toRow({ story_id: "RN-51", headline_ta: "x", images: [1, null, "https://a/b.jpg", "http://c"] } as any).images).toEqual(["https://a/b.jpg"]);
  });
});

describe("database reads", () => {
  it("district cards: two small indexed reads per district in one batch, no correlated subquery", async () => {
    const sqls: string[] = [];
    const db = {
      prepare: (q: string) => ({ bind: (...a: unknown[]) => ({ q, a }) }),
      batch: async (l: { q: string; a: unknown[] }[]) => { l.forEach((s) => sqls.push(s.q));
        return l.map((s) => (/COUNT/.test(s.q) ? { results: [{ n: s.a[0] === "salem" ? 4 : 0 }] } : { results: s.a[0] === "trichy" ? [] : [{ ...story(), id: `X-${s.a[0]}`, district: s.a[0], facts: "[]", images: "[]" }] })); },
    } as any;
    const st = await districtStats(db, Date.UTC(2026, 11, 14, 6));
    expect(sqls).toHaveLength(DISTRICTS.length * 2);
    expect(sqls.every((q) => /WHERE district = \?/.test(q) && !/SELECT id FROM news m/.test(q))).toBe(true);
    expect(sqls.filter((q) => /LIMIT 1$/.test(q))).toHaveLength(DISTRICTS.length);
    expect(st.salem.today).toBe(4); expect(st.salem.latest?.id).toBe("X-salem"); expect(st.trichy).toBeUndefined();
  });
  it("the index the district queries need is in the schema and a migration", async () => {
    const sql = import.meta.glob<string>(["../db/schema.sql", "../db/migrations/*.sql"], { query: "?raw", import: "default", eager: true });
    const idx = /ON news\(district, day DESC, time DESC\)/;
    expect(sql["../db/schema.sql"]).toMatch(idx);
    expect(Object.entries(sql).some(([f, s]) => f.includes("/migrations/") && idx.test(s))).toBe(true);
  });
});

describe("page cache keys", () => {
  const u = (s: string) => new URL(s);
  it("stray parameters (?r=) do not change the key; real filters and the language do", () => {
    const k = keyOf(u("https://x.dev/salem?r=123&taluk=attur&utm_source=wa"), null, "");
    expect(k).toBe(keyOf(u("https://x.dev/salem?taluk=attur"), null, ""));
    expect(k).toBe("https://x.dev/salem?taluk=attur&lang=ta");
    expect(keyOf(u("https://x.dev/salem?taluk=attur&lang=en"), null, "")).not.toBe(k);
    expect(keyOf(u("https://x.dev/?q=bus&page=2"), null, "")).toBe("https://x.dev/?q=bus&page=2&lang=ta");
    // an old link that redirects (/?district=salem) must not get the home page's key
    expect(keyOf(u("https://x.dev/?district=salem"), null, "")).not.toBe(keyOf(u("https://x.dev/"), null, ""));
  });
  it("the lang cookie picks the language when the address has none; the workers.dev copy is kept apart", () => {
    expect(keyOf(u("https://x.dev/"), "a=1; lang=en", "")).toBe("https://x.dev/?lang=en");
    expect(keyOf(u("https://x.dev/?lang=ta"), "lang=en", "")).toBe("https://x.dev/?lang=ta");
    expect(keyOf(u("https://x.dev/"), null, "direct")).toBe("https://x.dev/?lang=ta&v=direct");
  });
  it("only list pages are cached: home, the 7 districts (taluk / search pages are their filters)", () => {
    for (const d of DISTRICTS) expect(LIST_PATH.test(`/${d.id}`)).toBe(true);
    expect(LIST_PATH.test("/")).toBe(true);
    for (const p of ["/news/RN-1", "/api/news", "/img/RN-1/0", "/rss.xml", "/salem/x"]) expect(keyOf(u(`https://x.dev${p}`), null, "")).toBeNull();
  });
  it("public pages get s-maxage + stale-while-revalidate; a page in the cookie's language stays private", () => {
    expect(pageCacheControl(u("https://x.dev/salem"), null)).toMatch(/s-maxage=120, stale-while-revalidate=600/);
    expect(pageCacheControl(u("https://x.dev/salem?lang=en"), "lang=en")).toMatch(/s-maxage/);
    expect(pageCacheControl(u("https://x.dev/salem"), "lang=en")).toBe("private, max-age=0");
  });
  it("only complete HTML pages without cookies are stored", () => {
    const h = { "content-type": "text/html; charset=utf-8" };
    expect(storable(new Response("x", { headers: h }))).toBe(true);
    expect(storable(new Response("x", { status: 404, headers: h }))).toBe(false);
    expect(storable(new Response("x", { headers: { ...h, "set-cookie": "a=1" } }))).toBe(false);
    expect(storable(Response.json({}))).toBe(false);
  });
});

describe("Pages proxy", () => {
  afterEach(() => { delete (globalThis as any).caches; vi.restoreAllMocks(); });
  const memCache = () => { const m = new Map<string, Response>(); return { m, default: { match: async (k: string) => m.get(k)?.clone(), put: async (k: string, r: Response) => { m.set(k, r); } } }; };
  it("adds the shared secret, caches list pages under a clean key and serves them from the cache", async () => {
    const c = memCache(); (globalThis as any).caches = c;
    const { default: proxy } = await import("../pages/_worker.js");
    const seen: Request[] = [];
    const env = { PROXY_SECRET: "p1", WWW: { fetch: async (r: Request) => { seen.push(r); return new Response("<p>page</p>", { headers: { "content-type": "text/html", "x-page-cache": "miss", "cache-control": "public, max-age=0, s-maxage=120" } }); } } };
    const waits: Promise<unknown>[] = [], ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) };
    const r1 = await proxy.fetch(new Request("https://news360-tn.pages.dev/salem?r=1", { headers: { "x-proxy-secret": "fake" } }), env, ctx);
    await Promise.all(waits);
    expect(await r1.text()).toBe("<p>page</p>");
    expect(seen[0].headers.get("x-proxy-secret")).toBe("p1");
    expect([...c.m.keys()]).toEqual(["https://news360-tn.pages.dev/salem?lang=ta"]);
    const r2 = await proxy.fetch(new Request("https://news360-tn.pages.dev/salem?r=2"), env, ctx);
    expect(r2.headers.get("x-page-cache")).toBe("hit"); expect(r2.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=120");
    expect(seen).toHaveLength(1);
  });
  it("without its secret a visitor's own x-proxy-secret header is dropped", async () => {
    const { default: proxy } = await import("../pages/_worker.js");
    let got: string | null = "unset";
    await proxy.fetch(new Request("https://news360-tn.pages.dev/news/RN-1", { headers: { "x-proxy-secret": "guess" } }),
      { WWW: { fetch: async (r: Request) => { got = r.headers.get("x-proxy-secret"); return new Response("x"); } } }, { waitUntil: () => {} });
    expect(got).toBeNull();
  });
});

describe("security headers", () => {
  it("every answer gets HSTS, frame, sniffing, referrer and permissions rules; pages also get the content policy", () => {
    const page = withSecurity(new Response("<p>", { headers: { "content-type": "text/html" } }));
    for (const h of ["strict-transport-security", "x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy", "content-security-policy"]) expect(page.headers.get(h)).toBeTruthy();
    expect(withSecurity(Response.json({})).headers.get("content-security-policy")).toBeNull();
  });
  it("the content policy allows what the pages load (own files, Google Fonts) and no framing or plugins", () => {
    expect(CSP).toMatch(/style-src [^;]*https:\/\/fonts\.googleapis\.com/); expect(CSP).toMatch(/font-src [^;]*https:\/\/fonts\.gstatic\.com/);
    expect(CSP).toMatch(/frame-ancestors 'none'/); expect(CSP).toMatch(/object-src 'none'/); expect(CSP).toMatch(/default-src 'self'/);
  });
  it("a fixed-header (cached) answer is copied, not broken", async () => {
    const fixed = new Response("x", { headers: { "content-type": "text/html" } });
    Object.defineProperty(fixed, "headers", { value: new Proxy(fixed.headers, { get: (t, p) => (p === "set" ? () => { throw new TypeError("immutable"); } : (t as any)[p]?.bind?.(t) ?? (t as any)[p]) }) });
    expect(withSecurity(fixed).headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("paging", () => {
  it("a page past the end is an empty list and reads no story rows; the page asked for is kept", async () => {
    const sqls: string[] = [];
    const db = { prepare: (q: string) => ({ bind: () => ({ first: async () => { sqls.push(q); return 40; }, all: async () => { sqls.push(q); return { results: [] }; } }) }) } as any;
    expect(sanitize({ page: "999" }).page).toBe(999);
    expect(await list(db, { page: 999 })).toEqual({ items: [], total: 40 });
    expect(await list(db, { page: Math.ceil(40 / PAGE) })).toEqual({ items: [], total: 40 });
    expect(sqls.some((q) => /SELECT \* FROM news/.test(q))).toBe(false);
    await list(db, { page: 1 });
    expect(sqls.some((q) => /SELECT \* FROM news/.test(q))).toBe(true);
  });
});

describe("pipeline door keys", () => {
  it("are compared by hash, constant time", async () => {
    expect(await sameSecret("abc", "abc")).toBe(true);
    expect(await sameSecret("abd", "abc")).toBe(false);
    expect(await sameSecret("", undefined)).toBe(false);
    const req = (a?: string) => new Request("https://x/api/ingest", { method: "POST", headers: a ? { authorization: a } : {} });
    expect(await authorized(req("Bearer k1"), "k1")).toBe(true);
    expect(await authorized(req("Bearer k2"), "k1")).toBe(false);
    expect(await authorized(req(), "k1")).toBe(false);
    expect(await authorized(req("Bearer "), undefined)).toBe(false);
  });
});

describe("search", () => {
  it("% _ and \\ are plain characters, not wildcards", () => {
    expect(likeEscape("50%_a\\b")).toBe("50\\%\\_a\\\\b");
    const w = whereOf({ q: "%" });
    expect(w.sql).toContain("ESCAPE '\\'"); expect(w.args).toEqual(["%\\%%", "%\\%%", "%\\%%"]);
  });
});

describe("search engines: the workers.dev copy", () => {
  it("a faked x-forwarded-host does not make it indexable; a missing secret keeps it noindex", async () => {
    const w = "https://www.namakkal360.workers.dev/";
    expect(await isDirectWorker(new Request(w, { headers: { "x-forwarded-host": "news360-tn.pages.dev" } }), "s")).toBe(true);
    expect(await isDirectWorker(new Request(w, { headers: { "x-proxy-secret": "s" } }), undefined)).toBe(true);
    expect(await isDirectWorker(new Request(w, { headers: { "x-proxy-secret": "wrong" } }), "s")).toBe(true);
  });
  it("JSON-LD cannot close its script tag", () => {
    const out = jsonLd({ headline: "</script><script>alert(1)</script>" });
    expect(out).not.toContain("<"); expect(JSON.parse(out).headline).toBe("</script><script>alert(1)</script>");
  });
});

describe("favicon", () => {
  it("has a favicon.ico", () => expect(Object.keys(import.meta.glob("../public/favicon.ico"))).toEqual(["../public/favicon.ico"]));
});

describe("list pages past the end", () => {
  const db = (total: number) => ({ prepare: () => ({ bind: () => ({ first: async () => total, all: async () => ({ results: [] }) }) }), batch: async (l: unknown[]) => l.map(() => ({ results: [] })) }) as any;
  it("a page after the last one is out of range (404); the last page and an empty first page are not", async () => {
    const { loadListing } = await import("../src/lib/listing");
    expect((await loadListing(db(14), new URL("https://x/namakkal?page=2"), "namakkal")).outOfRange).toBe(true);
    expect((await loadListing(db(16), new URL("https://x/namakkal?page=2"), "namakkal")).outOfRange).toBe(false);
    expect((await loadListing(db(0), new URL("https://x/namakkal"), "namakkal")).outOfRange).toBe(false);
    const deep = await loadListing({} as any, new URL("https://x/?page=500"));      // never touches the database
    expect(deep.outOfRange).toBe(true);
  });
  it("the pager never counts past the deepest page read from the database (3608 stories: 201 pages, not 241)", async () => {
    const { loadListing } = await import("../src/lib/listing");
    const big = await loadListing(db(3608), new URL("https://x/"));
    expect(big.pages).toBe(201);
    expect((await loadListing(db(3608), new URL("https://x/?page=201"))).outOfRange).toBe(false);
  });
});

describe("picture hosts allowed by the CSP", () => {
  it("a fresh story's own R2 / Cloudinary picture is not blocked", async () => {
    const { CSP } = await import("../src/lib/http");
    const csp = String(CSP);
    expect(csp).toContain("img-src 'self' data: https://*.r2.dev https://res.cloudinary.com");
  });
});
