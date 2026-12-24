(function () {
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let token = sessionStorage.getItem('adm.tok') || '';
  $('#tok').value = token;
  $('#save').onclick = () => { token = $('#tok').value.trim(); sessionStorage.setItem('adm.tok', token); refresh(); };
  const say = m => { $('#msg').textContent = m; };

  async function api(path, method = 'GET', body) {
    const r = await fetch('/api/admin/images' + path, { method, headers: { 'x-admin-token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
  const when = t => t ? new Date(t).toLocaleString() : '-';

  async function summary() {
    const s = await api('/summary');
    const T = [['Total players', s.total], ['With photographs', s.withPhoto], ['Missing photographs', s.missing], ['Successfully matched', s.matched], ['Pending verification', s.pendingVerification], ['Failed searches', s.failed], ['Not yet searched', s.pending]];
    $('#tiles').innerHTML = T.map(([k, v]) => `<div class="tile"><b>${v}</b><span>${k}</span></div>`).join('');
    const list = a => a.length ? a.map(x => `<div>${esc(x.k)}: <b>${x.n}</b></div>`).join('') : '<div>None yet</div>';
    $('#sources').innerHTML = list(s.sources); $('#licenses').innerHTML = list(s.licenses);
    const j = s.job;
    $('#job').innerHTML = `<span class="astat ${j.running ? 'review' : 'pending'}">${j.running ? 'Running: ' + esc(j.task) + ' (' + j.processed + ' processed)' : 'Idle'}</span><span class="muted">Last run: ${when(j.lastRun)} · ${s.eligible} eligible for search · ${s.requests.requests} API requests this session (${s.requests.cached} served from cache)</span>${j.lastError ? `<span class="red">${esc(j.lastError)}</span>` : ''}`;
    $('#log').innerHTML = s.logs.map(l => `<div class="${esc(l.level)}">${when(l.ts)} · ${esc(l.event)} · ${esc(l.message)}</div>`).join('') || '<div>No activity yet</div>';
    return s;
  }
  async function rows() {
    const j = await api('/?' + new URLSearchParams({ status: $('#flt').value, q: $('#q').value, limit: 200 }));
    $('#count').textContent = `${j.total} players` + (j.total > 200 ? ' (first 200 shown)' : '');
    $('#rows').innerHTML = j.rows.map(r => `<tr>
      <td>${r.image_url ? `<img src="${esc(r.image_url)}" alt="" width="44" height="44" style="object-fit:cover;object-position:top;border-radius:50%">` : ''}</td>
      <td><b>${esc(r.name)}</b><br><small class="muted">${esc(r.player_key)}${r.cricinfo_id ? ' · cricinfo ' + esc(r.cricinfo_id) : ''}${r.wikidata_id ? ' · ' + esc(r.wikidata_id) : ''}</small></td>
      <td><span class="astat ${esc(r.status)}">${esc(r.status)}</span></td><td>${r.confidence != null ? r.confidence : '-'}</td>
      <td>${r.source_page ? `<a href="${esc(r.source_page)}" target="_blank" rel="noopener noreferrer">${esc(r.source || 'source')}</a>` : esc(r.source || '-')}<br><small class="muted">${esc(r.author || '')}</small></td>
      <td class="lic" title="${esc(r.license || '')}">${esc(r.license || '-')}</td><td>${when(r.last_verified)}</td>
      <td><small class="muted">${esc(r.last_error || '')}</small></td>
      <td style="white-space:nowrap">${r.image_url && r.status !== 'approved' ? `<button class="btn small primary" data-a="approve" data-k="${esc(r.player_key)}">Approve</button> ` : ''}${r.image_url && r.status !== 'rejected' ? `<button class="btn small ghost" data-a="reject" data-k="${esc(r.player_key)}">Reject</button> ` : ''}<button class="btn small ghost" data-a="research" data-k="${esc(r.player_key)}">Re-search</button> <button class="btn small ghost" data-a="replace" data-k="${esc(r.player_key)}">Replace Image</button></td></tr>`).join('');
  }
  async function refresh() { try { await summary(); await rows(); say(''); } catch (e) { say(e.message); } }

  document.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    try {
      if (b.dataset.do) {
        const r = await api('/' + b.dataset.do, 'POST', {});
        say(b.dataset.do === 'approve-high' ? `Approved ${r.approved} high-confidence matches` : r.started ? 'Started - this runs in the background' : 'A job is already running');
      } else if (b.dataset.a === 'replace') {
        const url = prompt('Image URL (https). A Wikimedia Commons file page is licence-checked automatically.');
        if (!url) return;
        let body = { url };
        if (!/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(url)) {
          const license = prompt('Licence of this image (you confirm you have the right to use it), e.g. "Licensed from X" or "CC BY 4.0":'); if (!license) return;
          body = { url, license, author: prompt('Photographer / credit:') || '', source: prompt('Source name:') || '' };
        }
        await api('/' + b.dataset.k + '/replace', 'POST', body); say('Image replaced');
      } else if (b.dataset.a) { await api('/' + b.dataset.k + '/' + b.dataset.a, 'POST', {}); say('Done'); }
    } catch (err) { say(err.message); }
    refresh();
  });
  $('#flt').onchange = rows; $('#q').oninput = () => { clearTimeout(rows.t); rows.t = setTimeout(rows, 300); };
  refresh(); setInterval(() => { if (!document.hidden) refresh(); }, 4000);
})();
