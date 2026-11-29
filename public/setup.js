'use strict';
/* First-run setup. Two doors:
 *   1. An agent harness found on this machine (the main path): the studio hands
 *      each brief to that CLI, which works with its own login and tools.
 *   2. Bring your own key: any OpenAI-compatible endpoint.
 * Fix rounds and the design review are quick model calls, not agent work.
 * They use a model endpoint: the harness's own when it has one (the Pantheon
 * gateway), otherwise any endpoint the user picks here. */

/* global $, api, state, updateBadge, addMsg, esc */

const setup = { models: [], data: null, adapters: [], pick: null };

const STEPS = ['setup-mode', 'setup-harness', 'setup-api', 'setup-done'];
function showStep(id) {
  for (const s of STEPS) $(s).classList.toggle('hidden', s !== id);
  const done = id === 'setup-done';
  document.querySelectorAll('.setup-steps li').forEach((li, i) => {
    li.classList.toggle('on', done ? i === 1 : i === 0);
    li.classList.toggle('done', done && i === 0);
  });
  $('setup-card').querySelector('.setup-brand').textContent = done ? 'Connected' : id === 'setup-mode' ? 'Step 1 of 3' : 'Step 1 of 3 · ' + (id === 'setup-harness' ? 'Harness' : 'Your own key');
}

function openSetup() {
  setup.returnFocus = document.activeElement;
  $('setup-overlay').classList.remove('hidden');
  showStep('setup-mode');
  // The page behind is inert while setup is open; focus starts on the first choice.
  for (const id of ['home', 'workspace', 'topbar']) { const el = $(id); if (el) el.inert = true; }
  setTimeout(() => { const first = document.querySelector('#setup-mode .setup-choice'); if (first) first.focus(); }, 0);
}
function closeSetup() {
  $('setup-overlay').classList.add('hidden');
  for (const id of ['home', 'workspace', 'topbar']) { const el = $(id); if (el) el.inert = false; }
  if (setup.returnFocus && setup.returnFocus.focus) setup.returnFocus.focus();
}

document.querySelectorAll('.setup-choice').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.mode === 'harness') { showStep('setup-harness'); scanHarnesses(); }
    else { showStep('setup-api'); renderByok(); }
  });
});

/* ---------- harness path ---------- */

// A harness and the model endpoint it serves itself, when it has one.
const HARNESS_ENDPOINT = { pantheon: 'pantheon-gateway' };
// Leftovers from updates and renamed binaries are not harnesses.
const JUNK = /^\.|\.(old|broken|bak|update)|update-[A-Za-z0-9]+$/i;

