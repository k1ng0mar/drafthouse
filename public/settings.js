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
    state.config = await api('/api/config', { providers, active: active || undefined, reviewModel: $('review-model').value.trim() || null });
    $('settings-dialog').close();
    updateBadge();
    addMsg('system-note', 'Model settings saved.');
  } catch (e) {
    addMsg('error', 'Save failed: ' + e.message);
  }
};

$('btn-settings').onclick = openSettings;

/* ---------- design systems ---------- */
document.querySelectorAll('#system-dialog .tab').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('#system-dialog .tab').forEach((t) => t.classList.toggle('active', t === tab));
    $('tab-describe').classList.toggle('hidden', tab.dataset.tab !== 'describe');
    $('tab-import').classList.toggle('hidden', tab.dataset.tab !== 'import');
  };
});

$('ds-generate').onclick = async () => {
  const name = $('ds-name').value.trim();
  const description = $('ds-desc').value.trim();
  if (!description) return;
  const btn = $('ds-generate');
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    const system = await api('/api/design-systems', { name, description });
    await loadSystems();
    $('design-system').value = system.id;
    if (state.project) {
      state.project.designSystemId = system.id;
      await api('/api/projects/' + state.project.id, { designSystemId: system.id });
    }
    addMsg('system-note', `Design system “${system.name}” created and set as active.`);
    $('system-dialog').close();
    $('ds-name').value = ''; $('ds-desc').value = '';
  } catch (e) {
    addMsg('error', 'Design system generation failed: ' + e.message);
  }
  btn.disabled = false;
  btn.textContent = 'Generate with model';
};

$('ds-import').onclick = async () => {
  const name = $('ds-css-name').value.trim();
  const css = $('ds-css').value;
  if (!css.trim()) return;
  try {
    const system = await api('/api/design-systems', { name, css });
    await loadSystems();
    $('design-system').value = system.id;
    if (state.project) {
      state.project.designSystemId = system.id;
      await api('/api/projects/' + state.project.id, { designSystemId: system.id });
    }
    addMsg('system-note', `Imported “${system.name}” from CSS — review its tokens in Settings → data/design-systems.`);
    $('system-dialog').close();
    $('ds-css-name').value = ''; $('ds-css').value = '';
  } catch (e) {
    addMsg('error', 'Import failed: ' + e.message);
  }
};

$('system-close').onclick = () => $('system-dialog').close();
$('btn-new-system').onclick = () => $('system-dialog').showModal();

/* Re-run the first-run setup screen. */
$('btn-rerun-setup').onclick = () => {
  $('settings-dialog').close();
  openSetup();
};
