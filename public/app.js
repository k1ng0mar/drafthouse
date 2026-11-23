'use strict';

/* ---------- helpers ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

async function streamSSE(path, body, onEvent) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || res.statusText);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) onEvent(JSON.parse(line.slice(5)));
    }
  }
}

function extractHtml(text) {
  const fence = text.match(/```(?:html)?\s*\n([\s\S]*?)(?:```|$)/i);
  const c = fence ? fence[1] : text;
  const start = c.search(/<!doctype html|<html[\s>]/i);
  let html = start >= 0 ? c.slice(start) : c;
  const end = html.toLowerCase().lastIndexOf('</html>');
  if (end >= 0) html = html.slice(0, end + 7);
  return html.trim();
}

/* ---------- state ---------- */
const state = {
  project: null,
  systems: [],
  config: null,
  mode: 'view',
  selected: null,   // {selector, outerHTML, label}
  overrides: { vars: {}, texts: {} },
  streaming: false,
};
let runtimeSrc = '';
fetch('/canvas.js').then((r) => r.text()).then((t) => { runtimeSrc = t; });

/* ---------- chat ---------- */
function addMsg(cls, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + cls;
  div.textContent = text;
  $('chat-log').appendChild(div);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
  return div;
}

/* ---------- canvas ---------- */
function renderArtifact(html, final) {
  $('empty-state').classList.toggle('hidden', !!html);
  if (!html) return;
  const doc = html.replace(/<\/body>/i, '<script>' + runtimeSrc + '<\/script></body>');
  $('canvas').srcdoc = doc;
  $('canvas').onload = () => {
    postCanvas({ type: 'dh-mode', mode: state.mode });
    postCanvas({ type: 'dh-overrides', vars: state.overrides.vars });
  };
  if (final) $('canvas-status').textContent = '';
}

function postCanvas(msg) {
  try { $('canvas').contentWindow.postMessage(JSON.stringify(msg), '*'); } catch (_) {}
}

const applyOverrides = () => postCanvas({ type: 'dh-overrides', vars: state.overrides.vars });
let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!state.project) return;
    api('/api/projects/' + state.project.id, { overrides: state.overrides });
  }, 600);
}

/* ---------- generation + refinement ---------- */
async function generate(brief) {
  state.streaming = true;
  $('btn-send').disabled = true;
  $('canvas-status').textContent = 'Generating…';
  addMsg('user', brief);
  const note = addMsg('system-note', 'Drafting your design…');
  let acc = '';
  let lastRender = 0;
  try {
    await streamSSE('/api/generate', { brief, projectId: state.project && state.project.id, designSystemId: currentSystemId() }, (evt) => {
      if (evt.type === 'delta') {
        acc = evt.text;
        note.textContent = `Drafting… ${acc.length.toLocaleString()} chars`;
        const now = Date.now();
        if (now - lastRender > 350) { lastRender = now; renderArtifact(extractHtml(acc)); }
      } else if (evt.type === 'chat') {
        state.project = state.project || { id: evt.projectId };
        state.project.id = evt.projectId;
        note.remove();
        addMsg('assistant', evt.text);
      } else if (evt.type === 'done') {
        state.project = state.project || { id: evt.projectId };
        state.project.id = evt.projectId;
        state.project.artifact = { html: evt.html, overrides: state.overrides };
        renderArtifact(evt.html, true);
        note.remove();
        addMsg('assistant', 'First version is on the canvas. Refine it in chat, comment on elements, or edit text directly.');
        loadProjects();
      } else if (evt.type === 'error') {
        throw new Error(evt.message);
      }
    });
  } catch (e) {
    note.remove();
    addMsg('error', e.message);
  }
  state.streaming = false;
  $('btn-send').disabled = false;
  $('canvas-status').textContent = '';
}

async function refine(payload, userText) {
  if (!state.project || !state.project.artifact) { addMsg('error', 'Generate a design first.'); return; }
  state.streaming = true;
  $('btn-send').disabled = true;
  $('canvas-status').textContent = 'Updating…';
  if (userText) addMsg('user', userText);
  const note = addMsg('system-note', 'Applying your changes…');
  let acc = '';
  let lastRender = 0;
  try {
    await streamSSE('/api/refine', {
      projectId: state.project.id,
      ...payload,
      overrides: state.overrides,
    }, (evt) => {
      if (evt.type === 'delta') {
        acc = evt.text;
        const now = Date.now();
        if (now - lastRender > 350) { lastRender = now; renderArtifact(extractHtml(acc)); }
      } else if (evt.type === 'chat') {
        note.remove();
        addMsg('assistant', evt.text);
      } else if (evt.type === 'done') {
        state.project.artifact = { html: evt.html, overrides: state.overrides };
        renderArtifact(evt.html, true);
        note.remove();
        addMsg('assistant', 'Done — canvas updated.');
      } else if (evt.type === 'error') {
        throw new Error(evt.message);
      }
    });
  } catch (e) {
    note.remove();
    addMsg('error', e.message);
  }
  state.streaming = false;
  $('btn-send').disabled = false;
  $('canvas-status').textContent = '';
}

/* ---------- composer ---------- */
$('btn-send').onclick = () => {
  const text = $('composer-input').value.trim();
  if (!text || state.streaming) return;
  $('composer-input').value = '';
  if (state.selected) {
    const sel = state.selected;
    state.selected = null;
    $('comment-box').classList.add('hidden');
    setMode('view');
    refine({ comment: text, selector: sel.selector, elementHtml: sel.outerHTML }, `💬 ${sel.label}: “${text}”`);
  } else if (state.project && state.project.artifact) {
    refine({ text }, text);
  } else {
    generate(text);
  }
};
$('composer-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('btn-send').click(); }
});

