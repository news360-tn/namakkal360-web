/** Reading and writing stories in the D1 news store. */
import { clean, dropOutro, factsFromCaption } from "./text";
import { typeFromCategory, TYPES } from "./types";
import { locate, districtOf, districtOfTaluk, rowId, DISTRICTS } from "./geo";
import { powerHours } from "./power";

export interface News {
  id: string; district: string; day: string; time: string; taluk: string; place: string; type: string;
  title_ta: string; title_en: string; body_ta: string; body_en: string;
  facts: { label: string; value: string }[]; images: string[]; reel_url: string; source_url: string;
  /** owner 26 Nov: the same news on Facebook and YouTube (added later by the link sync, never by ingest) */
  fb_url?: string; yt_url?: string;
  /** owner 26 Nov: the kind of news from the source comment ("crime", "death+not_guilty" ...) - the site shows the same safe line */
  safe_kind?: string;
  /** pictures of this story stored on the website itself (/img/<id>/<n>) */
  thumbs?: number;
  power_from: number | null; power_to: number | null;
}
export interface Filter { district?: string; taluk?: string; place?: string; type?: string; date?: string; q?: string; page?: number }
export const PAGE = 15;      // news per page
/** the deepest list page that is read from the database; a later page is out of range (empty list, 404 page) */
export const MAX_PAGE = 200;

/** today in India (IST), YYYY-MM-DD */
export const istDay = (offsetDays = 0, now = Date.now()) => new Date(now + 5.5 * 3600e3 + offsetDays * 864e5).toISOString().slice(0, 10);

/** only known values reach the database query */
export function sanitize(f: Record<string, string | null | undefined>): Filter {
  // a taluk alone (old links: /?taluk=rasipuram) tells the district; a taluk of another district is ignored
  const d = districtOf(f.district ?? undefined) ?? (f.district ? undefined : districtOfTaluk(f.taluk ?? ""));
  const tk = d?.taluks.find((t) => t.id === f.taluk);
  return {
    district: d?.id,
    taluk: tk?.id,
    place: tk?.places.find((p) => p.id === f.place)?.id,
    type: TYPES.find((t) => t.id === f.type)?.id,
    date: /^(today|yesterday|week|\d{4}-\d{2}-\d{2})$/.test(f.date ?? "") ? f.date! : undefined,
    q: (f.q ?? "").trim().slice(0, 60) || undefined,
    // the page asked for is kept as it is (a page past the end gives an empty list, never another page's news)
    page: Math.max(0, Math.min(1e6, parseInt(f.page ?? "0", 10) || 0)),
  };
}

/** a searched % or _ is a plain character, not a LIKE wildcard */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, "\\$&");

export function whereOf(f: Filter, now = Date.now()): { sql: string; args: (string | number)[] } {
  const w: string[] = [], a: (string | number)[] = [];
  if (f.district) { w.push("district = ?"); a.push(f.district); }
  if (f.taluk) { w.push("taluk = ?"); a.push(f.taluk); }
  if (f.place) { w.push("place = ?"); a.push(f.place); }
  if (f.type) { w.push("type = ?"); a.push(f.type); }
  if (f.date === "today") { w.push("day = ?"); a.push(istDay(0, now)); }
  else if (f.date === "yesterday") { w.push("day = ?"); a.push(istDay(-1, now)); }
  else if (f.date === "week") { w.push("day >= ?"); a.push(istDay(-6, now)); }
  else if (f.date) { w.push("day = ?"); a.push(f.date); }
  if (f.q) { w.push("(title_ta LIKE ? ESCAPE '\\' OR title_en LIKE ? ESCAPE '\\' OR body_ta LIKE ? ESCAPE '\\')"); const q = `%${likeEscape(f.q)}%`; a.push(q, q, q); }
  return { sql: w.length ? "WHERE " + w.join(" AND ") : "", args: a };
}

