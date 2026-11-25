/*
 * Regression tests for defects found in the November 2026 audit. Each check
 * names the failure it guards against; most reproduce the exact input that
 * used to break. No browser (except the one render-unverified case, which
 * forces a failure), no model, no network.
 *
 *   node scripts/regressions.test.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-reg-'));
process.env.DRAFTHOUSE_DATA = tmpData;

const gate = require('../lib/gate');
const props = require('../lib/props');
const prompt = require('../lib/prompt');
const critic = require('../lib/critic');
const zip = require('../lib/zip');
const extract = require('../lib/extract');
const pptx = require('../lib/pptx');
const knobs = require('../lib/knobs');
const exporter = require('../lib/exporter');
const netguard = require('../lib/netguard');
const store = require('../lib/store');
const attachments = require('../lib/attachments');
const designsystem = require('../lib/designsystem');
const oklch = require('../lib/oklch');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}
const rules = (html, sys = {}, opts = {}) => gate.checkStatic(html, sys, opts).findings.map((f) => f.rule);
const throwsMsg = (f) => { try { f(); return null; } catch (e) { return e.message; } };

/* ---------------- gate ---------------- */
{
  const page = '<html lang="en"><head><title>Perf page</title><style>.a{color:red}</style></head><body>'
    + '<p>words words words words words words words</p>'.repeat(2200) + '</body></html>';
  const t = Date.now();
  gate.checkStatic(page, {});
  const ms = Date.now() - t;
  ok('checkStatic on a 100 KB page stays fast (was 15 s: CSS regex ran over body text)', ms < 1000, ms);

  ok('heavy shadow with unitless 0 offset is flagged (blur parsed as NaN before)',
    rules('<style>.c{box-shadow:0 20px 60px rgba(0,0,0,.3)}</style>').includes('restraint-shadows'));
  ok('a heavy shadow written colour-first is flagged (the colour hid the blur before)',
    rules('<style>.c{box-shadow:rgba(0,0,0,.3) 0 20px 60px}</style>').includes('restraint-shadows'));
  ok('a hex colour is not read as a length', !rules('<style>.c{box-shadow:#0004 0 1px 2px}</style>').includes('restraint-shadows'));
  ok('a heavy shadow in rem behind a colour-mix() colour is flagged',
    rules('<style>.c{box-shadow:color-mix(in oklch, var(--ink) 20%, transparent) 0 1.5rem 4rem}</style>').includes('restraint-shadows'));
  ok('a light shadow is not flagged', !rules('<style>.c{box-shadow:0 1px 2px rgba(0,0,0,.1)}</style>').includes('restraint-shadows'));
  ok('uppercase micro-label class with leading whitespace is an eyebrow (block was never trimmed)',
    rules('<style>\n  .lbl { text-transform: uppercase; font-size: 11px; letter-spacing: .1em }\n</style><p class="lbl">A</p>').includes('tell-eyebrow'));
  ok('9999px pill radius counts as a pill', rules('<style>.p{border-radius:9999px;font-size:11px}</style><span class="p">x</span>').some((r) => /pill/.test(r)));
  ok('near-white is not cream (HSL saturation blew up near white)', !gate.isCream('#fffffe') && !gate.isCream('#F8F8F6'));
  ok('real cream is still cream', gate.isCream('#faf3e6'));
  ok('#rrggbbaa tokens are contrast-checked, not skipped', Math.abs(gate.contrast('#000000ff', '#ffffffff') - 21) < 0.01);
  const unclosed = gate.checkStatic('<script>a<script>b<script>c<script>d</script></script>', {}).findings.find((f) => f.rule === 'unclosed-script');
  ok('unclosed-tag count is opens minus closes', unclosed && /^2 </.test(unclosed.message), unclosed && unclosed.message);
  const fixed = gate.autoFixStructure('<html><head><title>x</title></head><body><style>.a{color:red}<div>hi</div></body></html>');
  ok('unclosed <style> in the body is closed before the next element, not at </head>',
    fixed.changed && /\.a\{color:red\}<\/style>\s*<div>hi<\/div>/.test(fixed.html), fixed.html);
  ok('an already closed <style> is left alone', !gate.autoFixStructure('<style>a{}</style><style>b{}</style>').changed);

  // A render that cannot finish must say so (the finding used to be dropped).
  const report = await gate.run('<html lang="en"><head><title>T est</title></head><body>x</body></html>', {}, { timeout: 1 });
  ok('a failed render yields render-unverified', report.findings.some((f) => f.rule === 'render-unverified'), report.findings.map((f) => f.rule));
}

