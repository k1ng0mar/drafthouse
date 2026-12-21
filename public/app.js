'use strict';

/* ---------- helpers ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, body, method = body ? 'POST' : 'GET', opts = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    keepalive: Boolean(opts.keepalive),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

/**
 * POST and read a server-sent event stream. The stream is tied to the project
 * that started it: leaving the project aborts it (see leaveProject), and the
 * server stops the model run when the connection closes.
 */
async function streamSSE(path, body, onEvent) {
  const ctl = new AbortController();
  state.streamAbort = ctl;
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: ctl.signal,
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
      if (!line.startsWith('data:')) continue;
      let evt;
      try { evt = JSON.parse(line.slice(5)); } catch { continue; }
      onEvent(evt);
    }
  }
}

/**
 * Pending debounced saves, keyed by what they save. Each captures its project,
 * screen and body when the edit happens, so it lands there even if the user
 * has moved on. flushSaves() sends them now and resolves when they are stored;
 * await it before anything that must see the saved state (restore, undo).
 */
const pendingSaves = new Map();
function queueSave(key, delay, path, body, what) {
  const prev = pendingSaves.get(key);
  if (prev) clearTimeout(prev.timer);
  const entry = { path, body, what };
  entry.timer = setTimeout(() => { pendingSaves.delete(key); sendSave(entry); }, delay);
  pendingSaves.set(key, entry);
}
function sendSave(entry, keepalive = false) {
  return api(entry.path, entry.body, 'POST', { keepalive })
    .then(() => { if (entry.after) entry.after(); })
    .catch((e) => addMsg('error', `Could not save ${entry.what}: ${e.message}`));
}
function flushSaves({ keepalive = false } = {}) {
  const sends = [];
  for (const [key, entry] of pendingSaves) {
    clearTimeout(entry.timer);
    pendingSaves.delete(key);
    sends.push(sendSave(entry, keepalive));
  }
  return Promise.all(sends);
}
/**
 * Before the open project changes: leave edit modes and send pending saves.
 * A running generation is cancelled: its stream would otherwise keep painting
 * into whatever project is opened next.
 */
function leaveProject() {
  if (state.project && state.mode !== 'view') setMode('view');
  flushSaves();
  if (state.streaming) {
    if (state.streamAbort) state.streamAbort.abort();
    addMsg('system-note', 'Cancelled the running generation when you left. The last saved version is unchanged.');
  }
  state.streamAbort = null;
  state.streaming = false;
  if ($('btn-send')) $('btn-send').disabled = false;
}
/** Where an edit made right now belongs. */
function editTarget() {
  return { id: state.project && state.project.id, artboardId: state.activeArtboard || (state.project && state.project.activeArtboard) || undefined };
}
// keepalive lets the request outlive the page.
window.addEventListener('beforeunload', () => { flushSaves({ keepalive: true }); });

function extractHtml(text) {
  const fence = text.match(/```(?:html)?\s*\n([\s\S]*?)(?:```|$)/i);
  const c = fence ? fence[1] : text;
  const start = c.search(/<!doctype html|<html[\s>]/i);
  if (start < 0) return '';
  let html = c.slice(start);
  const end = html.toLowerCase().lastIndexOf('</html>');
  if (end >= 0) html = html.slice(0, end + 7);
  return html.trim();
}

/* ---------- state ---------- */
const state = {
  project: null,
  palette: null,
  typography: null,
  tint: null,
  systems: [],
  config: null,
  mode: 'view',        // canvas interaction mode
  view: 'canvas',      // canvas | code
  selected: null,
  overrides: { vars: {}, texts: {} },
  streaming: false,
  type: null,          // artifact type id (website, mobile-app, slides…)
  variants: 1,         // 1 or 3 takes
  variantHtml: {},     // letter → html for the current variant set
};
let runtimeSrc = '';
// The canvas runtime must exist before the first srcdoc write: injecting it
// asynchronously meant the first render shipped an iframe with no listener, so
// sliders and props silently did nothing.
const runtimeReady = fetch('/canvas.js')
  .then((r) => r.text())
  .then((t) => { runtimeSrc = t; return t; })
  .catch(() => '');

/* ---------- chat ---------- */
/* Progress checklist — Claude Design shows its plan; so do we. */
/* Progress card: the plan for this turn as a checklist that ticks itself off. */
function renderSteps(note, steps) {
  note.innerHTML = '';
  note.classList.add('progress');
  const done = steps.filter(([, st]) => st === 'done').length;
  const head = document.createElement('div');
  head.className = 'progress-head';
  head.innerHTML = '<span class="spin" aria-hidden="true"></span>';
  head.appendChild(document.createTextNode(`Progress ${done}/${steps.length}`));
  note.appendChild(head);
  const list = document.createElement('ul');
  list.className = 'steps';
  for (const [label, st] of steps) {
    const li = document.createElement('li');
    li.className = 'step ' + st;
    li.innerHTML = '<i aria-hidden="true"></i>';
    li.appendChild(document.createTextNode(label));
    list.appendChild(li);
  }
  note.appendChild(list);
}
function genSteps(phase) {
  // phase: 'listening' | 'designing' | 'gate' | 'fixing' | 'critic'
  const order = ['Read the brief', 'Write the design', 'Check contrast, overflow and copy', 'Design review', 'Put it on the canvas'];
  const idx = { listening: 0, designing: 1, gate: 2, fixing: 2, critic: 3 }[phase];
  return order.map((label, i) => [label, i < idx ? 'done' : i === idx ? 'active' : 'todo']);
}
function addMsg(cls, text, opts = {}) {
  const div = document.createElement('div');
  div.className = 'msg ' + cls;
  if (cls === 'system-note' || cls === 'error') {
    div.textContent = text;
    if (cls === 'error') { const b = document.createElement('div'); b.className = 'bubble'; b.textContent = text; div.textContent = ''; div.appendChild(b); }
  } else {
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = `<span class="who">${esc(opts.who || (cls === 'user' ? 'You' : 'Drafthouse'))}</span>` +
      (opts.ver ? `<span class="ver">${esc(opts.ver)}</span>` : '');
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = text;
    div.appendChild(meta);
    div.appendChild(bubble);
    if (opts.files && opts.files.length) {
      const files = document.createElement('div');
      files.className = 'msg-files';
      for (const f of opts.files) {
        const chip = document.createElement('span');
        chip.className = 'msg-file';
        chip.textContent = f;
        files.appendChild(chip);
      }
      div.appendChild(files);
    }
  }
  $('chat-log').appendChild(div);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
  return div;
}

function setGateStatus(report) {
  state.gate = report || null;
  if (!$('props-panel').classList.contains('hidden')) loadProps();
  const el = $('gate-status');
  if (!report) { el.textContent = ''; el.className = 'gate-status'; return; }
  const p0 = report.findings.filter((f) => f.severity === 'P0').length;
  const p1 = report.findings.length - p0;
  const tells = report.findings.filter((f) => f.severity !== 'P0' && f.rule.startsWith('tell-')).length;
  const modes = (report.modes || ['static']).join('+');
  let text;
  if (report.pass && p1 === 0) text = `gate clean · ${modes}`;
  else if (report.pass && tells) text = `gate pass · ${tells} slop tell${tells === 1 ? '' : 's'} · ${modes}`;
  else if (report.pass) text = `gate pass · ${p1} note${p1 === 1 ? '' : 's'} · ${modes}`;
  else text = `gate: ${p0} must-fix${report.findings.some((f) => f.rule.startsWith('tell-')) ? ' (incl. slop)' : ''} · ${modes}`;
  if (report.rounds > 1) text += ' · 1 fix round';
  el.textContent = text;
  // A pass with tells left over is amber, not green: it shipped, but it is not clean.
  el.className = 'gate-status ' + (!report.pass ? 'fail' : tells ? 'warn' : 'pass');
  el.title = report.findings.map((f) => `[${f.severity}] ${f.rule}: ${f.message}`).join('\n') || 'No findings';
}

/* ---------- canvas ---------- */
function updateStageVisibility() {
  const hasArtifact = !!(state.project && state.project.artifact && state.project.artifact.html);
  const showStage = state.view === 'canvas' && hasArtifact;
  $('empty-state').classList.toggle('hidden', state.view === 'canvas' && hasArtifact);
  $('canvas-frame-wrap').classList.toggle('hidden', !showStage);
  $('code-view').classList.toggle('hidden', state.view !== 'code' || !hasArtifact);
}

