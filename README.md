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

## 3D stadium view
The match theatre has a **🎮 3D** mode (Three.js, bundled in `public/vendor`, MIT licence). It replays every ball of the stored event log in a procedural stadium: run-up, delivery, shot, fielders, boundaries, stumps flying, umpire signals, crowd, day/night. Cameras: Auto (broadcast + ball follow), Batter, Top, Orbit (drag/scroll). The result of each ball always comes from the event log; the in-between motion (shot direction, which fielder collects) is cosmetic and deterministic per ball. Toggle it off for the 2D text view (the choice is remembered). Falls back to 2D when WebGL is unavailable.

## Player photos
Where a freely licensed photo exists on Wikipedia/Wikimedia Commons it is shown instead of the generated avatar (hot-linked from Wikimedia, with author and licence credited in the player stats window). Players without a free photo keep the avatar. Refresh with `node scripts/fetch-photos.js` (writes `data/photos.json`; polite rate limit, resumable). Photos are not always current or in the right kit.

### Your own photos
Drop images in `public/players/` named like `ms-dhoni.jpg` (exact names for every player: `public/players/FILENAMES.txt`, refresh with `node scripts/photo-checklist.js`). They take priority over the Wikimedia photos. Optional credits in `public/players/credits.json` (`{"ms-dhoni": "Photographer"}`). Only use images you have the rights to.
