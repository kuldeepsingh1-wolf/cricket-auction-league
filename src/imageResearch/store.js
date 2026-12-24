'use strict';
/** SQLite tables for the image research system. Keyed by Cricsheet player id so a player can never be duplicated. */
const COLS = ['name', 'country', 'cricinfo_id', 'wikidata_id', 'status', 'confidence', 'match_method', 'source', 'source_page', 'source_file', 'original_url',
  'file', 'image_url', 'sha256', 'width', 'height', 'author', 'license', 'license_url', 'attempts', 'last_error', 'last_checked', 'last_verified', 'next_retry', 'approved_by'];

function createImageStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS player_images (
      player_key TEXT PRIMARY KEY, name TEXT NOT NULL, country TEXT, cricinfo_id TEXT, wikidata_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending', confidence REAL, match_method TEXT,
      source TEXT, source_page TEXT, source_file TEXT, original_url TEXT, file TEXT, image_url TEXT, sha256 TEXT, width INTEGER, height INTEGER,
      author TEXT, license TEXT, license_url TEXT, attempts INTEGER DEFAULT 0, last_error TEXT,
      last_checked INTEGER, last_verified INTEGER, next_retry INTEGER DEFAULT 0, approved_by TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_pi_status ON player_images(status, next_retry);
    CREATE INDEX IF NOT EXISTS idx_pi_sha ON player_images(sha256);
    CREATE TABLE IF NOT EXISTS image_log (id INTEGER PRIMARY KEY, ts INTEGER, player_key TEXT, level TEXT, event TEXT, message TEXT);
    CREATE TABLE IF NOT EXISTS http_cache (k TEXT PRIMARY KEY, body TEXT, fetched_at INTEGER);
  `);
  const q = {
    ins: db.prepare('INSERT OR IGNORE INTO player_images (player_key,name,country,status,created_at,updated_at) VALUES (?,?,?,?,?,?)'),
    get: db.prepare('SELECT * FROM player_images WHERE player_key=?'),
    rename: db.prepare("UPDATE player_images SET name=?, country=? WHERE player_key=? AND (name<>? OR IFNULL(country,'')<>IFNULL(?,''))"),
    log: db.prepare('INSERT INTO image_log (ts,player_key,level,event,message) VALUES (?,?,?,?,?)'),
    cget: db.prepare('SELECT body,fetched_at FROM http_cache WHERE k=?'),
    cput: db.prepare('INSERT OR REPLACE INTO http_cache (k,body,fetched_at) VALUES (?,?,?)')
  };
  const now = () => Date.now();
  const api = {
    /** players: [{key,name,country}] - inserts only the missing ones, refreshes names. */
    syncPlayers: db.transaction(list => {
      let added = 0;
      list.forEach(p => {
        if (q.ins.run(p.key, p.name, p.country || null, 'pending', now(), now()).changes) added++;
        else q.rename.run(p.name, p.country || null, p.key, p.name, p.country || null);
      });
      return added;
    }),
    get: key => q.get.get(key),
    update(key, f) {
      const keys = Object.keys(f).filter(k => COLS.includes(k));
      if (!keys.length) return;
      db.prepare(`UPDATE player_images SET ${keys.map(k => k + '=@' + k).join(',')}, updated_at=@_u WHERE player_key=@_k`).run({ ...Object.fromEntries(keys.map(k => [k, f[k]])), _u: now(), _k: key });
    },
    /** players that still need research */
    candidates: (limit, t = now()) => db.prepare(`SELECT * FROM player_images WHERE status='pending' OR (status IN ('failed','not_found') AND next_retry<=?) ORDER BY (status='pending') DESC, player_key LIMIT ?`).all(t, limit),
    eligibleCount: (t = now()) => db.prepare(`SELECT COUNT(*) n FROM player_images WHERE status='pending' OR (status IN ('failed','not_found') AND next_retry<=?)`).get(t).n,
    list({ status, q: text, limit = 50, offset = 0 } = {}) {
      const w = [], a = [];
      if (status === 'missing') w.push("status<>'approved'");
      else if (status === 'failed') w.push("status IN ('failed','not_found')");
      else if (status && status !== 'all') { w.push('status=?'); a.push(status); }
      if (text) { w.push('(name LIKE ? OR player_key=?)'); a.push('%' + text + '%', text); }
      const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
      const total = db.prepare(`SELECT COUNT(*) n FROM player_images ${where}`).get(...a).n;
      return { total, rows: db.prepare(`SELECT * FROM player_images ${where} ORDER BY name LIMIT ? OFFSET ?`).all(...a, Math.min(+limit || 50, 500), +offset || 0) };
    },
    counts() {
      const by = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM player_images GROUP BY status').all().map(r => [r.status, r.n]));
      const total = Object.values(by).reduce((a, b) => a + b, 0);
      const group = col => db.prepare(`SELECT IFNULL(${col},'-') k, COUNT(*) n FROM player_images WHERE status IN ('approved','review') GROUP BY ${col} ORDER BY n DESC`).all();
      const approved = by.approved || 0, review = by.review || 0, failed = (by.failed || 0) + (by.not_found || 0);
      return { total, withPhoto: approved, missing: total - approved, matched: approved, pendingVerification: review, failed, pending: by.pending || 0, rejected: by.rejected || 0, byStatus: by, sources: group('source'), licenses: group('license') };
    },
    approvedRows: () => db.prepare("SELECT player_key,name,image_url,author,license,source_page,source FROM player_images WHERE status='approved' AND image_url IS NOT NULL").all(),
    byHash: (sha, except) => db.prepare("SELECT player_key FROM player_images WHERE sha256=? AND player_key<>? AND status IN ('approved','review')").get(sha, except),
    byWikidata: (qid, except) => db.prepare("SELECT player_key FROM player_images WHERE wikidata_id=? AND player_key<>? AND status IN ('approved','review')").get(qid, except),
    verifiable: () => db.prepare("SELECT * FROM player_images WHERE status IN ('approved','review') AND source_file IS NOT NULL").all(),
    highConfidence: min => db.prepare("SELECT * FROM player_images WHERE status='review' AND confidence>=? AND (last_error IS NULL OR last_error NOT LIKE 'duplicate%')").all(min),
    resetFailed: () => db.prepare("UPDATE player_images SET next_retry=0, attempts=0 WHERE status IN ('failed','not_found')").run().changes,
    log(key, level, event, message) { q.log.run(now(), key || null, level, event, String(message || '').slice(0, 500)); },
    recentLogs: (n = 40) => db.prepare('SELECT * FROM image_log ORDER BY id DESC LIMIT ?').all(n),
    pruneLogs: () => db.prepare('DELETE FROM image_log WHERE id < (SELECT IFNULL(MAX(id),0) - 5000 FROM image_log)').run(),
    cacheGet(k, ttl) { const r = q.cget.get(k); return r && now() - r.fetched_at < ttl ? r.body : null; },
    cachePut(k, body) { q.cput.run(k, body, now()); }
  };
  return api;
}
module.exports = { createImageStore };