async function renderArtifact(html, final) {
  updateStageVisibility();
  if (!html) return;
  await runtimeReady;
  // Models routinely omit </body> and </html>. Replacing on </body> then matched
  // nothing and the frame shipped without the runtime: sliders, comments and
  // props were all silently dead. Append when the tag is absent.
  const script = '<script id="__dh_runtime">' + runtimeSrc + '<\/script>';
  // A finished design is tagged element by element so hand edits can be
  // applied to the source (state.frameDoc), not copied out of the live page,
  // where the design's own scripts and the studio's runtime have changed it.
  let page = html;
  state.frameDoc = null;
  if (final) {
    state.frameDoc = tagSource(html);
    page = serializeDoc(state.frameDoc, { keepTags: true });
  }
  const doc = /<\/body>/i.test(page)
    ? page.replace(/<\/body>/i, script + '</body>')
    : page + script;
  // Edits posted by this frame belong to the screen it was rendered for, even
  // if they arrive after the user has clicked another tab.
  state.frameTarget = editTarget();
  $('canvas').srcdoc = doc;
  $('canvas').onload = () => {
    postCanvas({ type: 'dh-mode', mode: state.mode });
    postCanvas({ type: 'dh-overrides', vars: state.overrides.vars });
    if (state.overrides.knobs && Object.keys(state.overrides.knobs).length) postCanvas({ type: 'dh-knobs', values: state.overrides.knobs });
    // Saved field values must survive a reload even if the panel never opens.
    if (state.project && state.project.id) {
      api('/api/projects/' + state.project.id + '/props')
        .then((d) => {
          propsState.schema = d.schema || [];
          propsState.values = d.values || {};
          if (propsState.schema.length) postCanvas({ type: 'dh-props', values: propsState.values });
        })
        .catch(() => {});
    }
  };
  if (final) {
    $('code-pre').textContent = html;
  }
}

/** Parse a design and number every element (data-dh-i), so the frame can name what was edited. */
function tagSource(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.__hadDoctype = /^\s*<!doctype/i.test(html);
  let i = 0;
  for (const el of doc.querySelectorAll('*')) el.setAttribute('data-dh-i', String(i++));
  return doc;
}
/** A parsed design back to HTML; the element numbers are removed unless asked for. */
function serializeDoc(doc, { keepTags = false } = {}) {
  const root = doc.documentElement.cloneNode(true);
  if (!keepTags) for (const el of root.querySelectorAll('[data-dh-i]')) el.removeAttribute('data-dh-i');
  if (!keepTags) root.removeAttribute('data-dh-i');
  return (doc.__hadDoctype || doc.doctype ? '<!DOCTYPE html>\n' : '') + root.outerHTML;
}
/**
 * Apply a hand edit reported by the frame to the source. Returns the new
 * source HTML, or null when the element is not part of the source (the
 * design's own script built it), which cannot be saved.
 */
function applyFramePatch(patch) {
  const doc = state.frameDoc;
  if (!doc || patch.i == null || !/^\d+$/.test(String(patch.i))) return null;
  const el = doc.querySelector(`[data-dh-i="${patch.i}"]`);
  if (!el) return null;
  if (typeof patch.text === 'string') el.textContent = patch.text;
  if ('style' in patch) {
    if (patch.style) el.setAttribute('style', String(patch.style));
    else el.removeAttribute('style');
  }
  return serializeDoc(doc);
}
function notEditable() {
  addMsg('system-note', 'That part of the page is built by the design\'s own script, so it can\'t be edited by hand. Ask for the change in the chat instead.');
}

function postCanvas(msg) {
  try { $('canvas').contentWindow.postMessage(JSON.stringify(msg), '*'); } catch (_) {}
}

const applyOverrides = () => postCanvas({ type: 'dh-overrides', vars: state.overrides.vars });
function scheduleSave() {
  const t = editTarget();
  if (!t.id) return;
  const overrides = JSON.parse(JSON.stringify(state.overrides));
  queueSave('overrides:' + t.id + ':' + t.artboardId, 600, '/api/projects/' + t.id, { overrides, artboardId: t.artboardId }, 'the sliders');
}

/** Canvas or HTML source; the Source button in the file bar toggles between them. */
function setView(view) {
  state.view = view;
  $('mode-code').classList.toggle('active', view === 'code');
  $('mode-code').setAttribute('aria-pressed', String(view === 'code'));
  updateStageVisibility();
}
$('mode-code').onclick = () => setView(state.view === 'code' ? 'canvas' : 'code');

/* ---------- generation + refinement ---------- */
/* Shared SSE pipeline for generate + interview resume. */
async function runGenStream(path, body, note) {
  let acc = '';
  let lastRender = 0;
  let myStream = null;
  try {
    const owner = state.project && state.project.id;
    const pending = streamSSE(path, body, (evt) => {
      // A stream started before the user switched projects must not paint here.
      if (owner && (!state.project || state.project.id !== owner)) return;
      if (evt.type === 'delta') {
        acc = evt.append ? acc + evt.text : evt.text;
        renderSteps(note, genSteps('designing'));
        const now = Date.now();
        if (now - lastRender > 350) { lastRender = now; renderArtifact(extractHtml(acc)); }
      } else if (evt.type === 'gate') {
        setGateStatus(evt.report);
        renderSteps(note, genSteps(evt.status === 'critic' ? 'critic' : evt.status === 'fixed' || evt.status === 'fixing' ? 'fixing' : 'gate'));
      } else if (evt.type === 'notice') {
        addMsg('system-note', evt.text);
      } else if (evt.type === 'critic') {
        renderSteps(note, genSteps('critic'));
      } else if (evt.type === 'form') {
        state.project = state.project || { id: evt.projectId };
        state.project.id = evt.projectId;
        note.remove();
        renderInterview(evt.questions);
      } else if (evt.type === 'variant') {
        state.variantHtml[evt.letter] = evt.html;
        renderVariantSwitch(Object.keys(state.variantHtml), evt.letter);
      } else if (evt.type === 'chat') {
        state.project = state.project || { id: evt.projectId };
        state.project.id = evt.projectId;
        note.remove();
        addMsg('assistant', evt.text);
      } else if (evt.type === 'done') {
        state.project = state.project || { id: evt.projectId };
        state.project.id = evt.projectId;
        if (evt.form) { note.remove(); return; }
        // A new design brings its own knobs; old values don't apply to it.
        state.overrides.knobs = {};
        state.project.artifact = { html: evt.html, overrides: state.overrides };
        if (!$('sliders').classList.contains('hidden')) setTimeout(loadKnobs, 0);
        if (evt.artboards) {
          state.activeArtboard = evt.artboardId;
          state.project.artboards = (state.project.artboards || []).map((ab) => {
            const u = evt.artboards.find((x) => x.id === ab.id);
            if (u && u.id === evt.artboardId) return { ...ab, name: u.name, html: evt.html, hasHtml: true };
            return u ? { ...ab, name: u.name, hasHtml: u.hasHtml } : ab;
          });
          if (!state.project.artboards.some((ab) => ab.id === evt.artboardId)) {
            const u = evt.artboards.find((x) => x.id === evt.artboardId);
            if (u) state.project.artboards.push({ id: u.id, name: u.name, html: evt.html, hasHtml: true });
          }
          state.project.activeArtboard = evt.artboardId;
        }
        renderArtboardStrip();
        renderArtifact(evt.html, true);
        note.remove();
        if (evt.variants && evt.variants.length > 1) {
          addMsg('assistant', `${evt.variants.length} takes are ready — compare them with the A/B/C switcher above the canvas. v${evt.version} (variant ${evt.variants[evt.variants.length - 1].letter}) is showing.${criticLine(evt.critic)}`, { ver: 'v' + evt.version });
        } else {
          addMsg('assistant', `v${evt.version} is on the canvas — the gate ${evt.gate && evt.gate.pass ? 'passed' : 'flagged issues (shown above)'}.${criticLine(evt.critic)} Refine in chat, comment on elements, or edit text directly.`, { ver: 'v' + evt.version });
        }
        reportActivity(evt.gate, evt.critic, evt.artboardId);
        setGateStatus(evt.gate);
        state.shownVersion = null;
        if (typeof renderSuggestions === 'function') renderSuggestions(evt.suggestions);
      } else if (evt.type === 'error') {
        throw new Error(evt.message);
      }
    });
    // streamSSE registered its controller synchronously: remember which stream is ours.
    myStream = state.streamAbort;
    await pending;
  } catch (e) {
    note.remove();
    if (e.name !== 'AbortError' && (!myStream || state.streamAbort === myStream)) addMsg('error', e.message);
  }
  finishStream(myStream);
}