/* ---------------- props.apply ---------------- */
{
  const schema = '<script type="application/json" id="dh-props">{"props":[{"key":"u","type":"url","default":"mailto:a@b.c"},{"key":"s","type":"boolean","default":true},{"key":"t","type":"text","default":"x"}]}</script>';
  const html = schema + '<a href="mailto:old" data-prop-href="u">x</a><section class="hidden-sm" aria-hidden="false" data-prop-if="s" hidden>S</section><div data-prop="t"><div>a</div>b</div><p>after</p>';
  const on = props.apply(html, { u: 'https://new.example/', s: true, t: 'NEW' });
  ok('url prop replaces href instead of adding a second one', (on.match(/\shref=/g) || []).length === 1 && on.includes('href="https://new.example/"'), on);
  ok('boolean prop leaves other attributes containing "hidden" intact', on.includes('class="hidden-sm"') && on.includes('aria-hidden="false"'));
  ok('boolean true removes the hidden attribute', !/data-prop-if="s"[^>]*\shidden/.test(on));
  ok('text prop replaces nested content fully, without leaving stray closing tags', on.includes('<div data-prop="t">NEW</div><p>after</p>'), on);
  const bad = props.apply(html, { u: 'javascript:alert(1)', s: false, t: '<b>' });
  ok('javascript: URLs are refused (stored XSS in exports)', !bad.includes('javascript:'));
  ok('text values are escaped', bad.includes('&lt;b&gt;'));
  ok('boolean false adds hidden', /data-prop-if="s" hidden/.test(bad));
  const weird = props.apply('<script type="application/json" id="dh-props">{"props":[{"key":"a(b","type":"text"},{"key":".*","type":"boolean","default":false}]}</script><p data-prop-if="x">keep</p>', {});
  ok('regex-shaped keys neither throw nor hide unrelated sections', weird.includes('<p data-prop-if="x">keep</p>'));
}

