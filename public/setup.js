'use strict';
/* First-run setup: pick a detected harness/runtime or connect an API manually.
   Everything lands in the same generic provider config — no vendor lock-in. */

/* global $, api, state, updateBadge, addMsg */

const setup = { mode: null, models: [], chosen: null };

function showStep(id) {
  for (const s of ['setup-mode', 'setup-detect', 'setup-api', 'setup-done']) {
    $(s).classList.toggle('hidden', s !== id);
  }
  // The side rail tracks where the user is: connecting, then ready to describe.
  const done = id === 'setup-done';
  document.querySelectorAll('.setup-steps li').forEach((li, i) => {
    li.classList.toggle('on', done ? i === 1 : i === 0);
    li.classList.toggle('done', done && i === 0);
  });
  $('setup-card').querySelector('.setup-brand').textContent = done ? 'Connected' : 'Step 1 of 3';
}

function openSetup() {
  $('setup-overlay').classList.remove('hidden');
  showStep('setup-mode');
}

function closeSetup() {
  $('setup-overlay').classList.add('hidden');
}

/* ---------- mode select ---------- */
document.querySelectorAll('.setup-choice').forEach((btn) => {
  btn.addEventListener('click', () => {
    setup.mode = btn.dataset.mode;
    if (setup.mode === 'detect') { showStep('setup-detect'); scan(); }
    else showStep('setup-api');
  });
});

/* ---------- detection ---------- */
async function scan() {
  const list = $('detect-endpoints');
  const hWrap = $('detect-harness-wrap');
  const hList = $('detect-harnesses');
  list.innerHTML = '<div class="detect-scanning">Probing local endpoints & installed harnesses…</div>';
  hWrap.classList.add('hidden');
  hList.innerHTML = '';
  let data = {};
  try {
    data = await api('/api/setup/detect');
  } catch (e) {
    list.innerHTML = '<div class="detect-scan-fail">Scan failed: ' + esc(e.message) + '</div>';
    return;
  }

  /* model endpoints */
  const endpoints = data.endpoints || [];
  list.innerHTML = '';
  if (!endpoints.length) {
    list.innerHTML = '<div class="detect-none">No model endpoints found on the usual ports.</div>';
  }
  for (const c of endpoints) {
    const card = document.createElement('div');
    card.className = 'detect-card ' + c.status;
    const head = document.createElement('div');
    head.className = 'detect-head';
    const name = document.createElement('strong');
    name.textContent = c.name;
    const stat = document.createElement('span');
    stat.className = 'detect-status';
    stat.textContent = c.status === 'ok' ? `${c.models.length} model${c.models.length === 1 ? '' : 's'}` : 'needs API key';
    head.append(name, stat);
    const url = document.createElement('div');
    url.className = 'detect-url';
    url.textContent = c.baseUrl + (c.via ? ` · via ${c.via}` : '');
    card.append(head, url);
    if (c.status === 'ok') {
      const use = document.createElement('button');
      use.className = 'primary detect-use';
      use.textContent = 'Use as model source';
      use.addEventListener('click', () => acceptDetected(c));
      card.appendChild(use);
    } else {
      const keyIn = document.createElement('input');
      keyIn.type = 'password';
      keyIn.placeholder = 'API key';
      keyIn.className = 'detect-key';
      const go = document.createElement('button');
      go.className = 'primary detect-use';
      go.textContent = 'Connect';
      go.addEventListener('click', () => acceptDetected(c, keyIn.value.trim()));
      card.append(keyIn, go);
    }
    list.appendChild(card);
  }

  /* installed harnesses */
  const harnesses = data.harnesses || [];
  if (harnesses.length) {
    hWrap.classList.remove('hidden');
    for (const h of harnesses) {
      const card = document.createElement('details');
      card.className = 'harness-card';
      const sum = document.createElement('summary');
      const nm = document.createElement('strong');
      nm.textContent = h.name;
      const badges = document.createElement('span');
      badges.className = 'harness-badges';
      badges.innerHTML = `<span class="badge">drives editor via MCP</span>`
        + (h.known ? '' : ` <span class="badge partial" title="${esc(h.evidence)}">discovered</span>`)
        + (h.warning ? ` <span class="badge warn" title="${esc(h.warning)}">⚠ plan terms</span>` : '');
      sum.append(nm, badges);
      const note = document.createElement('div');
      note.className = 'harness-note';
      note.textContent = h.note + ' Runs use your own login inside that CLI — that harness\u2019s terms apply.';
      if (h.warning) {
        const warn = document.createElement('div');
        warn.className = 'harness-warning';
        warn.textContent = '⚠ ' + h.warning;
        sum.append(warn);
      }
      const wire = document.createElement('pre');
      wire.className = 'harness-wire';
      wire.textContent = h.wire;
      const copy = document.createElement('button');
      copy.className = 'ghost harness-copy';
      copy.textContent = 'Copy wiring';
      copy.addEventListener('click', () => { navigator.clipboard.writeText(h.wire); copy.textContent = 'Copied'; });
      const drive = document.createElement('button');
      drive.className = 'primary harness-copy';
      drive.textContent = 'Studio drives this harness';
      drive.title = 'Generation runs through this CLI — the studio spawns it per brief';
      drive.addEventListener('click', async () => {
        try {
          state.config = await api('/api/config', { driver: h.id });
          drive.textContent = '✓ Drives generation';
          updateBadge();
        } catch (e) { addMsg('error', 'Driver: ' + e.message); }
      });
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;align-items:center';
      row.append(drive, copy);
      card.append(sum, note, wire, row);
      hList.appendChild(card);
    }
  }
}