/** A stream ended (done, error or aborted): unlock the composer and refresh the version controls. */
function finishStream(ctl) {
  if (ctl && state.streamAbort !== ctl) return; // a detached stream (user left the project)
  state.streaming = false;
  state.streamAbort = null;
  $('btn-send').disabled = false;
  refreshVersions();
}

async function generate(brief) {
  if (state.streaming) { addMsg('system-note', 'A generation is already running. Wait for it to finish or leave the project to cancel it.'); return; }
  state.streaming = true;
  $('btn-send').disabled = true;
  const files = takeAttachments();
  const note = addMsg('system-note', '');
  renderSteps(note, genSteps(state.variants > 1 ? 'designing' : 'listening'));
  addMsg('user', brief, { files: files.names });
  await runGenStream('/api/generate', { brief, attachments: files.ids.length ? files.ids : undefined, projectId: state.project && state.project.id, designSystemId: currentSystemId(), type: state.type || undefined, variants: state.variants > 1 ? state.variants : undefined, adapter: state.config && state.config.driver || undefined, palette: state.palette || undefined, typography: state.typography || undefined, tint: state.tint && (state.tint.hue || state.tint.chroma) ? state.tint : undefined }, note);
}

/* ---------- variant compare: A / B / C switcher ---------- */
/* Collapsible activity row in the chat: what the checks found, one line closed. */
function addActivity(label, lines, cls) {
  if (!lines || !lines.length) return;
  const d = document.createElement('details');
  d.className = 'msg activity ' + (cls || '');
  const sum = document.createElement('summary');
  sum.textContent = label;
  d.appendChild(sum);
  const ul = document.createElement('ul');
  for (const l of lines.slice(0, 12)) {
    const li = document.createElement('li');
    // A line may carry an action: { text, action: { label, title, run(button, li) } }.
    if (l && typeof l === 'object') {
      li.append(document.createTextNode(l.text + ' '));
      if (l.action) {
        const b = document.createElement('button');
        b.className = 'finding-action';
        b.type = 'button';
        b.textContent = l.action.label;
        b.title = l.action.title || '';
        b.onclick = () => l.action.run(b, li);
        li.appendChild(b);
      }
    } else li.textContent = l;
    ul.appendChild(li);
  }
  d.appendChild(ul);
  $('chat-log').appendChild(d);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
}
function reportActivity(gate, critic, artboardId) {
  if (gate && gate.findings) {
    const p0 = gate.findings.filter((f) => f.severity === 'P0').length;
    const label = gate.findings.length ? `Checks · ${p0 ? p0 + ' must-fix, ' : ''}${gate.findings.length - p0} note${gate.findings.length - p0 === 1 ? '' : 's'}${gate.rounds > 1 ? ' · fixed in ' + (gate.rounds - 1) + ' round' + (gate.rounds > 2 ? 's' : '') : ''}` : 'Checks · clean';
    const pid = state.project && state.project.id;
    const lines = gate.findings.map((f) => {
      const text = `${f.severity} ${f.rule}: ${f.message}`;
      if (!f.ignorable || !pid) return text;
      return { text, action: { label: 'Deliberate', title: 'This is on purpose: stop checking for it in this design', run: (b, li) => markDeliberate(pid, artboardId, f.rule, b, li) } };
    });
    addActivity(label, gate.findings.length ? lines : ['Contrast, overflow, clipping, placeholder copy and template tells all passed.'], p0 ? 'fail' : '');
    if (gate.ignored && gate.ignored.length) addActivity(`Skipped as deliberate · ${gate.ignored.length}`, gate.ignored.map((r) => `${r} (marked deliberate in this design)`), '');
  }
  if (critic && critic.verdict && critic.verdict !== 'skip') {
    addActivity(`Review · ${critic.verdict === 'ship' ? 'ready' : critic.applied ? 'polished once' : 'flagged'}`, [critic.summary, ...(critic.issues || []).map((i) => `${i.severity} ${i.issue}${i.fix ? ' → ' + i.fix : ''}`)].filter(Boolean));
  }
}

/** Mark one gate rule as deliberate for this design, then show the updated page and status. */
async function markDeliberate(pid, artboardId, rule, button, li) {
  button.disabled = true;
  flushSaves();
  try {
    const r = await api(`/api/projects/${pid}/ignore`, { rule, artboardId: artboardId || state.activeArtboard });
    li.classList.add('ignored');
    button.textContent = 'Skipped';
    if (!state.project || state.project.id !== pid) return;
    const proj = await api('/api/projects/' + pid);
    state.project = proj;
    if (r.artboardId === (proj.activeArtboard || state.activeArtboard)) {
      renderArtifact(proj.artifact && proj.artifact.html, true);
      setGateStatus(r.gate);
    }
  } catch (e) {
    button.disabled = false;
    addMsg('error', e.message);
  }
}

function criticLine(c) {
  if (!c || c.verdict === 'skip') return '';
  if (c.verdict === 'ship') return ` Self-review: shipped — “${c.summary}”`;
  const p0 = (c.issues || []).filter((i) => i.severity === 'P0').length;
  return ` Self-review ${c.applied ? 'applied a polish round' : 'flagged'}: ${p0} must-fix, ${(c.issues || []).length - p0} notes — “${c.summary}”`;
}
function renderVariantSwitch(letters, active) {
  const bar = $('variant-switch');
  bar.classList.remove('hidden');
  bar.innerHTML = '';
  for (const l of letters) {
    const b = document.createElement('button');
    b.className = 'tool vswitch' + (l === active ? ' active' : '');
    b.textContent = l;
    b.title = `Show variant ${l}`;
    b.addEventListener('click', () => {
      const html = state.variantHtml[l];
      if (!html) return;
      bar.querySelectorAll('.vswitch').forEach((x) => x.classList.toggle('active', x === b));
      state.project.artifact = { html, overrides: state.overrides };
      renderArtifact(html, true);
    });
    bar.appendChild(b);
  }
}

