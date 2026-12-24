'use strict';
/**
 * Permanent storage (SQLite via better-sqlite3).
 * DB file: process.env.DB_PATH or ./data/cricket.sqlite  (use ':memory:' in tests).
 * NOTE: on Render's free tier the filesystem is wiped on every deploy - attach a persistent disk
 * (set DB_PATH to a path on the disk) or swap this module for Postgres (same function surface).
 *
 * historical_auctions is for REAL, verified IPL auction results that you import yourself.
 * It is deliberately empty and kept separate from sim_auctions (results of games played here).
 */
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

function open(file) {
  const dbPath = file || process.env.DB_PATH || path.join(__dirname, '..', 'data', 'cricket.sqlite');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS historical_auctions (
      id INTEGER PRIMARY KEY, season TEXT, player_name TEXT, team TEXT, price_lakh INTEGER, source TEXT, verified INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sim_auctions (
      id INTEGER PRIMARY KEY, room_code TEXT, season TEXT, finished_at INTEGER, budget_lakh INTEGER);
    CREATE TABLE IF NOT EXISTS sim_auction_sales (
      auction_id INTEGER, cricsheet_id TEXT, player_name TEXT, franchise TEXT, owner TEXT, price_lakh INTEGER, result TEXT);
    CREATE TABLE IF NOT EXISTS franchises (
      id INTEGER PRIMARY KEY, room_code TEXT, team_name TEXT, owner TEXT, primary_color TEXT, secondary_color TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY, room_code TEXT, kind TEXT, season TEXT, home_id TEXT, away_id TEXT, home_name TEXT, away_name TEXT,
      winner_id TEXT, summary TEXT, potm_id TEXT, potm_name TEXT, seed INTEGER, conditions TEXT, meta TEXT, events TEXT, commentary TEXT,
      scorecard TEXT, played_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_matches_room ON matches(room_code, played_at);
    CREATE TABLE IF NOT EXISTS batting_stats (
      match_id TEXT, room_code TEXT, player_id TEXT, player_name TEXT, team_name TEXT, innings_no INTEGER,
      runs INTEGER, balls INTEGER, fours INTEGER, sixes INTEGER, dismissed INTEGER, how TEXT);
    CREATE TABLE IF NOT EXISTS bowling_stats (
      match_id TEXT, room_code TEXT, player_id TEXT, player_name TEXT, team_name TEXT, innings_no INTEGER,
      balls INTEGER, runs INTEGER, wickets INTEGER, dots INTEGER, maidens INTEGER, wides INTEGER, noballs INTEGER);
    CREATE INDEX IF NOT EXISTS idx_bat_room ON batting_stats(room_code, player_id);
    CREATE INDEX IF NOT EXISTS idx_bowl_room ON bowling_stats(room_code, player_id);
    CREATE TABLE IF NOT EXISTS tournaments (
      id TEXT PRIMARY KEY, room_code TEXT, name TEXT, season TEXT, status TEXT, started_at INTEGER, ended_at INTEGER,
      champion_id TEXT, champion_name TEXT, runner_up_name TEXT, final_summary TEXT,
      teams TEXT, standings TEXT, fixtures TEXT, awards TEXT);
    CREATE INDEX IF NOT EXISTS idx_tour_started ON tournaments(started_at);
  `);
  // each match belongs to at most one tournament (friendlies have none) so awards never mix with friendly games
  if (!db.prepare('PRAGMA table_info(matches)').all().some(c => c.name === 'tournament_id')) db.exec('ALTER TABLE matches ADD COLUMN tournament_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_matches_tour ON matches(tournament_id)');
  return db;
}

function createStore(file) {
  const db = open(file);
  const insMatch = db.prepare(`INSERT OR REPLACE INTO matches VALUES (@id,@room,@kind,@season,@homeId,@awayId,@homeName,@awayName,@winnerId,@summary,@potmId,@potmName,@seed,@conditions,@meta,@events,@commentary,@scorecard,@playedAt,@tournamentId)`);
  const insBat = db.prepare(`INSERT INTO batting_stats VALUES (@matchId,@room,@pid,@name,@team,@inn,@runs,@balls,@fours,@sixes,@out,@how)`);
  const insBowl = db.prepare(`INSERT INTO bowling_stats VALUES (@matchId,@room,@pid,@name,@team,@inn,@balls,@runs,@wkts,@dots,@maidens,@wides,@noballs)`);

  const saveMatch = db.transaction(rec => {
    insMatch.run({
      id: rec.id, room: rec.room, kind: rec.kind, season: rec.season, homeId: rec.homeId, awayId: rec.awayId,
      homeName: rec.homeName, awayName: rec.awayName, winnerId: rec.winnerId, summary: rec.summary,
      potmId: rec.potm && rec.potm.id, potmName: rec.potm && rec.potm.name, seed: rec.seed,
      conditions: JSON.stringify(rec.conditions), meta: JSON.stringify(rec.meta), events: JSON.stringify(rec.events),
      commentary: JSON.stringify(rec.commentary), scorecard: JSON.stringify(rec.scorecard), playedAt: rec.playedAt, tournamentId: rec.tournamentId || null
    });
    db.prepare('DELETE FROM batting_stats WHERE match_id=?').run(rec.id);
    db.prepare('DELETE FROM bowling_stats WHERE match_id=?').run(rec.id);
    rec.scorecard.filter(i => !i.superOver).forEach(inn => {
      const bt = rec.meta.teams[inn.battingTeam].name, wt = rec.meta.teams[inn.bowlingTeam].name;
      inn.batters.forEach(b => insBat.run({ matchId: rec.id, room: rec.room, pid: b.id, name: b.name, team: bt, inn: inn.no, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes, out: b.out ? 1 : 0, how: b.how }));
      inn.bowlers.forEach(w => insBowl.run({ matchId: rec.id, room: rec.room, pid: w.id, name: w.name, team: wt, inn: inn.no, balls: w.balls, runs: w.runs, wkts: w.wkts, dots: w.dots, maidens: w.maidens, wides: w.wides, noballs: w.noballs }));
    });
  });

  const saveAuction = db.transaction(a => {
    const id = db.prepare('INSERT INTO sim_auctions (room_code,season,finished_at,budget_lakh) VALUES (?,?,?,?)').run(a.room, a.season, Date.now(), a.budget).lastInsertRowid;
    const ins = db.prepare('INSERT INTO sim_auction_sales VALUES (?,?,?,?,?,?,?)');
    a.sales.forEach(s => ins.run(id, s.cricsheetId, s.name, s.franchise, s.owner, s.price, s.result));
    const fr = db.prepare('INSERT INTO franchises (room_code,team_name,owner,primary_color,secondary_color,created_at) VALUES (?,?,?,?,?,?)');
    a.franchises.forEach(f => fr.run(a.room, f.team, f.owner, f.primary, f.secondary, Date.now()));
    return id;
  });

  const listMatches = room => db.prepare('SELECT id,kind,season,home_id,away_id,home_name,away_name,winner_id,summary,potm_name,played_at FROM matches WHERE room_code=? ORDER BY played_at DESC').all(room);
  const getMatch = id => {
    const r = db.prepare('SELECT * FROM matches WHERE id=?').get(id);
    if (!r) return null;
    return { id: r.id, room: r.room_code, kind: r.kind, season: r.season, homeId: r.home_id, awayId: r.away_id, homeName: r.home_name, awayName: r.away_name,
      winnerId: r.winner_id, summary: r.summary, potm: r.potm_id ? { id: r.potm_id, name: r.potm_name } : null, seed: r.seed,
      conditions: JSON.parse(r.conditions), meta: JSON.parse(r.meta), events: JSON.parse(r.events), commentary: JSON.parse(r.commentary), scorecard: JSON.parse(r.scorecard), playedAt: r.played_at };
  };

  function leaderboards(room) {
    const w = room ? 'WHERE room_code=?' : '';
    const a = room ? [room] : [];
    const bat = db.prepare(`SELECT player_id id, player_name name, MAX(team_name) team, COUNT(*) inns, SUM(runs) runs, SUM(balls) balls, SUM(fours) fours, SUM(sixes) sixes, SUM(dismissed) outs
      FROM batting_stats ${w} GROUP BY player_id`).all(...a).map(r => ({ ...r, avg: r.outs ? +(r.runs / r.outs).toFixed(2) : null, sr: r.balls ? +(r.runs / r.balls * 100).toFixed(2) : 0 }));
    const bowl = db.prepare(`SELECT player_id id, player_name name, MAX(team_name) team, COUNT(*) inns, SUM(balls) balls, SUM(runs) runs, SUM(wickets) wkts, SUM(maidens) maidens, SUM(dots) dots
      FROM bowling_stats ${w} GROUP BY player_id`).all(...a).map(r => ({ ...r, econ: r.balls ? +(r.runs / (r.balls / 6)).toFixed(2) : 0, overs: `${Math.floor(r.balls / 6)}.${r.balls % 6}` }));
    const potm = db.prepare(`SELECT potm_id id, potm_name name, COUNT(*) awards FROM matches ${room ? 'WHERE room_code=? AND' : 'WHERE'} potm_id IS NOT NULL GROUP BY potm_id ORDER BY awards DESC LIMIT 5`).all(...a);
    const top = (arr, k, dir = -1, n = 5) => [...arr].sort((x, y) => dir * (x[k] - y[k]) || y.runs - x.runs).slice(0, n);
    return {
      runs: top(bat, 'runs'), wickets: top(bowl, 'wkts'),
      average: top(bat.filter(b => b.outs >= 1 && b.runs >= 20), 'avg'),
      strikeRate: top(bat.filter(b => b.balls >= 20), 'sr'),
      economy: top(bowl.filter(b => b.balls >= 12), 'econ', 1),
      sixes: top(bat, 'sixes'), fours: top(bat, 'fours'), potm
    };
  }

  /* ------------------------- tournament awards + history ------------------------- */
  const TOP = 5;
  /** Sort by [field, dir] keys; players level on EVERY key share a rank and are flagged joint. */
  function ranked(rows, keys, n = TOP) {
    const cmp = (a, b) => { for (const [k, d] of keys) { const x = a[k] == null ? (d > 0 ? -1e9 : 1e9) : a[k], y = b[k] == null ? (d > 0 ? -1e9 : 1e9) : b[k]; if (x !== y) return d * (y - x); } return a.name.localeCompare(b.name); };
    const same = (a, b) => keys.every(([k]) => a[k] === b[k]);
    const sorted = rows.map(r => ({ ...r })).sort(cmp);
    let rank = 0;
    sorted.forEach((r, i) => { if (i === 0 || !same(sorted[i - 1], r)) rank = i + 1; r.rank = rank; });
    sorted.forEach(r => { r.joint = sorted.filter(o => o.rank === r.rank).length > 1; });
    return sorted.slice(0, Math.max(n, sorted.filter(r => r.rank === 1).length));   // never hide a joint leader
  }
  function playerStats(tid) {
    const bat = db.prepare(`SELECT b.player_id id, b.player_name name, MAX(b.team_name) team, COUNT(DISTINCT b.match_id) matches, COUNT(*) inns, SUM(b.runs) runs, SUM(b.balls) balls, SUM(b.fours) fours, SUM(b.sixes) sixes, SUM(b.dismissed) outs, MAX(b.runs) hs
      FROM batting_stats b JOIN matches m ON m.id = b.match_id WHERE m.tournament_id = ? GROUP BY b.player_id`).all(tid)
      .map(r => ({ ...r, avg: r.outs ? +(r.runs / r.outs).toFixed(2) : null, sr: r.balls ? +(r.runs / r.balls * 100).toFixed(2) : 0 }));
    const bowl = db.prepare(`SELECT w.player_id id, w.player_name name, MAX(w.team_name) team, COUNT(DISTINCT w.match_id) matches, SUM(w.balls) balls, SUM(w.runs) runs, SUM(w.wickets) wkts, SUM(w.maidens) maidens, SUM(w.dots) dots
      FROM bowling_stats w JOIN matches m ON m.id = w.match_id WHERE m.tournament_id = ? GROUP BY w.player_id`).all(tid)
      .map(r => ({ ...r, econ: r.balls ? +(r.runs / (r.balls / 6)).toFixed(2) : null, avg: r.wkts ? +(r.runs / r.wkts).toFixed(2) : null, overs: Math.floor(r.balls / 6) + '.' + (r.balls % 6) }));
    return { bat, bowl };
  }
  /** Orange cap (runs, then strike rate), Purple cap (wickets, then economy), most sixes / fours (then runs). From saved scorecards only. */
  function awards(tid) {
    const { bat, bowl } = playerStats(tid);
    const played = db.prepare('SELECT COUNT(*) n FROM matches WHERE tournament_id = ?').get(tid).n;
    return {
      matches: played,
      orange: ranked(bat.filter(b => b.runs > 0), [['runs', 1], ['sr', 1]]),
      purple: ranked(bowl.filter(b => b.wkts > 0), [['wkts', 1], ['econ', -1]]),
      sixes: ranked(bat.filter(b => b.sixes > 0), [['sixes', 1], ['runs', 1]]),
      fours: ranked(bat.filter(b => b.fours > 0), [['fours', 1], ['runs', 1]])
    };
  }
  const saveTournament = t => db.prepare(`INSERT OR REPLACE INTO tournaments (id,room_code,name,season,status,started_at,ended_at,champion_id,champion_name,runner_up_name,final_summary,teams,standings,fixtures,awards)
    VALUES (@id,@room,@name,@season,@status,@startedAt,@endedAt,@championId,@championName,@runnerUp,@finalSummary,@teams,@standings,@fixtures,@awards)`).run({
    id: t.id, room: t.room, name: t.name, season: t.season, status: t.status, startedAt: t.startedAt, endedAt: t.endedAt || null,
    championId: t.championId || null, championName: t.championName || null, runnerUp: t.runnerUp || null, finalSummary: t.finalSummary || null,
    teams: JSON.stringify(t.teams || []), standings: JSON.stringify(t.standings || []), fixtures: JSON.stringify(t.fixtures || []), awards: JSON.stringify(t.awards || null) });
  const tourRow = r => r && ({ id: r.id, room: r.room_code, name: r.name, season: r.season, status: r.status, startedAt: r.started_at, endedAt: r.ended_at,
    championId: r.champion_id, championName: r.champion_name, runnerUp: r.runner_up_name, finalSummary: r.final_summary });
  const listTournaments = () => db.prepare('SELECT * FROM tournaments ORDER BY started_at DESC').all().map(r => ({ ...tourRow(r), teams: JSON.parse(r.teams) }));
  function getTournament(id) {
    const r = db.prepare('SELECT * FROM tournaments WHERE id = ?').get(id);
    if (!r) return null;
    const matches = db.prepare('SELECT id,kind,home_id,away_id,home_name,away_name,winner_id,summary,potm_name,played_at FROM matches WHERE tournament_id = ? ORDER BY played_at').all(id);
    return { ...tourRow(r), teams: JSON.parse(r.teams), standings: JSON.parse(r.standings), fixtures: JSON.parse(r.fixtures), awards: awards(id), finalAwards: JSON.parse(r.awards), players: playerStats(id), matches };
  }
  return { db, saveMatch, saveAuction, listMatches, getMatch, leaderboards, awards, playerStats, saveTournament, listTournaments, getTournament, close: () => db.close() };
}

module.exports = { createStore };
