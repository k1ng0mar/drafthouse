'use strict';
/*
 * Project attachments: images and documents the user hands the studio.
 *
 * Files live in data/projects/<id>/attachments/<aid>.<ext>, with extracted
 * document text beside them as <aid>.txt. The project keeps the metadata.
 *
 * Designs reference images by a short studio URL
 * (/api/projects/<pid>/attachments/<aid>) so the HTML the model edits stays
 * small. Anything that leaves the studio, or is rendered outside the canvas
 * (gate, critic, PDF, PPTX), gets the images inlined as data URLs first.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const extract = require('./extract');

const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_DOC = 15 * 1024 * 1024;
const MAX_PER_PROJECT = 40;
/** Images sent to the model per turn, and the largest one worth sending. */
const MAX_VISION_IMAGES = 4;
const MAX_VISION_BYTES = 5 * 1024 * 1024;
/** Document text per turn, across all attached documents. */
const MAX_TURN_TEXT = 80000;

function dir(pid) {
  return path.join(store.projectDir(pid), 'attachments');
}

function fileFor(pid, a) {
  return path.join(dir(pid), `${a.id}.${a.ext}`);
}

function urlFor(pid, aid) {
  return `/api/projects/${pid}/attachments/${aid}`;
}

function list(project) {
  return project.attachments || [];
}

function get(project, aid) {
  return list(project).find((a) => a.id === aid) || null;
}

/** Store one upload. Throws with a user-facing message when it can't be used. */
function add(project, { name, data }) {
  const clean = String(name || 'file').replace(/[\\/\0]/g, '_').slice(0, 120);
  const kind = extract.classify(clean);
  if (!kind) throw new Error(`${clean}: unsupported file type. Attach images (PNG, JPG, WebP, GIF, SVG), Office files (DOCX, PPTX, XLSX) or text (TXT, MD, CSV, JSON, HTML).`);
  if (!Buffer.isBuffer(data) || !data.length) throw new Error(`${clean}: the file is empty`);
  const limit = kind.kind === 'image' ? MAX_IMAGE : MAX_DOC;
  if (data.length > limit) throw new Error(`${clean}: ${(data.length / 1048576).toFixed(1)} MB is over the ${limit / 1048576} MB limit`);
  if (list(project).length >= MAX_PER_PROJECT) throw new Error(`A project holds at most ${MAX_PER_PROJECT} attachments. Remove some in the Assets tab first.`);

  const meta = {
    id: 'at_' + crypto.randomBytes(5).toString('hex'),
    name: clean,
    kind: kind.kind,
    ext: kind.ext,
    mime: kind.mime,
    size: data.length,
    added: new Date().toISOString(),
  };
  let text = null;
  if (kind.kind === 'image') {
    const size = extract.imageSize(data, kind.ext);
    if (size) { meta.width = size.width; meta.height = size.height; }
    if (kind.ext === 'svg' && svgIsActive(data)) {
      throw new Error(`${clean}: SVG files with scripts, event handlers, embedded HTML or javascript: links are not accepted`);
    }
  } else {
    const doc = extract.documentText(data, clean);
    if (!doc.text) throw new Error(`${clean}: no readable text found`);
    text = doc.text;
    meta.chars = doc.chars;
    meta.truncated = doc.truncated;
  }
  fs.mkdirSync(dir(project.id), { recursive: true });
  fs.writeFileSync(fileFor(project.id, meta), data);
  if (text != null) fs.writeFileSync(path.join(dir(project.id), `${meta.id}.txt`), text);
  project.attachments = [...list(project), meta];
  return meta;
}

/**
 * Does an SVG carry anything that can run? Served attachments are sandboxed
 * by CSP, but SVGs also land as files in ZIP exports, where they would run if
 * opened from disk. Decodes UTF-16 by BOM and entity-encoded letters before
 * looking, so `&#x6a;avascript:` and UTF-16 files are caught too.
 */
