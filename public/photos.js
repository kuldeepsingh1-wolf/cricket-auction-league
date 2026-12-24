/* Verified player photos for every screen. Only images the server has verified are ever returned; otherwise an initials placeholder is shown. */
(function (g) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CP = {
    map: {}, onLoad: null,
    load() {
      return fetch('/api/photos').then(r => r.json()).then(j => { const had = Object.keys(CP.map).length; CP.map = (j && j.photos) || {}; if (Object.keys(CP.map).length !== had && CP.onLoad) CP.onLoad(); }).catch(() => {});
    },
    get: name => CP.map[name] || null,
    /** small round portrait (scorecards, lineups, leaderboards, XI selection); size in px */
    img(name, size) {
      const p = CP.map[name], parts = String(name).trim().split(/\s+/), ini = ((parts[0] || '')[0] || '') + ((parts.length > 1 ? parts[parts.length - 1][0] : '') || '');
      const st = size ? ` style="width:${size}px;height:${size}px;font-size:${Math.round(size * .38)}px"` : '';
      return `<span class="pimg"${st} title="${esc(name)}"><b>${esc(ini.toUpperCase())}</b>${p ? `<img src="${esc(p.u)}" alt="${esc(name)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>`;
    },
    credit(p) {
      if (!p) return '';
      return p.f ? `<div class="ph-credit"><a href="${esc(p.f)}" target="_blank" rel="noopener noreferrer">Photo: ${esc(p.a)}${p.l ? ', ' + esc(p.l) : ''}</a></div>` : `<div class="ph-credit">Photo: ${esc(p.a)}</div>`;
    }
  };
  g.CALPhoto = CP;
  CP.load();
})(window);
