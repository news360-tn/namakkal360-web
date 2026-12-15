/** The data of a news list page ("/" or a district page): read in the page itself (not in the Home component), so a page
 *  past the end can still answer 404 - a status set after an await inside a component comes too late. */
import { sanitize, list, powerAlerts, districtStats, PAGE, MAX_PAGE, type Filter, type News, type DistrictStat } from "./news";

export interface Listing {
  f: Filter; pg: number; items: News[]; total: number; alerts: News[]; stats: Record<string, DistrictStat>; pages: number;
  /** a page past the last one: "not found" (no empty page with its own canonical address in search results) */
  outOfRange: boolean;
}
export async function loadListing(db: D1Database, url: URL, district?: string): Promise<Listing> {
  const sp = url.searchParams;
  const f = sanitize({ ...Object.fromEntries(sp), district });
  const hub = !f.district;      // the all-district home page
  // numbered pages, 15 news each (?page=2); power-cut notices are pinned on page 1
  const pg = Math.max(1, parseInt(sp.get("page") ?? "1", 10) || 1);
  if (pg > MAX_PAGE + 1) return { f, pg, items: [], total: 0, alerts: [], stats: {}, pages: 1, outOfRange: true };      // never read
  const [{ items, total }, alerts, stats] = await Promise.all([
    list(db, { ...f, page: pg - 1 }),
    // pinned power cuts belong to the plain list: not to a search (they are not search results) and not to a past day
    pg > 1 || f.q || (f.date && !["today", "week"].includes(f.date)) || (f.type && f.type !== "power") ? Promise.resolve([]) : powerAlerts(db, f),
    hub && pg === 1 ? districtStats(db) : Promise.resolve({} as Record<string, DistrictStat>)]);
  // never more pages than are read from the database (page MAX_PAGE + 1 is the last one): the pager must not link to a 404
  const pages = Math.min(MAX_PAGE + 1, Math.max(1, Math.ceil(total / PAGE)));
  return { f, pg, items, total, alerts, stats, pages, outOfRange: pg > pages };
}
