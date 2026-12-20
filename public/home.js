'use strict';
/* Home: the studio opens here, not on an empty canvas.
 * One prompt card (attach, design system, takes, model, send) with a template
 * grid under it, then the library: projects and design systems, searchable,
 * as a grid or a list. Routes: #/ is home, #/p/<id> is a project. */

const home = { type: null, variants: 1, files: [], lib: 'projects', layout: localStorage.getItem('dh-lib-layout') || 'grid', systems: [] };

const svg = (body, cls = 'ic') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;

/* Template tiles: a drawn glyph per artifact type, so the grid reads at a glance. */
const TEMPLATES = [
  [null, 'Blank', 'The studio picks the type', '<rect x="14" y="8" width="20" height="28" rx="2"/><path d="M28 8v6h6"/>'],
  ['website', 'Website', 'Landing or content page', '<rect x="6" y="9" width="36" height="26" rx="2"/><path d="M6 15h36"/><rect x="11" y="19" width="14" height="3" rx="1"/><rect x="11" y="25" width="20" height="2" rx="1"/><rect x="11" y="29" width="8" height="3" rx="1.5"/>'],
  ['web-app', 'Web app', 'Product UI with states', '<rect x="6" y="9" width="36" height="26" rx="2"/><path d="M15 9v26"/><rect x="19" y="14" width="18" height="6" rx="1"/><rect x="19" y="23" width="8" height="8" rx="1"/><rect x="29" y="23" width="8" height="8" rx="1"/>'],
  ['mobile-app', 'Mobile app', 'Phone screens', '<rect x="16" y="5" width="16" height="34" rx="3"/><path d="M22 8h4"/><rect x="19" y="13" width="10" height="5" rx="1"/><rect x="19" y="21" width="10" height="2.5" rx="1"/><rect x="19" y="30" width="10" height="4" rx="2"/>'],
  ['dashboard', 'Dashboard', 'Metrics, tables, charts', '<rect x="6" y="9" width="36" height="26" rx="2"/><rect x="10" y="13" width="9" height="6" rx="1"/><rect x="21" y="13" width="9" height="6" rx="1"/><rect x="32" y="13" width="6" height="6" rx="1"/><path d="M10 31l7-6 6 3 7-7 8 5"/>'],
  ['diagram', 'Diagram', 'Architecture, flows', '<rect x="4" y="18" width="11" height="9" rx="2"/><rect x="20" y="6" width="11" height="8" rx="2"/><rect x="20" y="31" width="11" height="8" rx="2"/><rect x="36" y="18" width="8" height="9" rx="2"/><path d="M15 22h5M25 14v4M25 27v4M31 22h5"/>'],
  ['slides', 'Slides', '16:9 deck, PPTX ready', '<rect x="4" y="12" width="28" height="18" rx="2"/><rect x="16" y="18" width="28" height="18" rx="2" class="fill"/><path d="M21 24h12M21 28h18"/>'],
  ['one-pager', 'Document', 'Printable one-pager', '<rect x="13" y="5" width="22" height="30" rx="2"/><path d="M17 11h10M17 16h14M17 20h14M17 24h9M17 29h6"/>'],
  ['wireframe', 'Wireframe', 'Structure, greyscale', '<rect x="6" y="9" width="36" height="26" rx="2" stroke-dasharray="3 2"/><path d="M10 14h12M10 18h20"/><rect x="10" y="22" width="12" height="9" rx="1" stroke-dasharray="2 2"/><path d="M10 22l12 9M22 22l-12 9" opacity=".5"/><rect x="26" y="22" width="12" height="9" rx="1" stroke-dasharray="2 2"/>'],
  ['social', 'Social post', 'Fixed-size asset', '<rect x="11" y="7" width="26" height="26" rx="2"/><circle cx="19" cy="15" r="3"/><path d="M11 28l8-7 6 5 4-3 8 6"/>'],
  ['design-system', 'Design system', 'Tokens, type, components', '<circle cx="14" cy="14" r="5"/><circle cx="24" cy="14" r="5" class="fill"/><circle cx="34" cy="14" r="5"/><path d="M9 26h30M9 31h20"/>'],
];

/* Example briefs: one click fills the card, so a blank page never blocks a first run. */
const EXAMPLES = [
  ['website', 'A landing page for a small specialty coffee roastery in Kano'],
  ['web-app', 'A booking app for a barber shop, with a working date picker'],
  ['dashboard', 'A sales dashboard for a pharmacy chain, with labelled sample numbers'],
  ['diagram', 'An architecture diagram of a payments API: mobile app, API, queue, ledger, bank'],
  ['slides', 'A six slide investor update for a fintech seed round'],
];

