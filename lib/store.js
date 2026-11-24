'use strict';
/* Disk store: projects, design systems, config. Zero dependencies. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DRAFTHOUSE_DATA || path.join(__dirname, '..', 'data');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const SYSTEMS_DIR = path.join(DATA_DIR, 'design-systems');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

function ensureDirs() {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  fs.mkdirSync(SYSTEMS_DIR, { recursive: true });
}

function id() {
  return crypto.randomBytes(6).toString('hex');
}

function now() {
  return new Date().toISOString();
}

/* ---------- config (model providers) ---------- */

function defaultConfig() {
  const envKey = process.env.HERMES_CUSTOM_LLM_ROUTER_API_KEY || '';
  return {
    active: 'hermes-router',
    providers: envKey
      ? [{
          id: 'hermes-router',
          name: 'Hermes Router',
          baseUrl: 'http://127.0.0.1:8015/v1',
          apiKey: envKey,
          model: 'auto',
        }]
      : [],
  };
}

function loadConfig() {
  ensureDirs();
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    const cfg = defaultConfig();
    saveConfig(cfg);
    return cfg;
  }
}

function saveConfig(cfg) {
  ensureDirs();
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

function activeProvider(cfg) {
  return (cfg.providers || []).find((p) => p.id === cfg.active) || (cfg.providers || [])[0] || null;
}

function maskConfig(cfg) {
  const out = JSON.parse(JSON.stringify(cfg));
  for (const p of out.providers || []) {
    if (p.apiKey) p.apiKey = p.apiKey.slice(0, 4) + '…' + (p.apiKey.length > 8 ? p.apiKey.slice(-2) : '');
  }
  return out;
}

/* ---------- projects ---------- */

/* ids are server-generated hex — anything else is an attack, not a lookup */
const SAFE_ID = /^[\w-]+$/;
function assertSafeId(id, kind = 'id') {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) {
    const err = new Error(`Invalid ${kind}`); err.status = 400; throw err;
  }
  return id;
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
    } catch { /* skip broken */ }
  }
  return out.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}

function createProject(name, designSystemId) {
  ensureDirs();
  const pid = id();
  const project = {
    id: pid,
    name: name || 'Untitled design',
    designSystemId: designSystemId || null,
    created: now(),
    updated: now(),
    chat: [],          // [{role, content}]
    artifact: null,    // { html, overrides: {vars:{}, texts:{}} }
  };
  fs.mkdirSync(projectDir(pid), { recursive: true });
  fs.writeFileSync(path.join(projectDir(pid), 'project.json'), JSON.stringify(project, null, 2));
  return project;
}

function loadProject(pid) {
  const file = path.join(projectDir(pid), 'project.json');
  if (!fs.existsSync(file)) return null; // caller decides: 404, not a stack trace
  const project = JSON.parse(fs.readFileSync(file, 'utf8'));
  return ensureArtboards(project);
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
  fs.writeFileSync(path.join(projectDir(project.id), 'project.json'), JSON.stringify(project, null, 2));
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
    } catch { /* skip */ }
  }
  return out;
}

function saveSystem(system) {
  ensureDirs();
  system.id = system.id || id();
  fs.writeFileSync(path.join(SYSTEMS_DIR, system.id + '.json'), JSON.stringify(system, null, 2));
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
  loadConfig, saveConfig, activeProvider, maskConfig,
  listProjects, createProject, loadProject, saveProject, deleteProject, projectDir,
  ensureArtboards, activeArtboard, addArtboard,
  listSystems, saveSystem, loadSystem, deleteSystem,
};
