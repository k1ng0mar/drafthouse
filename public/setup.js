'use strict';
/* First-run setup. Hermes is the generation harness, detected on this machine.
 * MCP stays for the other direction: an agent that already runs Drafthouse
 * calls its tools. */

/* global $, api, state, updateBadge, addMsg */

const setup = { data: null, adapters: [], pick: null };
const STEPS = ['setup-harness', 'setup-done'];

function showStep(id) {
  for (const s of STEPS) $(s).classList.toggle('hidden', s !== id);
  const done = id === 'setup-done';
  document.querySelectorAll('.setup-steps li').forEach((li, i) => {
    li.classList.toggle('on', done ? i === 1 : i === 0);
    li.classList.toggle('done', done && i === 0);
  });
  $('setup-card').querySelector('.setup-brand').textContent = done ? 'Connected' : 'Step 1 of 2 · Harness';
}

function openSetup() {
  setup.returnFocus = document.activeElement;
  $('setup-overlay').classList.remove('hidden');
  showStep('setup-harness');
  for (const id of ['home', 'workspace', 'topbar']) { const el = $(id); if (el) el.inert = true; }
  scanHarnesses();
}
function closeSetup() {
  $('setup-overlay').classList.add('hidden');
  for (const id of ['home', 'workspace', 'topbar']) { const el = $(id); if (el) el.inert = false; }
  if (setup.returnFocus && setup.returnFocus.focus) setup.returnFocus.focus();
}

const JUNK = /^\.|\.(old|broken|bak|update)|update-[A-Za-z0-9]+$/i;

async function scanHarnesses(refresh = false) {
  const list = $('harness-list');
  list.innerHTML = '<div class="detect-scanning">Looking for an installed harness…</div>';
  $('harness-detail').classList.add('hidden');
  $('harness-use').disabled = true;
  setup.pick = null;
  try {
    // "Scan again" must see a CLI installed a moment ago; the server caches
    // detection, so an explicit rescan asks it to bypass that cache.
    const q = refresh ? '?refresh=1' : '';
    const [data, ad] = await Promise.all([api('/api/setup/detect' + q), api('/api/adapters' + q).catch(() => ({ adapters: [] }))]);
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
  const harnesses = (setup.data.harnesses || []).filter((h) => h.known && !JUNK.test(h.id));
  const adapterOf = (id) => setup.adapters.find((a) => a.id === id);
  const rank = (h) => {
    const a = adapterOf(h.id);
    if (a && a.available && (a.acp || a.transport === 'acp')) return 0;
    if (a && a.available) return 1;
    return 2;
  };
  const sorted = harnesses.sort((a, b) => rank(a) - rank(b));
  list.innerHTML = '';
  if (!sorted.length) {
    const p = document.createElement('div');
    p.className = 'detect-none';
    p.textContent = 'No supported harness found. Install Hermes — it is the harness this studio drives.';
    list.appendChild(p);
    return;
  }
  for (const h of sorted) {
    const a = adapterOf(h.id);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'harness-card';
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', 'false');
    const mark = document.createElement('span');
    mark.className = 'harness-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = h.name.slice(0, 1).toUpperCase();
    const body = document.createElement('span');
    body.className = 'harness-body';
    const title = document.createElement('strong');
    title.textContent = h.name;
    const version = document.createElement('span');
    version.className = 'harness-ver';
    version.textContent = a && a.version ? a.version : h.evidence || '';
    const caps = document.createElement('span');
    caps.className = 'harness-caps';
    if (a && a.available) {
      const ok = document.createElement('span');
      ok.className = 'badge ok';
      ok.textContent = 'runs briefs';
      caps.appendChild(ok);
    }
    if (a && (a.acp || a.transport === 'acp')) {
      const acp = document.createElement('span');
      acp.className = 'badge ok';
      acp.textContent = 'ACP';
      caps.appendChild(acp);
    }
    body.append(title, version, caps);
    card.append(mark, body);
    card.addEventListener('click', () => pickHarness(h, a, card));
    list.appendChild(card);
  }
  const first = list.querySelector('.harness-card');
  if (first && rank(sorted[0]) === 0) first.click();
}

function pickHarness(h, a, card) {
  setup.pick = { h, a };
  document.querySelectorAll('.harness-card').forEach((c) => {
    c.classList.toggle('on', c === card);
    c.setAttribute('aria-checked', String(c === card));
  });
  const d = $('harness-detail');
  d.classList.remove('hidden');
  d.textContent = '';
  const runs = Boolean(a && a.available);
  const acp = Boolean(a && (a.acp || a.transport === 'acp'));
  const p = document.createElement('p');
  p.className = 'harness-explain';
  p.textContent = runs
    ? `Generation, fix rounds and the design review all run through ${h.name}${acp ? ' over ACP' : ''}. It uses its own login on this machine.`
    : `${h.name} is installed but not runnable yet. Log in or check its CLI before choosing it.`;
  d.appendChild(p);
  if (h.warning) {
    const w = document.createElement('p');
    w.className = 'harness-warning';
    w.textContent = h.warning;
    d.appendChild(w);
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
      testOut.textContent = r.ok ? `✓ ${r.runtimeName} replied in ${r.latencyMs} ms.` : `✗ ${r.detail || r.kind}`;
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
  const summary = document.createElement('summary');
  summary.textContent = 'Or let the harness drive the studio (MCP)';
  const pre = document.createElement('pre');
  pre.textContent = h.wire || '';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'ghost';
  copy.textContent = 'Copy';
  copy.onclick = (e) => { navigator.clipboard.writeText(h.wire || ''); e.target.textContent = 'Copied'; };
  mcp.append(summary, pre, copy);
  d.appendChild(mcp);
  $('harness-use').disabled = !runs;
  $('harness-use').textContent = runs ? `Use ${h.name}` : 'Use this harness';
}

$('harness-use').addEventListener('click', async () => {
  const pick = setup.pick;
  if (!pick) return;
  const btn = $('harness-use');
  btn.disabled = true;
  try {
    state.config = await api('/api/config', { driver: pick.h.id });
    finishSetup(pick.h.name, 'Generation, fixes and reviews run through this harness. MCP stays available for agents that call Drafthouse directly.');
  } catch (e) {
    addMsg('error', 'Setup: ' + e.message);
    btn.disabled = false;
  }
});
$('harness-rescan').addEventListener('click', () => scanHarnesses(true));
$('harness-back').addEventListener('click', () => closeSetup());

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