const json = (v: string | null | undefined): unknown[] => { try { const x = JSON.parse(v || "[]"); return Array.isArray(x) ? x : []; } catch { return []; } };
const parse = (r: any): News => ({ ...r, facts: json(r.facts) as News["facts"], images: json(r.images).filter((u): u is string => typeof u === "string"), fb_url: r.fb_url ?? "", yt_url: r.yt_url ?? "", safe_kind: r.safe_kind ?? "", thumbs: Number(r.thumbs ?? 0) });

export async function list(db: D1Database, f: Filter): Promise<{ items: News[]; total: number }> {
  const { sql, args } = whereOf(f);
  const page = f.page ?? 0;
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM news ${sql}`).bind(...args).first<number>("n")) ?? 0;
  // a page past the end reads no rows (a big OFFSET still walks every row before it)
  if (page > MAX_PAGE || page * PAGE >= total) return { items: [], total };
  const rows = await db.prepare(`SELECT * FROM news ${sql} ORDER BY day DESC, time DESC LIMIT ? OFFSET ?`)
    .bind(...args, PAGE, page * PAGE).all();
  return { items: (rows.results ?? []).map(parse), total };
}

/** today's / tomorrow's power cuts (pinned above the news) */
export async function powerAlerts(db: D1Database, f: Filter): Promise<News[]> {
  const { sql, args } = whereOf({ district: f.district, taluk: f.taluk, place: f.place });
  const rows = await db.prepare(`SELECT * FROM news ${sql ? sql + " AND" : "WHERE"} type = 'power' AND day >= ? ORDER BY day DESC, time DESC LIMIT 5`)
    .bind(...args, istDay(-1)).all();
  return (rows.results ?? []).map(parse);
}

export async function get(db: D1Database, id: string): Promise<News | null> {
  const r = await db.prepare("SELECT * FROM news WHERE id = ?").bind(id).first();
  return r ? parse(r) : null;
}

export async function counts(db: D1Database): Promise<Record<string, number>> {
  const rows = await db.prepare("SELECT taluk, COUNT(*) AS n FROM news GROUP BY taluk").all<{ taluk: string; n: number }>();
  return Object.fromEntries((rows.results ?? []).map((r) => [r.taluk, r.n]));
}

/** per district: today's stories and the newest headline (for the district cards on the home page).
 *  Two small indexed reads per district (news_district: district, day, time), sent as one batch - never a scan of the whole table. */
export interface DistrictStat { today: number; latest?: News }
export async function districtStats(db: D1Database, now = Date.now()): Promise<Record<string, DistrictStat>> {
  const today = istDay(0, now);
  const res = await db.batch(DISTRICTS.flatMap((d) => [
    db.prepare("SELECT COUNT(*) AS n FROM news WHERE district = ? AND day = ?").bind(d.id, today),
    db.prepare("SELECT * FROM news WHERE district = ? ORDER BY day DESC, time DESC LIMIT 1").bind(d.id)]));
  const out: Record<string, DistrictStat> = {};
  DISTRICTS.forEach((d, i) => {
    const n = Number((res[2 * i]?.results?.[0] as { n?: number } | undefined)?.n ?? 0), r = res[2 * i + 1]?.results?.[0];
    if (n || r) out[d.id] = { today: n, ...(r ? { latest: parse(r) } : {}) };
  });
  return out;
}

/** a story as the pipeline sends it -> a clean row (area, type, facts and power hours worked out here) */
export interface Incoming {
  story_id: string; headline_ta: string; headline_en?: string; reel_script?: string; story_en?: string; caption?: string;
  district?: string; location?: string; category?: string; images?: string[]; reel_link?: string; source?: string; published?: string; filed_at?: string;
  safe_kind?: string;
}
export function toRow(s: Incoming): News {
  const title_ta = clean(s.headline_ta), body_ta = dropOutro(s.reel_script ?? "");
  const district = districtOf(s.district)?.id ?? "namakkal";      // stories without a district are Namakkal's (the first site)
  const { taluk, place } = locate(district, s.location ?? "", title_ta);
  const type = typeFromCategory(s.category ?? "", title_ta);
  const when = new Date(s.filed_at || s.published || Date.now());
  const ist = new Date((isNaN(+when) ? Date.now() : +when) + 5.5 * 3600e3).toISOString();
  const hours = type === "power" ? powerHours(`${title_ta} ${body_ta} ${s.caption ?? ""}`) : null;
  const reel = String(s.reel_link ?? "").match(/https:\/\/www\.instagram\.com\/reel\/[\w-]+\/?/)?.[0] ?? "";
  return {
    id: rowId(district, clean(s.story_id)), district, day: ist.slice(0, 10), time: ist.slice(11, 16), taluk, place, type,
    title_ta, title_en: clean(s.headline_en), body_ta, body_en: dropOutro(s.story_en ?? ""),
    facts: factsFromCaption(s.caption ?? ""), images: (Array.isArray(s.images) ? s.images : []).filter((u) => typeof u === "string" && /^https:\/\//.test(u)).slice(0, 6),
    reel_url: reel, source_url: /^https?:\/\//.test(s.source ?? "") ? s.source! : "",
    power_from: hours?.[0] ?? null, power_to: hours?.[1] ?? null,
    safe_kind: /^[a-z_]{2,20}(\+not_guilty)?$/.test(s.safe_kind ?? "") ? s.safe_kind! : "",
  };
}

export async function upsert(db: D1Database, n: News): Promise<void> {
  const base = [n.id, n.district, n.day, n.time, n.taluk, n.place, n.type, n.title_ta, n.title_en, n.body_ta, n.body_en,
    JSON.stringify(n.facts), JSON.stringify(n.images), n.reel_url, n.source_url, n.power_from, n.power_to];
  const cols = `id, district, day, time, taluk, place, type, title_ta, title_en, body_ta, body_en, facts, images, reel_url, source_url, power_from, power_to`;
  const upd = `district=excluded.district, day=excluded.day, time=excluded.time, taluk=excluded.taluk, place=excluded.place, type=excluded.type,
      title_ta=excluded.title_ta, title_en=excluded.title_en, body_ta=excluded.body_ta, body_en=excluded.body_en, facts=excluded.facts,
      images=excluded.images, reel_url=excluded.reel_url, source_url=excluded.source_url, power_from=excluded.power_from, power_to=excluded.power_to`;
  try {
    await db.prepare(`INSERT INTO news (${cols}, safe_kind, updated_at) VALUES (${"?,".repeat(18)}datetime('now'))
      ON CONFLICT(id) DO UPDATE SET ${upd}, safe_kind=CASE WHEN excluded.safe_kind <> '' THEN excluded.safe_kind ELSE news.safe_kind END, updated_at=datetime('now')`)
      .bind(...base, n.safe_kind ?? "").run();
  } catch (e) {
    // the database update (migration 0002) is not applied yet: still save the news, without the new column - never lose a story
    if (!/safe_kind/.test(String((e as Error)?.message ?? e))) throw e;
    await db.prepare(`INSERT INTO news (${cols}, updated_at) VALUES (${"?,".repeat(17)}datetime('now'))
      ON CONFLICT(id) DO UPDATE SET ${upd}, updated_at=datetime('now')`).bind(...base).run();
  }
}

/** owner 26 Nov: a story's Facebook / YouTube link. Only links of these two shapes are kept. */
export const FB_LINK = /^https:\/\/(www\.|m\.)?facebook\.com\/[\w./?=&%-]{3,300}$/;
export const YT_LINK = /^https:\/\/(www\.)?youtube\.com\/shorts\/[\w-]{6,20}$/;
export interface LinkUpdate { id: string; fb_url?: string; yt_url?: string }
/** only the two link columns change - a story sent again by the pipeline never removes them */
export async function setLinks(db: D1Database, items: LinkUpdate[]): Promise<{ saved: string[]; skipped: { id: string; why: string }[] }> {
  const saved: string[] = [], skipped: { id: string; why: string }[] = [];
  for (const it of items) {
    const id = String(it?.id ?? "");
    if (!/^([A-Z]{2,4}-)?[A-Z]{1,4}-\d{1,7}$/.test(id)) { skipped.push({ id: id.slice(0, 30), why: "bad id" }); continue; }
    const fb = it.fb_url && FB_LINK.test(it.fb_url) ? it.fb_url : "", yt = it.yt_url && YT_LINK.test(it.yt_url) ? it.yt_url : "";
    if (!fb && !yt) { skipped.push({ id, why: "no valid link" }); continue; }
    const r = await db.prepare("UPDATE news SET fb_url = CASE WHEN ? <> '' THEN ? ELSE fb_url END, yt_url = CASE WHEN ? <> '' THEN ? ELSE yt_url END WHERE id = ?")
      .bind(fb, fb, yt, yt, id).run();
    if ((r.meta?.changes ?? 0) > 0) saved.push(id); else skipped.push({ id, why: "story not on the site yet" });
  }
  return { saved, skipped };
}

/** owner 26 Nov: the source shown clearly - newspaper name in Tamil / English from the article's address */
const SOURCES: [RegExp, string, string][] = [
  [/dinamalar\.com/, "தினமலர்", "Dinamalar"], [/dailythanthi\.com/, "தினத்தந்தி", "Daily Thanthi"], [/maalaimalar\.com/, "மாலைமலர்", "Maalaimalar"],
  [/dinakaran\.com/, "தினகரன்", "Dinakaran"], [/dinamani\.com/, "தினமணி", "Dinamani"], [/hindutamil\.in/, "இந்து தமிழ்", "Hindu Tamil"],
  [/thehindu\.com/, "தி இந்து", "The Hindu"], [/vikatan\.com/, "விகடன்", "Vikatan"], [/polimernews\.com/, "பாலிமர் நியூஸ்", "Polimer News"],
  [/news18\.com/, "நியூஸ்18 தமிழ்", "News18 Tamil"], [/abplive\.com/, "ஏபிபி நாடு", "ABP Nadu"], [/puthiyathalaimurai\.com/, "புதிய தலைமுறை", "Puthiya Thalaimurai"],
  [/thanthitv\.com/, "தந்தி டிவி", "Thanthi TV"], [/indianexpress\.com/, "இந்தியன் எக்ஸ்பிரஸ் தமிழ்", "Indian Express Tamil"],
  [/samayam\.com|indiatimes\.com/, "சமயம் தமிழ்", "Samayam Tamil"], [/oneindia\.com/, "ஒன்இந்தியா தமிழ்", "Oneindia Tamil"],
  [/kalaimalar\.com/, "கலைமலர்", "Kalaimalar"], [/covaimail\.com/, "கோவை மெயில்", "Covai Mail"], [/dtnext\.in/, "டிடி நெக்ஸ்ட்", "DT Next"],
  [/tn\.gov\.in|nic\.in/, "அரசு அறிவிப்பு", "Government notice"],
];
export function sourceName(url: string, lang: "ta" | "en"): string {
  if (!url) return "";
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
  const hit = SOURCES.find(([re]) => re.test(host));
  return hit ? (lang === "ta" ? hit[1] : hit[2]) : host;
}

/** owner 26 Nov: "More news" under a story - same town first, then the same kind of news in the district (newest first) */
export async function related(db: D1Database, n: News, limit = 3): Promise<News[]> {
  const rows = await db.prepare(`SELECT * FROM news WHERE district = ? AND id <> ? AND (taluk = ? OR type = ?)
    ORDER BY (taluk = ?) DESC, day DESC, time DESC LIMIT ?`).bind(n.district, n.id, n.taluk, n.type, n.taluk, limit).all();
  return (rows.results ?? []).map(parse);
}

/** owner 26 Nov: small copies of a story's pictures kept on the website (the pipeline's picture links are deleted after 24 hours).
 *  Each is a base64 WebP/JPEG; at most 3 per story, 150 KB each. Never throws for a bad picture - it is skipped. */
export const THUMB_OK = /^[A-Za-z0-9+/]+={0,2}$/;
export const MAX_THUMBS = 3, MAX_THUMB_CHARS = 200_000;
export interface ThumbUpdate { id: string; thumbs?: string[] }
export async function saveThumbs(db: D1Database, items: ThumbUpdate[]): Promise<{ saved: string[]; skipped: { id: string; why: string }[] }> {
  const saved: string[] = [], skipped: { id: string; why: string }[] = [];
  for (const it of items) {
    const id = String(it?.id ?? "");
    if (!/^([A-Z]{2,4}-)?[A-Z]{1,4}-\d{1,7}$/.test(id)) { skipped.push({ id: id.slice(0, 30), why: "bad id" }); continue; }
    const pics = (Array.isArray(it.thumbs) ? it.thumbs : []).filter((b) => typeof b === "string" && b.length > 100 && b.length <= MAX_THUMB_CHARS && THUMB_OK.test(b)).slice(0, MAX_THUMBS);
    if (!pics.length) { skipped.push({ id, why: "no valid picture" }); continue; }
    const exists = await db.prepare("SELECT 1 AS x FROM news WHERE id = ?").bind(id).first();
    if (!exists) { skipped.push({ id, why: "story not on the site yet" }); continue; }
    await db.batch([
      db.prepare("DELETE FROM news_thumb WHERE id = ?").bind(id),
      ...pics.map((b, n) => db.prepare("INSERT INTO news_thumb (id, n, b64) VALUES (?,?,?)").bind(id, n, b)),
      db.prepare("UPDATE news SET thumbs = ? WHERE id = ?").bind(pics.length, id)]);
    saved.push(id);
  }
  return { saved, skipped };
}
/** the picture to show: the website's own copy first. The pipeline's links (R2 / Cloudinary) are deleted after about 24 hours, so a
 *  story's own link is used only while it is fresh (under 20 hours) and the copy is not stored yet; an older story without a stored
 *  copy shows its type icon (and the site logo in shared links) instead of a dead picture. */
export const FRESH_LINK_H = 20;
type PicSrc = { id: string; thumbs?: number; images?: string[]; day?: string; time?: string };
const isFresh = (n: PicSrc, now = Date.now()) => {
  const t = Date.parse(`${n.day ?? ""}T${(n.time || "00:00").slice(0, 5)}:00+05:30`);
  return Number.isFinite(t) && now - t < FRESH_LINK_H * 3600e3;
};
const linkOk = (u: unknown): u is string => typeof u === "string" && /^https:\/\//.test(u);
export const picOf = (n: PicSrc, i = 0, now = Date.now()) => {
  if (i >= 0 && i < Math.min(n.thumbs ?? 0, MAX_THUMBS)) return `/img/${encodeURIComponent(n.id)}/${i}`;
  const u = (n.images ?? [])[i];
  return i >= 0 && i < MAX_THUMBS && linkOk(u) && isFresh(n, now) ? u : "";
};
/** every picture to show, in order (stored copies, or a fresh story's own links) */
export const picsOf = (n: PicSrc, now = Date.now()) =>
  Array.from({ length: Math.min(Math.max(n.thumbs ?? 0, (n.images ?? []).length), MAX_THUMBS) }, (_, i) => picOf(n, i, now)).filter(Boolean);

/** stories of the last days that still miss stored pictures (fewer copies than pictures, at most 3) - newest first.
 *  The picture sync asks for this list instead of reading the newest news pages, so no story is skipped while its links still work. */
export async function missingThumbs(db: D1Database, days = 2, now = Date.now(), limit = 300): Promise<{ id: string; images: string[]; thumbs: number }[]> {
  const rows = await db.prepare(`SELECT id, images, thumbs FROM news WHERE day >= ?
      AND thumbs < MIN(CASE WHEN json_valid(images) THEN json_array_length(images) ELSE 0 END, ${MAX_THUMBS})
    ORDER BY day DESC, time DESC LIMIT ?`).bind(istDay(1 - Math.max(1, Math.min(3, days)), now), limit).all<{ id: string; images: string; thumbs: number }>();
  return (rows.results ?? []).map((r) => {
    let images: unknown = [];
    try { images = JSON.parse(r.images || "[]"); } catch { /* bad row: no pictures */ }
    return { id: r.id, images: (Array.isArray(images) ? images : []).filter((u) => typeof u === "string"), thumbs: Number(r.thumbs ?? 0) };
  });
}
