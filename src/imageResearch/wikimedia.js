'use strict';
/** Wikidata (identity) + Wikimedia Commons (image, licence, author). Free documented APIs only. */
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const strip = h => String(h || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();

/** Cricsheet names are "V Kohli", "MS Dhoni", "Q de Kock", "Rashid Khan". True only when initials/surname are consistent with the label. */
function nameCompatible(csName, label) {
  const c = String(csName).replace(/[.]/g, ' ').trim().split(/\s+/), l = norm(label).split(' ').filter(Boolean);
  if (!c.length || !l.length) return false;
  const lt = new Set(l), initials = l.map(t => t[0]).join('');
  const first = c[0], isInitials = c.length > 1 && /^[A-Z]{1,3}$/.test(first);
  const rest = (isInitials ? c.slice(1) : c).map(norm).join(' ').split(' ').filter(Boolean);
  if (!rest.length) return false;
  if (!rest.every(t => lt.has(t))) return false;
  if (isInitials) {
    const ini = norm(first).replace(/ /g, '');
    return initials.startsWith(ini) || l[0] === ini;   // "MS" ~ Mahendra Singh, or a label that itself uses initials ("AB de Villiers")
  }
  return true;
}

const BAD = /(\bnc\b|-nc|\bnd\b|-nd|fair use|non-?free|all rights reserved|copyrighted|no known|unknown)/;
const OK = /^(cc0|cc[ -]zero|pd\b|public domain|cc[ -]by(-sa)?([ -]\d|$))/;
/** Extra licences the operator has decided to accept, e.g. IMAGE_EXTRA_LICENSES="GODL-India" (Government Open Data Licence - India, attribution required). Off by default. */
const extra = () => String(process.env.IMAGE_EXTRA_LICENSES || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
function licenceAllowed(short) {
  const s = String(short || '').trim().toLowerCase();
  if (!s || BAD.test(s)) return false;
  return OK.test(s) || extra().some(x => s === x || s.startsWith(x + ' '));
}

function createWikimedia({ http }) {
  const SPARQL = 'https://query.wikidata.org/sparql', COMMONS = 'https://commons.wikimedia.org/w/api.php';

  /** cricinfo ids -> Map(cid -> [{item,label,human,cricketer,files:[name]}]) via ONE SPARQL query per batch. */
  async function entitiesByCricinfo(ids) {
    const out = new Map();
    if (!ids.length) return out;
    const q = `SELECT ?cid ?item ?itemLabel ?image ?human ?cricketer WHERE { VALUES ?cid { ${ids.map(i => `"${String(i).replace(/\D/g, '')}"`).join(' ')} } ?item wdt:P2697 ?cid .
      OPTIONAL { ?item wdt:P18 ?image } BIND(EXISTS{?item wdt:P31 wd:Q5} AS ?human) BIND(EXISTS{?item wdt:P106 wd:Q12299841} AS ?cricketer)
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`;
    const j = await http.getJson(`${SPARQL}?format=json&query=${encodeURIComponent(q)}`, { headers: { Accept: 'application/sparql-results+json' } });
    for (const b of (j.results && j.results.bindings) || []) {
      const cid = b.cid.value, qid = b.item.value.split('/').pop();
      const list = out.get(cid) || []; out.set(cid, list);
      let e = list.find(x => x.item === qid);
      if (!e) { e = { item: qid, label: b.itemLabel ? b.itemLabel.value : '', human: b.human && b.human.value === 'true', cricketer: b.cricketer && b.cricketer.value === 'true', files: [] }; list.push(e); }
      if (b.image) { const f = decodeURIComponent(b.image.value.split('Special:FilePath/').pop()).replace(/_/g, ' '); if (!e.files.includes(f)) e.files.push(f); }
    }
    return out;
  }

  /** file names -> Map(name -> {title,url,thumb,mime,width,height,license,licenseUrl,author,page,allowed,reason}) (batched, cached 7 days) */
  async function fileInfo(files, thumbWidth = 600) {
    const out = new Map();
    for (let i = 0; i < files.length; i += 40) {
      const batch = files.slice(i, i + 40);
      const url = `${COMMONS}?${new URLSearchParams({ action: 'query', format: 'json', titles: batch.map(f => 'File:' + f).join('|'), prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: String(thumbWidth) })}`;
      const j = await http.getJson(url, { ttlMs: 7 * 24 * 3600 * 1000 });
      const norms = {}; ((j.query && j.query.normalized) || []).forEach(n => { norms[n.to] = n.from; });
      for (const p of Object.values((j.query && j.query.pages) || {})) {
        const name = (norms[p.title] || p.title).replace(/^File:/, '');
        const ii = p.imageinfo && p.imageinfo[0];
        if (!ii) { out.set(name, { name, missing: true }); continue; }
        const md = ii.extmetadata || {}, v = k => strip(md[k] && md[k].value);
        const license = v('LicenseShortName') || v('License');
        const info = { name, title: p.title, url: ii.url, thumb: ii.thumburl || ii.url, mime: ii.mime, width: ii.width, height: ii.height, license, licenseUrl: md.LicenseUrl ? md.LicenseUrl.value : null,
          author: v('Artist') || v('Credit') || 'Unknown', page: ii.descriptionurl, nonFree: v('NonFree') === 'true' };
        info.allowed = !info.nonFree && licenceAllowed(license);
        out.set(name, info);
      }
    }
    return out;
  }
  /** Commons file page URL -> file name (or null) */
  const fileNameFromUrl = u => { try { const x = new URL(u); if (x.hostname === 'commons.wikimedia.org' && /^\/wiki\/File:/.test(x.pathname)) return decodeURIComponent(x.pathname.slice(11)).replace(/_/g, ' '); } catch (e) { /* ignore */ } return null; };
  return { entitiesByCricinfo, fileInfo, fileNameFromUrl };
}
module.exports = { createWikimedia, nameCompatible, licenceAllowed, norm };