async function scanHarnesses() {
  const list = $('harness-list');
  list.innerHTML = '<div class="detect-scanning">Looking for installed harnesses…</div>';
  $('harness-detail').classList.add('hidden');
  $('harness-use').disabled = true;
  setup.pick = null;
  try {
    const [data, ad] = await Promise.all([api('/api/setup/detect'), api('/api/adapters').catch(() => ({ adapters: [] }))]);
    setup.data = data;
    setup.adapters = ad.adapters || [];
  } catch (e) {
    list.innerHTML = '';
    const p = document.createElement('div');
    p.className = 'detect-scan-fail';
    p.textContent = 'Scan failed: ' + e.message;
    list.appendChild(p);
    return;
  }
  const harnesses = (setup.data.harnesses || []).filter((h) => !JUNK.test(h.id));
  const adapterOf = (id) => setup.adapters.find((a) => a.id === id);
  const endpointOf = (id) => (setup.data.endpoints || []).find((e) => e.id === HARNESS_ENDPOINT[id]);
  // ACP runtimes first, then other runnable harnesses, then endpoints, then
  // MCP-only tools. ACP is the default because it keeps a native session and
  // receives the studio's MCP tools inside the run.
  const rank = (h) => {
    const a = adapterOf(h.id);
    if (a && a.available && (a.acp || a.transport === 'acp')) return 0;
    if (a && a.available) return 1;
    if (endpointOf(h.id)) return 2;
    return 3;
  };
  const known = harnesses.filter((h) => h.known).sort((a, b) => rank(a) - rank(b));
  const other = harnesses.filter((h) => !h.known);

  list.innerHTML = '';
  if (!known.length) {
    const p = document.createElement('div');
    p.className = 'detect-none';
    p.textContent = 'No agent harness found. Install one (Hermes, Pantheon, Claude Code, Codex, OpenCode) or bring your own key.';
    list.appendChild(p);
  }
  for (const h of known) {
    const a = adapterOf(h.id);
    const ep = endpointOf(h.id);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'harness-card';
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', 'false');
    const caps = [];
    if (a && a.available) caps.push('<span class="badge ok">runs briefs</span>');
    if (ep) caps.push(`<span class="badge ${ep.status === 'ok' ? 'ok' : 'partial'}">${ep.status === 'ok' ? 'model endpoint' : 'endpoint needs key'}</span>`);
    caps.push('<span class="badge">can drive the studio</span>');
    if (h.warning) caps.push('<span class="badge warn">plan terms</span>');
    card.innerHTML = `<span class="harness-mark" aria-hidden="true"></span><span class="harness-body"><strong></strong><span class="harness-ver"></span><span class="harness-caps">${caps.join('')}</span></span>`;
    card.querySelector('.harness-mark').textContent = h.name.slice(0, 1).toUpperCase();
    card.querySelector('strong').textContent = h.name;
    card.querySelector('.harness-ver').textContent = a && a.version ? a.version : h.evidence || '';
    card.addEventListener('click', () => pickHarness(h, a, ep, card));
    list.appendChild(card);
  }
  const otherBox = $('harness-other');
  const otherList = $('harness-other-list');
  otherList.textContent = '';
  otherBox.classList.toggle('hidden', !other.length);
  for (const h of other) {
    const row = document.createElement('div');
    row.className = 'harness-other-row';
    row.innerHTML = '<strong></strong><span></span>';
    row.querySelector('strong').textContent = h.name;
    row.querySelector('span').textContent = h.evidence;
    otherList.appendChild(row);
  }
  // One obvious harness: preselect it.
  const first = list.querySelector('.harness-card');
  if (first && known.length && rank(known[0]) === 0) first.click();
}

function pickHarness(h, a, ep, card) {
  setup.pick = { h, a, ep };
  document.querySelectorAll('.harness-card').forEach((c) => {
    c.classList.toggle('on', c === card);
    c.setAttribute('aria-checked', String(c === card));
  });
  const d = $('harness-detail');
  d.classList.remove('hidden');
  d.textContent = '';
  const runs = a && a.available;
  const p = document.createElement('p');
  p.className = 'harness-explain';
  p.textContent = runs
    ? `Each brief goes to ${h.name} (${a.bin || h.id}) with its own login.${h.note ? ' ' + h.note : ''}`
    : ep ? `${h.name} is connected through its model endpoint at ${ep.baseUrl}.` : `The studio can't run ${h.name} itself yet. ${h.name} can still drive the studio over MCP with the wiring below.`;
  d.appendChild(p);
  if (h.warning) {
    const w = document.createElement('p');
    w.className = 'harness-warning';
    w.textContent = h.warning;
    d.appendChild(w);
  }
  if (ep) {
    const row = document.createElement('label');
    row.className = 'harness-endpoint';
    if (ep.status === 'ok') {
      row.innerHTML = '<input type="checkbox" id="harness-use-endpoint" checked> <span></span>';
      row.querySelector('span').textContent = `Also use ${ep.name} (${ep.models.length} model${ep.models.length === 1 ? '' : 's'}) for the quick passes: fix rounds and design review.`;
    } else {
      row.innerHTML = '<span></span><input type="password" id="harness-endpoint-key" placeholder="Gateway key" autocomplete="off">';
      row.querySelector('span').textContent = `${ep.name} at ${ep.baseUrl} needs a key for the quick passes. Optional.`;
    }
    d.appendChild(row);
  }
  // No endpoint of its own: let the user choose one for the quick passes.
  if (!ep && runs) {
    const ready = (setup.data.endpoints || []).filter((e) => e.status === 'ok' && !Object.values(HARNESS_ENDPOINT).includes(e.id));
    const cfg = state.config || {};
    const current = (cfg.providers || []).find((x) => x.id === cfg.active);
    const row = document.createElement('label');
    row.className = 'harness-endpoint quick';
    const txt = document.createElement('span');
    txt.textContent = 'Model for the quick passes (fix rounds and design review):';
    const sel = document.createElement('select');
    sel.id = 'harness-quick';
    const opt = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); };
    if (current) opt('keep', `Keep ${current.name} · ${current.model}`);
    for (const e of ready) opt(e.id, `${e.name} · ${e.baseUrl.replace(/^https?:\/\//, '')}`);
    // "None" only when nothing is saved: never delete a key from this screen.
    if (!current) opt('none', 'None: skip the quick passes');
    row.append(txt, sel);
    d.appendChild(row);
  }
  const testRow = document.createElement('div');
  testRow.className = 'harness-endpoint harness-test';
  const testBtn = document.createElement('button');
  testBtn.type = 'button';
  testBtn.className = 'ghost';
  testBtn.textContent = 'Test connection';
  const testOut = document.createElement('span');
  testOut.textContent = runs ? 'Not tested yet. This sends a tiny real turn through the harness.' : 'Install or log in before testing.';
  testBtn.disabled = !runs;
  testBtn.onclick = async () => {
    testBtn.disabled = true;
    testOut.textContent = 'Testing…';
    try {
      const r = await api('/api/runtime/test', { runtimeId: h.id });
      testOut.textContent = r.ok
        ? `✓ ${r.runtimeName} replied in ${r.latencyMs} ms.`
        : `✗ ${r.detail || r.kind}`;
    } catch (e) {
      testOut.textContent = '✗ ' + e.message;
    } finally {
      testBtn.disabled = false;
    }
  };
  testRow.append(testBtn, testOut);
  d.appendChild(testRow);
  const mcp = document.createElement('details');
  mcp.className = 'harness-mcp';
  mcp.innerHTML = '<summary>Or let the harness drive the studio (MCP)</summary><pre></pre><button type="button" class="ghost">Copy</button>';
  mcp.querySelector('pre').textContent = h.wire || '';
  mcp.querySelector('button').onclick = (e) => { navigator.clipboard.writeText(h.wire || ''); e.target.textContent = 'Copied'; };
  d.appendChild(mcp);
  $('harness-use').disabled = !(runs || ep);
  $('harness-use').textContent = runs ? `Use ${h.name}` : ep ? `Connect ${h.name}` : 'Use this harness';
}

