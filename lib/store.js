'use strict';
/* Disk persistence under data/: projects, design systems, config. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const presetsystems = require('./presetsystems');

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

/* ---------- config (the harness driver) ---------- */

/* Hermes is the only harness and there is no direct model endpoint, so a
 * config written before that can hold two kinds of dead weight: a driver
 * naming a harness the studio no longer has an adapter for, and the old
 * bring-your-own-key endpoint (base URL, key, provider list). Both are
 * dropped on load. A stale driver would otherwise fail as "no harness
 * configured" with Hermes installed, and a key has no reader left to justify
 * keeping it on disk. */
const HARNESS_ID = 'hermes';
const LEGACY_ENDPOINT_KEYS = ['baseUrl', 'apiKey', 'tokenParam', 'maxTokens', 'model', 'providers', 'active', 'reviewModel'];

/* A driver is stale only when no adapter answers to that id. A test or a new
 * harness that registers itself in adapters.DEFS keeps its choice. */
function knownDriver(id) {
  try { return Boolean(require('./adapters').DEFS[id]); } catch { return false; }
}

function defaultConfig() {
  return { driver: HARNESS_ID };
}

/** Normalise a loaded config in place. Returns true when it changed. */
function migrateConfig(cfg) {
  let changed = false;
  // A config written before harness selection existed has no `driver` key at
  // all — it was pure bring-your-own-key. Stripping the endpoint keys would
  // leave an empty object, and an empty driver reads as "no harness" while
  // Hermes sits installed, so it becomes the one harness instead. An explicit
  // null is left alone: that is the studio's own "no harness chosen" state,
  // and clearing it is how you get back to setup.
  if (!Object.prototype.hasOwnProperty.call(cfg, 'driver')) {
    cfg.driver = HARNESS_ID;
    changed = true;
  } else if (typeof cfg.driver === 'string' && cfg.driver && cfg.driver !== HARNESS_ID && !knownDriver(cfg.driver)) {
    cfg.driver = HARNESS_ID;
    changed = true;
  }
  for (const key of LEGACY_ENDPOINT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(cfg, key)) { delete cfg[key]; changed = true; }
  }
  return changed;
}

/**
 * Load config.json. A missing file is a first run and gets the default.
 * Any other failure (unreadable, half-written, invalid JSON) is an error:
 * silently resetting would erase the user's driver choice.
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
  // Write the migration back once, so the stale file does not resurface on
  // every read. A failure here must not break the read: the caller gets the
  // normalised object either way.
  if (migrateConfig(cfg)) { try { saveConfig(cfg); } catch { /* keep the normalised copy in memory */ } }
  return cfg;
}

function saveConfig(cfg) {
  ensureDirs();
  // Keys live here: owner-only, enforced on every write, not just on create.
  writeAtomic(CONFIG_FILE, JSON.stringify(cfg, null, 2), 0o600);
}

/** Config as the browser may see it. Nothing secret is left to expose, but a
 *  key that arrived some other way is never handed to the client. */