/* ---------- the interview: model asks, user answers ---------- */
function renderInterview(questions) {
  const wrap = document.createElement('div');
  wrap.className = 'msg assistant interview';
  const head = document.createElement('div');
  head.className = 'interview-head';
  const n = questions.length;
  head.innerHTML = `<strong>${n === 1 ? 'One question' : n + ' quick questions'} before I design</strong><span>Pick what fits. Anything you skip, I decide.</span>`;
  wrap.appendChild(head);
  const form = document.createElement('form');
  form.className = 'interview-form';
  questions.forEach((q, qi) => {
    const field = document.createElement('div');
    field.className = 'iq';
    const lab = document.createElement('label');
    lab.innerHTML = `<span class="iq-num">${qi + 1}</span>`;
    lab.appendChild(document.createTextNode(q.label));
    field.appendChild(lab);
    if (q.help) {
      const help = document.createElement('p');
      help.className = 'iq-help';
      help.textContent = q.help;
      field.appendChild(help);
    }
    const type = q.type === 'checkbox' ? 'checkbox' : (q.type === 'text' || q.type === 'textarea') ? 'text' : 'radio';
    if (type === 'radio' || type === 'checkbox') {
      const opts = document.createElement('div');
      // Options that need explaining become tiles with the reason on them;
      // short self-evident ones stay as pills.
      const tiles = Boolean(q.optionHelp && Object.keys(q.optionHelp).length) || Boolean(q.swatches);
      opts.className = 'iq-opts' + (tiles ? ' tiles' : '');
      opts.dataset.q = q.id;
      opts.dataset.multi = type === 'checkbox' ? '1' : '';
      for (const opt of (q.options || [])) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'opt' + (opt === q.defaultValue ? ' active' : '');
        b.dataset.v = opt;
        if (opt === q.defaultValue && (q.optionHelp || q.options.length > 2)) {
          const tag = document.createElement('span');
          tag.className = 'rec-tag';
          tag.textContent = 'Recommended';
          b.appendChild(tag);
        }
        const help = q.optionHelp && q.optionHelp[opt];
        if (q.swatches && q.swatches[opt]) {
          const dots = document.createElement('span');
          dots.className = 'swatch';
          for (const hex of q.swatches[opt]) {
            const d = document.createElement('i');
            d.style.background = hex;
            dots.appendChild(d);
          }
          b.appendChild(dots);
          b.appendChild(document.createTextNode(opt));
        } else if (!b.querySelector('.rec-tag')) {
          b.textContent = opt;
        } else {
          b.insertBefore(document.createTextNode(opt), b.querySelector('.rec-tag'));
        }
        if (help && tiles) {
          const d = document.createElement('span');
          d.className = 'opt-help';
          d.textContent = help;
          b.appendChild(d);
        } else if (help) b.title = help;
        b.setAttribute('aria-pressed', String(opt === q.defaultValue));
        b.addEventListener('click', () => {
          if (type === 'radio') opts.querySelectorAll('.opt').forEach((x) => { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', String(x === b)); });
          else { b.classList.toggle('active'); b.setAttribute('aria-pressed', String(b.classList.contains('active'))); }
        });
        opts.appendChild(b);
      }
      field.appendChild(opts);
    } else {
      const inp = document.createElement(q.type === 'textarea' ? 'textarea' : 'input');
      if (q.type !== 'textarea') inp.type = 'text';
      inp.dataset.q = q.id;
      inp.value = q.defaultValue || '';
      inp.placeholder = 'Optional';
      field.appendChild(inp);
    }
    form.appendChild(field);
  });
  const actions = document.createElement('div');
  actions.className = 'iq-actions';
  const send = document.createElement('button');
  send.type = 'submit';
  send.className = 'btn primary';
  send.textContent = 'Design it';
  const decide = document.createElement('button');
  decide.type = 'button';
  decide.className = 'btn';
  decide.textContent = 'Skip, you decide';
  actions.append(send, decide);
  form.appendChild(actions);
  wrap.appendChild(form);
  $('chat-log').appendChild(wrap);
  wrap.scrollIntoView({ behavior: 'smooth', block: 'end' });

  const collect = () => {
    const answers = {};
    form.querySelectorAll('.iq-opts').forEach((opts) => {
      const picked = [...opts.querySelectorAll('.opt.active')].map((b) => b.dataset.v);
      if (picked.length) answers[opts.dataset.q] = opts.dataset.multi ? picked : picked[0];
    });
    form.querySelectorAll('[data-q]:not(.iq-opts)').forEach((inp) => {
      if (inp.value.trim()) answers[inp.dataset.q] = inp.value.trim();
    });
    return answers;
  };
  const resume = async (answers) => {
    // The answered form collapses to what was decided, so the chat stays readable.
    const summary = document.createElement('dl');
    summary.className = 'interview-summary';
    const keys = Object.keys(answers);
    if (!keys.length) {
      const dd = document.createElement('dd');
      dd.textContent = 'You left these to me.';
      summary.appendChild(dd);
    }
    for (const q of questions) {
      if (!(q.id in answers)) continue;
      const dt = document.createElement('dt');
      dt.textContent = q.label;
      const dd = document.createElement('dd');
      dd.textContent = Array.isArray(answers[q.id]) ? answers[q.id].join(', ') : answers[q.id];
      summary.append(dt, dd);
    }
    form.replaceWith(summary);
    head.querySelector('span').textContent = 'Answered';
    state.streaming = true;
    $('btn-send').disabled = true;
    const note = addMsg('system-note', '');
    renderSteps(note, genSteps('designing'));
    await runGenStream(`/api/projects/${state.project.id}/answers`, { answers }, note);
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); resume(collect()); });
  decide.addEventListener('click', () => resume({}));
}

async function refine(payload, userText) {
  if (!state.project || !state.project.artifact) { addMsg('error', 'Generate a design first.'); return; }
  if (state.streaming) { addMsg('system-note', 'A generation is already running. Wait for it to finish or leave the project to cancel it.'); return; }
  const owner = state.project.id;
  state.streaming = true;
  $('btn-send').disabled = true;
  const files = takeAttachments();
  if (userText) addMsg('user', userText, { files: files.names });
  const note = addMsg('system-note', '');
  renderSteps(note, [['Read the current design', 'done'], ['Make the change', 'active'], ['Check contrast, overflow and copy', 'todo'], ['Put it on the canvas', 'todo']]);
  let acc = '';
  let lastRender = 0;
  let myStream = null;
  try {
    const pending = streamSSE('/api/refine', { projectId: state.project.id, ...payload, attachments: files.ids.length ? files.ids : undefined, overrides: state.overrides, baseHtml: state.project.artifact.html, adapter: state.config && state.config.driver || undefined }, (evt) => {
      // A stream that outlived its project must not paint into the next one.
      if (!state.project || state.project.id !== owner) return;
      if (evt.type === 'delta') {
        acc = evt.append ? acc + evt.text : evt.text;
        const now = Date.now();
        if (now - lastRender > 350) { lastRender = now; renderArtifact(extractHtml(acc)); }
      } else if (evt.type === 'gate') {
        setGateStatus(evt.report);
        renderSteps(note, genSteps(evt.status === 'fixed' || evt.status === 'fixing' ? 'fixing' : 'gate'));
      } else if (evt.type === 'notice') {
        addMsg('system-note', evt.text);
      } else if (evt.type === 'chat') {
        note.remove();
        addMsg('assistant', evt.text);
      } else if (evt.type === 'done') {
        state.project.artifact = { html: evt.html, overrides: state.overrides };
        renderArtifact(evt.html, true);
        if (!$('sliders').classList.contains('hidden')) setTimeout(loadKnobs, 0);
        note.remove();
        addMsg('assistant', `Updated to v${evt.version}.${criticLine(evt.critic)}`, { ver: 'v' + evt.version });
        reportActivity(evt.gate, evt.critic, evt.artboardId);
        setGateStatus(evt.gate);
        state.shownVersion = null;
        // The refined result is its own artifact — the old A/B set no longer applies.
        state.variantHtml = {};
        const sw = $('variant-switch');
        if (sw) { sw.classList.add('hidden'); sw.innerHTML = ''; }
        if (typeof renderSuggestions === 'function') renderSuggestions(evt.suggestions);
      } else if (evt.type === 'error') {
        throw new Error(evt.message);
      }
    });
    // streamSSE registered its controller synchronously: remember which stream is ours.
    myStream = state.streamAbort;
    await pending;
  } catch (e) {
    note.remove();
    if (e.name !== 'AbortError' && (!myStream || state.streamAbort === myStream)) addMsg('error', e.message);
  }
  finishStream(myStream);
}

