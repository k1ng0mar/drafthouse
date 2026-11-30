'use strict';
/* Settings + design-system dialogs. Extends app.js (shares $, esc, api, state). */

/* ---------- settings ---------- */
function openSettings() {
  $('photos-on').checked = state.config.photos !== false;
  $('settings-dialog').showModal();
}

$('settings-cancel').onclick = () => $('settings-dialog').close();

$('settings-save').onclick = async () => {
  try {
    state.config = await api('/api/config', { photos: $('photos-on').checked });
    $('settings-dialog').close();
    updateBadge();
    addMsg('system-note', 'Settings saved.');
  } catch (e) {
    addMsg('error', 'Save failed: ' + e.message);
  }
};

$('btn-settings').onclick = openSettings;

/* ---------- design systems ---------- */
const DS_TABS = ['url', 'repo', 'describe', 'import'];
function showDsTab(name) {
  document.querySelectorAll('#system-dialog .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  for (const t of DS_TABS) $('tab-' + t).classList.toggle('hidden', t !== name);
  $('ds-status').textContent = '';
}
document.querySelectorAll('#system-dialog .tab').forEach((tab) => { tab.onclick = () => showDsTab(tab.dataset.tab); });

/** Create a system, make it active, and show what came out of it. */
async function createSystem(btn, busyLabel, body, done) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = busyLabel;
  $('ds-status').className = 'ds-status';
  $('ds-status').textContent = '';
  try {
    const system = await api('/api/design-systems', body);
    await loadSystems();
    if ($('design-system')) $('design-system').value = system.id;
    if (state.project && state.project.id) {
      state.project.designSystemId = system.id;
      await api('/api/projects/' + state.project.id, { designSystemId: system.id });
    }
    const c = (system.tokens || {}).colors || {};
    const fixes = ((system.origin || {}).contrastFixes || []).length;
    addMsg('system-note', `Design system “${system.name}” is active: ground ${c.background}, text ${c.text}, accent ${c.accent}${fixes ? `, ${fixes} colour${fixes === 1 ? '' : 's'} adjusted for contrast` : ''}. See it in the Assets tab.`);
    if (typeof onSystemsChanged === 'function') onSystemsChanged(system);
    $('system-dialog').close();
    if (done) done();
  } catch (e) {
    $('ds-status').className = 'ds-status error';
    $('ds-status').textContent = e.message;
  }
  btn.disabled = false;
  btn.textContent = label;
}

$('ds-from-url').onclick = () => {
  const url = $('ds-url').value.trim();
  if (!url) return $('ds-url').focus();
  createSystem($('ds-from-url'), 'Measuring the site…', { url: /^https?:\/\//i.test(url) ? url : 'https://' + url, name: $('ds-url-name').value.trim() || undefined },
    () => { $('ds-url').value = ''; $('ds-url-name').value = ''; });
};
$('ds-from-repo').onclick = () => {
  const repo = $('ds-repo').value.trim();
  if (!repo) return $('ds-repo').focus();
  createSystem($('ds-from-repo'), 'Reading the repo…', { repo, name: $('ds-repo-name').value.trim() || undefined },
    () => { $('ds-repo').value = ''; $('ds-repo-name').value = ''; });
};
$('ds-generate').onclick = () => {
  const description = $('ds-desc').value.trim();
  if (!description) return $('ds-desc').focus();
  createSystem($('ds-generate'), 'Generating…', { name: $('ds-name').value.trim(), description },
    () => { $('ds-name').value = ''; $('ds-desc').value = ''; });
};
$('ds-import').onclick = () => {
  const css = $('ds-css').value;
  if (!css.trim()) return $('ds-css').focus();
  createSystem($('ds-import'), 'Extracting…', { name: $('ds-css-name').value.trim(), css },
    () => { $('ds-css-name').value = ''; $('ds-css').value = ''; });
};

function openSystemDialog(tab) {
  showDsTab(tab || 'url');
  $('system-dialog').showModal();
}

$('system-close').onclick = () => $('system-dialog').close();
$('btn-new-system').onclick = () => openSystemDialog();

/* Re-run the first-run setup screen. */
$('btn-rerun-setup').onclick = () => {
  $('settings-dialog').close();
  openSetup();
};
