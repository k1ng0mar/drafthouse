'use strict';
/* Attachments: files the user hands the model with the next message.
 * Images reach the model as pixels and can be placed in the design; documents
 * reach it as text. Uploads land on the project, so a new conversation creates
 * its project first. */

/** Matches the server: images up to 10 MB, documents up to 15 MB. */
const ATTACH_MAX = 15 * 1024 * 1024;
const IMAGE_MAX = 10 * 1024 * 1024;
const isImageFile = (f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|svg)$/i.test(f.name || '');
function sizeProblem(f) {
  const max = isImageFile(f) ? IMAGE_MAX : ATTACH_MAX;
  return f.size > max ? `${fmtSize(f.size)} is over the ${max / 1048576} MB limit for ${isImageFile(f) ? 'images' : 'documents'}` : null;
}
const attachState = { pending: [] };

async function ensureProject() {
  if (state.project && state.project.id) return state.project;
  const p = await api('/api/projects', { name: 'Untitled design', designSystemId: currentSystemId() });
  state.project = p;
  return p;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('could not read the file'));
    r.readAsDataURL(file);
  });
}

function fmtSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return Math.round(n / 1024) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

async function attachFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  let project;
  try { project = await ensureProject(); }
  catch (e) { addMsg('error', 'Could not start a project for the upload: ' + e.message); return; }
  for (const file of files) {
    const isImage = /^image\//.test(file.type);
    const item = {
      name: file.name || (isImage ? 'pasted-image.png' : 'file'),
      kind: isImage ? 'image' : 'doc',
      size: file.size,
      status: 'uploading',
      preview: isImage ? URL.createObjectURL(file) : null,
    };
    attachState.pending.push(item);
    renderTray();
    try {
      const tooBig = sizeProblem(file);
      if (tooBig) throw new Error(tooBig);
      const data = await fileToBase64(file);
      const r = await api(`/api/projects/${project.id}/attachments`, { files: [{ name: item.name, data }] });
      if (!r.attachments || !r.attachments[0]) throw new Error((r.errors && r.errors[0] && r.errors[0].error) || 'upload failed');
      Object.assign(item, r.attachments[0], { status: 'ready' });
    } catch (e) {
      item.status = 'error';
      item.error = e.message;
    }
    renderTray();
  }
}

function renderTray() {
  const tray = $('attach-tray');
  tray.textContent = '';
  tray.classList.toggle('hidden', !attachState.pending.length);
  for (const item of attachState.pending) {
    const chip = document.createElement('div');
    chip.className = 'attach-chip ' + item.status;
    chip.title = item.status === 'error' ? item.error : item.name;
    if (item.kind === 'image' && (item.preview || item.id)) {
      const img = document.createElement('img');
      img.src = item.preview || `/api/projects/${state.project.id}/attachments/${item.id}`;
      img.alt = '';
      chip.appendChild(img);
    } else {
      const tag = document.createElement('span');
      tag.className = 'attach-ext';
      tag.textContent = (item.name.split('.').pop() || 'doc').slice(0, 4).toUpperCase();
      chip.appendChild(tag);
    }
    const label = document.createElement('span');
    label.className = 'attach-label';
    const name = document.createElement('span');
    name.className = 'attach-name';
    name.textContent = item.name;
    const meta = document.createElement('span');
    meta.className = 'attach-meta';
    meta.textContent = item.status === 'uploading' ? 'uploading…'
      : item.status === 'error' ? item.error
      : item.width ? `${item.width}×${item.height}` : item.chars ? `${item.chars.toLocaleString()} chars${item.truncated ? ', truncated' : ''}` : fmtSize(item.size);
    label.append(name, meta);
    chip.appendChild(label);
    const x = document.createElement('button');
    x.className = 'attach-remove';
    x.type = 'button';
    x.textContent = '×';
    x.title = 'Remove ' + item.name;
    x.setAttribute('aria-label', 'Remove ' + item.name);
    x.onclick = () => {
      attachState.pending = attachState.pending.filter((p) => p !== item);
      if (item.preview) URL.revokeObjectURL(item.preview);
      // Never sent, so it is not part of the design: drop it from the project too.
      if (item.id && state.project) api(`/api/projects/${state.project.id}/attachments/${item.id}`, null, 'DELETE').catch(() => {});
      renderTray();
    };
    chip.appendChild(x);
    tray.appendChild(chip);
  }
}

