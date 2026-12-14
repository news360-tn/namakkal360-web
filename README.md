# Namakkal 360 - website

Namakkal district news, every taluk and town, in Tamil and English.

- **Site, API and news store:** Astro on Cloudflare Workers + Cloudflare D1 (free tier)
- **Styling:** Tailwind CSS only (`src/styles/global.css` holds the Tailwind theme: brand colours, news-type colours, smoke animation)
- **News:** sent automatically by the news360-autopost pipeline to `POST /api/ingest` (secret `INGEST_KEY`)

## API
| | |
|---|---|
| `GET /api/news?district=&taluk=&place=&type=&date=&q=&page=&lang=` | list (15 per page, `page` starts at 0; a page past the end gives an empty list) |
| `GET /api/news/{id}` | one story |
| `GET /api/thumbs?days=2` | stories of the last days that still miss stored pictures (for the picture sync) |
| `POST /api/ingest` | pipeline only (Bearer `INGEST_KEY`) |
| `POST /api/links`, `POST /api/thumbs` | link and picture sync only (Bearer `INGEST_KEY`) |

`district` is one of `namakkal`, `coimbatore`, `salem`, `erode`, `karur`, `tirupur`, `trichy`.

## Settings
| Name | Where | What |
|---|---|---|
| `INGEST_KEY` | worker `www` secret | key of the pipeline doors |
| `PROXY_SECRET` | worker `www` secret **and** Pages project `news360-tn` secret (same value) | proves a request came through the public address; without it every page is `noindex` |

## Local
```
npm install
npx wrangler d1 execute namakkal360 --local --file=db/schema.sql
printf "INGEST_KEY=<any local secret>\nPROXY_SECRET=<any local secret>\n" > .dev.vars
npm run dev        # http://127.0.0.1:4321
npm test
```

`design/` holds the approved design preview and the design-system page.
