'use strict';
/* Disk persistence under data/: projects, design systems, config. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DRAFTHOUSE_DATA || path.join(__dirname, '..', 'data');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const SYSTEMS_DIR = path.join(DATA_DIR, 'design-systems');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

function ensureDirs() {
  for (const d of [DATA_DIR, PROJECTS_DIR, SYSTEMS_DIR]) fs.mkdirSync(d, { recursive: true });
}

function id() {
  return crypto.randomBytes(6).toString('hex');
}

function now() {
  return new Date().toISOString();
}

/**
 * Write a file so a crash or a failed write never leaves a half-written one:
 * write a sibling temp file, then rename over the target (atomic on POSIX).
 */
function writeAtomic(file, data, mode) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
    if (mode) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw e;
  }
}

/* ---------- config (model providers) ---------- */

function defaultConfig() {
  // Nothing is preconfigured: setup asks for a harness or a key.
  return { active: null, providers: [] };
}

/**
 * Load config.json. A missing file is a first run and gets the default.
 * Any other failure (unreadable, half-written, invalid JSON) is an error:
 * silently resetting would erase the user's providers and keys.
 */
function loadConfig() {
  ensureDirs();
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_FILE, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`Could not read ${CONFIG_FILE}: ${e.message}`);
    const cfg = defaultConfig();
    saveConfig(cfg);
    return cfg;
  }
  let cfg;
  try { cfg = JSON.parse(raw); } catch (e) {
    throw new Error(`${CONFIG_FILE} is not valid JSON (${e.message}). Fix or move the file; the studio will not overwrite it.`);
  }
  if (!cfg || typeof cfg !== 'object') throw new Error(`${CONFIG_FILE} does not hold a JSON object`);
  if (!Array.isArray(cfg.providers)) cfg.providers = [];
  return cfg;
}

function saveConfig(cfg) {
  ensureDirs();
  // Keys live here: owner-only, enforced on every write, not just on create.
  writeAtomic(CONFIG_FILE, JSON.stringify(cfg, null, 2), 0o600);
}

function activeProvider(cfg) {
  return cfg.providers.find((p) => p.id === cfg.active) || cfg.providers[0] || null;
}

function maskKey(k) {
  if (!k) return '';
  return k.length <= 8 ? '…' : k.slice(0, 4) + '…' + k.slice(-2);
}

/** Config as the browser may see it: keys masked. */
function maskConfig(cfg) {
  return {
    ...cfg,
    providers: cfg.providers.map((p) => ({ ...p, apiKey: maskKey(p.apiKey), hasKey: Boolean(p.apiKey) })),
  };
}

/* ---------- projects ---------- */

const SAFE_ID = /^[\w-]+$/;
function assertSafeId(value, kind = 'id') {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    const e = new Error(`Invalid ${kind}`);
    e.status = 400;
    throw e;
  }
  return value;
}

function projectDir(pid) {
  assertSafeId(pid, 'project id');
  return path.join(PROJECTS_DIR, pid);
}

function listProjects() {
  ensureDirs();
  let ids = [];
  try { ids = fs.readdirSync(PROJECTS_DIR); } catch { return []; }
  const out = [];
  for (const pid of ids) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, pid, 'project.json'), 'utf8'));
      out.push({
        id: p.id, name: p.name, updated: p.updated, type: p.type || null,
        designSystemId: p.designSystemId || null,
        screens: (p.artboards || []).filter((a) => a.html).length || (p.artifact && p.artifact.html ? 1 : 0),
        hasArtifact: !!(p.artifact && p.artifact.html),
      });
    } catch { /* a folder without a readable project.json is not listed */ }
  }
  return out.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}

function createProject(name, designSystemId) {
  ensureDirs();
  const pid = id();
  const project = {
    id: pid,
    name: String(name || 'Untitled design').slice(0, 120),
    designSystemId: designSystemId || null,
    created: now(),
    updated: now(),
    chat: [],          // [{role, content}]
    artifact: null,    // { html, overrides: {vars:{}, texts:{}} }
  };
  fs.mkdirSync(projectDir(pid), { recursive: true });
  writeAtomic(path.join(projectDir(pid), 'project.json'), JSON.stringify(project, null, 2));
  return project;
}