/* ---------- composer ---------- */
$('btn-send').onclick = () => {
  let text = $('composer-input').value.trim();
  if (state.streaming) return;
  if (attachmentsBusy()) { addMsg('system-note', 'Files are still uploading. Send again when they show as ready.'); return; }
  if (!text && hasReadyAttachments()) text = 'Use the attached files.';
  if (!text) return;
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
  const was = state.mode;
  // The frame's last edit arrives after the click that leaves the mode
  // (blur → postMessage is async), so remember when each mode was left.
  if (was !== mode) state.leftModeAt = { ...(state.leftModeAt || {}), [was]: Date.now() };
  state.mode = mode;
  for (const m of ['view', 'select', 'edit', 'arrange']) $('mode-' + m).classList.toggle('active', m === mode);
  postCanvas({ type: 'dh-mode', mode });
  if (mode !== 'select') $('comment-box').classList.add('hidden');
  $('arrange-bar').classList.toggle('hidden', mode !== 'arrange');
  if (mode === 'arrange') { $('sliders').classList.add('hidden'); $('props-panel').classList.add('hidden'); }
  // Leaving Arrange with changes made: record them as one version.
  if (was === 'arrange' && mode !== 'arrange' && arrangeDirty) saveCanvasHtml(state.project.artifact.html, 'Arranged by hand');
}
let arrangeDirty = false;
/** In this mode now, or left it within the last two seconds. */
function inMode(m) {
  return state.mode === m || Date.now() - ((state.leftModeAt || {})[m] || 0) < 2000;
}
/** Persist a hand edit from the canvas. A note makes it a version in History. */
function saveCanvasHtml(html, note) {
  if (!state.project || !state.project.artifact) return;
  const t = state.frameTarget && state.frameTarget.id === (state.project && state.project.id) ? state.frameTarget : editTarget();
  if (t.artboardId === state.activeArtboard) {
    state.project.artifact.html = html;
    $('code-pre').textContent = html;
  }
  const body = { artifact: { html }, artboardId: t.artboardId };
  const key = 'html:' + t.id + ':' + t.artboardId;
  if (!note) return queueSave(key, 500, '/api/projects/' + t.id, body, 'the change');
  // A noted save is a new version: it replaces any pending edit and is sent now.
  body.note = note;
  arrangeDirty = false;
  const prev = pendingSaves.get(key);
  if (prev) { clearTimeout(prev.timer); pendingSaves.delete(key); }
  state.shownVersion = null;
  sendSave({ path: '/api/projects/' + t.id, body, what: 'the change', after: refreshVersions });
}
$('mode-view').onclick = () => setMode('view');
$('mode-select').onclick = () => setMode('select');
$('mode-edit').onclick = () => setMode('edit');
$('mode-arrange').onclick = () => setMode(state.mode === 'arrange' ? 'view' : 'arrange');
document.querySelectorAll('#arrange-bar [data-align]').forEach((b) => { b.onclick = () => postCanvas({ type: 'dh-align', how: b.dataset.align }); });
$('arrange-reset').onclick = () => postCanvas({ type: 'dh-arrange-reset' });
$('arrange-undo').onclick = () => postCanvas({ type: 'dh-arrange-undo' });