/* ---------------- prompts and critic ---------------- */
{
  const wf = prompt.gateFixMessages('<html></html>', [{ severity: 'P0', rule: 'x', message: 'y' }], null, null, { type: 'wireframe' })[1].content;
  ok('wireframe fix rounds keep wireframe mode (type was passed as null)', /WIREFRAME MODE/.test(wf) && !/CSS TOKENS/.test(wf));
  const dsFix = prompt.gateFixMessages('<html></html>', [], null, null, { type: 'design-system' })[1].content;
  ok('design-system fix rounds keep the measured ratio rows', /on --background:/.test(dsFix));
  const tinted = prompt.generateMessages('b', null, 'editorial-print', 'website', { paletteId: 'swiss-klein', tint: { hue: 90, chroma: 0.04 } })[1].content;
  const plain = prompt.generateMessages('b', null, 'editorial-print', 'website', { paletteId: 'swiss-klein' })[1].content;
  ok('tint reaches the prompt tokens, as it reaches the gate', tinted.match(/--bg: (#[0-9a-fA-F]{6})/)[1] !== plain.match(/--bg: (#[0-9a-fA-F]{6})/)[1]);
  const roles = prompt.refineMessages([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'v1' }, { role: 'user', content: 'b' }], '<html></html>', { text: 'b' }).map((m) => m.role);
  ok('refine history alternates user/assistant', roles.join() === 'system,user,assistant,user', roles);
  ok('critic JSON parses when trailing prose has braces', (critic.parseCritic('Verdict: {"verdict":"fix","summary":"a {b}","issues":[]} see {notes}') || {}).verdict === 'fix');
  ok('critic fix round carries the refine system rules', critic.criticFixMessages('<html></html>', { issues: [], summary: '' }, 'b', 's')[0].role === 'system');
}

/* ---------------- file formats ---------------- */
{
  // One payload listed 300 times in the central directory: a zip bomb.
  const z = zip.write([{ name: 'a.xml', data: Buffer.alloc(1 << 16, 65), store: true }]);
  const eocd = z.length - 22;
  const cdOff = z.readUInt32LE(eocd + 16);
  const cd = z.slice(cdOff, eocd);
  const copies = [];
  for (let i = 0; i < 300; i++) {
    const nm = Buffer.from(`f${i}.xml`);
    copies.push(Buffer.concat([cd.slice(0, 28), Buffer.from([nm.length, 0]), cd.slice(30, 46), nm]));
  }
  const all = Buffer.concat(copies);
  const end = Buffer.from(z.slice(eocd));
  end.writeUInt16LE(300, 8); end.writeUInt16LE(300, 10); end.writeUInt32LE(all.length, 12); end.writeUInt32LE(cdOff, 16);
  ok('overlapping ZIP entries are rejected', /overlap/.test(throwsMsg(() => zip.read(Buffer.concat([z.slice(0, cdOff), all, end]))) || ''));
  const crc = Buffer.from(zip.write([{ name: 'a.txt', data: 'hello world hello world', store: true }]));
  crc.writeUInt32LE(0xdeadbeef, crc.length - 22 - 46 - 5 + 16); // central dir CRC of the only entry
  ok('CRC mismatches are rejected', /checksum|Corrupt/.test(throwsMsg(() => zip.read(crc)) || ''));
  const sparse = zip.write([{ name: 'xl/worksheets/sheet1.xml', data: '<row r="1"><c r="XFDZZZ1"><v>1</v></c><c r="A1"><v>2</v></c></row>' }]);
  const t = Date.now();
  const x = extract.documentText(sparse, 'x.xlsx');
  ok('a cell at a huge column index does not allocate a huge array', Date.now() - t < 500 && x.text.length < 200, { ms: Date.now() - t, len: x.text.length });
  const t2 = Date.now();
  extract.documentText(zip.write([{ name: 'word/document.xml', data: '<w:t>'.repeat(100000) }]), 'x.docx');
  extract.documentText(Buffer.from('<script>'.repeat(100000)), 'x.html');
  ok('thousands of unclosed tags parse in linear time', Date.now() - t2 < 1000, Date.now() - t2);
  const ent = extract.documentText(zip.write([{ name: 'word/document.xml', data: '<w:p><w:t>a&#1114112;b</w:t></w:p>' }]), 'x.docx');
  ok('out-of-range character references become U+FFFD instead of throwing', ent.text === 'a\ufffdb');
}

/* ---------------- attachments and exports ---------------- */
{
  const project = store.createProject('t');
  const svgs = {
    'xlink javascript': '<svg><a xlink:href="javascript:alert(1)"/></svg>',
    foreignObject: '<svg><foreignObject><iframe/></foreignObject></svg>',
    'set handler': '<svg><set attributeName="onmouseover" to="x"/></svg>',
    'entity-encoded scheme': '<svg><a href="&#x6a;avascript:x"/></svg>',
    'handler with spaces': '<svg onload =x></svg>',
  };
  for (const [label, svg] of Object.entries(svgs)) {
    ok(`SVG refused: ${label}`, throwsMsg(() => attachments.add(project, { name: 'a.svg', data: Buffer.from(svg) })) !== null);
  }
  ok('harmless SVG with "on…" words in text is accepted', throwsMsg(() => attachments.add(project, { name: 'ok.svg', data: Buffer.from('<svg viewBox="0 0 1 1"><text>onboarding</text></svg>') })) === null);
  const png = fs.readFileSync(new URL('./fixtures/logo.png', import.meta.url));
  const a1 = attachments.add(project, { name: 'logo.png', data: png });
  const a2 = attachments.add(project, { name: 'logo.png', data: png });
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-copy-'));
  const copied = attachments.copyInto(project, [a1.id, a2.id], dest);
  ok('two attachments with the same name are both copied', new Set(copied.map((c) => c.rel)).size === 2 && fs.readdirSync(path.join(dest, 'attachments')).length === 2);
  fs.rmSync(dest, { recursive: true, force: true });
  const files = zip.read(exporter.folder(project, [{ name: 'Index', html: '<p>a</p>' }, { name: 'A', html: '<p>b</p>' }, { name: 'A', html: '<p>c</p>' }], '<html></html>'));
  const names = [...files.keys()];
  ok('folder export never overwrites index.html or a same-named screen', names.filter((n) => n === 'index.html').length === 1 && names.includes('a.html') && names.includes('a-2.html'), names);
  const deck = zip.read(pptx.build([{ image: png, imageExt: 'png', boxes: [{ x: NaN, y: 10, w: 100, h: 20, runs: [{ text: 'x', size: 1 }] }] }]));
  const xml = deck.get('ppt/slides/slide1.xml').toString();
  ok('pptx clamps tiny type to the schema minimum and never writes NaN', !/NaN/.test(xml) && !/sz="(?:[1-9]\d?|0)"/.test(xml), xml.match(/sz="\d+"/g));
  ok('knob CSS refuses comments, url() and unbalanced quotes', knobs.css({ '--a': '/* x', '--b': 'url(https://x)', '--c': '"x', '--d': '12px' }) === ':root { --d: 12px !important; }');
  ok('knob CSS keeps a quoted font stack', knobs.css({ '--f': '"Inter", sans-serif' }) === ':root { --f: "Inter", sans-serif !important; }');
}

/* ---------------- colour and import helpers ---------------- */
{
  const ds = designsystem.fromCss('x', 'body{color:#222;background:#fff} .b{background:#2563eb;color:#fff} p{color:#6b7280} hr{border-color:#e5e7eb}');
  ok('CSS import picks a muted colour that is not the text colour', ds.tokens.colors.muted === '#6b7280' && ds.tokens.colors.text === '#222222', ds.tokens.colors);
  ok('CSS import treats #fff and #ffffff as one colour', designsystem.fromCss('x', 'a{color:#fff}b{color:#FFFFFF}c{background:#111}').tokens.colors.background === '#ffffff');
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) {
    ok(`private address recognised: ${ip}`, netguard.isPrivateAddress(ip));
  }
  for (const ip of ['::ffff:7f00:1', '::7f00:1', '64:ff9b::7f00:1', '::ffff:a9fe:a9fe', '2002:7f00:1::', '2001:0:1::1']) {
    ok(`IPv6 spelling of a private IPv4 refused: ${ip}`, netguard.isPrivateAddress(ip));
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) ok(`public address allowed: ${ip}`, !netguard.isPrivateAddress(ip));
  ok('oklch remains the single contrast implementation', gate.contrast('#767676', '#ffffff').toFixed(2) === oklch.contrast('#767676', '#ffffff').toFixed(2));
}

/* ---------------- harness runner ---------------- */
{
  const adapters = require('../lib/adapters');
  const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('dh-harness-')).length;
  adapters.DEFS.__early = { name: 'Early exit', bin: 'sh', versionArgs: [], buildArgs: () => ['-c', 'exit 3'], promptViaStdin: true };
  let msg = null;
  try { await adapters.runAdapter('__early', 'x'.repeat(2e6)); } catch (e) { msg = e.message; }
  ok('a harness that exits before reading its prompt is a clean error, not an EPIPE crash', /exited 3/.test(msg || ''), msg);
  adapters.DEFS.__slow = { name: 'Slow', bin: 'sh', versionArgs: [], buildArgs: () => ['-c', 'sleep 30'], promptViaStdin: false };
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 300);
  const t = Date.now();
  try { await adapters.runAdapter('__slow', 'x', { signal: ctl.signal }); msg = null; } catch (e) { msg = e.message; }
  ok('closing the tab stops the harness', msg === 'Cancelled' && Date.now() - t < 5000, { msg, ms: Date.now() - t });
  const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('dh-harness-')).length;
  ok('harness run folders are removed however the run ends', after <= before, { before, after });
  delete adapters.DEFS.__early; delete adapters.DEFS.__slow;
}

