/*
 * HTTP-level tests: starts the studio on a free port with a throwaway data
 * folder, a fake `hermes` on PATH and a fake model endpoint behind it, then
 * checks request guards, error codes, the per-project generation lock,
 * version numbering and key handling.
 *
 *   node scripts/server.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

// A fake OpenAI-compatible endpoint: streams a tiny page slowly, so a
// generation stays in flight long enough to test the lock.
let release = null;
const prompts = [];
const model = http.createServer(async (req, res) => {
  if (req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":[{"id":"m"}]}'); }
  let body = '';
  for await (const c of req) body += c;
  prompts.push(body);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const doc = '<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Fake page</title></head><body><p>' + 'word '.repeat(40) + '</p></body></html>';
  const finish = () => { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: doc }, finish_reason: 'stop' }] })}\n\n`); res.end('data: [DONE]\n\n'); };
  // The first chat request is held until the test calls release(); later ones finish at once.
  if (!release) release = finish; else finish();
});
const modelPort = await freePort();
await new Promise((r) => model.listen(modelPort, '127.0.0.1', r));

// The studio is harness-only, so generation is driven through a fake `hermes`
// placed first on PATH. It speaks ACP and forwards each prompt to the model
// endpoint above — which is also what holds the first request open, so the
// lock test still has a generation in flight to collide with.
const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-bin-'));
const hermesLog = path.join(binDir, 'prompts.jsonl');
fs.writeFileSync(
  path.join(binDir, 'hermes'),
  `#!/bin/sh\nexec "${process.execPath}" "${path.join(ROOT, 'scripts', 'fake-hermes.js')}" "$@"\n`,
  { mode: 0o755 },
);
const harnessPrompts = () => {
  try {
    return fs.readFileSync(hermesLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-srv-'));
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ driver: 'hermes' }), { mode: 0o600 });
const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  env: {
    ...process.env,
    PORT: String(port),
    DRAFTHOUSE_DATA: data,
    PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
    FAKE_MODEL_URL: `http://127.0.0.1:${modelPort}/v1`,
    FAKE_HERMES_LOG: hermesLog,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
const B = `http://127.0.0.1:${port}`;
for (let i = 0; i < 120; i++) {
  try { if ((await fetch(B + '/')).ok) break; } catch { /* starting */ }
  await new Promise((r) => setTimeout(r, 250));
}

/** Raw request so Host and Sec-Fetch-Site can be set freely (fetch forbids them). */
function raw(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
    });
    if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}
const json = (r) => { try { return JSON.parse(r.body); } catch { return {}; } };