window.addEventListener('message', (e) => {
  if (e.source !== $('canvas').contentWindow) return; // only the artifact talks to us
  let msg;
  try { msg = JSON.parse(e.data); } catch { return; }
  if (msg.type === 'dh-selected') {
    if (state.mode !== 'select') return;
    state.selected = msg;
    $('comment-target').textContent = msg.label + '  —  ' + msg.selector;
    $('comment-box').classList.remove('hidden');
    $('comment-input').focus();
  } else if (msg.type === 'dh-escape') {
    state.selected = null;
    $('comment-box').classList.add('hidden');
    setMode('view');
  } else if (msg.type === 'dh-text-edited') {
    // The design shares a window with the runtime; only accept an edit the
    // user can actually be making right now.
    if (!inMode('edit') || typeof msg.text !== 'string') return;
    const html = applyFramePatch({ i: msg.i, text: msg.text });
    if (html) saveCanvasHtml(html); else notEditable();
  } else if (msg.type === 'dh-arranged') {
    if (!inMode('arrange')) return;
    const html = applyFramePatch({ i: msg.i, style: msg.style || '' });
    if (!html) return notEditable();
    arrangeDirty = true;
    saveCanvasHtml(html);
  } else if (msg.type === 'dh-arrange-selected') {
    $('arrange-target').textContent = msg.label;
    $('arrange-bar').classList.add('has-target');
  } else if (msg.type === 'dh-arrange-cleared') {
    $('arrange-target').textContent = 'Click an element to select it';
    $('arrange-bar').classList.remove('has-target');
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

/* ---------- props ---------- */
/**
 * Fields declared by the artifact, edited in place. No model call: the canvas
 * applies them straight into the frame and the values are saved for export.
 */
let propsState = { schema: [], values: {} };

async function loadProps() {
  if (!state.project || !state.project.id) return;
  try {
    const d = await api('/api/projects/' + state.project.id + '/props');
    propsState.schema = d.schema || [];
    propsState.values = d.values || {};
  } catch { propsState.schema = []; }
  renderProps();
  if (propsState.schema.length) postCanvas({ type: 'dh-props', values: propsState.values });
}

function renderProps() {
  const box = $('props-fields');
  box.textContent = '';
  if (!propsState.schema.length) {
    const p = document.createElement('p');
    p.className = 'props-note';
    p.textContent = 'This page has no editable fields yet. Ask for one in the Assistant — "make the headline and contact link editable".';
    box.appendChild(p);
    return;
  }
  for (const f of propsState.schema) {
    const row = document.createElement('label');
    row.className = 'prop-row';
    const name = document.createElement('span');
    name.textContent = f.label || f.key;
    row.appendChild(name);

    if (f.type === 'boolean') {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = propsState.values[f.key] === true;
      input.onchange = () => setProp(f.key, input.checked);
      row.appendChild(input);
    } else if (f.type === 'choice' && Array.isArray(f.options)) {
      const select = document.createElement('select');
      for (const opt of f.options) {
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = opt;
        if (propsState.values[f.key] === opt) o.selected = true;
        select.appendChild(o);
      }
      select.onchange = () => setProp(f.key, select.value);
      row.appendChild(select);
    } else {
      // Long copy (a headline) needs to be readable in the field: a one-line
      // input clips it, so anything longer than a short label becomes a textarea.
      const long = String(propsState.values[f.key] || f.default || '').length > 40;
      const input = document.createElement(long ? 'textarea' : 'input');
      if (long) input.rows = 2; else input.type = f.type === 'url' ? 'url' : 'text';
      input.value = propsState.values[f.key] == null ? '' : propsState.values[f.key];
      let t = null;
      input.oninput = () => {
        clearTimeout(t);
        t = setTimeout(() => setProp(f.key, input.value), 120);
      };
      row.appendChild(input);
    }
    box.appendChild(row);
  }
}

function setProp(key, value) {
  propsState.values[key] = value;
  postCanvas({ type: 'dh-props', values: propsState.values });
  const t = editTarget();
  if (!t.id) return;
  queueSave('prop:' + t.id + ':' + key, 400, '/api/projects/' + t.id, { props: { [key]: value }, artboardId: t.artboardId }, 'the field');
}

$('btn-props').onclick = () => {
  const panel = $('props-panel');
  const open = panel.classList.contains('hidden');
  panel.classList.toggle('hidden');
  $('btn-props').classList.toggle('active', open);
  $('sliders').classList.add('hidden');
  if (open) loadProps();
};

/* ---------- sliders ---------- */
$('btn-sliders').onclick = () => {
  const open = $('sliders').classList.contains('hidden');
  $('sliders').classList.toggle('hidden');
  $('btn-sliders').classList.toggle('active', open);
  $('btn-sliders').setAttribute('aria-checked', String(open));
  $('props-panel').classList.add('hidden');
  $('btn-props').classList.remove('active');
  if (open) loadKnobs();
};

/* ---------- knobs: sliders this design declared (or derived from its CSS) ---------- */
let knobState = { knobs: [], source: 'none' };
async function loadKnobs() {
  const box = $('knob-fields');
  if (!state.project || !state.project.id || !state.project.artifact) { box.textContent = ''; return; }
  try {
    const d = await api('/api/projects/' + state.project.id + '/knobs');
    knobState = d;
    state.overrides.knobs = Object.assign({}, d.values || {}, state.overrides.knobs || {});
  } catch { knobState = { knobs: [], source: 'none' }; }
  renderKnobs();
}
function knobValue(k) {
  const v = state.overrides.knobs && state.overrides.knobs[k.var];
  if (v == null) return k.default;
  return k.type === 'range' ? parseFloat(v) : v;
}
function renderKnobs() {
  const box = $('knob-fields');
  box.textContent = '';
  $('knob-source').textContent = knobState.source === 'design' ? 'made for this design' : knobState.source === 'derived' ? 'from its CSS variables' : '';
  if (!knobState.knobs.length) {
    const p = document.createElement('p');
    p.className = 'props-note';
    p.textContent = 'No design sliders yet. Ask in the Assistant: "add sliders for hero spacing and the accent colour".';
    box.appendChild(p);
    return;
  }
  // Colours read as a row of swatches; ranges and choices as labelled rows.
  const colours = knobState.knobs.filter((k) => k.type === 'color');
  const set = (k, v) => {
    state.overrides.knobs = Object.assign({}, state.overrides.knobs, { [k.var]: v });
    postCanvas({ type: 'dh-knobs', values: state.overrides.knobs });
    scheduleSave();
  };
  if (colours.length) {
    const h = document.createElement('div');
    h.className = 'tune-head';
    h.textContent = 'Colour';
    box.appendChild(h);
    const row = document.createElement('div');
    row.className = 'knob-swatches';
    for (const k of colours) {
      const lab = document.createElement('label');
      lab.className = 'knob-swatch';
      lab.dataset.knob = k.var;
      lab.title = k.label + ' (' + k.var + ')';
      const input = document.createElement('input');
      input.type = 'color';
      input.value = knobValue(k);
      input.setAttribute('aria-label', k.label);
      input.addEventListener('input', () => set(k, input.value));
      const name = document.createElement('span');
      name.textContent = k.label;
      lab.append(input, name);
      row.appendChild(lab);
    }
    box.appendChild(row);
  }
  const rest = knobState.knobs.filter((k) => k.type !== 'color');
  if (rest.length) {
    const h = document.createElement('div');
    h.className = 'tune-head';
    h.textContent = 'Layout';
    box.appendChild(h);
  }
  for (const k of rest) {
    const row = document.createElement('label');
    if (k.type === 'select') {
      row.className = 'knob-row knob-select';
      row.dataset.knob = k.var;
      const name = document.createElement('span');
      name.textContent = k.label;
      const input = document.createElement('select');
      for (const o of k.options) { const opt = document.createElement('option'); opt.value = o; opt.textContent = o; input.appendChild(opt); }
      input.value = knobValue(k);
      input.setAttribute('aria-label', k.label);
      input.addEventListener('input', () => set(k, input.value));
      row.append(name, input);
    } else {
      row.className = 'knob-row knob-range';
      row.dataset.knob = k.var;
      const name = document.createElement('span');
      name.textContent = k.label;
      const out = document.createElement('output');
      const input = document.createElement('input');
      input.type = 'range';
      input.min = k.min; input.max = k.max; input.step = k.step;
      input.value = knobValue(k);
      input.setAttribute('aria-label', k.label);
      out.textContent = input.value + k.unit;
      input.addEventListener('input', () => { out.textContent = input.value + k.unit; set(k, input.value + k.unit); });
      row.append(name, out, input);
    }
    box.appendChild(row);
  }
}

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
  state.overrides.knobs = {};
  postCanvas({ type: 'dh-knobs', values: {} });
  renderKnobs();
  $('sl-font').value = 100; $('sl-hue').value = 0; $('sl-radius').value = -1; $('sl-width').value = -1;
  $('sl-font-v').textContent = '100%'; $('sl-hue-v').textContent = '0°';
  $('sl-radius-v').textContent = 'design'; $('sl-width-v').textContent = 'design';
  applyOverrides();
  scheduleSave();
};

/* ---------- boot ---------- */
function currentSystemId() { return $('design-system').value || null; }
$('design-system').onchange = async () => {
  if (!state.project) return;
  state.project.designSystemId = currentSystemId();
  await api('/api/projects/' + state.project.id, { designSystemId: state.project.designSystemId });
  addMsg('system-note', 'Design system set to ' + $('design-system').selectedOptions[0].textContent + '. Future generations will use it.');
};

async function loadSystems() {
  const { systems } = await api('/api/design-systems');
  state.systems = systems;
  $('design-system').innerHTML = systems.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
}

/** Rebuild the conversation from the saved chat, so a reopened project reads like it was left. */
function renderChatHistory(chat) {
  $('chat-log').textContent = '';
  for (const m of (chat || []).slice(-40)) {
    if (m.role === 'user') {
      const text = String(m.content || '').replace(/\n\n\[form answers\][\s\S]*$/, '').replace(/\n\n\(Direction:[^)]*\)$/, '');
      addMsg('user', text.length > 600 ? text.slice(0, 600) + '…' : text);
    } else if (m.content) {
      addMsg('assistant', String(m.content).slice(0, 1200));
    }
  }
}

async function openProject(p) {
  leaveProject();
  state.project = await api('/api/projects/' + p.id);
  document.title = state.project.name + ' · Drafthouse';
  state.variantHtml = {};
  state.selected = null;
  state.activeArtboard = state.project.activeArtboard;
  $('variant-switch').classList.add('hidden');
  $('variant-switch').innerHTML = '';
  $('version-badge').classList.add('hidden');
  if (typeof renderSuggestions === 'function') renderSuggestions(null);
  for (const id of ['sliders', 'props-panel', 'arrange-bar', 'comment-box']) $(id).classList.add('hidden');
  renderChatHistory(state.project.chat);
  if (typeof attachState !== 'undefined') { attachState.pending = []; renderTray(); }
  $('project-name').value = state.project.name;
  if (state.project.designSystemId) $('design-system').value = state.project.designSystemId;
  state.overrides = (state.project.artifact && state.project.artifact.overrides) || { vars: {}, texts: {} };
  renderArtboardStrip();
  renderArtifact(state.project.artifact && state.project.artifact.html, true);
  // An undo/redo position survives a reload: the server keeps it per screen.
  const shownAb = (state.project.artboards || []).find((a) => a.id === state.project.activeArtboard);
  state.shownVersion = (shownAb && shownAb.shownVersion) || null;
  updateVersionBadge();
  setGateStatus(state.project.gate);
  if (state.project.suggestions && typeof renderSuggestions === 'function') renderSuggestions(state.project.suggestions);
  // Mid-interview reload: re-render the pending questions so the flow survives.
  if (state.project.pendingForm && state.project.pendingForm.questions) {
    renderInterview(state.project.pendingForm.questions);
  }
  // Signals for tests and scripts: which project is fully open.
  document.documentElement.dataset.project = state.project.id;
}

$('project-name').addEventListener('change', async () => {
  if (!state.project) return;
  state.project.name = $('project-name').value;
  await api('/api/projects/' + state.project.id, { name: state.project.name });
});

/* Export menu. Rendered formats take a few seconds, so they download through
   fetch with a visible status instead of a silent navigation. */
function closeExportMenu() { $('export-menu').classList.add('hidden'); $('btn-export').setAttribute('aria-expanded', 'false'); }
$('btn-export').onclick = (e) => {
  e.stopPropagation();
  const open = $('export-menu').classList.contains('hidden');
  $('export-menu').classList.toggle('hidden', !open);
  $('btn-export').setAttribute('aria-expanded', String(open));
};
document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) closeExportMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeExportMenu(); });
document.querySelectorAll('#export-menu [data-export]').forEach((b) => {
  b.onclick = () => { closeExportMenu(); exportAs(b.dataset.export); };
});
async function exportAs(kind) {
  if (!state.project || !state.project.artifact || !state.project.artifact.html) { addMsg('system-note', 'Nothing to export yet.'); return; }
  const id = state.project.id;
  const ab = state.activeArtboard ? '?artboard=' + encodeURIComponent(state.activeArtboard) : '';
  // A design with standing must-fix findings can still leave, but only after
  // the user has seen them and said so explicitly. The server enforces the
  // same rule, so other clients cannot skip it silently.
  let force = '';
  const report = state.gate;
  if (report && report.pass === false) {
    const must = report.findings.filter((f) => f.severity === 'P0');
    const rules = [...new Set(must.map((f) => f.rule))].join(', ');
    if (!confirm(`This design still has ${must.length} must-fix gate finding${must.length === 1 ? '' : 's'} (${rules}).\n\nExport anyway?`)) return;
    force = (ab ? '&' : '?') + 'force=1';
  }
  if (kind === 'html') { window.open('/api/projects/' + id + '/export' + ab + force, '_blank'); return; }
  const url = { pdf: `/api/projects/${id}/export.pdf${ab}${force}`, pptx: `/api/projects/${id}/export.pptx${force}`, zip: `/api/projects/${id}/export.zip${force}`, handoff: `/api/projects/${id}/handoff`, designmd: `/api/projects/${id}/design.md` }[kind];
  const label = { pdf: 'PDF', pptx: 'PowerPoint', zip: 'folder', handoff: 'handoff notes', designmd: 'DESIGN.md' }[kind];
  const note = addMsg('system-note', `Preparing the ${label}…`);
  try {
    const res = await fetch(url);
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || res.statusText); }
    const blob = await res.blob();
    const name = ((res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'design';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    const slides = res.headers.get('x-slide-count');
    note.textContent = `Downloaded ${name}${slides ? ` (${slides} slide${slides === '1' ? '' : 's'})` : ''}.`;
  } catch (e) {
    note.remove();
    addMsg('error', `${label} export failed: ${e.message}`);
  }
}