/* ---------------- store ---------------- */
{
  const cfgFile = path.join(tmpData, 'config.json');
  store.saveConfig({ active: 'a', providers: [{ id: 'a', apiKey: 'secret' }] });
  ok('config is written owner-only', (fs.statSync(cfgFile).mode & 0o777) === 0o600);
  fs.writeFileSync(cfgFile, '{ half-written');
  ok('a corrupt config is reported, not silently replaced', /not valid JSON/.test(throwsMsg(() => store.loadConfig()) || ''));
  ok('the corrupt file is left for the user to fix', fs.readFileSync(cfgFile, 'utf8') === '{ half-written');
  fs.unlinkSync(cfgFile);
  ok('a missing config is a first run', store.loadConfig().providers.length === 0);
  ok('a missing project is null, not an exception', store.loadProject('ffffffffffff') === null);
  ok('a bad project id is a 400', (() => { try { store.loadProject('../x'); } catch (e) { return e.status === 400; } return false; })());
  const legacy = store.createProject('legacy');
  const pj = path.join(tmpData, 'projects', legacy.id, 'project.json');
  fs.writeFileSync(pj, JSON.stringify({ ...legacy, artboards: undefined, artifact: { html: '<p>old</p>' } }));
  ok('a project from before screens keeps the same screen id across loads', store.loadProject(legacy.id).artboards[0].id === store.loadProject(legacy.id).artboards[0].id);
}