/** The project, or null when it does not exist. Corrupt files throw. */
function loadProject(pid) {
  const file = path.join(projectDir(pid), 'project.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  const project = JSON.parse(raw);
  const legacy = !Array.isArray(project.artboards) || !project.artboards.length;
  ensureArtboards(project);
  // Projects from before screens existed get theirs once, on disk, so the
  // screen id stays the same on every load (edits target it by id).
  if (legacy) saveProject(project);
  return project;
}

/* ---------- artboards ----------
   One project, many screens. project.artifact stays the ACTIVE artboard's
   html (back-compat for harness API consumers and older clients). */
function ensureArtboards(project) {
  if (!project.artboards) {
    project.artboards = [];
    if (project.artifact && project.artifact.html) {
      project.artboards.push({
        id: 'ab_' + id(), name: 'Screen 1', html: project.artifact.html,
        overrides: project.artifact.overrides || { vars: {}, texts: {} },
        gate: project.gate || null, critic: project.critic || null,
        direction: project.direction || null, updated: now(),
      });
    }
  }
  if (!project.artboards.length) {
    project.artboards.push({
      id: 'ab_' + id(), name: 'Screen 1', html: '',
      overrides: { vars: {}, texts: {} }, gate: null, critic: null,
      direction: null, updated: now(),
    });
  }
  const active = project.artboards.find((a) => a.id === project.activeArtboard);
  project.activeArtboard = (active || project.artboards[0] || {}).id || null;
  return project;
}

function activeArtboard(project) {
  ensureArtboards(project);
  return project.artboards.find((a) => a.id === project.activeArtboard) || null;
}

function addArtboard(project, name) {
  ensureArtboards(project);
  const ab = {
    id: 'ab_' + id(), name: (name || `Screen ${project.artboards.length + 1}`).slice(0, 40),
    html: '', overrides: { vars: {}, texts: {} },
    gate: null, critic: null, direction: null, updated: now(),
  };
  project.artboards.push(ab);
  project.activeArtboard = ab.id;
  return ab;
}

function saveProject(project) {
  project.updated = now();
  writeAtomic(path.join(projectDir(project.id), 'project.json'), JSON.stringify(project, null, 2));
  return project;
}

function deleteProject(pid) {
  fs.rmSync(projectDir(pid), { recursive: true, force: true });
}

/* ---------- design systems ---------- */

function listSystems() {
  ensureDirs();
  let files = [];
  try { files = fs.readdirSync(SYSTEMS_DIR); } catch { return []; }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(SYSTEMS_DIR, f), 'utf8'));
      out.push({ id: s.id, name: s.name, source: s.source || 'manual' });
    } catch { /* unreadable system files are not listed */ }
  }
  return out;
}

function saveSystem(system) {
  ensureDirs();
  system.id = system.id || id();
  assertSafeId(system.id, 'system id');
  writeAtomic(path.join(SYSTEMS_DIR, system.id + '.json'), JSON.stringify(system, null, 2));
  return system;
}

function loadSystem(sid) {
  assertSafeId(sid, 'system id');
  return JSON.parse(fs.readFileSync(path.join(SYSTEMS_DIR, sid + '.json'), 'utf8'));
}

function deleteSystem(sid) {
  assertSafeId(sid, 'system id');
  fs.rmSync(path.join(SYSTEMS_DIR, sid + '.json'), { force: true });
}

module.exports = {
  DATA_DIR,
  now, writeAtomic,
  loadConfig, saveConfig, activeProvider, maskConfig, maskKey,
  listProjects, createProject, loadProject, saveProject, deleteProject, projectDir,
  ensureArtboards, activeArtboard, addArtboard,
  listSystems, saveSystem, loadSystem, deleteSystem,
};