/* ---------- modes ---------- */
function setMode(mode) {
  state.mode = mode;
  for (const m of ['view', 'select', 'edit']) $('mode-' + m).classList.toggle('active', m === mode);
  postCanvas({ type: 'dh-mode', mode });
  if (mode !== 'select') $('comment-box').classList.add('hidden');
}
$('mode-view').onclick = () => setMode('view');
$('mode-select').onclick = () => setMode('select');
$('mode-edit').onclick = () => setMode('edit');

window.addEventListener('message', (e) => {
  let msg;
  try { msg = JSON.parse(e.data); } catch { return; }
  if (msg.type === 'dh-selected') {
    state.selected = msg;
    $('comment-target').textContent = msg.label + '  —  ' + msg.selector;
    $('comment-box').classList.remove('hidden');
    $('comment-input').focus();
  } else if (msg.type === 'dh-escape') {
    state.selected = null;
    $('comment-box').classList.add('hidden');
    setMode('view');
  } else if (msg.type === 'dh-text-edited') {
    if (state.project && state.project.artifact) {
      state.project.artifact.html = msg.fullHTML;
      api('/api/projects/' + state.project.id, { artifact: { html: msg.fullHTML, overrides: state.overrides } });
      $('canvas-status').textContent = 'Text edit saved';
      setTimeout(() => { $('canvas-status').textContent = ''; }, 1500);
    }
  }
});

$('comment-cancel').onclick = () => { state.selected = null; $('comment-box').classList.add('hidden'); setMode('view'); };
$('comment-send').onclick = () => {
  const text = $('comment-input').value.trim();
  if (!text || !state.selected) return;
  $('comment-input').value = '';
  const sel = state.selected;
  state.selected = null;
  $('comment-box').classList.add('hidden');
  setMode('view');
  refine({ comment: text, selector: sel.selector, elementHtml: sel.outerHTML }, `💬 ${sel.label}: “${text}”`);
};

/* ---------- sliders ---------- */
$('btn-sliders').onclick = () => $('sliders').classList.toggle('hidden');
function sliderbinding(id, key, fmt) {
  $(id).addEventListener('input', () => {
    const raw = Number($(id).value);
    $(id + '-v').textContent = fmt(raw);
    let v = raw;
    if (key === 'fontScale') v = raw / 100;
    if ((key === 'radius' || key === 'width') && raw < 0) v = null;
    state.overrides.vars[key] = v;
    applyOverrides();
    scheduleSave();
  });
}
sliderbinding('sl-font', 'fontScale', (v) => v + '%');
sliderbinding('sl-hue', 'hue', (v) => v + '°');
sliderbinding('sl-radius', 'radius', (v) => (v < 0 ? 'design' : v + 'px'));
sliderbinding('sl-width', 'width', (v) => (v < 0 ? 'design' : v + 'ch'));
$('sl-reset').onclick = () => {
  state.overrides.vars = {};
  $('sl-font').value = 100; $('sl-hue').value = 0; $('sl-radius').value = -1; $('sl-width').value = -1;
  $('sl-font-v').textContent = '100%'; $('sl-hue-v').textContent = '0°';
  $('sl-radius-v').textContent = 'design'; $('sl-width-v').textContent = 'design';
  applyOverrides();
  scheduleSave();
};

/* ---------- boot ---------- */
async function loadSystems() {
  const { systems } = await api('/api/design-systems');
  state.systems = systems;
  $('design-system').innerHTML = systems.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
}
function currentSystemId() { return $('design-system').value || null; }
$('design-system').onchange = async () => {
  if (!state.project) return;
  state.project.designSystemId = currentSystemId();
  await api('/api/projects/' + state.project.id, { designSystemId: state.project.designSystemId });
  addMsg('system-note', 'Design system set to ' + $('design-system').selectedOptions[0].textContent + '. Future generations will use it.');
};

async function loadProjects() {
  const { projects } = await api('/api/projects');
  return projects;
}

async function boot() {
  try {
    state.config = await api('/api/config');
    await loadSystems();
    const p = store_getActive();
    if (p) await openProject(p);
    updateBadge();
  } catch (e) {
    addMsg('error', 'Startup: ' + e.message);
  }
}
function store_getActive() { return JSON.parse(sessionStorage.getItem('dh-project') || 'null'); }

async function openProject(p) {
  state.project = await api('/api/projects/' + p.id);
  sessionStorage.setItem('dh-project', JSON.stringify({ id: p.id }));
  $('project-name').value = state.project.name;
  if (state.project.designSystemId) $('design-system').value = state.project.designSystemId;
  state.overrides = (state.project.artifact && state.project.artifact.overrides) || { vars: {}, texts: {} };
  renderArtifact(state.project.artifact && state.project.artifact.html, true);
}

$('project-name').addEventListener('change', async () => {
  if (!state.project) return;
  state.project.name = $('project-name').value;
  await api('/api/projects/' + state.project.id, { name: state.project.name });
});

$('btn-export').onclick = () => {
  if (!state.project || !state.project.artifact) { addMsg('system-note', 'Nothing to export yet.'); return; }
  window.open('/api/projects/' + state.project.id + '/export', '_blank');
};

updateBadge();
function updateBadge() {
  const cfg = state.config;
  const badge = $('model-badge');
  if (!cfg || !cfg.providers || !cfg.providers.length) {
    badge.textContent = 'no model — open Settings';
    badge.className = 'badge err';
    return;
  }
  const p = cfg.providers.find((x) => x.id === cfg.active) || cfg.providers[0];
  badge.textContent = `${p.name} · ${p.model}`;
  badge.className = 'badge ok';
}

boot();
