/* Pipeline runtime wiring tests. */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-pr-'));
process.env.DRAFTHOUSE_DATA = tmp;

const store = require('../lib/store');
const adapters = require('../lib/adapters');
const workspace = require('../lib/workspace');
const pipeline = require('../lib/pipeline');
const prompt = require('../lib/prompt');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}

const project = store.createProject('pipeline runtime');
store.ensureArtboards(project);
const ab = project.artboards[0];
ab.html = '<!DOCTYPE html><html lang="en"><head><title>Old</title></head><body><p>old draft</p></body></html>';
store.saveProject(project);

const fake = path.join(process.cwd(), 'scripts', 'fake-acp-agent.js');
adapters.DEFS.__pipe = { name: 'Pipeline Fake', bin: process.execPath, acpArgs: [fake], transport: 'acp', versionArgs: [] };
store.saveConfig({ driver: '__pipe' });

let syncedHtml = null;
const text = await pipeline.modelTurn([{ role: 'user', content: 'make a landing page' }], {
  adapter: '__pipe', project, persistent: true, timeoutMs: 15000,
  onSyncedHtml: (html) => { syncedHtml = html; },
});
ok('harness reply reaches the pipeline', /Hello make a landing page/.test(text), text);
ok('onSyncedHtml exposes the workspace written screen', typeof syncedHtml === 'string' && /Fake ACP page/.test(syncedHtml), syncedHtml);
ok('pipeline writes an ACP session handle', workspace.readSession(project.id, '__pipe', ab.id) === 'test-session', workspace.readSession(project.id, '__pipe', ab.id));
const fresh = store.loadProject(project.id);
ok('agent written screen is saved into the project', /Fake ACP page/.test(fresh.artboards[0].html || ''), (fresh.artboards[0].html || '').slice(0, 80));
ok('workspace files remain for the next turn', fs.existsSync(path.join(workspace.dirFor(project.id), 'screens', ab.id + '.html')));

let saveCalls = 0;
await pipeline.modelTurn([{ role: 'user', content: 'second turn' }], {
  adapter: '__pipe', project, persistent: true, timeoutMs: 15000,
  save: () => { saveCalls++; },
});
ok('modelTurn calls the save function it was given', saveCalls === 1, saveCalls);

const short = prompt.refineResumeMessages({ text: 'make the hero louder' }, null, null, 'website');
ok('resume prompt is short', short.length === 2, short.length);
ok('resume prompt keeps the current request', /make the hero louder/.test(short[1].content), short[1].content);
ok('resume prompt tells the agent to use the workspace', /workspace/.test(short[1].content), short[1].content);

/* Generation must resume the canvas conversation, not start a new one. */
const gateModule = require('../lib/gate');
const photos = require('../lib/photos');
gateModule.run = async () => ({ pass: true, score: 100, findings: [] });
gateModule.autoFixTokens = (html) => ({ html });
gateModule.autoFixStructure = (html) => ({ changed: false, html });
gateModule.autoFixContrast = (html) => ({ changed: false, html });
photos.prepare = async (html) => html;

const fakeRes = () => {
  const chunks = [];
  return {
    chunks, writableEnded: false, destroyed: false,
    writeHead() {}, write(chunk) { chunks.push(String(chunk)); },
    end() { this.writableEnded = true; }, on() {},
  };
};

const canvasOne = ab.id;
const canvasTwo = store.addArtboard(project, 'Second canvas').id;
workspace.writeSession(project.id, '__pipe', 'canvas-one-session', canvasOne);
workspace.writeSession(project.id, '__pipe', 'canvas-two-session', canvasTwo);

project.activeArtboard = canvasOne;
const resOne = fakeRes();
await pipeline.runGenerate(resOne, project, 'second pass on this page', null, null, 1, '__pipe', { saves: { save: () => {} } });
ok('generation announces that it resumes the canvas session', /resuming/.test(resOne.chunks.join('')), resOne.chunks.join('').slice(0, 400));
ok('generation keeps the same session when it resumes', workspace.readSession(project.id, '__pipe', canvasOne) === 'canvas-one-session' && workspace.readSession(project.id, '__pipe', canvasTwo) === 'canvas-two-session', { one: workspace.readSession(project.id, '__pipe', canvasOne), two: workspace.readSession(project.id, '__pipe', canvasTwo) });

project.activeArtboard = canvasTwo;
const resTwo = fakeRes();
await pipeline.runGenerate(resTwo, project, 'first pass on the second page', null, null, 2, '__pipe', { saves: { save: () => {} } });
ok('variants do not chain onto the canvas session', !/resuming/.test(resTwo.chunks.join('')), resTwo.chunks.join('').slice(0, 400));
ok('variants still save the canvas session for later refinements', workspace.readSession(project.id, '__pipe', canvasTwo) === 'test-session' && workspace.readSession(project.id, '__pipe', canvasOne) === 'canvas-one-session');

delete adapters.DEFS.__pipe;

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