/* Installed harnesses are the generation path. The badge names the chosen one. */
function updateBadge() {
  const cfg = state.config;
  const badge = $('model-badge');
  const chip = typeof renderModelChip === 'function' ? renderModelChip : () => {};
  const a = cfg && cfg.driver ? (adapters || []).find((x) => x.id === cfg.driver) : null;
  if (a && a.available) {
    badge.textContent = `agent · ${a.name}`;
    badge.title = `Generation, fixes and reviews run through ${a.name}.`;
    badge.className = 'mono-badge ok';
  } else {
    badge.textContent = 'not connected';
    badge.title = 'Connect an installed harness in setup';
    badge.className = 'mono-badge err';
  }
  chip();
}
let adapters = [];
async function loadAdapters() {
  try { adapters = (await api('/api/adapters')).adapters || []; } catch { adapters = []; }
  updateBadge();
}

/* ---------- design axes: colour and type are independent choices ---------- */
async function initAxes() {
  const pal = $('pick-palette');
  const typ = $('pick-typography');
  if (!pal || !typ) return;
  try {
    const res = await fetch('/api/axes');
    const data = await res.json();
    for (const p of data.palettes) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name + (p.mode === 'dark' ? ' · dark' : '');
      pal.appendChild(o);
    }
    for (const t of data.typography) {
      const o = document.createElement('option');
      o.value = t.id;
      o.textContent = t.name;
      typ.appendChild(o);
    }
    if (data.license) {
      $('axis-license').textContent = data.license.id + ' · ' + data.license.source;
      $('axis-license').title = 'Fonts load from the Fontshare API. ' + data.license.url;
    }
  } catch { /* axes are optional; direction defaults still apply */ }
  try {
    const saved = JSON.parse(localStorage.getItem('dh-axes') || '{}');
    if (saved.palette) { pal.value = saved.palette; state.palette = saved.palette; }
    if (saved.typography) { typ.value = saved.typography; state.typography = saved.typography; }
  } catch {}
  const save = () => {
    localStorage.setItem('dh-axes', JSON.stringify({ palette: pal.value || '', typography: typ.value || '' }));
    state.palette = pal.value || null;
    state.typography = typ.value || null;
    if (state.project) applyAxesToProject();
  };
  pal.addEventListener('change', save);
  typ.addEventListener('change', save);

  // Live tint: the server retints in OKLCH and re-checks AA, so the swatch is
  // always a colour the gate would accept.
  const hue = $('tint-hue');
  const chroma = $('tint-chroma');
  const swatch = $('tint-swatch');
  let tintTimer = null;
  const applyTint = async () => {
    const t = { hue: Number(hue.value) || 0, chroma: (Number(chroma.value) || 0) / 1000 };
    state.tint = t.hue || t.chroma ? t : null;
    localStorage.setItem('dh-tint', JSON.stringify(t));
    const want = pal.value;
    if (!want) { swatch.style.background = 'var(--bg)'; return; }
    try {
      const r = await fetch('/api/palettes/' + encodeURIComponent(want) + '/preview?hue=' + t.hue + '&chroma=' + t.chroma);
      const d = await r.json();
      swatch.style.background = d.tokens.background;
      swatch.title = 'page ' + d.tokens.background + ' · surface ' + d.tokens.surface + ' · text ' + d.tokens.text;
    } catch {}
    if (state.project) applyAxesToProject();
  };
  const onTint = () => {
    if (swatch) swatch.style.background = 'var(--bg)';
    clearTimeout(tintTimer);
    tintTimer = setTimeout(applyTint, 180);
  };
  hue.addEventListener('input', onTint);
  chroma.addEventListener('input', onTint);
  try {
    const savedTint = JSON.parse(localStorage.getItem('dh-tint') || 'null');
    if (savedTint) {
      hue.value = savedTint.hue || 0;
      chroma.value = Math.round((savedTint.chroma || 0) * 1000);
      state.tint = savedTint.hue || savedTint.chroma ? savedTint : null;
    }
  } catch {}
  applyTint();
}

/** Persist the chosen axes on the project so refinements keep them. */
async function applyAxesToProject() {
  if (!state.project) return;
  try {
    await fetch('/api/projects/' + state.project.id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ palette: state.palette, typography: state.typography, tint: state.tint }),
    });
  } catch {}
}

async function boot() {
  try {
    state.config = await api('/api/config');
    initAxes();
    await loadSystems();
    // Adapter detection probes slow CLIs (~25s worst case) — don't block the
    // UI on it; the badge updates when the scan lands (server caches it).
    loadAdapters();
    await onRoute();
    document.documentElement.dataset.ready = '1';
    updateStageVisibility();
    updateBadge();
    if (!state.config.driver) openSetup();
  } catch (e) {
    addMsg('error', 'Startup: ' + e.message);
  }
}

/* Palette, type and tint live behind one button: most briefs never need them. */
$('btn-style').addEventListener('click', () => {
  const open = $('axes-bar').classList.toggle('hidden') === false;
  $('btn-style').setAttribute('aria-expanded', String(open));
  $('btn-style').classList.toggle('active', open);
});

/* Variants toggle: 1 take or 3 takes. */
$('btn-variants').addEventListener('click', () => {
  state.variants = state.variants > 1 ? 1 : 3;
  $('btn-variants').setAttribute('aria-pressed', String(state.variants > 1));
  $('btn-variants').classList.toggle('active', state.variants > 1);
});
/* Theme switch: three curated looks, persisted, no flash (set in <head>). */
const THEME_KEY = 'dh-theme';
const THEME_IDS = ['ink', 'obsidian', 'midnight'];
const THEME_ALIASES = { folio: 'ink', paper: 'ink', noir: 'obsidian', slate: 'midnight' };
function normalizeTheme(name) {
  return THEME_ALIASES[name] || (THEME_IDS.includes(name) ? name : 'ink');
}
function applyTheme(name) {
  name = normalizeTheme(name);
  document.documentElement.dataset.theme = name;
  localStorage.setItem(THEME_KEY, name);
  for (const dot of document.querySelectorAll('#theme-switch .theme-dot')) {
    dot.setAttribute('aria-checked', String(dot.dataset.themeSet === name));
  }
}
for (const dot of document.querySelectorAll('#theme-switch .theme-dot')) {
  dot.addEventListener('click', () => applyTheme(dot.dataset.themeSet));
}
/* A radiogroup answers to arrow keys; the dots move focus and selection. */
$('theme-switch').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  const dots = [...document.querySelectorAll('#theme-switch .theme-dot')];
  const cur = Math.max(0, dots.indexOf(document.activeElement));
  const next = dots[(cur + (e.key === 'ArrowRight' ? 1 : dots.length - 1)) % dots.length];
  next.focus();
  applyTheme(next.dataset.themeSet);
});
applyTheme(localStorage.getItem(THEME_KEY) || 'ink');

/* ---------- artboard filmstrip ---------- */
function artboardHasHtml(ab) {
  if ('hasHtml' in ab) return ab.hasHtml;
  return !!(ab.html && ab.html.length);
}
/* Screens as file tabs above the canvas: click to open, double-click to
   rename, × to delete (a project keeps at least one), + to add. */
