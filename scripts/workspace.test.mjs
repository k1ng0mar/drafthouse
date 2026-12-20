/*
 * Workspace tests: a harness runs inside a project folder, not a temp folder,
 * and its native session handle survives process restarts.
 *
 *   node scripts/workspace.test.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-ws-'));
process.env.DRAFTHOUSE_DATA = tmp;
process.env.PORT = '7799';

const store = require('../lib/store');
const workspace = require('../lib/workspace');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}

const project = store.createProject('workspace');
store.ensureArtboards(project);
const ab = project.artboards[0];
ab.html = '<!DOCTYPE html><html lang="en"><head><title>Old</title></head><body><p>old</p></body></html>';
store.saveProject(project);

const dir = workspace.prepare(project);
ok('workspace lives beside project.json, not in /tmp', dir === path.join(store.projectDir(project.id), 'workspace'), dir);
ok('current screen is materialised before the run', fs.readFileSync(path.join(dir, 'screens', ab.id + '.html'), 'utf8') === ab.html);
ok('screen index maps an id to a file', /"id":\s*"[^"]+"/.test(fs.readFileSync(path.join(dir, 'screens', 'index.json'), 'utf8')));
ok('instructions tell the agent where to write', /screens\//.test(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')));

const changedHtml = '<!DOCTYPE html><html lang="en"><head><title>New</title></head><body><p>agent wrote this page and it is long enough to matter</p></body></html>';
fs.writeFileSync(path.join(dir, 'screens', ab.id + '.html'), changedHtml);
const changed = workspace.sync(project);
ok('sync returns the changed screen id', changed.includes(ab.id), changed);
ok('sync writes the agent file back into the project', project.artboards[0].html === changedHtml);

const other = store.addArtboard(project, 'Second screen');
const otherHtml = '<!DOCTYPE html><html lang="en"><head><title>Other</title></head><body><p>only the other screen holds this page and it is long enough to matter</p></body></html>';
other.html = otherHtml;
project.activeArtboard = ab.id;
store.saveProject(project);
workspace.prepare(project);
fs.writeFileSync(path.join(dir, 'screens', other.id + '.html'), changedHtml);
const unchanged = workspace.sync(project);
ok('sync ignores a changed non-active screen', unchanged.length === 0 && other.html === otherHtml, unchanged);
project.activeArtboard = other.id;
workspace.prepare(project);
fs.writeFileSync(path.join(dir, 'screens', other.id + '.html'), changedHtml);
const active = workspace.sync(project);
ok('sync still reads the screen that is active', active.includes(other.id) && other.html === changedHtml, active);

const before = workspace.readSession(project.id, 'hermes');
ok('a fresh project has no session handle', before === null, before);
workspace.writeSession(project.id, 'hermes', 'abc123');
ok('session handle is persisted per runtime', workspace.readSession(project.id, 'hermes') === 'abc123');
ok('another runtime does not inherit the handle', workspace.readSession(project.id, 'some-other-runtime') === null);
workspace.clearSession(project.id, 'hermes');
ok('clearSession removes only that runtime', workspace.readSession(project.id, 'hermes') === null);

const firstCanvas = project.artboards[0].id;
const secondCanvas = store.addArtboard(project, 'Third screen').id;
workspace.writeSession(project.id, 'hermes', 'first-canvas-session', firstCanvas);
workspace.writeSession(project.id, 'hermes', 'second-canvas-session', secondCanvas);
ok('each canvas retains its own runtime session', workspace.readSession(project.id, 'hermes', firstCanvas) === 'first-canvas-session' && workspace.readSession(project.id, 'hermes', secondCanvas) === 'second-canvas-session');
workspace.clearSession(project.id, 'hermes', firstCanvas);
ok('clearing a canvas session leaves sibling sessions intact', workspace.readSession(project.id, 'hermes', firstCanvas) === null && workspace.readSession(project.id, 'hermes', secondCanvas) === 'second-canvas-session');

const servers = workspace.mcpServers(project);
ok('ACP session/new gets one MCP server', servers.length === 1, servers);
ok('MCP server runs the studio mcp-server.js', servers[0].args.some((a) => a.endsWith('mcp-server.js')), servers[0].args);
ok('MCP server is pinned to this project', servers[0].env.some((e) => e.name === 'DRAFTHOUSE_PROJECT_ID' && e.value === project.id), servers[0].env);
ok('MCP server is in canvas mode', servers[0].env.some((e) => e.name === 'DRAFTHOUSE_MCP_MODE' && e.value === 'canvas'), servers[0].env);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