function svgIsActive(buf) {
  let text;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.slice(2).toString('utf16le');
  else if (buf[0] === 0xfe && buf[1] === 0xff) text = Buffer.from(buf.slice(2)).swap16().toString('utf16le');
  else text = buf.toString('utf8');
  const decoded = text
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h) => String.fromCharCode(parseInt(h, 16) & 0xffff))
    .replace(/&#(\d{1,7});?/g, (_, d) => String.fromCharCode(Number(d) & 0xffff))
    .toLowerCase();
  // Element names need their boundary, so check them before squeezing spaces;
  // schemes and handlers are checked squeezed, so "java script:" is caught.
  if (/<\s*(script|foreignobject|iframe|embed|object|handler)\b/.test(decoded)) return true;
  if (/\son[a-z]+\s*=/.test(decoded)) return true;
  // <set>/<animate> can write an event handler or a link at runtime.
  if (/attributename\s*=\s*["']?\s*(on[a-z]+|href|xlink:href)\b/.test(decoded)) return true;
  const flat = decoded.replace(/[\s\u0000]+/g, '');
  return /javascript:|vbscript:|data:text\/html/.test(flat);
}

function remove(project, aid) {
  const a = get(project, aid);
  if (!a) return false;
  for (const f of [fileFor(project.id, a), path.join(dir(project.id), `${a.id}.txt`)]) {
    try { fs.unlinkSync(f); } catch { /* already gone */ }
  }
  project.attachments = list(project).filter((x) => x.id !== aid);
  return true;
}

function readFile(project, a) {
  return fs.readFileSync(fileFor(project.id, a));
}

function readText(project, a) {
  try { return fs.readFileSync(path.join(dir(project.id), `${a.id}.txt`), 'utf8'); } catch { return ''; }
}

function dataUrl(project, a) {
  return `data:${a.mime};base64,${readFile(project, a).toString('base64')}`;
}

/** Only ids that belong to this project, in the order given. */
function pick(project, ids) {
  if (!Array.isArray(ids)) return [];
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const a = get(project, id);
    if (a) { out.push(a); seen.add(id); }
  }
  return out;
}

/**
 * Text block for the prompt: what was attached this turn and how to use it,
 * plus every image the design may place.
 */
function promptText(project, turn) {
  const lines = [];
  if (turn.length) {
    lines.push('ATTACHMENTS — the user attached these files to this message.');
    let budget = MAX_TURN_TEXT;
    turn.forEach((a, i) => {
      const n = i + 1;
      if (a.kind === 'image') {
        const dims = a.width ? ` ${a.width}×${a.height}px` : '';
        lines.push(`${n}. ${a.name} — image${dims}. Its pixels are attached below.`);
        lines.push(`   Decide from what it shows and what the user says: a logo, product photo or brand graphic goes INTO the design as <img src="${urlFor(project.id, a.id)}" alt="…"> (exact src, never a data URL, never another path). A screenshot or mockup is a reference: match its layout, hierarchy, spacing and style, and do not embed it.`);
      } else {
        let text = readText(project, a);
        const cut = text.length > budget;
        if (cut) text = text.slice(0, Math.max(0, budget));
        budget -= text.length;
        lines.push(`${n}. ${a.name} — document${a.truncated || cut ? ' (truncated)' : ''}. Use its facts, names, numbers and structure as the content source. Do not invent facts it does not contain.`);
        lines.push('<<<DOCUMENT');
        lines.push(text || '(no text left in the budget for this turn)');
        lines.push('DOCUMENT>>>');
      }
    });
  }
  const images = list(project).filter((a) => a.kind === 'image' && !turn.includes(a));
  if (images.length) {
    lines.push('PROJECT IMAGES — attached earlier, available to place in the design with these exact src values:');
    for (const a of images) lines.push(`- ${a.name}${a.width ? ` (${a.width}×${a.height}px)` : ''}: ${urlFor(project.id, a.id)}`);
  }
  return lines.join('\n');
}

/** OpenAI-style image parts for this turn's images. SVG goes as text instead. */
function visionParts(project, turn) {
  const parts = [];
  for (const a of turn) {
    if (a.kind !== 'image') continue;
    if (parts.length >= MAX_VISION_IMAGES) break;
    if (a.ext === 'svg') {
      let src = '';
      try { src = readFile(project, a).toString('utf8'); } catch { continue; }
      if (src.length < 20000) parts.push({ type: 'text', text: `SVG source of ${a.name}:\n${src}` });
      continue;
    }
    if (a.size > MAX_VISION_BYTES) continue;
    // A file removed from disk behind the studio's back is skipped, not fatal.
    let url;
    try { url = dataUrl(project, a); } catch { continue; }
    parts.push({ type: 'image_url', image_url: { url } });
  }
  return parts;
}

/**
 * Fold attachments into the last user message of a prompt. Returns a new
 * messages array; the content becomes [text, ...images] when images are sent.
 */
function attach(messages, project, ids) {
  const turn = pick(project, ids);
  const text = promptText(project, turn);
  if (!text) return messages;
  const out = messages.slice();
  let i = out.length - 1;
  while (i >= 0 && out[i].role !== 'user') i--;
  if (i < 0) return messages;
  const base = typeof out[i].content === 'string' ? out[i].content : '';
  const parts = visionParts(project, turn);
  const combined = `${text}\n\n${base}`;
  out[i] = { ...out[i], content: parts.length ? [{ type: 'text', text: combined }, ...parts] : combined };
  return out;
}

const URL_RE = /\/api\/projects\/([\w-]+)\/attachments\/(at_[0-9a-f]+)/g;

/** Replace studio attachment URLs with data URLs so the HTML stands alone. */
function inline(html, project) {
  if (!html || !project) return html;
  const cache = new Map();
  return html.replace(URL_RE, (m, pid, aid) => {
    if (pid !== project.id) return m;
    if (cache.has(aid)) return cache.get(aid);
    const a = get(project, aid);
    let v = m;
    if (a) { try { v = dataUrl(project, a); } catch { v = m; } }
    cache.set(aid, v);
    return v;
  });
}

/** Rewrite attachment URLs to relative files for a folder export. */
function relink(html, project, prefix = 'assets/') {
  const used = new Map();
  const out = html.replace(URL_RE, (m, pid, aid) => {
    if (pid !== project.id) return m;
    const a = get(project, aid);
    if (!a) return m;
    const file = `${prefix}${a.id}-${a.name.replace(/[^\w.-]+/g, '_')}`;
    used.set(a.id, { a, file });
    return file;
  });
  return { html: out, files: [...used.values()] };
}

/** Copy this turn's files into a harness sandbox; returns relative names. */
function copyInto(project, ids, destDir) {
  const out = [];
  const sub = path.join(destDir, 'attachments');
  for (const a of pick(project, ids)) {
    fs.mkdirSync(sub, { recursive: true });
    // The id keeps two uploads called logo.png apart.
    const name = `${a.id}-${a.name.replace(/[^\w.-]+/g, '_')}`;
    fs.writeFileSync(path.join(sub, name), readFile(project, a));
    out.push({ a, rel: `attachments/${name}` });
  }
  return out;
}

module.exports = {
  add, remove, list, get, pick, readFile, readText, dataUrl, urlFor,
  promptText, visionParts, attach, inline, relink, copyInto,
  MAX_IMAGE, MAX_DOC,
};