$('harness-use').addEventListener('click', async () => {
  const pick = setup.pick;
  if (!pick) return;
  const { h, a, ep } = pick;
  const btn = $('harness-use');
  btn.disabled = true;
  try {
    let note = '';
    let quickName = null;
    const useEp = ep && (ep.status === 'ok' ? ($('harness-use-endpoint') || {}).checked : ($('harness-endpoint-key') || {}).value);
    const quick = !ep && $('harness-quick') ? $('harness-quick').value : null;
    if (quick && quick !== 'keep' && quick !== 'none') {
      const qe = (setup.data.endpoints || []).find((e) => e.id === quick);
      state.config = await api('/api/setup/accept', { id: qe.id, baseUrl: qe.baseUrl, name: qe.name, model: (qe.models && qe.models[0]) || undefined });
      quickName = qe.name;
    } else if (quick === 'keep') {
      const cfg = state.config || {};
      const cur = (cfg.providers || []).find((x) => x.id === cfg.active);
      quickName = cur ? cur.name : null;
    }
    if (useEp) {
      state.config = await api('/api/setup/accept', {
        id: ep.id, baseUrl: ep.baseUrl, name: ep.name,
        apiKey: ep.status === 'ok' ? undefined : $('harness-endpoint-key').value.trim(),
        model: (ep.models && ep.models[0]) || undefined,
      });
    }
    if (a && a.available) {
      state.config = await api('/api/config', { driver: h.id });
      const via = useEp ? ep.name : quickName;
      note = via ? `Briefs go to ${h.name}. Fix rounds and the design review use ${via}.` : `Briefs go to ${h.name}. Without a model endpoint, fix rounds and the design review are skipped; add one in Settings to turn them on.`;
    } else {
      state.config = await api('/api/config', { driver: null });
      note = `Everything runs through ${ep.name}.`;
    }
    finishSetup(h.name, note);
  } catch (e) {
    addMsg('error', 'Setup: ' + e.message);
    btn.disabled = false;
  }
});
$('harness-rescan').addEventListener('click', scanHarnesses);
$('harness-back').addEventListener('click', () => showStep('setup-mode'));

/* ---------- bring your own key ---------- */

