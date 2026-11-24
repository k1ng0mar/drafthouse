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
function renderSteps(note, steps) {
  note.innerHTML = '';
  const wrap = document.createElement('span');
  wrap.className = 'steps';
  for (const [label, state] of steps) {
    const s = document.createElement('span');
    s.className = 'step ' + state;
    s.textContent = (state === 'done' ? '✓ ' : state === 'active' ? '› ' : '') + label;
    wrap.appendChild(s);
  }
  note.appendChild(wrap);
}
function genSteps(phase) {
  // phase: 'listening' | 'designing' | 'gate' | 'fixing' | 'critic'
  const order = ['Interview', 'Design', 'Gate', 'Critique', 'Canvas'];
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
  const doc = /<\/body>/i.test(html)
    ? html.replace(/<\/body>/i, script + '</body>')
    : html + script;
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

function setView(view) {
  state.view = view;
  $('mode-canvas').classList.toggle('active', view === 'canvas');
  $('mode-code').classList.toggle('active', view === 'code');
  $('mode-canvas').setAttribute('aria-selected', view === 'canvas');
  $('mode-code').setAttribute('aria-selected', view === 'code');
  updateStageVisibility();
}
$('mode-canvas').onclick = () => setView('canvas');
$('mode-code').onclick = () => setView('code');

/* ---------- clarify chips ---------- */
function clarifyChoices() {
  const out = {};
  document.querySelectorAll('#clarify .clarify-q').forEach((q) => {
    const active = q.querySelector('.opt.active');
    if (active) out[q.dataset.q] = active.dataset.v;
  });
  return out;
}
document.querySelectorAll('#clarify .opt').forEach((btn) => {
  btn.addEventListener('click', () => {
    btn.parentElement.querySelectorAll('.opt').forEach((b) => b.classList.toggle('active', b === btn));
  });
});

/* ---------- generation + refinement ---------- */
/* Shared SSE pipeline for generate + interview resume. */
async function runGenStream(path, body, note) {
  let acc = '';
  let lastRender = 0;
  try {
    await streamSSE(path, body, (evt) => {
      if (evt.type === 'delta') {
        acc = evt.append ? acc + evt.text : evt.text;
        renderSteps(note, genSteps('designing'));
        const now = Date.now();
        if (now - lastRender > 350) { lastRender = now; renderArtifact(extractHtml(acc)); }
      } else if (evt.type === 'gate') {
        setGateStatus(evt.report);
        renderSteps(note, genSteps(evt.status === 'critic' ? 'critic' : evt.status === 'fixed' ? 'fixing' : 'gate'));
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
          state.artboards = evt.artboards;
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
        if (typeof renderSuggestions === 'function') renderSuggestions(evt.suggestions);
        if (typeof loadHistory === 'function') loadHistory();
        $('clarify').classList.add('hidden');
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
}

async function generate(brief) {
  state.streaming = true;
  $('btn-send').disabled = true;
  const files = takeAttachments();
  const note = addMsg('system-note', '');
  renderSteps(note, genSteps(state.variants > 1 ? 'designing' : 'listening'));
  addMsg('user', brief, { files: files.names });
  const choices = clarifyChoices();
  const fullBrief = Object.keys(choices).length
    ? `${brief}\n\n(Direction: ${Object.values(choices).join('; ')})`
    : brief;
  await runGenStream('/api/generate', { brief: fullBrief, attachments: files.ids.length ? files.ids : undefined, projectId: state.project && state.project.id, designSystemId: currentSystemId(), type: state.type || undefined, variants: state.variants > 1 ? state.variants : undefined, adapter: state.config && state.config.driver || undefined, palette: state.palette || undefined, typography: state.typography || undefined, tint: state.tint && (state.tint.hue || state.tint.chroma) ? state.tint : undefined }, note);
}

/* ---------- variant compare: A / B / C switcher ---------- */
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

/* ---------- artifact type picker (empty state) ---------- */
const TYPE_CHIPS = [
  ['website', 'Website'], ['web-app', 'Web app'], ['mobile-app', 'Mobile app'],
  ['dashboard', 'Dashboard'], ['slides', 'Slide deck'], ['one-pager', 'One-pager'], ['social', 'Marketing'],
];
function renderTypeChips() {
  const host = document.querySelector('#empty-state');
  if (!host || host.querySelector('.type-chips')) return;
  const wrap = document.createElement('div');
  wrap.className = 'type-chips';
  const label = document.createElement('span');
  label.className = 'type-chips-label';
  label.textContent = 'Start with a type, or just describe it';
  wrap.appendChild(label);
  for (const [id, name] of TYPE_CHIPS) {
    const b = document.createElement('button');
    b.className = 'chip type-chip' + (state.type === id ? ' active' : '');
    b.textContent = name;
    b.addEventListener('click', () => {
      state.type = state.type === id ? null : id;
      wrap.querySelectorAll('.type-chip').forEach((x) => x.classList.toggle('active', x.textContent === name && state.type === id));
      $('composer-input').focus();
    });
    wrap.appendChild(b);
  }
  host.appendChild(wrap);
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
  state.streaming = true;
  $('btn-send').disabled = true;
  const files = takeAttachments();
  if (userText) addMsg('user', userText, { files: files.names });
  const note = addMsg('system-note', '');
  renderSteps(note, [['Current take', 'done'], ['Refine', 'active'], ['Gate', 'todo'], ['Canvas', 'todo']]);
  let acc = '';
  let lastRender = 0;
  try {
    await streamSSE('/api/refine', { projectId: state.project.id, ...payload, attachments: files.ids.length ? files.ids : undefined, overrides: state.overrides, baseHtml: state.project.artifact.html, adapter: state.config && state.config.driver || undefined }, (evt) => {
      if (evt.type === 'delta') {
        acc = evt.append ? acc + evt.text : evt.text;
        const now = Date.now();
        if (now - lastRender > 350) { lastRender = now; renderArtifact(extractHtml(acc)); }
      } else if (evt.type === 'gate') {
        setGateStatus(evt.report);
        renderSteps(note, genSteps(evt.status === 'fixed' ? 'fixing' : 'gate'));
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
        // The refined result is its own artifact — the old A/B set no longer applies.
        state.variantHtml = {};
        const sw = $('variant-switch');
        if (sw) { sw.classList.add('hidden'); sw.innerHTML = ''; }
        if (typeof renderSuggestions === 'function') renderSuggestions(evt.suggestions);
        if (typeof loadHistory === 'function') loadHistory();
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
let canvasSave = null;
/** Persist a hand edit from the canvas. A note makes it a version in History. */
function saveCanvasHtml(html, note) {
  if (!state.project || !state.project.artifact) return;
  state.project.artifact.html = html;
  $('code-pre').textContent = html;
  clearTimeout(canvasSave);
  const body = { artifact: { html, overrides: state.overrides } };
  if (note) { body.note = note; arrangeDirty = false; }
  const run = () => api('/api/projects/' + state.project.id, body)
    .then(() => { if (note && typeof loadHistory === 'function') loadHistory(); })
    .catch((e) => addMsg('error', 'Could not save the change: ' + e.message));
  if (note) run(); else canvasSave = setTimeout(run, 500);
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
    state.selected = msg;
    $('comment-target').textContent = msg.label + '  —  ' + msg.selector;
    $('comment-box').classList.remove('hidden');
    $('comment-input').focus();
  } else if (msg.type === 'dh-escape') {
    state.selected = null;
    $('comment-box').classList.add('hidden');
    setMode('view');
  } else if (msg.type === 'dh-text-edited') {
    saveCanvasHtml(msg.fullHTML);
  } else if (msg.type === 'dh-arranged') {
    arrangeDirty = true;
    saveCanvasHtml(msg.fullHTML);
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

let propSave = null;
function setProp(key, value) {
  propsState.values[key] = value;
  postCanvas({ type: 'dh-props', values: propsState.values });
  clearTimeout(propSave);
  propSave = setTimeout(() => {
    if (!state.project || !state.project.id) return;
    api('/api/projects/' + state.project.id, { props: { [key]: value } }).catch(() => {});
  }, 400);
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
  for (const k of knobState.knobs) {
    const row = document.createElement('label');
    row.className = 'knob-row';
    const name = document.createElement('span');
    name.textContent = k.label;
    row.appendChild(name);
    const out = document.createElement('output');
    let input;
    if (k.type === 'color') {
      input = document.createElement('input');
      input.type = 'color';
      input.value = knobValue(k);
      out.textContent = input.value;
    } else if (k.type === 'select') {
      input = document.createElement('select');
      for (const o of k.options) { const opt = document.createElement('option'); opt.value = o; opt.textContent = o; input.appendChild(opt); }
      input.value = knobValue(k);
    } else {
      input = document.createElement('input');
      input.type = 'range';
      input.min = k.min; input.max = k.max; input.step = k.step;
      input.value = knobValue(k);
      out.textContent = input.value + k.unit;
    }
    input.setAttribute('aria-label', k.label);
    input.addEventListener('input', () => {
      const v = k.type === 'range' ? input.value + k.unit : input.value;
      if (k.type !== 'select') out.textContent = v;
      state.overrides.knobs = Object.assign({}, state.overrides.knobs, { [k.var]: v });
      postCanvas({ type: 'dh-knobs', values: state.overrides.knobs });
      scheduleSave();
    });
    row.appendChild(input);
    if (k.type !== 'select') row.appendChild(out);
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
  state.project = await api('/api/projects/' + p.id);
  sessionStorage.setItem('dh-project', JSON.stringify({ id: p.id }));
  document.title = state.project.name + ' · Drafthouse';
  state.variantHtml = {};
  state.selected = null;
  state.activeArtboard = state.project.activeArtboard;
  $('variant-switch').classList.add('hidden');
  $('variant-switch').innerHTML = '';
  $('version-badge').classList.add('hidden');
  if (typeof renderSuggestions === 'function') renderSuggestions(null);
  for (const id of ['sliders', 'props-panel', 'arrange-bar', 'comment-box']) $(id).classList.add('hidden');
  if (state.mode !== 'view') setMode('view');
  renderChatHistory(state.project.chat);
  if (typeof attachState !== 'undefined') { attachState.pending = []; renderTray(); }
  $('project-name').value = state.project.name;
  if (state.project.designSystemId) $('design-system').value = state.project.designSystemId;
  state.overrides = (state.project.artifact && state.project.artifact.overrides) || { vars: {}, texts: {} };
  renderArtboardStrip();
  renderArtifact(state.project.artifact && state.project.artifact.html, true);
  const versions = state.project.versions || [];
  if (versions.length) {
    $('version-badge').textContent = 'v' + versions[versions.length - 1].v;
    $('version-badge').classList.remove('hidden');
  }
  setGateStatus(state.project.gate);
  if (state.project.suggestions && typeof renderSuggestions === 'function') renderSuggestions(state.project.suggestions);
  // Mid-interview reload: re-render the pending questions so the flow survives.
  if (state.project.pendingForm && state.project.pendingForm.questions) {
    renderInterview(state.project.pendingForm.questions);
  }
  if (!state.project.artifact || !state.project.artifact.html) {
    renderTypeChips();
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
  if (kind === 'html') { window.open('/api/projects/' + id + '/export' + ab, '_blank'); return; }
  const url = { pdf: `/api/projects/${id}/export.pdf${ab}`, pptx: `/api/projects/${id}/export.pptx`, zip: `/api/projects/${id}/export.zip`, handoff: `/api/projects/${id}/handoff` }[kind];
  const label = { pdf: 'PDF', pptx: 'PowerPoint', zip: 'folder', handoff: 'handoff notes' }[kind];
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

function updateBadge() {
  const cfg = state.config;
  const badge = $('model-badge');
  if (cfg && cfg.driver && adapters && adapters.length) {
    const a = adapters.find((x) => x.id === cfg.driver && x.available);
    if (a) { badge.textContent = `⚡ via ${a.name}`; badge.className = 'mono-badge ok'; return; }
  }
  if (!cfg || !cfg.providers || !cfg.providers.length) {
    badge.textContent = 'no model — Settings';
    badge.className = 'mono-badge err';
    return;
  }
  const p = cfg.providers.find((x) => x.id === cfg.active) || cfg.providers[0];
  badge.textContent = `${p.name} · ${p.model}`;
  badge.className = 'mono-badge ok';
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
    // First run: no provider configured → the setup screen takes over.
    if (!(state.config.providers || []).length) openSetup();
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
/* Theme switch: four curated looks, persisted, no flash (set in <head>). */
const THEME_KEY = 'dh-theme';
function applyTheme(name) {
  if (!['folio', 'paper', 'noir', 'slate'].includes(name)) name = 'folio';
  document.documentElement.dataset.theme = name;
  localStorage.setItem(THEME_KEY, name);
  for (const dot of document.querySelectorAll('#theme-switch .theme-dot')) {
    dot.setAttribute('aria-checked', String(dot.dataset.themeSet === name));
  }
}
for (const dot of document.querySelectorAll('#theme-switch .theme-dot')) {
  dot.addEventListener('click', () => applyTheme(dot.dataset.themeSet));
}
applyTheme(localStorage.getItem(THEME_KEY) || 'folio');

/* ---------- artboard filmstrip ---------- */
function artboardHasHtml(ab) {
  if ('hasHtml' in ab) return ab.hasHtml;
  return !!(ab.html && ab.html.length);
}
function renderArtboardStrip() {
  const strip = document.getElementById('filmstrip');
  if (!strip) return;
  const abs = (state.project && state.project.artboards) || [];
  strip.innerHTML = '';
  if (abs.length <= 1 && !(abs[0] && !artboardHasHtml(abs[0]))) { strip.classList.add('hidden'); return; }
  strip.classList.remove('hidden');
  for (const ab of abs) {
    const chip = document.createElement('button');
    const empty = !artboardHasHtml(ab);
    chip.className = 'artboard-chip' + (ab.id === state.activeArtboard ? ' active' : '') + (empty ? ' empty' : '');
    chip.textContent = ab.name;
    chip.title = ab.name + (empty ? ' (empty — describe what this screen should be)' : '');
    chip.addEventListener('click', async () => {
      if (state.streaming || ab.id === state.activeArtboard) return;
      state.activeArtboard = ab.id;
      renderArtboardStrip();
      await api('/api/projects/' + state.project.id + '/artboards/' + ab.id, { method: 'POST', body: { activate: true } });
      const proj = await api('/api/projects/' + state.project.id);
      state.project = proj;
      state.overrides = (proj.artifact && proj.artifact.overrides) || { vars: {}, texts: {} };
      renderArtifact(proj.artifact && proj.artifact.html, true);
      setGateStatus(proj.gate);
    });
    chip.addEventListener('dblclick', async () => {
      const name = prompt('Rename screen', ab.name);
      if (name && name.trim()) {
        await api('/api/projects/' + state.project.id + '/artboards/' + ab.id, { method: 'POST', body: { name: name.trim() } });
        state.project = await api('/api/projects/' + state.project.id);
        renderArtboardStrip();
      }
    });
    strip.appendChild(chip);
  }
  const add = document.createElement('button');
  add.className = 'artboard-add';
  add.textContent = '＋';
  add.title = 'Add a screen';
  add.addEventListener('click', async () => {
    if (state.streaming || !state.project) return;
    const r = await api('/api/projects/' + state.project.id + '/artboards', { method: 'POST', body: {} });
    state.activeArtboard = r.artboardId;
    state.artboards = r.artboards;
    state.project.artboards = state.project.artboards || [];
    state.project.artboards.push({ id: r.artboardId, name: 'Screen ' + r.artboards.length, html: '' });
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

// Boot after every script has run: home.js defines the router boot calls into.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
