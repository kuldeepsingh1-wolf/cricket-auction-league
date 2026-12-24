# Cricket Auction League (IPL edition)

Multiplayer auction + T20 simulation game for 2–8 players in a private room.
Node/Express/Socket.IO server, vanilla JS client, SQLite persistence.

## Features
- **Real IPL player pool** (2019–2026 seasons) with stats computed from Cricsheet ball-by-ball data. Nothing is invented; per-season and career stats are shown on each player.
- **Bid strategy**: auto-bid ceiling per lot (proxy bidding), watchlist with optional auto-bid ceilings, max-safe-bid and squad-balance meter.
- **Auction events**: marquee set first, host-triggered accelerated round, unsold recall with 20% base-price cut.
- **Bid-war drama**: bidding-war badge and glow, price-milestone banners, going once/twice, record-buy banner, hammer animation.
- **Auction**: ₹ budget configurable by host (30–300 Cr), live bidding, server-authoritative (no duplicate/raced bids), reconnect restores state.
- **Custom franchises**: name, owner, logo upload, jersey colours.
- **Ball-by-ball T20 engine** (2 innings, powerplay/death, extras, free hits, super over) driven by real outcome histograms, pitch, venue, weather, form, pressure, strategy, fatigue.
- **Scorecards built only from simulated events**; replay theatre with Play/Pause/Resume, 1x/2x/4x, next over, skip, full scorecard; contextual commentary.
- **Playoffs**: top 4 play Qualifier 1, Eliminator, Qualifier 2 and the Final (3 teams: Eliminator + Final).
- **Match invitations** (invite/accept/reject, stadium, pitch, weather, schedule, XI, toss) plus round-robin tournament with points table + NRR.
- **Permanent stats & leaderboards** (SQLite).
- **Voice chat**: built-in WebRTC mesh signalled through Socket.IO (optional, mic permission handled).

## Run
```
npm install
npm start        # http://localhost:3000
npm test         # flow + engine + match/voice suites
```

## Environment variables
| Var | Purpose |
|---|---|
| `PORT` | HTTP port (default 3000) |
| `DB_PATH` | SQLite file (default `data/cricket.sqlite`). On Render free tier the disk is ephemeral; attach a persistent disk or move to Postgres for permanence |
| `STUN_URLS` | comma-separated STUN servers (default Google) |
| `TURN_URLS`, `TURN_SECRET` | TURN server with time-limited HMAC credentials generated server-side |
| `TURN_USERNAME`, `TURN_CREDENTIAL` | static TURN credentials alternative |

No API keys are required. TURN is only needed when players are behind restrictive networks.

## Data
Regenerate the player data from Cricsheet IPL JSON:
```
node tools/build-ipl-data.js <dir-with-json> 2019
```
Data source: Cricsheet (https://cricsheet.org), ODC-By 1.0 licence – attribution required.
Caveats: nationality and bowling style are hand-curated (`data/curated.json`); base prices are simulation tiers, **not** real auction prices. The `historical_auctions` table is empty for you to import verified data.

## Deploy (Render)
`render.yaml` is included: build `npm install`, start `npm start`, health check `/healthz`. Redeploys clear in-memory rooms.

## Match simulation (over by over)
The match theatre replays every ball of the stored, server-generated event log: **Start Match**, **Play Ball**, **Auto Over**, **Auto Match**, **Pause / Resume** and 1x/2x/4x speed. A live scorecard (score, overs, CRR/RRR, target, striker, non-striker, bowler), ball-by-ball commentary and a lightweight 2D ground animation (`public/field2d.js`, plain SVG, no assets) show sixes, fours, wickets, wides and over breaks. Controls only change *when* an event is shown, never *what* it is, so the result cannot change. Outcomes come from the seeded engine in `src/engine/match.js`, which weighs batting/bowling ratings, pitch, weather and match situation.

## Star players and skipping
In the **Players** tab every player has a **★** (private favourite; teams only see how many stars a player has) and a **Skip** vote. Starred players are pulled to the front of the queue (a "star round") and cannot be skipped by vote. A player is skipped only when **every connected team** votes to skip; skipped players leave the queue, appear in the Skipped list, and the host can bring them back.

## Player photos (automatic image research)
Photos are found, verified and stored automatically. Full design: [docs/IMAGE_RESEARCH_PLAN.md](docs/IMAGE_RESEARCH_PLAN.md).

- **Identity is proven, never guessed:** Cricsheet id -> Cricinfo id (Cricsheet register) -> Wikidata item (P2697) -> must be a human cricketer with a compatible name -> its Wikimedia Commons image. Ambiguous or unprovable players keep the placeholder.
- **Licences:** only CC0, Public Domain, CC BY and CC BY-SA are accepted by default. Opt in to more with `IMAGE_EXTRA_LICENSES` (e.g. `GODL-India`, the Indian Government Open Data Licence used for many official photos of Kohli, Dhoni, Bumrah; attribution required and shown in the player profile). Author and licence are stored and credited.
- **Storage:** images are downloaded once into `IMAGE_DIR` (default `data/player-images/`) and served from `/player-images/`. On Render attach a persistent disk and point `DB_PATH` and `IMAGE_DIR` at it.
- **Background job:** starts 30 s after boot and every 6 h, in batches, with per-host rate limits, backoff, response caching and an error log. Disable with `IMAGE_JOB=0`.
- **Dashboard:** open `/admin`. Set `ADMIN_TOKEN` to use it remotely (without a token only localhost can). Buttons: Search Missing Images, Retry Failed Searches, Verify Images, Approve All High-Confidence Matches, per-row Approve / Reject / Replace Image.
- **Auto-approval** needs confidence >= 0.90 (id match, human cricketer, name check, free licence, >= 200 px, not a duplicate). Everything else waits in *Pending verification* and is never shown. Set `AUTO_APPROVE=0` to review every image.
- Your own files in `public/players/<slug>.jpg` (see `public/players/FILENAMES.txt`) still take priority over everything.
- The old `scripts/fetch-photos.js` / `data/photos.json` name-search hot-linking is no longer used.

| Var | Purpose |
|---|---|
| `ADMIN_TOKEN` | enables the dashboard/API remotely (header `x-admin-token`) |
| `IMAGE_DIR` | permanent image folder |
| `IMAGE_JOB` | `0` disables the background job |
| `AUTO_APPROVE` | `0` = every match needs manual approval |
| `IMAGE_EXTRA_LICENSES` | extra accepted licences, comma separated |
| `IMAGE_CONTACT` | contact text added to the User-Agent (Wikimedia asks for one) |
