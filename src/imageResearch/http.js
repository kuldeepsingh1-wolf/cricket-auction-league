'use strict';
/** Polite HTTP client: descriptive User-Agent, per-host minimum interval, Retry-After + exponential backoff, response cache. */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DEFAULT_GAPS = { 'query.wikidata.org': 2000, 'www.wikidata.org': 1000, 'commons.wikimedia.org': 1000, 'upload.wikimedia.org': 500, 'cricsheet.org': 2000 };

function createHttp({ fetchImpl = globalThis.fetch, store, gaps = DEFAULT_GAPS, defaultGap = 1000, retries = 4, backoffMs = 4000, userAgent, wait = sleep } = {}) {
  const ua = userAgent || `CricketAuctionLeague/1.0 (image research job; ${process.env.IMAGE_CONTACT || 'hobby project'})`;
  const next = {};      // host -> earliest next request time
  const stats = { requests: 0, cached: 0, retried: 0 };

  async function throttle(host) {
    const gap = gaps[host] !== undefined ? gaps[host] : defaultGap;
    const at = Math.max(Date.now(), next[host] || 0);
    next[host] = at + gap;                           // reserve the slot synchronously so parallel callers queue up
    if (at > Date.now()) await wait(at - Date.now());
  }

  async function request(url, { headers = {}, maxBytes = 10 * 1024 * 1024, redirect = 'follow' } = {}) {
    const host = new URL(url).host;
    let lastErr;
    for (let i = 0; i <= retries; i++) {
      await throttle(host);
      stats.requests++;
      try {
        const res = await fetchImpl(url, { headers: { 'User-Agent': ua, 'Api-User-Agent': ua, ...headers }, redirect, signal: AbortSignal.timeout(30000) });
        if (res.status === 429 || res.status >= 500) {
          const ra = +res.headers.get('retry-after') || 0;
          const delay = Math.min(ra ? ra * 1000 : backoffMs * 2 ** i, 120000);
          next[host] = Math.max(next[host] || 0, Date.now() + delay);
          lastErr = new Error(`HTTP ${res.status} from ${host}`); stats.retried++;
          continue;
        }
        if (!res.ok) { const e = new Error(`HTTP ${res.status} from ${host}`); e.status = res.status; e.fatal = true; throw e; }
        const len = +res.headers.get('content-length') || 0;
        if (len > maxBytes) { const e = new Error('response too large'); e.fatal = true; throw e; }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > maxBytes) { const e = new Error('response too large'); e.fatal = true; throw e; }
        return { buf, type: res.headers.get('content-type') || '' };
      } catch (e) {
        if (e.fatal) throw e;
        lastErr = e; stats.retried++;
        next[host] = Math.max(next[host] || 0, Date.now() + backoffMs * 2 ** i);
      }
    }
    throw lastErr || new Error('request failed');
  }

  return {
    stats, request,
    async getJson(url, { ttlMs = 0, headers } = {}) {
      if (ttlMs && store) { const c = store.cacheGet(url, ttlMs); if (c) { stats.cached++; return JSON.parse(c); } }
      const { buf } = await request(url, { headers: { Accept: 'application/json', ...headers }, maxBytes: 5 * 1024 * 1024 });
      const text = buf.toString('utf8');
      const json = JSON.parse(text);
      if (ttlMs && store) store.cachePut(url, text);
      return json;
    },
    getBuffer: (url, opt) => request(url, { maxBytes: 8 * 1024 * 1024, redirect: 'error', ...opt })
  };
}
module.exports = { createHttp };
