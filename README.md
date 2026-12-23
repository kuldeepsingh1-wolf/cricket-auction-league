# 🏏 Cricket Auction League

A real-time multiplayer cricket franchise auction game for 3–4 friends. Create a private room, bid live on 56 international and IPL stars with a ₹100 crore purse, then play a round-robin T20 tournament with a points table and a champion screen.

* **Frontend:** HTML, CSS, vanilla JavaScript (no build step)
* **Backend:** Node.js + Express + Socket.IO
* **State:** in memory on the server (server is authoritative for every bid, budget and result)

---

## Run it on your computer

```bash
npm install
npm start
```

Open <http://localhost:3000>. To try it alone, open the page in several browser windows. Use one normal window and the others in private/incognito windows, because the saved seat lives in `localStorage` and is shared between tabs of the same browser.

Run the automated tests (starts real servers and clients over Socket.IO):

```bash
npm test
```

---

## How four friends play together

1. **Host:** open the game, type your team name, press **Create room**. You get a 5-letter room code (e.g. `K7QMD`).
2. **Share the code** with your 3 friends (the **Copy code** or **Share invite link** button helps; WhatsApp works well).
3. **Friends:** open the same game URL on their own phones or computers, enter the **room code** and a team name, then press **Join room**. Then press **I'm ready!**.
4. **Host:** when everyone shows *Ready* (at least 3 teams, at most 4), press **Start auction**.
5. **Auction:** the host presses **Next player**. Everyone sees the player, and anyone can press the big gold **BID** button. Each bid raises the price by ₹25 lakh and resets the 10 s clock. When the clock hits zero the highest bidder wins the player. No bids = unsold.
6. When the pool is empty (or the host presses **Finish auction**) the host presses **Start tournament**, then **Play next match** or **Simulate all remaining**.
7. The team on top of the points table (2 points per win, net run rate as tie-breaker) is crowned champion. 🏆

If your phone locks or the page refreshes, just reopen the site: you are put back in your seat automatically.

### Rules the server enforces
* Purse ₹100 Cr per team, bids go up by exactly ₹25 L.
* Squad size 11–12. You must keep enough purse to still be able to fill a squad of 11 (₹50 L reserved per missing slot), so the server can refuse a bid even if you technically have the cash.
* Timer: 15 s when a player comes up, resets to 10 s on every valid bid.
* A player can only be sold once; you cannot outbid yourself; stale or simultaneous bids are rejected (only one of two identical simultaneous bids wins).
* Only the host can start, bring up players, finish, and run the tournament.

---

## Deploy on Render (free)

### 1. Put the code on GitHub
1. Create a free account at <https://github.com> and click **New repository** (name it `cricket-auction-league`, keep it empty, no README).
2. In a terminal inside this project folder:
   ```bash
   git init
   git add .
   git commit -m "Cricket Auction League"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/cricket-auction-league.git
   git push -u origin main
   ```
   (No Git? On the GitHub repo page choose **uploading an existing file** and drag in all files **except** `node_modules`.)

### 2. Create the Render web service
1. Sign in at <https://render.com> (you can use your GitHub login).
2. **New +** → **Web Service** → connect your `cricket-auction-league` repository.
3. Settings:
   | Field | Value |
   |---|---|
   | Runtime | **Node** |
   | Build Command | `npm install` |
   | Start Command | `npm start` |
   | Instance type | Free |
   | Health Check Path | `/healthz` (optional) |
4. Click **Create Web Service**. After the build finishes, Render gives you a URL like `https://cricket-auction-league.onrender.com`.

(Alternatively choose **New +** → **Blueprint**; the included `render.yaml` sets all of this up.)

Notes:
* The server listens on `process.env.PORT` and binds to `0.0.0.0`, as Render requires.
* WebSockets work out of the box on Render. The client prefers WebSocket and falls back to long-polling.
* **Free instances sleep after ~15 minutes without traffic** and take up to a minute to wake up. Open the URL a minute before game time. Rooms live in memory, so a restart or redeploy clears them.
* Run **one instance only** (state is in memory). Don't enable scaling to multiple instances without adding shared storage.

---

## Project layout

```
server.js            Express + Socket.IO bootstrap (exports createServer for tests)
src/config.js        Game rules (budget, increment, timers, squad limits)
src/players.js       56 players with roles, base prices and batting/bowling ratings
src/room.js          Room class: lobby, auction, budgets, tournament (authoritative logic)
src/tournament.js    Round-robin fixtures, T20 match simulation, standings + NRR
src/handlers.js      Socket event handlers, validation, rate limiting, reconnection
src/store.js         In-memory room store (swap for Redis/DB later)
public/              index.html, style.css, app.js (the whole client)
test/flow.test.js    End-to-end tests over real sockets
render.yaml          Render blueprint
```

### Adding persistence later
`src/store.js` is a tiny interface (`get/set/has/delete/values`), and `Room#serialize()` returns a plain JSON snapshot. To persist, save snapshots to Redis or a database after each change (`room.notify`) and rebuild `Room` objects on boot.

### Security notes
* Clients only send intentions (e.g. "bid the next increment"). Budgets, prices, timers and results are computed on the server; client-submitted money values are never trusted (a bid must equal the server's exact next valid amount).
* Every event is validated; inputs are sanitised; each socket is rate limited.
* Each player has a secret session token (never broadcast) used to rejoin after a refresh or dropped connection.
* All user-supplied text is HTML-escaped before rendering.

### Tweaking the game
Edit `src/config.js`: `BUDGET`, `INCREMENT`, `FIRST_TIMER_MS`, `BID_TIMER_MS`, `MAX_SQUAD`, `MIN_SQUAD`. Add players in `src/players.js` (name, country code, role, base price in lakh, batting rating, bowling rating).

Player names are used only as game data; the avatars are generated illustrations, not photographs.