// Contrast repair called a luminance() helper that no longer existed, so the
// first render-contrast finding in a real run ended it with a ReferenceError.
{
  ok('compliantColor darkens text on a light ground', gate.compliantColor('#999999', '#ffffff', 4.5) === '#737373');
  ok('compliantColor lightens text on a dark ground', gate.compliantColor('#555555', '#000000', 4.5) != null);
  const fixed = gate.autoFixContrast('<style>p{color:#999999}</style>', [{ rule: 'render-contrast', message: 'text #999999 on #ffffff is 2.8:1, needs 4.5' }]);
  ok('autoFixContrast rewrites the failing colour', fixed.changed && /color:#737373/.test(fixed.html), fixed);
}

// The shipped default was the cream / Georgia / orange kit the gate and the
// prompts call an AI tell. An untouched copy of it is upgraded; an edited one stays.
{
  const old = { id: 'default', name: 'Default', source: 'builtin', tokens: {
    colors: { background: '#faf9f7', surface: '#ffffff', text: '#1a1a1a', muted: '#6b6b6b', accent: '#c2410c', accentText: '#ffffff', border: '#e5e2dc' },
    fonts: { heading: '"Georgia", "Times New Roman", serif', body: '"Helvetica Neue", Arial, sans-serif', mono: '"SF Mono", "Consolas", monospace' },
    spacing: { unit: '8px', scale: [4, 8] }, radius: '10px' }, guidance: 'Calm, editorial.' };
  const sysBg = designsystem.DEFAULT_SYSTEM.tokens.colors.background;
  ok('the default system is not a cream ground', !gate.isCream(sysBg), sysBg);
  ok('the default system does not use a serif heading', !/serif"?\s*$/.test(designsystem.DEFAULT_SYSTEM.tokens.fonts.heading.replace(/sans-serif/g, '')));
  store.saveSystem(JSON.parse(JSON.stringify(old)));
  designsystem.ensureDefault();
  ok('an untouched old default is upgraded', store.loadSystem('default').tokens.colors.background === sysBg);
  const edited = JSON.parse(JSON.stringify(old));
  edited.tokens.colors.accent = '#123456';
  store.saveSystem(edited);
  designsystem.ensureDefault();
  ok('a default the user edited is kept', store.loadSystem('default').tokens.colors.accent === '#123456');
}

// Harness runs: Copilot ran with --allow-all-tools (shell included), and every
// harness inherited the studio's own settings.
{
  const adapters = require('../lib/adapters');
  const saved = { ...process.env };
  process.env.DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS = '1';
  process.env.PORT = '7749';
  const env = adapters.harnessEnv('/tmp/run-x');
  ok('harness env drops the studio settings', !('DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS' in env) && !('DRAFTHOUSE_DATA' in env) && !('PORT' in env));
  ok('harness env keeps the user setup the CLI needs', env.HOME === process.env.HOME && env.PATH === process.env.PATH);
  ok('harness env points PWD at the run folder', env.PWD === '/tmp/run-x');
  for (const k of ['DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS', 'PORT']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
  const cp = adapters.DEFS.copilot.buildArgs('x');
  ok('Copilot no longer gets every tool', !cp.includes('--allow-all-tools') && !cp.includes('--allow-all'));
  ok('Copilot is refused the shell', cp.join(' ').includes('--deny-tool shell'));
}

// site-tokens: a public page could redirect the headless browser to this
// machine; page.route() never saw redirect hops. The guard proxy sees every
// request and refuses internal destinations before connecting.
{
  const http = await import('node:http');
  const net = await import('node:net');
  const { startGuardProxy, guardedArgs } = await import('./netproxy.mjs');
  let hits = 0;
  const canary = http.createServer((req, res) => { hits++; res.end('secret'); });
  await new Promise((r) => canary.listen(0, '127.0.0.1', r));
  const cport = canary.address().port;
  const proxy = await startGuardProxy({ allowHttp: true });
  const viaProxy = (target) => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.port, method: 'GET', path: target, headers: { host: new URL(target).host } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('error'));
    req.end();
  });
  const tunnel = (target) => new Promise((resolve) => {
    const s = net.connect(proxy.port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    s.once('data', (d) => { resolve(String(d).split('\r\n')[0]); s.destroy(); });
    s.on('error', () => resolve('error'));
  });
  ok('guard proxy refuses plain http to loopback', (await viaProxy(`http://127.0.0.1:${cport}/x`)) === 403);
  ok('guard proxy refuses http to localhost by name', (await viaProxy(`http://localhost:${cport}/x`)) === 403);
  ok('guard proxy refuses http to the cloud metadata address', (await viaProxy('http://169.254.169.254/latest/')) === 403);
  ok('guard proxy refuses an IPv6-mapped loopback', (await viaProxy(`http://[::ffff:127.0.0.1]:${cport}/x`)) === 403);
  ok('guard proxy refuses a tunnel to loopback', /403/.test(await tunnel('127.0.0.1:443')));
  ok('guard proxy refuses a tunnel to localhost', /403/.test(await tunnel('localhost:443')));
  ok('guard proxy refuses a tunnel to a non-https port', /403/.test(await tunnel('example.com:22')));
  ok('the internal server was never reached', hits === 0, hits);
  ok('blocked destinations are recorded', proxy.blocked.length >= 7, proxy.blocked);
  const httpsOnly = await startGuardProxy({ allowHttp: false });
  const plain = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: httpsOnly.port, path: 'http://example.com/' }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('error'));
    req.end();
  });
  ok('a https-only proxy refuses plain http even to public hosts', plain === 403);
  ok('browser flags stop Chromium from sending loopback around the proxy', guardedArgs(1).includes('--proxy-bypass-list=<-loopback>'));
  await proxy.close();
  await httpsOnly.close();
  canary.close();
}

fs.rmSync(tmpData, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