function attachmentsBusy() {
  return attachState.pending.some((p) => p.status === 'uploading');
}

function hasReadyAttachments() {
  return attachState.pending.some((p) => p.status === 'ready');
}

/** Ready attachments for the message being sent; clears the tray. */
function takeAttachments() {
  const ready = attachState.pending.filter((p) => p.status === 'ready');
  for (const p of attachState.pending) if (p.preview) URL.revokeObjectURL(p.preview);
  attachState.pending = [];
  renderTray();
  return { ids: ready.map((p) => p.id), names: ready.map((p) => p.name) };
}

$('btn-attach').onclick = () => $('attach-input').click();
$('attach-input').onchange = () => {
  const input = $('attach-input');
  // The home composer holds files until a project exists; the workspace uploads at once.
  if (input.dataset.target === 'home' && typeof addHomeFiles === 'function') addHomeFiles(input.files);
  else attachFiles(input.files);
  input.dataset.target = '';
  input.value = '';
};
$('btn-attach').addEventListener('click', () => { $('attach-input').dataset.target = ''; }, true);
$('composer-input').addEventListener('paste', (e) => {
  const files = e.clipboardData && e.clipboardData.files;
  if (files && files.length) {
    e.preventDefault();
    attachFiles(files);
  }
});
{
  const zone = $('rail');
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  zone.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; depth++; zone.classList.add('drop-target'); });
  zone.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('drop-target'); });
  zone.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  zone.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove('drop-target');
    attachFiles(e.dataTransfer.files);
  });
}

/* Assets tab: every file on the project. */
async function renderProjectFiles(host) {
  host.textContent = '';
  if (!state.project || !state.project.id) return;
  let list = [];
  try { list = (await api(`/api/projects/${state.project.id}/attachments`)).attachments || []; } catch { return; }
  const h = document.createElement('h3');
  h.className = 'assets-h';
  h.textContent = 'Files';
  host.appendChild(h);
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'assets-empty';
    p.textContent = 'No files yet. Attach screenshots, logos or documents from the Assistant.';
    host.appendChild(p);
    return;
  }
  const grid = document.createElement('div');
  grid.className = 'asset-files';
  for (const a of list) {
    const card = document.createElement('figure');
    card.className = 'asset-file';
    if (a.kind === 'image') {
      const img = document.createElement('img');
      img.src = `/api/projects/${state.project.id}/attachments/${a.id}`;
      img.alt = a.name;
      img.loading = 'lazy';
      card.appendChild(img);
    } else {
      const tag = document.createElement('span');
      tag.className = 'attach-ext big';
      tag.textContent = a.ext.toUpperCase();
      card.appendChild(tag);
    }
    const cap = document.createElement('figcaption');
    const name = document.createElement('span');
    name.textContent = a.name;
    name.title = a.name;
    const del = document.createElement('button');
    del.className = 'attach-remove';
    del.textContent = '×';
    del.title = 'Delete ' + a.name + ' from the project';
    del.setAttribute('aria-label', 'Delete ' + a.name);
    del.onclick = async () => {
      if (!confirm(`Delete ${a.name}? Designs that show it will lose the image.`)) return;
      await api(`/api/projects/${state.project.id}/attachments/${a.id}`, null, 'DELETE').catch((e) => addMsg('error', e.message));
      renderProjectFiles(host);
    };
    cap.append(name, del);
    card.appendChild(cap);
    grid.appendChild(card);
  }
  host.appendChild(grid);
}