async function activateArtboard(id) {
  if (state.mode !== 'view') setMode('view');
  flushSaves();
  state.activeArtboard = id;
  state.shownVersion = null;
  renderArtboardStrip();
  await api('/api/projects/' + state.project.id + '/artboards/' + id, { activate: true });
  const proj = await api('/api/projects/' + state.project.id);
  state.project = proj;
  state.overrides = (proj.artifact && proj.artifact.overrides) || { vars: {}, texts: {} };
  renderArtifact(proj.artifact && proj.artifact.html, true);
  setGateStatus(proj.gate);
  const shownAb = (proj.artboards || []).find((a) => a.id === id);
  state.shownVersion = (shownAb && shownAb.shownVersion) || null;
  updateVersionBadge();
}
function renderArtboardStrip() {
  const strip = document.getElementById('filmstrip');
  if (!strip) return;
  const abs = (state.project && state.project.artboards) || [];
  strip.innerHTML = '';
  for (const ab of abs) {
    const tab = document.createElement('div');
    const empty = !artboardHasHtml(ab);
    const on = ab.id === (state.activeArtboard || state.project.activeArtboard);
    tab.className = 'file-tab-wrap' + (on ? ' on' : '');
    const chip = document.createElement('button');
    chip.className = 'artboard-chip file-tab' + (on ? ' active' : '') + (empty ? ' empty' : '');
    chip.setAttribute('role', 'tab');
    chip.setAttribute('aria-selected', String(on));
    chip.textContent = ab.name;
    chip.title = ab.name + (empty ? ' (empty: describe what this screen should be)' : '') + '. Double-click to rename.';
    chip.addEventListener('click', () => { if (!state.streaming && !on) activateArtboard(ab.id); if (state.view === 'code') setView('canvas'); });
    chip.addEventListener('dblclick', async () => {
      const name = prompt('Rename screen', ab.name);
      if (name && name.trim()) {
        await api('/api/projects/' + state.project.id + '/artboards/' + ab.id, { name: name.trim() });
        state.project = await api('/api/projects/' + state.project.id);
        renderArtboardStrip();
      }
    });
    tab.appendChild(chip);
    if (abs.length > 1) {
      const x = document.createElement('button');
      x.className = 'file-tab-close';
      x.textContent = '×';
      x.title = 'Delete ' + ab.name;
      x.setAttribute('aria-label', 'Delete ' + ab.name);
      x.addEventListener('click', async () => {
        if (state.streaming) return;
        if (!empty && !confirm(`Delete the screen “${ab.name}”? Its history stays in History.`)) return;
        await api('/api/projects/' + state.project.id + '/artboards/' + ab.id, null, 'DELETE');
        const proj = await api('/api/projects/' + state.project.id);
        state.project = proj;
        state.activeArtboard = proj.activeArtboard;
        renderArtboardStrip();
        renderArtifact(proj.artifact && proj.artifact.html, true);
      });
      tab.appendChild(x);
    }
    strip.appendChild(tab);
  }
  const add = document.createElement('button');
  add.className = 'artboard-add';
  add.textContent = '＋';
  add.title = 'Add a screen';
  add.setAttribute('aria-label', 'Add a screen');
  add.addEventListener('click', async () => {
    if (state.streaming || !state.project) return;
    const r = await api('/api/projects/' + state.project.id + '/artboards', {});
    state.activeArtboard = r.artboardId;
    state.project.artboards = state.project.artboards || [];
    state.project.artboards.push({ id: r.artboardId, name: 'Screen ' + r.artboards.length, html: '' });
    state.project.activeArtboard = r.artboardId;
    state.project.artifact = { html: '', overrides: { vars: {}, texts: {} } };
    renderArtboardStrip();
    renderArtifact('', true);
    setGateStatus(null);
    $('composer-input').focus();
  });
  strip.appendChild(add);
}

/* Device preview: frame the canvas at common device widths. */
function setDevice(device) {
  const wrap = document.getElementById('canvas-frame-wrap');
  for (const d of ['desktop', 'tablet', 'mobile']) {
    wrap.classList.toggle('device-' + d, d === device);
    const btn = document.getElementById('device-' + d);
    if (btn) btn.setAttribute('aria-checked', String(d === device));
    const btn2 = document.getElementById('device-' + d);
    if (btn2) btn2.classList.toggle('active', d === device);
  }
}
for (const d of ['desktop', 'tablet', 'mobile']) {
  const btn = document.getElementById('device-' + d);
  if (btn) btn.addEventListener('click', () => setDevice(d));
}

/* ---------- toolbar: reload, undo/redo across versions, zoom, present ---------- */
$('btn-reload').onclick = () => {
  if (state.project && state.project.artifact) renderArtifact(state.project.artifact.html, true);
};
/**
 * Undo and redo walk the current screen's versions. Restores are versions too
 * (so nothing is lost), but they are skipped when walking: the walk is over
 * what the model and the user made. state.shownVersion is the version the
 * screen currently shows; null means the newest.
 */
function screenVersions() {
  const ab = state.activeArtboard || (state.project && state.project.activeArtboard);
  return ((state.project && state.project.versions) || [])
    .filter((v) => (!v.artboardId || v.artboardId === ab) && !/^Restored v\d+/.test(v.note || ''));
}
function versionPosition(list) {
  if (!list.length) return -1;
  const i = state.shownVersion == null ? -1 : list.findIndex((v) => v.v === state.shownVersion);
  return i < 0 ? list.length - 1 : i;
}
function updateVersionBadge() {
  const list = screenVersions();
  const pos = versionPosition(list);
  const cur = list[pos];
  $('version-badge').classList.toggle('hidden', !cur);
  if (cur) $('version-badge').textContent = 'v' + cur.v;
  $('btn-undo').disabled = state.streaming || pos <= 0;
  $('btn-redo').disabled = state.streaming || pos < 0 || pos >= list.length - 1;
}
/** Reload the version list from the server, then update the controls. */
async function refreshVersions() {
  if (!state.project || !state.project.id) return updateVersionBadge();
  const id = state.project.id;
  try {
    const p = await api('/api/projects/' + id);
    if (!state.project || state.project.id !== id) return;
    state.project.versions = p.versions || [];
    if (typeof loadHistory === 'function' && !$('panel-history').classList.contains('hidden')) renderHistory(state.project.versions);
  } catch { /* keep what we have */ }
  updateVersionBadge();
}
async function stepVersion(dir) {
  if (!state.project || state.streaming) return;
  await flushSaves();
  const list = screenVersions();
  const pos = versionPosition(list);
  const target = list[pos + dir];
  if (!target) return;
  try {
    // step: move through history without adding a "Restored" version.
    const r = await api('/api/projects/' + state.project.id + '/restore', { v: target.v, step: true });
    state.project.artifact = { html: r.html, overrides: state.overrides };
    renderArtifact(r.html, true);
    state.shownVersion = target.v;
    await refreshVersions();
  } catch (e) { addMsg('error', 'Could not change version: ' + e.message); }
}
$('btn-undo').onclick = () => stepVersion(-1);
$('btn-redo').onclick = () => stepVersion(1);

const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2];
state.zoom = 1;
function setZoom(z) {
  state.zoom = z;
  const wrap = $('canvas-frame-wrap');
  // Zooming out widens the layout viewport: the page reflows as if the window
  // were bigger, then is drawn smaller, like a design tool's canvas zoom.
  wrap.style.zoom = String(z);
  $('zoom-level').textContent = Math.round(z * 100) + '%';
}
$('zoom-in').onclick = () => setZoom(ZOOMS.find((v) => v > state.zoom + 0.001) || state.zoom);
$('zoom-out').onclick = () => setZoom([...ZOOMS].reverse().find((v) => v < state.zoom - 0.001) || state.zoom);
$('zoom-level').onclick = () => setZoom(1);
document.addEventListener('keydown', (e) => {
  if (document.documentElement.dataset.view !== 'project' || /INPUT|TEXTAREA|SELECT/.test((e.target.tagName || ''))) return;
  if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); $('zoom-in').click(); }
  else if ((e.metaKey || e.ctrlKey) && e.key === '-') { e.preventDefault(); $('zoom-out').click(); }
  else if ((e.metaKey || e.ctrlKey) && e.key === '0') { e.preventDefault(); setZoom(1); }
});

/* Present: the finished page full screen, without the studio's runtime. */
function openPresent() {
  if (!state.project || !state.project.artifact || !state.project.artifact.html) return;
  const ov = $('present');
  const ab = state.activeArtboard ? '?artboard=' + encodeURIComponent(state.activeArtboard) : '';
  $('present-frame').src = '/api/projects/' + state.project.id + '/export' + ab;
  ov.classList.remove('hidden');
  $('present-close').focus();
  if (ov.requestFullscreen) ov.requestFullscreen().catch(() => {});
}
function closePresent() {
  $('present').classList.add('hidden');
  $('present-frame').src = 'about:blank';
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
$('btn-present').onclick = openPresent;
$('present-close').onclick = closePresent;
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && !$('present').classList.contains('hidden')) closePresent(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('present').classList.contains('hidden')) closePresent(); });

// Boot after every script has run: home.js defines the router boot calls into.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
