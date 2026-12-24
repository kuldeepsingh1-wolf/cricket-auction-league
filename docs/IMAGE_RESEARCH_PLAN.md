# Automatic Player Image Research: technical plan

## What exists today (inspected)
- Stack: Node 18+/Express/Socket.IO, vanilla JS client, SQLite (`better-sqlite3`), deployed on Render.
- Players are **not rows in SQLite**. They are built in memory from `data/ipl-players.json` (Cricsheet ball-by-ball data) by `src/iplData.js`. The **stable player identifier is the Cricsheet id** (`cricsheetId`, e.g. `ba607b88` = V Kohli). Per-room integer `id`s are not stable.
- Photos today: `src/photos.js` takes a local file in `public/players/` first, then a **hot-linked Wikimedia thumbnail** from `data/photos.json`. That file was filled by a *name-search heuristic*, so it can mis-identify players and depends on remote URLs. The client draws a generated SVG avatar when there is no photo.

## Design
**Reuse, don't duplicate.** A new `player_images` table in the existing SQLite file is keyed by `player_key` = Cricsheet id (PRIMARY KEY, so duplicate players are impossible). It is filled from the existing pools. No second player list is created.

### Identity chain (no guessing)
```
cricsheetId --(Cricsheet register people.csv)--> ESPNcricinfo id
            --(Wikidata P2697, exact match)--> Wikidata item
            --(must be human + cricketer + name compatible)--> P18 image on Wikimedia Commons
```
- Players with no Cricinfo id in the register, or an ambiguous Wikidata match (two items for one id), are **never auto-assigned**. They are marked `not_found` and keep the placeholder. An admin can use *Replace Image*.
- Confidence score: id match 0.70 + human/cricketer 0.15 + name compatibility 0.10 + image quality up to 0.04. A match counts as **high confidence at >= 0.90**, which needs the name check to pass.

### Data sources and APIs (all free, no key)
| Purpose | Source | Terms |
|---|---|---|
| Player id mapping | Cricsheet register `people.csv` (cached 7 days) | ODC-By, already credited in the game |
| Identity + image pointer | Wikidata SPARQL (batched, 40 ids per query) | CC0 |
| Image file, licence, author | Wikimedia Commons `imageinfo` API (batched, 40 files per call) | per file |
| Image bytes | `upload.wikimedia.org` thumbnails (600 px) | per file |

Only these licences are accepted: **CC0, Public Domain, CC BY, CC BY-SA**. NC, ND, fair-use and unknown licences are rejected. Author and licence are stored and shown as credit. No website is scraped. Only documented APIs are used, with a descriptive User-Agent and `Retry-After` handling. The provider layer is pluggable, so a licensed feed (Getty, Cricinfo/BCCI) can be added later.

### Verification states
`pending` -> researched -> `approved` (live) / `review` (candidate, **not shown**) / `not_found` / `failed` (retried with backoff) / `rejected` (admin said no, never re-assigned automatically).
- Auto-approved only when: confidence >= 0.90, licence allowed, width >= 200 px, valid JPEG/PNG/WebP bytes, and the image is not a duplicate (same SHA-256 or same Commons file already used by another player).

### Storage
Images are downloaded once and **stored on our side** under `IMAGE_DIR` (default `data/player-images/`, served at `/player-images/<key>-<sha10>.<ext>` with immutable caching). The URL never changes unless the image changes. The table keeps the original source URL, licence, author, SHA-256, size, last-verified date and status. Hot-linking is removed. On Render, mount a persistent disk and set `DB_PATH` and `IMAGE_DIR` to it. S3 or R2 can replace the disk later without schema changes.

### Background job
`src/imageResearch/scheduler.js`: first run 30 s after boot, then every 6 h. Each run processes up to 40 players per batch until nothing is eligible. Players are eligible when `pending`, or `failed`/`not_found` and `next_retry` has passed. The job stops when it is finished, so no API is called when there is no work. Per-host rate limits (SPARQL 2 s, API 1 s, images 0.5 s) apply, with exponential backoff on 429/5xx. Responses are cached in SQLite (`http_cache`). Errors and misses are written to `image_log`. Set `IMAGE_JOB=0` to disable it.

### Admin dashboard
`/admin.html`, backed by `/api/admin/images/*`. It is protected by `ADMIN_TOKEN` (header `x-admin-token`). If no token is set, only loopback requests are allowed. It shows totals, with-photo, missing, matched, pending verification, failed, source and licence breakdowns, and the job log. Buttons: Search Missing, Retry Failed, Verify Images, Approve All High-Confidence, and per-row Approve / Reject / Replace Image.

### Integration
`GET /api/photos` returns approved photos by player name (names that map to two ids are excluded). A small shared `public/photos.js` supplies avatars to every screen: auction card, live bidding, sold/unsold banner, squads, XI selection, lineups, scorecards, profile and tournament leaderboards. If there is no verified image, the existing generated avatar or an initials placeholder is shown.

## Operational cost
| Item | Cost |
|---|---|
| Data/image APIs | $0 (free, no keys) |
| Requests for 5,000 players (one-off) | about 125 SPARQL + 125 Commons + about 4,000 downloads, about 1.5 h at polite rate limits |
| Storage | about 60 KB per photo: 5,000 players = about 300 MB |
| Persistent disk on Render | about $0.25 per GB per month, so under $0.10 per month at 300 MB (the free web tier has no disk) |
| Steady state | near zero: only new players are searched |

## Known limits
- Free Wikimedia photos exist for roughly half of IPL players, and are often not in current kit. The rest stay on placeholders until an admin uses Replace Image or a licensed feed is added.
- The sandbox cannot validate licences for non-Wikimedia manual replacements. The admin attests the licence text, which is stored with the image.