function renderExamples() {
  const host = $('home-examples');
  if (!host) return;
  host.textContent = '';
  for (const [type, text] of EXAMPLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'example-chip';
    b.textContent = text;
    b.onclick = () => {
      $('home-input').value = text;
      setHomeType(type);
      $('home-input').focus();
    };
    host.appendChild(b);
  }
}

function route() {
  const m = location.hash.match(/^#\/p\/([\w-]+)/);
  return m ? { view: 'project', id: m[1] } : { view: 'home' };
}

/* Theme dots, model badge and Settings live in the home header and in the
   workspace file bar; move the same nodes rather than keep two copies. */
function placeShared(view) {
  const host = view === 'home' ? $('shared-controls') : $('filebar-right');
  for (const id of ['theme-switch', 'model-badge', 'btn-settings']) host.appendChild($(id));
}

function setAppView(view) {
  document.documentElement.dataset.view = view;
  $('home').hidden = view !== 'home';
  $('workspace').hidden = view !== 'project';
  placeShared(view);
}

async function showHome() {
  if (state.project) leaveProject();
  setAppView('home');
  document.title = 'Drafthouse Studio';
  state.project = null;
  delete document.documentElement.dataset.project;
  renderModelChip();
  await renderHomeSystems();
  renderHomeProjects();
  renderHomeTray();
  setTimeout(() => $('home-input').focus(), 0);
}

async function onRoute() {
  const r = route();
  if (r.view === 'project') {
    setAppView('project');
    if (!state.project || state.project.id !== r.id) {
      try { await openProject({ id: r.id }); }
      catch (e) { location.hash = '#/'; addMsg('error', 'Could not open that project: ' + e.message); }
    }
  } else {
    showHome();
  }
}

function timeAgo(iso) {
  const t = new Date(iso).getTime();
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  if (s < 86400 * 14) return Math.round(s / 86400) + ' d ago';
  return new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

const TYPE_LABEL = Object.fromEntries(TEMPLATES.filter((t) => t[0]).map((t) => [t[0], t[1]]));

/* Thumbnails are the real page drawn small; scale each to its card's width. */
const thumbObserver = new ResizeObserver((entries) => {
  for (const e of entries) {
    const f = e.target.querySelector('iframe');
    if (!f) continue;
    const w = e.contentRect.width;
    f.style.transform = f.classList.contains('narrow') ? `translateX(-50%) scale(${(e.contentRect.height / 270).toFixed(4)})` : `scale(${(w / 1280).toFixed(4)})`;
  }
});

let projectCache = [];
async function renderHomeProjects() {
  const host = $('home-projects');
  try { projectCache = (await api('/api/projects')).projects || []; } catch (e) { host.textContent = 'Could not load projects: ' + e.message; return; }
  drawProjects();
}

/** Build the project cards once per load or layout change; search only hides and shows them. */
function drawProjects() {
  const host = $('home-projects');
  thumbObserver.disconnect();
  host.className = 'home-projects ' + home.layout;
  host.textContent = '';
  const empty = document.createElement('p');
  empty.className = 'home-empty';
  empty.id = 'home-projects-empty';
  host.appendChild(empty);
  for (const pr of projectCache.slice(0, 60)) {
    const card = document.createElement('article');
    card.className = 'project-card';
    card.dataset.search = (pr.name + ' ' + (TYPE_LABEL[pr.type] || '')).toLowerCase();
    const link = document.createElement('a');
    link.href = '#/p/' + pr.id;
    link.className = 'project-thumb';
    link.setAttribute('aria-label', 'Open ' + pr.name);
    if (pr.hasArtifact && home.layout === 'grid') {
      const frame = document.createElement('iframe');
      frame.loading = 'lazy';
      frame.tabIndex = -1;
      frame.setAttribute('aria-hidden', 'true');
      frame.setAttribute('sandbox', '');
      frame.src = '/api/projects/' + pr.id + '/export';
      if (pr.type === 'mobile-app') frame.classList.add('narrow');
      link.appendChild(frame);
      thumbObserver.observe(link);
    } else {
      const blank = document.createElement('span');
      blank.className = 'project-blank';
      blank.innerHTML = home.layout === 'list' ? svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>') : 'No design yet';
      link.appendChild(blank);
    }
    const meta = document.createElement('div');
    meta.className = 'project-meta';
    const name = document.createElement('a');
    name.href = '#/p/' + pr.id;
    name.className = 'project-name';
    name.textContent = pr.name;
    name.title = pr.name;
    const sub = document.createElement('span');
    sub.className = 'project-sub';
    sub.textContent = [TYPE_LABEL[pr.type] || null, pr.screens > 1 ? pr.screens + ' screens' : null, timeAgo(pr.updated)].filter(Boolean).join(' · ');
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'project-del';
    del.textContent = 'Delete';
    del.setAttribute('aria-label', 'Delete ' + pr.name);
    del.onclick = async () => {
      if (!confirm(`Delete “${pr.name}”? Its versions and files go too. This can't be undone.`)) return;
      await api('/api/projects/' + pr.id, null, 'DELETE').catch((e) => alert(e.message));
      renderHomeProjects();
    };
    meta.append(name, sub, del);
    card.append(link, meta);
    host.appendChild(card);
  }
  filterProjects();
}

function filterProjects() {
  const q = $('lib-search').value.trim().toLowerCase();
  let shown = 0;
  for (const card of $('home-projects').querySelectorAll('.project-card')) {
    const on = !q || card.dataset.search.includes(q);
    card.hidden = !on;
    if (on) shown++;
  }
  const empty = $('home-projects-empty');
  empty.hidden = shown > 0;
  empty.textContent = q ? `No projects match “${q}”.` : 'Your projects will show up here.';
}

function swatchFor(s) {
  const c = ((s && s.tokens) || {}).colors || {};
  return `linear-gradient(90deg, ${c.background || '#fff'} 0 46%, ${c.accent || '#888'} 46% 64%, ${c.text || '#111'} 64% 82%, ${c.surface || c.border || '#ddd'} 82%)`;
}

async function renderHomeSystems() {
  const host = $('home-systems');
  const sel = $('home-system');
  try {
    const list = (await api('/api/design-systems')).systems || [];
    home.systems = await Promise.all(list.map((s) => api('/api/design-systems/' + s.id).catch(() => s)));
  } catch { home.systems = []; }
  const systems = home.systems;
  const chosen = sel.value || localStorage.getItem('dh-home-system') || '';
  sel.innerHTML = '<option value="">Studio picks a direction</option>' + systems.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  sel.value = systems.some((s) => s.id === chosen) ? chosen : '';
  renderSystemChip();

  host.textContent = '';
  for (const s of systems) {
    const c = ((s.tokens || {}).colors) || {};
    const f = ((s.tokens || {}).fonts) || {};
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'system-card' + (sel.value === s.id ? ' on' : '');
    card.setAttribute('aria-pressed', String(sel.value === s.id));
    card.title = 'Use ' + s.name + ' for the next project';
    const sw = document.createElement('span');
    sw.className = 'system-swatch';
    sw.style.background = c.background || '#fff';
    sw.style.color = c.text || '#111';
    const aa = document.createElement('span');
    aa.className = 'system-aa';
    aa.textContent = 'Aa';
    aa.style.fontFamily = f.heading || 'inherit';
    const dot = document.createElement('i');
    dot.style.background = c.accent || '#888';
    const bar = document.createElement('i');
    bar.className = 'bar';
    bar.style.background = c.surface || c.background || '#eee';
    bar.style.borderColor = c.border || 'transparent';
    sw.append(aa, dot, bar);
    const name = document.createElement('strong');
    name.textContent = s.name;
    const src = document.createElement('span');
    src.textContent = { builtin: 'Built in', generated: 'Described', 'css-import': 'From CSS', 'url-import': 'From a website', 'repo-import': 'From a repo' }[s.source] || s.source || '';
    card.append(sw, name, src);
    card.onclick = () => chooseSystem(sel.value === s.id ? '' : s.id);
    host.appendChild(card);
  }
  for (const [tab, label, note] of [['url', 'From a website', 'Measure a live site'], ['repo', 'From a repo', 'Read tokens and components'], ['describe', 'Describe a brand', 'The model writes the tokens']]) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'system-card add';
    add.innerHTML = `<span class="system-swatch plus" aria-hidden="true">＋</span><strong>${label}</strong><span>${note}</span>`;
    add.onclick = () => openSystemDialog(tab);
    host.appendChild(add);
  }
}

function chooseSystem(id) {
  $('home-system').value = id;
  localStorage.setItem('dh-home-system', id);
  renderSystemChip();
  document.querySelectorAll('#home-systems .system-card:not(.add)').forEach((c, i) => {
    const on = home.systems[i] && home.systems[i].id === id;
    c.classList.toggle('on', on);
    c.setAttribute('aria-pressed', String(on));
  });
}

function renderSystemChip() {
  const id = $('home-system').value;
  const s = home.systems.find((x) => x.id === id);
  $('home-system-name').textContent = s ? s.name : 'Studio picks a direction';
  $('home-system-swatch').style.background = s ? swatchFor(s) : 'conic-gradient(from 90deg, #d9622b, #e3b23c, #3d7f6f, #3b5bdb, #d9622b)';
}

function openSystemPop() {
  const pop = $('home-system-pop');
  pop.textContent = '';
  const current = $('home-system').value;
  const item = (id, name, note, bg) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(current === id));
    b.className = current === id ? 'on' : '';
    b.innerHTML = `<span class="ds-chip-swatch"></span><span><strong></strong><span></span></span>`;
    b.querySelector('.ds-chip-swatch').style.background = bg;
    b.querySelector('strong').textContent = name;
    b.querySelector('span span').textContent = note;
    b.onclick = () => { chooseSystem(id); closeSystemPop(); };
    pop.appendChild(b);
  };
  item('', 'Studio picks a direction', 'Inferred from the brief', 'conic-gradient(from 90deg, #d9622b, #e3b23c, #3d7f6f, #3b5bdb, #d9622b)');
  for (const s of home.systems) item(s.id, s.name, ((s.tokens || {}).fonts || {}).heading ? String(s.tokens.fonts.heading).split(',')[0].replace(/["']/g, '') : '', swatchFor(s));
  const imp = document.createElement('button');
  imp.type = 'button';
  imp.className = 'ds-import';
  imp.textContent = 'Import a design system…';
  imp.onclick = () => { closeSystemPop(); openSystemDialog('url'); };
  pop.appendChild(imp);
  pop.classList.remove('hidden');
  $('home-system-chip').setAttribute('aria-expanded', 'true');
}
function closeSystemPop() {
  $('home-system-pop').classList.add('hidden');
  $('home-system-chip').setAttribute('aria-expanded', 'false');
}

/* Harness chip: the installed runtime that does generation, fixes and reviews. */
function renderModelChip() {
  const cfg = state.config || {};
  const label = $('home-model-chip').querySelector('small');
  const a = cfg.driver ? (typeof adapters !== 'undefined' ? adapters : []).find((x) => x.id === cfg.driver) : null;
  if (a && a.available) {
    label.textContent = 'Agent';
    $('home-model-name').textContent = a.name;
  } else if (a) {
    label.textContent = 'Not connected';
    $('home-model-name').textContent = a.name + ' (offline)';
  } else if (cfg.driver) {
    label.textContent = 'Harness';
    $('home-model-name').textContent = cfg.driver;
  } else {
    label.textContent = 'Not connected';
    $('home-model-name').textContent = 'Connect';
  }
}

/* Called by the design-system dialog after it creates one. */
function onSystemsChanged(system) {
  if (document.documentElement.dataset.view === 'home' && system) {
    localStorage.setItem('dh-home-system', system.id);
    $('home-system').value = system.id;
    renderHomeSystems();
  }
}

function renderTemplates() {
  const grid = $('tpl-grid');
  grid.textContent = '';
  for (const [type, label, note, glyph] of TEMPLATES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'type-pill tpl' + (type ? '' : ' blank') + (home.type === type ? ' on' : '');
    if (type) b.dataset.type = type;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(home.type === type));
    b.innerHTML = `<svg class="tpl-glyph" viewBox="0 0 48 44" aria-hidden="true">${glyph}</svg><strong>${label}</strong><span>${note}</span>`;
    b.onclick = () => setHomeType(type);
    grid.appendChild(b);
  }
}

function setHomeType(type) {
  home.type = type || null;
  document.querySelectorAll('#tpl-grid .tpl').forEach((p) => {
    const on = (p.dataset.type || null) === home.type;
    p.classList.toggle('on', on);
    p.setAttribute('aria-checked', String(on));
  });
}

function renderHomeTray() {
  const tray = $('home-attach-tray');
  tray.textContent = '';
  tray.classList.toggle('hidden', !home.files.length);
  home.files.forEach((file, i) => {
    const chip = document.createElement('div');
    chip.className = 'attach-chip ready';
    if (/^image\//.test(file.type)) {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(file);
      img.onload = () => URL.revokeObjectURL(img.src);
      img.alt = '';
      chip.appendChild(img);
    } else {
      const tag = document.createElement('span');
      tag.className = 'attach-ext';
      tag.textContent = (file.name.split('.').pop() || 'doc').slice(0, 4).toUpperCase();
      chip.appendChild(tag);
    }
    const label = document.createElement('span');
    label.className = 'attach-label';
    label.innerHTML = '<span class="attach-name"></span><span class="attach-meta"></span>';
    label.firstChild.textContent = file.name;
    label.lastChild.textContent = fmtSize(file.size);
    chip.appendChild(label);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'attach-remove';
    x.textContent = '×';
    x.setAttribute('aria-label', 'Remove ' + file.name);
    x.onclick = () => { home.files.splice(i, 1); renderHomeTray(); };
    chip.appendChild(x);
    tray.appendChild(chip);
  });
}

function addHomeFiles(list) {
  for (const f of list || []) {
    const tooBig = sizeProblem(f);
    if (tooBig) { alert(`${f.name}: ${tooBig}.`); continue; }
    home.files.push(f);
  }
  renderHomeTray();
}

/** Start a project from the home card and hand over to the workspace. */
async function startFromHome(e) {
  if (e) e.preventDefault();
  const brief = $('home-input').value.trim() || (home.files.length ? 'Use the attached files.' : '');
  if (!brief) { $('home-input').focus(); return; }
  if (!state.config || !state.config.driver) { openSetup(); return; }
  const btn = $('home-start');
  btn.disabled = true;
  try {
    const systemId = $('home-system').value || null;
    const project = await api('/api/projects', { name: brief.slice(0, 60), designSystemId: systemId });
    const files = home.files.slice();
    home.files = [];
    $('home-input').value = '';
    renderHomeTray();
    // Open first, then set the address without a hashchange: a second open
    // racing this one would wipe the chat the brief is about to land in.
    await openProject({ id: project.id });
    history.pushState(null, '', '#/p/' + project.id);
    setAppView('project');
    if (systemId && $('design-system')) $('design-system').value = systemId;
    state.type = home.type;
    state.variants = home.variants;
    $('btn-variants').classList.toggle('active', home.variants > 1);
    $('btn-variants').setAttribute('aria-pressed', String(home.variants > 1));
    if (files.length) await attachFiles(files);
    $('composer-input').value = brief;
    $('btn-send').click();
  } catch (err) {
    addMsg('error', 'Could not start: ' + err.message);
  }
  btn.disabled = false;
}

function setLib(which) {
  home.lib = which;
  for (const b of document.querySelectorAll('.lib-tab')) {
    const on = b.dataset.lib === which;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  $('lib-projects').hidden = which !== 'projects';
  $('lib-systems').hidden = which !== 'systems';
  $('lib-search').closest('.lib-search').hidden = which !== 'projects';
  document.querySelector('.lib-view').hidden = which !== 'projects';
}

function setLayout(layout) {
  home.layout = layout;
  localStorage.setItem('dh-lib-layout', layout);
  $('lib-grid').classList.toggle('on', layout === 'grid');
  $('lib-list').classList.toggle('on', layout === 'list');
  $('lib-grid').setAttribute('aria-checked', String(layout === 'grid'));
  $('lib-list').setAttribute('aria-checked', String(layout === 'list'));
  drawProjects();
}

$('home-composer').addEventListener('submit', startFromHome);
$('home-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); startFromHome(); }
});
$('home-input').addEventListener('paste', (e) => {
  const files = e.clipboardData && e.clipboardData.files;
  if (files && files.length) { e.preventDefault(); addHomeFiles(files); }
});
$('home-attach').onclick = () => {
  const input = $('attach-input');
  input.dataset.target = 'home';
  input.click();
};
$('home-variants').onclick = () => {
  home.variants = home.variants > 1 ? 1 : 3;
  $('home-variants').classList.toggle('active', home.variants > 1);
  $('home-variants').setAttribute('aria-pressed', String(home.variants > 1));
};
$('home-system-chip').onclick = (e) => {
  e.stopPropagation();
  if ($('home-system-pop').classList.contains('hidden')) openSystemPop(); else closeSystemPop();
};
document.addEventListener('click', (e) => { if (!e.target.closest('.chip-wrap')) closeSystemPop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSystemPop(); });
$('home-model-chip').onclick = () => openSetup();
$('tpl-toggle').onclick = () => {
  const open = $('tpl-toggle').getAttribute('aria-expanded') !== 'true';
  $('tpl-toggle').setAttribute('aria-expanded', String(open));
  $('tpl-grid').hidden = !open;
};
for (const b of document.querySelectorAll('.lib-tab')) b.onclick = () => setLib(b.dataset.lib);
$('lib-search').addEventListener('input', filterProjects);
$('lib-grid').onclick = () => setLayout('grid');
$('lib-list').onclick = () => setLayout('list');
{
  const zone = $('home-composer');
  zone.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); zone.classList.add('drop-target'); } });
  zone.addEventListener('dragleave', () => zone.classList.remove('drop-target'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('drop-target'); addHomeFiles(e.dataTransfer.files); });
}

renderTemplates();
renderExamples();
setLayout(home.layout);
window.addEventListener('hashchange', onRoute);