const PRESETS = [
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['OpenAI', 'https://api.openai.com/v1'],
  ['Ollama', 'http://127.0.0.1:11434/v1'],
  ['LM Studio', 'http://127.0.0.1:1234/v1'],
];

async function renderByok() {
  const box = $('byok-presets');
  box.textContent = '';
  for (const [name, url] of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'preset';
    b.textContent = name;
    b.onclick = () => { $('su-base').value = url; $('su-key').focus(); };
    box.appendChild(b);
  }
  // Endpoints already reachable with a key from the environment: one click.
  const det = $('byok-detected');
  det.textContent = '';
  let data = setup.data;
  if (!data) { try { data = setup.data = await api('/api/setup/detect'); } catch { data = { endpoints: [] }; } }
  const ready = (data.endpoints || []).filter((e) => e.status === 'ok' && !Object.values(HARNESS_ENDPOINT).includes(e.id));
  det.classList.toggle('hidden', !ready.length);
  if (ready.length) {
    const h = document.createElement('div');
    h.className = 'setup-step-title';
    h.textContent = 'Ready with a key from your environment';
    det.appendChild(h);
  }
  for (const c of ready) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'detected-endpoint';
    b.innerHTML = '<strong></strong><span></span>';
    b.querySelector('strong').textContent = c.name;
    b.querySelector('span').textContent = `${c.models.length} models · ${c.baseUrl}`;
    b.onclick = async () => {
      try {
        state.config = await api('/api/setup/accept', { id: c.id, baseUrl: c.baseUrl, name: c.name, model: c.models[0] });
        state.config = await api('/api/config', { driver: null });
        finishSetup(c.name, 'Your own key, from the environment. Change the model in Settings.');
      } catch (e) { addMsg('error', 'Setup: ' + e.message); }
    };
    det.appendChild(b);
  }
}

$('su-fetch').addEventListener('click', async () => {
  const baseUrl = $('su-base').value.trim();
  if (!baseUrl) return $('su-base').focus();
  const btn = $('su-fetch');
  btn.disabled = true;
  btn.textContent = 'Fetching…';
  try {
    const r = await api('/api/config/test', { baseUrl, apiKey: $('su-key').value.trim() });
    setup.models = r.models || [];
    const sel = $('su-model');
    sel.innerHTML = '';
    for (const m of setup.models) { const o = document.createElement('option'); o.value = m; o.textContent = m; sel.appendChild(o); }
    const rev = $('su-review');
    while (rev.options.length > 2) rev.remove(2);
    for (const m of setup.models) { const o = document.createElement('option'); o.value = m; o.textContent = m; rev.appendChild(o); }
    $('su-models').classList.remove('hidden');
    $('api-connect').disabled = !setup.models.length;
    btn.textContent = setup.models.length ? `${setup.models.length} models` : 'No models found';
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
  try {
    let hostname;
    try { hostname = new URL(baseUrl).hostname; } catch { throw new Error('The base URL is not a valid URL (it needs http:// or https://)'); }
    const name = (hostname === '127.0.0.1' || hostname === 'localhost') ? 'Local API' : hostname;
    // Add or update this endpoint; other saved providers stay as they are.
    const saved = (state.config && state.config.providers) || [];
    const existing = saved.find((p) => p.baseUrl === baseUrl.replace(/\/+$/, ''));
    const id = existing ? existing.id : 'api-' + Date.now().toString(36);
    const entry = { id, name, baseUrl, apiKey: $('su-key').value.trim() || (existing ? existing.apiKey : ''), model };
    const providers = [...saved.filter((p) => p.id !== id), entry];
    state.config = await api('/api/config', {
      providers,
      active: id,
      reviewModel: review === '__main__' ? model : (review || null),
      driver: null,
    });
    finishSetup(name + ' · ' + model, 'Your own key. Change models in Settings.');
  } catch (e) {
    addMsg('error', 'Connect failed: ' + e.message);
  }
});
$('api-back').addEventListener('click', () => showStep('setup-mode'));

/* ---------- done ---------- */
function finishSetup(label, note) {
  $('done-model').textContent = label;
  $('done-note').textContent = note || '';
  showStep('setup-done');
  updateBadge();
}

$('setup-start').addEventListener('click', () => {
  closeSetup();
  updateBadge();
  if (document.documentElement.dataset.view === 'home') $('home-input').focus();
  else addMsg('system-note', 'Connected. Describe what you want to design.');
});
