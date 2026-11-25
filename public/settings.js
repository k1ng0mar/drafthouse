'use strict';
/* Settings + design-system dialogs. Extends app.js (shares $, esc, api, state). */

/* ---------- model providers ---------- */
function providerCard(p) {
  const card = document.createElement('div');
  card.className = 'provider-card';
  card.innerHTML = `
    <input class="p-name" placeholder="Name" value="${esc(p.name || '')}">
    <input class="p-base" placeholder="Base URL (https://…/v1)" value="${esc(p.baseUrl || '')}">
    <input class="p-key" type="password" placeholder="API key (leave masked to keep)" value="${esc(p.apiKey || '')}">
    <input class="p-model" placeholder="Model id" value="${esc(p.model || '')}">
    <input class="p-tokens" placeholder="Max tokens (optional)" value="${esc(p.maxTokens || '')}" style="width:110px">
    <select class="p-tokenparam" title="Token parameter name some endpoints require" style="width:190px">
      <option value="" ${!p.tokenParam ? 'selected' : ''}>token param: auto (max_tokens)</option>
      <option value="max_tokens" ${p.tokenParam === 'max_tokens' ? 'selected' : ''}>max_tokens</option>
      <option value="max_completion_tokens" ${p.tokenParam === 'max_completion_tokens' ? 'selected' : ''}>max_completion_tokens</option>
    </select>
    <label style="display:flex;gap:4px;align-items:center;font-size:.8rem">
      <input type="radio" name="active-provider" ${p.id === state.config.active ? 'checked' : ''}> active
    </label>
    <button class="ghost test">Test</button>
    <button class="ghost del" title="Remove">✕</button>
    <div class="p-status" style="grid-column:1/4;font-size:.78rem;color:var(--muted)"></div>`;
  card.querySelector('.test').onclick = async () => {
    const st = card.querySelector('.p-status');
    st.textContent = 'Testing…';
    const r = await api('/api/config/test', {
      baseUrl: card.querySelector('.p-base').value.trim(),
      apiKey: card.querySelector('.p-key').value.trim(),
    }).catch((e) => ({ ok: false, error: e.message }));
    st.textContent = r.ok
      ? '✓ ' + r.models.length + ' models: ' + r.models.slice(0, 5).join(', ')
      : '✗ ' + r.error;
    if (r.ok) {
      const modelInput = card.querySelector('.p-model');
      if (!modelInput.value.trim() && r.models.length) modelInput.value = r.models[0];
    }
  };
  card.querySelector('.del').onclick = () => card.remove();
  card.dataset.id = p.id || '';
  return card;
}

function openSettings() {
  const list = $('provider-list');
  list.innerHTML = '';
  for (const p of state.config.providers || []) list.appendChild(providerCard(p));
  if (!(state.config.providers || []).length) list.appendChild(providerCard({}));
  $('review-model').value = state.config.reviewModel || '';
  $('photos-on').checked = state.config.photos !== false;
  $('settings-dialog').showModal();
}

$('btn-add-provider').onclick = () => $('provider-list').appendChild(providerCard({ id: 'p' + Date.now() }));

$('settings-cancel').onclick = () => $('settings-dialog').close();

$('settings-save').onclick = async () => {
  const providers = [];
  let active = null;
  for (const card of $('provider-list').children) {
    const name = card.querySelector('.p-name').value.trim() || 'Provider';
    const baseUrl = card.querySelector('.p-base').value.trim();
    if (!baseUrl) continue;
    const id = card.dataset.id || 'p' + Date.now() + Math.random().toString(36).slice(2, 5);
    if (card.querySelector('input[type=radio]').checked) active = id;
    providers.push({
      id, name, baseUrl,
      apiKey: card.querySelector('.p-key').value,
      model: card.querySelector('.p-model').value.trim() || 'default',
      maxTokens: Number(card.querySelector('.p-tokens').value.trim()) || undefined,
      tokenParam: card.querySelector('.p-tokenparam').value || undefined,
    });
  }
  try {
    state.config = await api('/api/config', { providers, active: active || undefined, reviewModel: $('review-model').value.trim() || null, photos: $('photos-on').checked });
    if ((state.config.keysDropped || []).length) {
      addMsg('system-note', `The base URL of ${state.config.keysDropped.join(', ')} changed, so its saved key was removed. Enter the key again for the new endpoint.`);
    }
    $('settings-dialog').close();
    updateBadge();
    addMsg('system-note', 'Model settings saved.');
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
