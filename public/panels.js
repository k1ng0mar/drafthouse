'use strict';
/* Rail panels: History (versions + restore), Assets (design system), suggestions. */

/* ---------- history ---------- */
async function loadHistory() {
  if (!state.project) { renderHistory([]); return; }
  try {
    const p = await api('/api/projects/' + state.project.id);
    state.project.versions = p.versions || [];
    renderHistory(state.project.versions);
  } catch (e) {
    $('history-list').innerHTML = '<div class="assets-empty">Could not load history: ' + esc(e.message) + '</div>';
  }
}

function renderHistory(versions) {
  const list = $('history-list');
  if (!versions || !versions.length) {
    list.innerHTML = '<div class="assets-empty">No versions yet. Every generation and refinement is snapshotted here.</div>';
    return;
  }
  const currentV = versions[versions.length - 1].v;
  list.innerHTML = versions.slice().reverse().map((v) => `
    <article class="version-card${v.v === currentV ? ' current' : ''}">
      <header><h3>v${v.v}${v.v === currentV ? ' · Current' : ''}</h3><time>${new Date(v.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></header>
      <p>${esc(v.note || '')}${v.artboardName ? ` <span class="ver-ab" title="Screen">· ${esc(v.artboardName)}</span>` : ''}</p>
      ${v.v === currentV ? '' : `<footer><button class="restore" data-v="${v.v}">Restore v${v.v}</button></footer>`}
    </article>`).join('');
  list.querySelectorAll('.restore').forEach((btn) => {
    btn.onclick = async () => {
      const v = Number(btn.dataset.v);
      btn.disabled = true;
      btn.textContent = 'Restoring…';
      try {
        await flushSaves();
        const r = await api('/api/projects/' + state.project.id + '/restore', { v });
        // A version is restored onto the screen it was taken on, which may not
        // be the one on the canvas: reload the project so tabs and canvas agree.
        state.project = await api('/api/projects/' + state.project.id);
        state.activeArtboard = r.artboardId || state.project.activeArtboard;
        state.overrides = (state.project.artifact && state.project.artifact.overrides) || { vars: {}, texts: {} };
        renderArtboardStrip();
        renderArtifact(r.html, true);
        setGateStatus(state.project.gate);
        state.shownVersion = r.restoredFrom;
        addMsg('system-note', `Restored v${r.restoredFrom} as v${r.version}.`);
        renderHistory(state.project.versions);
        updateVersionBadge();
      } catch (e) {
        addMsg('error', 'Restore failed: ' + e.message);
        btn.disabled = false;
        btn.textContent = 'Restore v' + v;
      }
    };
  });
}

/* ---------- assets (design system inspector) ---------- */
async function loadAssets() {
  const body = $('assets-body');
  const sid = currentSystemId() || 'default';
  try {
    const systems = state.systems.length ? state.systems : (await api('/api/design-systems')).systems;
    const meta = systems.find((s) => s.id === sid) || systems[0];
    const full = await api('/api/design-systems/' + sid).catch(() => null);
    const t = full && full.tokens || {};
    const c = t.colors || {};
    const rows = Object.entries(c).map(([k, v]) =>
      `<div class="token-row"><span class="sw"><span class="dot" style="background:${esc(v)}"></span>${esc(k)}</span><code>${esc(v)}</code></div>`).join('');
    const fonts = t.fonts || {};
    body.innerHTML = `
      <div id="asset-files-host"></div>
      <div class="version-card">
        <header><h3>${esc(meta ? meta.name : sid)}</h3><time>${esc(meta && meta.source || '')}</time></header>
        ${full && full.guidance ? `<p>${esc(full.guidance)}</p>` : ''}
      </div>
      ${rows ? '<h3 style="font-size:13px;margin:4px 0 2px">Colors</h3>' + rows : ''}
      ${fonts.heading ? `<div class="token-row"><span>Heading</span><code>${esc(fonts.heading)}</code></div>` : ''}
      ${fonts.body ? `<div class="token-row"><span>Body</span><code>${esc(fonts.body)}</code></div>` : ''}
      ${t.radius ? `<div class="token-row"><span>Radius</span><code>${esc(t.radius)}</code></div>` : ''}
      <p class="assets-empty" style="margin-top:8px">The active system is injected into every generation as a hard constraint, and the gate verifies its contrast pairs.</p>`;
    if (typeof renderProjectFiles === 'function') renderProjectFiles($('asset-files-host'));
  } catch (e) {
    body.innerHTML = '<div class="assets-empty">Could not load the design system: ' + esc(e.message) + '</div>';
  }
}

/* ---------- suggestions ---------- */
function renderSuggestions(suggestions) {
  const wrap = $('suggestions');
  const list = $('suggestion-list');
  list.innerHTML = '';
  if (!suggestions || !suggestions.length) { wrap.classList.add('hidden'); return; }
  for (const s of suggestions) {
    const btn = document.createElement('button');
    btn.textContent = s;
    btn.onclick = () => {
      wrap.classList.add('hidden');
      if (state.project && state.project.artifact) refine({ text: s }, s);
      else { $('composer-input').value = s; $('composer-input').focus(); }
    };
    list.appendChild(btn);
  }
  wrap.classList.remove('hidden');
}

/* ---------- rail tabs ---------- */
const TABS = {
  'tab-assistant': 'panel-assistant',
  'tab-history': 'panel-history',
  'tab-assets': 'panel-assets',
};
for (const [tabId, panelId] of Object.entries(TABS)) {
  $(tabId).addEventListener('click', () => {
    for (const [t, p] of Object.entries(TABS)) {
      $(t).classList.toggle('active', t === tabId);
      $(t).setAttribute('aria-selected', t === tabId);
      $(p).classList.toggle('hidden', p !== panelId);
    }
    if (tabId === 'tab-history') loadHistory();
    if (tabId === 'tab-assets') loadAssets();
  });
}