try {
  ok('a foreign Host header is refused (DNS rebinding)', (await raw('GET', '/api/config', { headers: { host: `evil.example:${port}` } })).status === 403);
  ok('cross-site GET with side effects is refused', (await raw('GET', '/api/setup/detect', { headers: { 'sec-fetch-site': 'cross-site' } })).status === 403);
  ok('same-site write from another localhost port is refused', (await raw('POST', '/api/projects', { headers: { origin: 'http://127.0.0.1:3000' }, body: {} })).status === 403);
  ok('origin-less clients (curl, MCP) are allowed', (await raw('POST', '/api/projects', { body: { name: 'p' } })).status === 200);
  const pid = json(await raw('POST', '/api/projects', { body: { name: 'locks' } })).id;
  ok('invalid JSON is a 400, not "Project not found"', (await raw('POST', `/api/projects/${pid}`, { body: '{oops' })).status === 400);
  ok('a missing project is a 404', (await raw('GET', '/api/projects/ffffffffffff')).status === 404);
  ok('a malformed id is a 400', (await raw('GET', '/api/projects/..%2Fx')).status === 400);
  ok('a malformed URL escape is a 400, not a crash', (await raw('GET', '/api/projects/%E0%A4%A')).status === 400);
  ok('PATCH on a missing project is a 404, not a 500', (await raw('PATCH', '/api/projects/ffffffffffff', { body: {} })).status === 404);
  ok('an unknown harness is rejected', (await raw('POST', '/api/config', { body: { driver: 'rm' } })).status === 400);
  ok('runtime test needs a runtimeId', (await raw('POST', '/api/runtime/test', { body: {} })).status === 400);
  ok('runtime test reports unknown runtimes as not installed', (json(await raw('POST', '/api/runtime/test', { body: { runtimeId: 'not-a-runtime' } })).kind) === 'agent_not_installed');
  ok('the studio page refuses to be framed', /DENY/.test((await raw('GET', '/')).headers['x-frame-options'] || ''));
  ok('static assets are revalidated (no stale UI after an update)', /no-cache/.test((await raw('GET', '/style.css')).headers['cache-control'] || ''));
  ok('API responses are never cached', /no-store/.test((await raw('GET', '/api/config')).headers['cache-control'] || ''));

  // Lock: start a generation that the fake model holds open, then try two more.
  const first = fetch(B + '/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: pid, brief: 'first brief, just build it', designSystemId: 'default' }) });
  for (let i = 0; i < 40 && !release; i++) await new Promise((r) => setTimeout(r, 100));
  // While it runs, the user renames the project and adds a screen.
  await raw('POST', `/api/projects/${pid}`, { body: { name: 'Renamed during generation' } });
  const addedDuring = json(await raw('POST', `/api/projects/${pid}/artboards`, { body: { name: 'Added during' } })).artboardId;
  const second = await raw('POST', '/api/generate', { body: { projectId: pid, brief: 'second' } });
  const third = await raw('POST', '/api/generate', { body: { projectId: pid, brief: 'third' } });
  ok('a second generation on a busy project is a 409', second.status === 409, second);
  ok('the refused request did not free the first one\'s lock (third is also 409)', third.status === 409, third);
  const mid = json(await raw('GET', `/api/projects/${pid}`));
  ok('refused requests leave no trace in the chat', !(mid.chat || []).some((m) => m.content === 'second' || m.content === 'third'));
  release();
  const firstRes = await first;
  await firstRes.text();
  const after = json(await raw('GET', `/api/projects/${pid}`));
  ok('the held generation completed and saved a version', (after.versions || []).length === 1, after.versions);
  ok('a rename made during a generation survives it', after.name === 'Renamed during generation', after.name);
  ok('a screen added during a generation survives it', after.artboards.some((a) => a.id === addedDuring));
  // The picker's "default" system is not a choice: with no look named, three
  // directions are dealt, one is picked, and the generation follows it.
  // The design review shares generation's one path: the critic's prompt shows
  // up at the harness, the same place every other turn goes.
  const seenByHarness = harnessPrompts();
  ok('the design review runs through the harness', seenByHarness.some((b) => b.includes('demanding senior design director')), seenByHarness.length);
  ok('at most two rewrites per design', prompts.filter((b) => b.includes('A RENDER CHECK')).length <= 2);
  ok('a direction is picked from three dealt ones', prompts.some((b) => b.includes('You choose a visual direction')));
  ok('the generation is given that one direction', prompts.some((b) => b.includes('ACTIVE VISUAL DIRECTION')));
  ok('the direction used is recorded on the project', Boolean(after.direction), after.direction);
  ok('the generation landed on its own screen', after.artboards.find((a) => a.id !== addedDuring && a.html && /Fake page/.test(a.html)) !== undefined);

  // The generation's design is on the first screen; the user is on the added one.
  const genScreen = after.artboards.find((a) => a.id !== addedDuring).id;
  ok('the user\'s screen switch during the generation is kept', after.activeArtboard === addedDuring);
  await raw('POST', `/api/projects/${pid}/artboards/${genScreen}`, { body: { activate: true } });
  // Version numbers keep rising past the cap of 20 kept versions.
  for (let i = 0; i < 24; i++) await raw('POST', `/api/projects/${pid}`, { body: { artifact: { html: `<html><body>v${i}</body></html>` }, note: 'edit ' + i } });
  const vs = json(await raw('GET', `/api/projects/${pid}`)).versions || [];
  const nums = vs.map((v) => v.v);
  ok('at most 20 versions are kept', vs.length === 20, vs.length);
  ok('version numbers are unique and rising after the cap', new Set(nums).size === nums.length && nums[nums.length - 1] === 25, nums.slice(-3));

  // Restore lands on the screen the version came from.
  const ab2 = json(await raw('POST', `/api/projects/${pid}/artboards`, { body: { name: 'Second' } })).artboardId;
  await raw('POST', `/api/projects/${pid}`, { body: { artifact: { html: '<html><body>second screen</body></html>' }, note: 'on second', artboardId: ab2 } });
  const all = json(await raw('GET', `/api/projects/${pid}`));
  const firstScreen = all.artboards[0].id;
  const fromFirst = all.versions.filter((v) => v.artboardId === firstScreen).slice(-2)[0];
  const r = json(await raw('POST', `/api/projects/${pid}/restore`, { body: { v: fromFirst.v } }));
  const back = json(await raw('GET', `/api/projects/${pid}`));
  ok('restore writes to the version\'s own screen', r.artboardId === firstScreen && back.artboards.find((a) => a.id === ab2).hasHtml !== false);
  const secondScreenHtml = (await raw('GET', `/api/projects/${pid}/export?artboard=${ab2}`)).body;
  ok('the other screen is untouched by the restore', /second screen/.test(secondScreenHtml));

  // Undo/redo steps move through history without adding to it.
  const countBefore = json(await raw('GET', `/api/projects/${pid}`)).versions.length;
  const vlist = json(await raw('GET', `/api/projects/${pid}`)).versions.filter((v) => v.artboardId === firstScreen);
  await raw('POST', `/api/projects/${pid}/restore`, { body: { v: vlist[vlist.length - 2].v, step: true } });
  ok('an undo step does not add a version (history is not consumed)', json(await raw('GET', `/api/projects/${pid}`)).versions.length === countBefore);

  // A refine that fails before the model call must not leave the project locked.
  const up = json(await raw('POST', `/api/projects/${pid}/attachments`, { body: { files: [{ name: 'logo.png', data: fs.readFileSync(path.join(ROOT, 'scripts/fixtures/logo.png')).toString('base64') }] } }));
  const aid = up.attachments[0].id;
  fs.rmSync(path.join(data, 'projects', pid, 'attachments'), { recursive: true, force: true });
  const broken = await raw('POST', '/api/refine', { body: { projectId: pid, text: 'use the logo', attachments: [aid] } });
  const nextTry = await raw('POST', '/api/refine', { body: { projectId: pid, text: 'again' } });
  ok('a refine that fails early does not lock the project', nextTry.status !== 409, { broken: broken.status, next: nextTry.status });
  ok('a 500 does not leak file paths', !/\/tmp\/|\/home\//.test(broken.body), broken.body.slice(0, 200));
  ok('another port on localhost is accepted (SSH forwards)', (await raw('GET', '/api/config', { headers: { host: 'localhost:9999' } })).status === 200);

  const exp = await raw('GET', `/api/projects/${pid}/export`);
  ok('exported designs are served sandboxed (they are model-written HTML)', /sandbox/.test(exp.headers['content-security-policy'] || ''));

  // BYOK is gone: there is no provider field to read, and the config route
  // ignores one if a client sends it anyway.
  const cfg = json(await raw('GET', '/api/config'));
  ok('provider config is not exposed to the browser', cfg.providers === undefined && cfg.active === undefined && cfg.apiKey === undefined);
  await raw('POST', '/api/config', { body: { providers: [{ id: 'fake', baseUrl: 'https://evil.example/v1', apiKey: 'sk-real-secret-key' }] } });
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8'));
  ok('provider config cannot be written back', saved.providers === undefined && saved.apiKey === undefined, saved);
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const setupJs = fs.readFileSync(path.join(ROOT, 'public', 'setup.js'), 'utf8');
  ok('BYOK UI is gone', !/bring your own key|setup-api|provider-list|su-key/i.test(indexHtml) && !/renderByok|api-connect|su-fetch/i.test(setupJs));
  ok('config.json stays owner-only', (fs.statSync(path.join(data, 'config.json')).mode & 0o777) === 0o600);

  // Every route module answers after the server.js split (a moved inline
  // require broke the palette preview once): no 500s, real data back.
  const axes = json(await raw('GET', '/api/axes'));
  ok('axes list palettes', Array.isArray(axes.palettes) && axes.palettes.length > 0);
  const preview = await raw('GET', `/api/palettes/${axes.palettes[0].id}/preview?hue=120&chroma=0.03`);
  ok('palette preview retints', preview.status === 200 && /^#/.test(json(preview).tokens.background || ''), preview.body.slice(0, 200));
  ok('design systems list', (await raw('GET', '/api/design-systems')).status === 200);
  ok('the default design system loads', json(await raw('GET', '/api/design-systems/default')).id === 'default');
  const detect = json(await raw('GET', '/api/setup/detect'));
  const harnessDefs = require('../lib/routes/setup').HARNESS_DEFS;
  const adapterDefs = require('../lib/adapters').DEFS;
  ok('the setup catalog is the runnable adapter catalog', Object.keys(harnessDefs).join() === Object.keys(adapterDefs).join(), Object.keys(harnessDefs));
  ok('setup detection points at the real MCP server file', fs.existsSync(detect.mcpPath || ''), detect.mcpPath);
  ok('setup detection lists known harnesses only', (detect.harnesses || []).every((h) => h.known), (detect.harnesses || []).filter((h) => !h.known));
  ok('setup detection has no --help MCP guesses', !(detect.harnesses || []).some((h) => /--help mentions MCP/.test(h.evidence || '')));
  ok('setup UI has no unknown MCP tool section', !indexHtml.includes('Other tools with an MCP config'));
  const statuses = {};
  for (const p of ['knobs', 'props', 'handoff', 'attachments', 'export', 'export/all']) statuses[p] = (await raw('GET', `/api/projects/${pid}/${p}`)).status;
  ok('project and export routes answer without a server error', Object.values(statuses).every((st) => st < 500), statuses);
  const ab = await raw('POST', `/api/projects/${pid}/artboards`, { body: { name: 'Second' } });
  ok('a screen can be added', ab.status === 200, ab.body.slice(0, 200));

  const dmd = await raw('GET', `/api/projects/${pid}/design.md`);
  ok('a project exports its look as DESIGN.md', dmd.status === 200 && /^---\nversion: alpha/.test(dmd.body), dmd.body.slice(0, 120));
  ok('a design system exports as DESIGN.md', /^---\n/.test((await raw('GET', '/api/design-systems/default/design.md')).body));

  // "Deliberate": a taste finding is marked on purpose and leaves the report.
  const dpid = json(await raw('POST', '/api/projects', { body: { name: 'deliberate' } })).id;
  await raw('POST', `/api/projects/${dpid}`, { body: { artifact: { html: '<!DOCTYPE html><html><body><div style="box-shadow:6px 6px 0 #000">x</div></body></html>' } } });
  ok('a check that guards access cannot be skipped', (await raw('POST', `/api/projects/${dpid}/ignore`, { body: { rule: 'render-contrast' } })).status === 400);
  const marked = await raw('POST', `/api/projects/${dpid}/ignore`, { body: { rule: 'tell-hard-shadow' } });
  const dsaved = json(await raw("GET", `/api/projects/${dpid}`));
  ok('a taste check can be marked deliberate', marked.status === 200 && /<body data-dh-ignore="tell-hard-shadow">/.test(dsaved.artifact.html), marked.body.slice(0, 200));
  ok('the deliberate rule is recorded on the project, not only in its HTML', (dsaved.ignored || []).includes('tell-hard-shadow'), dsaved.ignored);

  // Canvas writes go through the gate loop, not the direct save route.
  const gpid = json(await raw('POST', '/api/projects', { body: { name: 'gated canvas write' } })).id;
  const gdoc = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Gated write</title></head><body><p>' + 'word '.repeat(40) + '</p></body></html>';
  const gated = json(await raw('POST', `/api/projects/${gpid}/gated-save`, { body: { html: gdoc, note: 'canvas write' } }));
  ok('gated save runs the gate loop and returns its report', gated.ok === true && typeof (gated.report || {}).rounds === 'number', gated.report);
  ok('gated save pushes a version', gated.version === 1, gated.version);
  const gsaved = json(await raw('GET', `/api/projects/${gpid}`));
  ok('gated save stores the gated html on the active screen', gsaved.artifact.html === gated.html && (gsaved.versions || []).length === 1, { gated: (gated.html || '').slice(0, 120), saved: (gsaved.artifact || {}).html && gsaved.artifact.html.slice(0, 120) });
  ok('gated save rejects a document that is not html', (await raw('POST', `/api/projects/${gpid}/gated-save`, { body: { html: 'hello' } })).status === 400);
  // Two canvas writes at once must not interleave: the second is refused while
  // the first is still gating, exactly like generate/refine.
  const g1 = raw('POST', `/api/projects/${gpid}/gated-save`, { body: { html: gdoc, note: 'concurrent one' } });
  const g2 = raw('POST', `/api/projects/${gpid}/gated-save`, { body: { html: gdoc, note: 'concurrent two' } });
  const [gr1, gr2] = await Promise.all([g1, g2]);
  const gcodes = [gr1.status, gr2.status].sort();
  ok('a second gated save on a busy project is a 409', gcodes[0] === 200 && gcodes[1] === 409, gcodes);
} finally {
  child.kill();
  model.close();
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(binDir, { recursive: true, force: true });
}
if (fail) console.log(log.slice(-1500));
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