function maskConfig(cfg) {
  const { apiKey, ...safe } = cfg;
  return safe;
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
        designSystemId: p.designSystemId || null, direction: p.direction || null,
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
  // Deliberate-rule choices are project state (set by the studio's own
  // /ignore endpoint). Projects from before that existed carry the list only
  // on the last server-made gate report, so seed it from there once.
  if (!Array.isArray(project.ignored)) {
    project.ignored = [...new Set((project.gate && project.gate.ignored) || [])];
  }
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

/* ---------- concurrent edits ----------
   A generation holds its copy of the project for minutes. Saving that copy
   whole would undo whatever the user did meanwhile (rename, slider values,
   a new screen, an upload). Long-running work saves through a tracker
   instead: each save merges this run's changes into the project as it is on
   disk now (a three-way merge against the copy taken at the last save). */

const MAX_VERSIONS = 20;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** fresh (disk) + mine (this run) relative to base (mine at the last save). */
function mergeProject(fresh, mine, base) {
  const out = { ...fresh };
  const skip = new Set(['chat', 'versions', 'versionSeq', 'artboards', 'updated', 'artifact', 'attachments']);
  for (const k of new Set([...Object.keys(mine), ...Object.keys(base)])) {
    if (skip.has(k) || same(mine[k], base[k])) continue;
    if (k in mine) out[k] = mine[k]; else delete out[k];
  }
  // Attachments by id: what this run added (found photos) joins whatever the
  // user uploaded or removed meanwhile.
  const baseAt = new Set((base.attachments || []).map((a) => a.id));
  const freshAt = new Set((fresh.attachments || []).map((a) => a.id));
  const added = (mine.attachments || []).filter((a) => !baseAt.has(a.id) && !freshAt.has(a.id));
  if (fresh.attachments || added.length) out.attachments = [...(fresh.attachments || []), ...added];
  // Chat and versions only grow: append what this run added.
  out.chat = [...(fresh.chat || []), ...(mine.chat || []).slice((base.chat || []).length)];
  const byV = new Map();
  for (const v of [...(fresh.versions || []), ...(mine.versions || [])]) byV.set(v.v, v);
  out.versions = [...byV.values()].sort((a, b) => a.v - b.v).slice(-MAX_VERSIONS);
  out.versionSeq = Math.max(fresh.versionSeq || 0, mine.versionSeq || 0);
  // Screens: field by field, by id. A screen this run wrote to survives even
  // if it was deleted meanwhile; screens added on either side are kept.
  const baseAb = new Map((base.artboards || []).map((a) => [a.id, a]));
  const mineAb = new Map((mine.artboards || []).map((a) => [a.id, a]));
  const boards = (fresh.artboards || []).map((fa) => {
    const ma = mineAb.get(fa.id);
    const ba = baseAb.get(fa.id);
    if (!ma) return fa;
    if (!ba) return ma;
    const o = { ...fa };
    for (const k of new Set([...Object.keys(ma), ...Object.keys(ba)])) if (!same(ma[k], ba[k])) o[k] = ma[k];
    return o;
  });
  for (const ma of mine.artboards || []) {
    if (boards.some((a) => a.id === ma.id)) continue;
    const ba = baseAb.get(ma.id);
    if (!ba || !same(ma, ba)) boards.push(ma);
  }
  out.artboards = boards;
  if (!boards.some((a) => a.id === out.activeArtboard)) out.activeArtboard = boards[0] && boards[0].id;
  // project.artifact mirrors the active screen.
  const active = boards.find((a) => a.id === out.activeArtboard);
  if (active && active.html) out.artifact = { ...(fresh.artifact || {}), html: active.html, overrides: active.overrides };
  else if (!same(mine.artifact, base.artifact)) out.artifact = mine.artifact;
  return out;
}

/**
 * Track a project held by long-running work. tracker.save() merges and writes,
 * then updates the held object in place so the run continues from the merged
 * state. A project deleted meanwhile is not recreated.
 */
function tracker(project) {
  let base = clone(project);
  return {
    save() {
      const fresh = loadProject(project.id);
      if (!fresh) return project;
      const merged = saveProject(mergeProject(fresh, project, base));
      for (const k of Object.keys(project)) if (!(k in merged)) delete project[k];
      Object.assign(project, merged);
      base = clone(project);
      return project;
    },
  };
}

function deleteProject(pid) {
  fs.rmSync(projectDir(pid), { recursive: true, force: true });
}

/* ---------- design systems ---------- */

function listSystems() {
  ensureDirs();
  let files = [];
  try { files = fs.readdirSync(SYSTEMS_DIR); } catch { /* no saved systems yet */ }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(SYSTEMS_DIR, f), 'utf8'));
      out.push({ id: s.id, name: s.name, source: s.source || 'manual' });
    } catch { /* unreadable system files are not listed */ }
  }
  // Presets are first-class systems in the picker. A saved file with the same
  // id wins, so an edited copy can override a package without a rename.
  for (const p of presetsystems.list()) {
    if (!out.some((s) => s.id === p.id)) out.push({ id: p.id, name: p.name, source: p.source });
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
  const file = path.join(SYSTEMS_DIR, sid + '.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const preset = presetsystems.byId(sid);
  if (preset) return preset;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function deleteSystem(sid) {
  assertSafeId(sid, 'system id');
  const file = path.join(SYSTEMS_DIR, sid + '.json');
  if (!fs.existsSync(file) && presetsystems.byId(sid)) {
    const e = new Error('Built-in design systems cannot be deleted');
    e.status = 400;
    throw e;
  }
  fs.rmSync(file, { force: true });
}

module.exports = {
  DATA_DIR,
  now, writeAtomic,
  loadConfig, saveConfig, maskConfig,
  listProjects, createProject, loadProject, saveProject, deleteProject, projectDir, tracker, mergeProject, MAX_VERSIONS,
  ensureArtboards, activeArtboard, addArtboard,
  listSystems, saveSystem, loadSystem, deleteSystem,
};
