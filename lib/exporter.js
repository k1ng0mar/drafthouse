'use strict';
/*
 * Exports beyond plain HTML: PDF, PPTX and a ZIP folder.
 *
 * Every format starts from the same standalone document the HTML export
 * produces (props applied, slider and knob values baked in, attachments
 * inlined), so what you download matches the canvas.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const pptx = require('./pptx');
const zip = require('./zip');
const attachments = require('./attachments');
const handoff = require('./handoff');

const RENDER = path.join(__dirname, '..', 'scripts', 'export-render.mjs');

function render(job, timeoutMs = 180000) {
  return new Promise((resolve) => {
    let dir;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-export-'));
      fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ ...job, out: dir }));
    } catch (e) {
      if (dir) cleanup(dir);
      return resolve({ ok: false, why: 'could not prepare the render: ' + e.message, dir: null });
    }
    const jobFile = path.join(dir, 'job.json');
    const child = spawn(process.execPath, [RENDER, jobFile], { timeout: timeoutMs });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => resolve({ ok: false, why: e.message, dir }));
    child.on('close', () => {
      try { resolve({ ...JSON.parse(out.trim().split('\n').pop()), dir }); }
      catch { resolve({ ok: false, why: (err || 'renderer returned nothing').slice(0, 300), dir }); }
    });
  });
}

function cleanup(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

function slug(s) {
  return String(s || 'design').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'design';
}

/** PDF of one artboard. Returns a Buffer. */
async function pdf(html, type) {
  const r = await render({ html, mode: 'pdf', type });
  try {
    if (!r.ok) throw new Error('PDF render failed: ' + r.why);
    return fs.readFileSync(r.file);
  } finally { cleanup(r.dir); }
}

/**
 * PPTX from one or more artboards. Slide decks split into their frames; any
 * other artboard becomes one slide of its first 1920×1080 view.
 */
async function deck(docs, title) {
  const slides = [];
  let detected = 0;
  for (const d of docs) {
    const r = await render({ html: d.html, mode: 'slides', type: d.type });
    try {
      if (!r.ok) throw new Error(`Slide render failed for ${d.name}: ${r.why}`);
      detected += r.detected || 0;
      for (const s of r.slides) slides.push({ image: fs.readFileSync(s.file), imageExt: 'jpeg', boxes: s.boxes });
    } finally { cleanup(r.dir); }
  }
  return { buffer: pptx.build(slides, { title }), slides: slides.length, detected };
}

/**
 * ZIP folder: every artboard as its own HTML file with images as real files,
 * an index that tabs between them, HANDOFF.md and DESIGN.md.
 */
function folder(project, docs, indexHtml) {
  const entries = [];
  const assets = new Map();
  // index and handoff are generated below; a screen may not take those names.
  const names = new Set(['index', 'handoff', 'design']);
  for (const d of docs) {
    const stem = slug(d.name);
    let base = stem;
    for (let n = 2; names.has(base); n++) base = `${stem}-${n}`;
    names.add(base);
    const { html, files } = attachments.relink(d.html, project, 'assets/');
    for (const f of files) assets.set(f.file, f.a);
    entries.push({ name: `${base}.html`, data: html });
  }
  for (const [file, a] of assets) {
    try { entries.push({ name: file, data: attachments.readFile(project, a), store: true }); } catch {}
  }
  if (indexHtml && docs.length > 1) entries.push({ name: 'index.html', data: attachments.inline(indexHtml, project) });
  try { entries.push({ name: 'HANDOFF.md', data: handoff.build(project) }); } catch {}
  try { entries.push({ name: 'DESIGN.md', data: require('./designmd').forProject(project) }); } catch {}
  return zip.write(entries);
}

module.exports = { pdf, deck, folder, slug, render };
