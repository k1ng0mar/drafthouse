'use strict';
/* Project workspace for harness runs. project.json stays one level up. */

const fs = require('fs');
const path = require('path');
const store = require('./store');

const SCREEN_DIR = 'screens';
const SESSION_FILE = 'sessions.json';
const SAFE_RUNTIME = /^[\w.-]+$/;

function dirFor(projectId) {
  return path.join(store.projectDir(projectId), 'workspace');
}

function screenDirFor(projectId) {
  return path.join(dirFor(projectId), SCREEN_DIR);
}

function sessionFileFor(projectId) {
  return path.join(store.projectDir(projectId), SESSION_FILE);
}

function readSessions(projectId) {
  try {
    const raw = JSON.parse(fs.readFileSync(sessionFileFor(projectId), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function sessionScope(runtimeId, artboardId) {
  assertRuntime(runtimeId);
  return artboardId ? `${runtimeId}:${String(artboardId)}` : runtimeId;
}

function assertRuntime(runtimeId) {
  if (typeof runtimeId !== 'string' || !SAFE_RUNTIME.test(runtimeId)) throw new Error('Invalid runtime id');
  return runtimeId;
}

/** Stage every screen before a run. */
function prepare(project) {
  store.ensureArtboards(project);
  const dir = dirFor(project.id);
  const screens = screenDirFor(project.id);
  fs.mkdirSync(screens, { recursive: true });

  const index = [];
  for (const ab of project.artboards || []) {
    const file = ab.id + '.html';
    if (ab.html) fs.writeFileSync(path.join(screens, file), ab.html);
    index.push({ id: ab.id, name: ab.name || 'Screen', file, active: ab.id === project.activeArtboard });
  }
  store.writeAtomic(path.join(screens, 'index.json'), JSON.stringify(index, null, 2));

  const readme = [
    '# Drafthouse project workspace',
    '',
    `Project: ${project.id}`,
    '',
    'Write finished, self-contained HTML into the file named for the screen you are changing:',
    '  screens/<artboardId>.html',
    'The screen ids are listed in screens/index.json. Do not write project.json.',
    'Do not call drafthouse_generate or drafthouse_refine here. You are the generator.',
    'Use drafthouse_skill for the design rules and drafthouse_gate_check before finishing.',
    '',
  ].join('\n');
  store.writeAtomic(path.join(dir, 'README.md'), readme);
  return dir;
}

/**
 * Read the active screen back from the workspace. Only the id listed as
 * active in index.json can land, and it still goes through gateLoop.
 */
function sync(project) {
  const screens = screenDirFor(project.id);
  let index;
  try { index = JSON.parse(fs.readFileSync(path.join(screens, 'index.json'), 'utf8')); }
  catch { return []; }
  if (!Array.isArray(index)) return [];

  const changed = [];
  for (const entry of index) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.file !== 'string') continue;
    if (entry.id !== project.activeArtboard) continue;
    if (path.basename(entry.file) !== entry.file || !/\.html?$/i.test(entry.file)) continue;
    const ab = (project.artboards || []).find((a) => a.id === entry.id);
    if (!ab) continue;
    let html;
    try { html = fs.readFileSync(path.join(screens, entry.file), 'utf8'); }
    catch { continue; }
    if (html.length < 100 || html === ab.html) continue;
    ab.html = html;
    ab.updated = store.now();
    changed.push(ab.id);
  }
  return changed;
}

function readSession(projectId, runtimeId, artboardId) {
  const sessions = readSessions(projectId);
  const scoped = sessions[sessionScope(runtimeId, artboardId)];
  return typeof scoped === 'string' && scoped ? scoped : null;
}

function writeSession(projectId, runtimeId, sessionId, artboardId) {
  if (typeof sessionId !== 'string' || !sessionId) return;
  const all = readSessions(projectId);
  all[sessionScope(runtimeId, artboardId)] = sessionId;
  store.writeAtomic(sessionFileFor(projectId), JSON.stringify(all, null, 2), 0o600);
}

function clearSession(projectId, runtimeId, artboardId) {
  const all = readSessions(projectId);
  delete all[sessionScope(runtimeId, artboardId)];
  store.writeAtomic(sessionFileFor(projectId), JSON.stringify(all, null, 2), 0o600);
}

/** Canvas MCP descriptor for session/new. */
function mcpServers(project) {
  const port = Number(process.env.PORT || 7749);
  const base = process.env.DRAFTHOUSE_URL || `http://127.0.0.1:${port}`;
  return [{
    name: 'drafthouse',
    command: process.execPath,
    args: [path.join(__dirname, '..', 'mcp-server.js')],
    env: [
      { name: 'DRAFTHOUSE_URL', value: base },
      { name: 'DRAFTHOUSE_MCP_MODE', value: 'canvas' },
      { name: 'DRAFTHOUSE_PROJECT_ID', value: project.id },
    ],
  }];
}

module.exports = { prepare, sync, readSession, writeSession, clearSession, mcpServers, dirFor, screenDirFor };