async function acceptDetected(c, apiKey) {
  try {
    state.config = await api('/api/setup/accept', {
      id: c.id, baseUrl: c.baseUrl, name: c.name,
      apiKey: apiKey || undefined, model: (c.models && c.models[0]) || undefined,
    });
    setup.chosen = c;
    finishSetup();
  } catch (e) {
    addMsg('error', 'Setup: ' + e.message);
  }
}

$('detect-rescan').addEventListener('click', scan);
$('detect-back').addEventListener('click', () => showStep('setup-mode'));

/* ---------- manual API ---------- */
$('su-fetch').addEventListener('click', async () => {
  const baseUrl = $('su-base').value.trim();
  if (!baseUrl) return;
  const btn = $('su-fetch');
  btn.disabled = true;
  btn.textContent = 'Fetching…';
  try {
    const r = await api('/api/config/test', { baseUrl, apiKey: $('su-key').value.trim() });
    setup.models = r.models || [];
    const sel = $('su-model');
    sel.innerHTML = '';
    for (const m of setup.models) {
      const o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    }
    const rev = $('su-review');
    while (rev.options.length > 2) rev.remove(2);
    for (const m of setup.models) {
      const o = document.createElement('option');
      o.value = m; o.textContent = m;
      rev.appendChild(o);
    }
    $('su-models').classList.remove('hidden');
    $('api-connect').disabled = !setup.models.length;
    if (!setup.models.length) btn.textContent = 'No models found';
    else btn.textContent = '✓ ' + setup.models.length + ' models';
  } catch (e) {
    btn.textContent = 'Fetch models';
    addMsg('error', 'Fetch failed: ' + e.message);
  }
  btn.disabled = false;
});

$('api-connect').addEventListener('click', async () => {
  const baseUrl = $('su-base').value.trim();
  const model = $('su-model').value;
  if (!baseUrl || !model) return;
  const review = $('su-review').value;
  const hostname = new URL(baseUrl).hostname;
  const name = (hostname === '127.0.0.1' || hostname === 'localhost') ? 'Local API' : hostname;
  try {
    state.config = await api('/api/config', {
      providers: [{ id: 'api', name, baseUrl, apiKey: $('su-key').value.trim(), model }],
      active: 'api',
      reviewModel: review === '__main__' ? model : (review || null),
    });
    finishSetup();
  } catch (e) {
    addMsg('error', 'Connect failed: ' + e.message);
  }
});
$('api-back').addEventListener('click', () => showStep('setup-mode'));

/* ---------- done ---------- */
function finishSetup() {
  const p = (state.config.providers || []).find((x) => x.id === state.config.active) || {};
  $('done-model').textContent = `${p.name || 'provider'} · ${p.model || ''}`;
  showStep('setup-done');
}

$('setup-start').addEventListener('click', () => {
  closeSetup();
  updateBadge();
  if (document.documentElement.dataset.view === 'home') $('home-input').focus();
  else addMsg('system-note', 'Connected. Describe what you want to design.');
});
