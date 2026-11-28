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
const directions = require('../lib/directions');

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
  const craft = prompt.generateMessages('b', null, 'editorial-print', 'website')[1].content;
  ok('generate prompt carries the art direction craft contract', /Craft contract/.test(craft) && /60-75ch/.test(craft));
  const wfCraft = prompt.generateMessages('b', null, 'editorial-print', 'wireframe')[1].content;
  ok('wireframe prompt keeps structure only', !/Craft contract/.test(wfCraft) && /WIREFRAME MODE/.test(wfCraft));
  ok('locked form answers are a done condition', /done condition/.test(prompt.GENERATE_SYSTEM));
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

// Every harness the setup screen knows about has a one-shot adapter, so a
// detected CLI can run a brief instead of only driving the studio over MCP.
{
  const { DEFS } = require('../lib/adapters');
  const ids = ['claude', 'codex', 'opencode', 'hermes', 'copilot', 'gemini', 'cline', 'openclaw', 'kiro-cli', 'grok'];
  for (const id of ids) {
    const def = DEFS[id];
    ok(`${id} has a runnable definition`, Boolean(def && def.name && def.bin && def.versionArgs && (def.buildArgs || def.transport === 'acp')));
    if (!def) continue;
    const argv = def.buildArgs ? def.buildArgs('BRIEF') : [];
    ok(`${id} puts the brief in argv, stdin or ACP`, argv.includes('BRIEF') || def.promptViaStdin || def.transport === 'acp', argv);
  }
  ok('Hermes uses ACP instead of a one-shot prompt', DEFS.hermes.transport === 'acp' && !DEFS.hermes.buildArgs);
  ok('Grok Build uses single turn mode', DEFS.grok.buildArgs('x').includes('-p'));
  ok('Cline runs without approval prompts', DEFS.cline.buildArgs('x').includes('--yolo'));
  ok('Kiro runs without a terminal', DEFS['kiro-cli'].buildArgs('x').includes('--no-interactive'));
  ok('OpenClaw uses headless agent exec', DEFS.openclaw.buildArgs('x').slice(0, 2).join(' ') === 'agent exec');
}

// ACP turn against a fake agent: initialize, new session, streamed chunk,
// prompt result, harvested artifact, and a run folder that always goes away.
{
  const adapters = require('../lib/adapters');
  const fake = path.join(process.cwd(), 'scripts', 'fake-acp-agent.js');
  adapters.DEFS.__acp = { name: 'Fake ACP', bin: process.execPath, acpArgs: [fake], transport: 'acp', versionArgs: [] };
  let delta = '';
  let result;
  try {
    result = await adapters.runAdapter('__acp', 'BRIEF', { timeoutMs: 15000, onDelta: (t) => { delta += t; } });
  } catch (e) { result = { stdout: '', files: [], error: e.message }; }
  ok('ACP streams message chunks', delta.includes('BRIEF'), delta);
  ok('ACP reply becomes stdout', /Hello BRIEF/.test(result.stdout || ''), result.error || result.stdout);
  ok('ACP artifact is harvested', (result.files || []).some((f) => f.name === 'draft.html'), (result.files || []).map((f) => f.name));
  delete adapters.DEFS.__acp;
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
  const twoJobs = gate.autoFixContrast('<style>.status.maint{color:#b26a00;border:1px solid #b26a00}.dot{background:#b26a00}</style>',
    [{ rule: 'render-contrast', message: 'Low contrast 3.99:1 (needs 4.5) at 12px: “Brakes”. Colour pair: text #b26a00 on #f7f8fa. Element: span.status.maint.' }]);
  ok('a colour that is also a fill is repaired only in the failing element\'s color rule', twoJobs.changed && /\.status\.maint\{color:#[0-9a-f]{6};border:1px solid #b26a00\}/.test(twoJobs.html) && /\.dot\{background:#b26a00\}/.test(twoJobs.html), twoJobs.html);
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

// Rules after Impeccable's slop catalogue, the opt-out, and the bakery run's
// "mailto:" button label (no rule caught it).
{
  const pg = (body, css = '') => `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Night bakery</title><style>body{color:#111;background:#fff}${css}</style></head><body>${body}<p>We bake from midnight and deliver to the wards at six.</p></body></html>`;
  ok('a button labelled with its mailto address is flagged', rules(pg('<a class="btn" href="mailto:o@n.nl">mailto:order@nachtbrood.nl</a>')).includes('copy-raw-link'));
  ok('a link labelled with the action is not', !rules(pg('<a class="btn" href="mailto:o@n.nl">Email the bakery</a>')).includes('copy-raw-link'));
  ok('a footer link showing a plain email address is not', !rules(pg('<footer><a href="mailto:o@n.nl">order@nachtbrood.nl</a></footer>')).includes('copy-raw-link'));
  const linkAsText = '<script type="application/json" id="dh-props">{"props":[{"key":"contact","label":"Contact","type":"url","default":"mailto:o@n.nl"}]}</script><a data-prop="contact" data-prop-href="contact">mailto:o@n.nl</a>';
  ok('a link prop bound as text is flagged at the source', props.audit(linkAsText).some((f) => f.rule === 'props-refs' && /data-prop-href/.test(f.message)));
  ok('an em dash in every sentence is flagged', rules(pg('<p>' + Array(12).fill('Bread at night — warm for the ward').join('. ') + '.</p>')).includes('copy-em-dash'));
  ok('two dashes in a page are not', !rules(pg('<p>Open at night — and on Sundays. Vans leave at six — rain or shine.</p>')).includes('copy-em-dash'));
  ok('"Not X. Y." slogans are flagged', rules(pg('<h2>Not a bakery. A lifeline.</h2><p>It isn\'t just bread; it\'s care for the night shift.</p>')).includes('copy-forced-contrast'));
  ok('"theater" is flagged unless the brief is about one', rules(pg('<p>Most hospital food is nutrition theater.</p>')).includes('copy-theater')
    && !rules(pg('<p>Tickets for the theater on Friday.</p>'), {}, { brief: 'a small theater in Leiden' }).includes('copy-theater'));
  ok('a skipped heading level is flagged', rules(pg('<h1>Bread</h1><h3>Hours</h3>')).includes('heading-skip'));
  ok('justified text is flagged', rules(pg('<p class="j">x</p>', '.j{text-align:justify}')).includes('type-justify'));
  ok('an image with no source is flagged', rules(pg('<img alt="Loaves" data-dh-photo="sourdough loaves">')).includes('broken-image'));
  ok('an inline image is not', !rules(pg('<img alt="x" src="data:image/png;base64,AA">')).includes('broken-image'));
  ok('an overshooting easing curve is flagged', rules(pg('<div class="c">x</div>', '.c{transition:transform .3s cubic-bezier(.34,1.56,.64,1)}')).includes('motion-bounce'));
  ok('a settling curve is not', !rules(pg('<div class="c">x</div>', '.c{transition:transform .3s cubic-bezier(.2,.8,.2,1)}')).includes('motion-bounce'));
  ok('a 1px border with a wide shadow is flagged', rules(pg('<div class="c">x</div>', '.c{border:1px solid #eee;box-shadow:0 12px 40px rgba(0,0,0,.08)}')).includes('tell-edge-and-shadow'));
  ok('Geist everywhere is the stock-font tell', require('../lib/typography').audit('<style>body{font-family:Geist,sans-serif}</style>', { name: 'x', headingFamily: 'Zodiak', bodyFamily: 'Switzer' }).some((f) => f.rule === 'type-inter'));

  const hard = pg('<div class="box">x</div>', '.box{box-shadow:6px 6px 0 #111}');
  ok('a deliberate rule can be marked on any element', !rules(hard.replace('<div class="box">', '<div class="box" data-dh-ignore="tell-hard-shadow">')).includes('tell-hard-shadow'));
  const marked = gate.markIgnored(hard, 'tell-hard-shadow');
  ok('markIgnored writes the rule onto <body>', /<body data-dh-ignore="tell-hard-shadow">/.test(marked));
  ok('marking twice keeps one entry and adds the next', /data-dh-ignore="tell-hard-shadow tell-pill"/.test(gate.markIgnored(gate.markIgnored(marked, 'tell-hard-shadow'), 'tell-pill')));
  ok('the report says which rules were skipped', (gate.checkStatic(marked, null, { type: 'website' }).ignored || []).includes('tell-hard-shadow'));
  const lowSys = { tokens: { colors: { text: '#bbbbbb', background: '#ffffff' } } };
  const tries = pg('<p data-dh-ignore="token-contrast placeholder-content tell-invented-stat">Lorem ipsum, 97% faster.</p>');
  const kept = gate.checkStatic(tries, lowSys, { type: 'website', brief: 'a bakery' }).findings.map((f) => f.rule);
  ok('contrast, placeholders and invented numbers cannot be skipped', ['token-contrast', 'placeholder-content', 'tell-invented-stat'].every((r) => kept.includes(r)), kept);
  ok('markIgnored refuses a rule that cannot be skipped', gate.markIgnored(hard, 'render-contrast') === hard);
  ok('findings that can be skipped say so', gate.checkStatic(hard, null, { type: 'website' }).findings.find((f) => f.rule === 'tell-hard-shadow').ignorable === true);

  // Stress copy: editable text fields filled long, to find layouts that break.
  const withProps = '<script type="application/json" id="dh-props">{"props":[{"key":"h","label":"Headline","type":"text","default":"Night bread"},{"key":"u","label":"Link","type":"url","default":"https://x.nl"}]}</script><h1 data-prop="h">Night bread</h1>';
  const stressed = gate.stressedCopy(withProps);
  ok('stressedCopy lengthens text fields with an unbroken word', /Night bread Night bread Night bread Verkehrsinfrastrukturgesellschaft/.test(stressed));
  ok('stressedCopy is null without text fields', gate.stressedCopy('<h1>Plain</h1>') === null);
}

// Colours outside the system: the ground check only saw the page background.
{
  const { system } = require('../lib/compose').composeSystem({ directionId: 'warm-grocer' });
  const page = '<html><head><script type="application/json" id="dh-knobs">{"knobs":[{"var":"--acc","label":"Accent","type":"color","default":"#e27a3a"}]}</script><style>:root{--acc:#e27a3a}body{background:#231c15;color:#f6eddf}.x{color:#3366ff}</style></head><body><p style="color:#c7b59d">x</p><svg><rect fill="#e27a3a"/></svg></body></html>';
  const fixed = gate.autoFixTokens(page, system);
  ok('near-miss colours snap onto their tokens', /--acc:#e0783c/.test(fixed.html) && /background:#221b14/.test(fixed.html) && /color:#c6b49c/.test(fixed.html), fixed.changes);
  ok('knob defaults snap with them', /"default":"#e0783c"/.test(fixed.html));
  ok('SVG artwork keeps its own colours', /<rect fill="#e27a3a"\/>/.test(fixed.html));
  ok('a colour far from every token is reported, not changed', /#3366ff/.test(fixed.html)
    && gate.checkStatic(fixed.html, system, {}).findings.some((f) => f.rule === 'token-drift' && /#3366ff/.test(f.message)));
  ok('a page inside its system has no token drift', !gate.checkStatic('<style>body{background:#221b14;color:#f6eddf}</style>', system, {}).findings.some((f) => f.rule === 'token-drift'));
}

// DESIGN.md export (Google Labs' format): tokens as YAML, rules as prose, and
// it reads back in through the repo import.
{
  const designmd = require('../lib/designmd');
  const { system } = require('../lib/compose').composeSystem({ directionId: 'warm-grocer', typographyId: 'cabinet-switzer' });
  const md = designmd.build(system, { dir: directions.byId('warm-grocer') });
  const front = (md.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  ok('DESIGN.md starts with YAML tokens', /^colors:/m.test(front) && /^typography:/m.test(front) && /^rounded:/m.test(front) && /^components:/m.test(front));
  ok('hex values are quoted (a bare # starts a YAML comment)', /^  background: "#221B14"$/m.test(front) && !/: #/.test(front));
  ok('the key colour is exported as primary', /^  primary: "#E0783C"$/m.test(front));
  ok('component sub-tokens are ones the spec accepts', !/borderColor/.test(front));
  ok('the sections follow the spec order', ['## Overview', '## Colors', '## Typography', '## Layout', '## Elevation & Depth', '## Shapes', '## Components', "## Do's and Don'ts"].every((h, i, all) => md.indexOf(h) >= 0 && (i === 0 || md.indexOf(h) > md.indexOf(all[i - 1]))));
  ok('the direction\'s posture rules travel with it', md.includes('Do: deep cocoa ground with cream type'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-dsrt-'));
  fs.writeFileSync(path.join(repo, 'DESIGN.md'), md);
  const scan = require('../lib/dsimport').scanRepo(repo);
  ok('an exported DESIGN.md imports back with its colours, fonts and radius', ['--background', '--accent', '--text'].every((n) => scan.cands.some((c) => c.name === n))
    && scan.cands.some((c) => c.name === '--font-family' && c.value === 'Cabinet Grotesk') && scan.cands.some((c) => c.name === '--radius' && c.value === '14px'));
  fs.rmSync(repo, { recursive: true, force: true });
}

// Photos: licences, credits, the merge of photos added during a run, and a
// fill against stubbed search and image hosts (no network).
{
  const photos = require('../lib/photos');
  ok('CC BY and BY-SA are usable, with their version', photos.licenceLabel('by', '2.0') === 'CC BY 2.0' && photos.licenceLabel('CC BY-SA 4.0') === 'CC BY-SA 4.0');
  ok('public domain and CC0 are usable', photos.licenceLabel('pdm') === 'Public domain' && photos.licenceLabel('cc0') === 'CC0');
  const keys = photos.keywords('interior of a small bicycle repair workshop, natural light');
  ok('photo subjects keep their nouns and drop filler', keys.join(' ') === 'bicycle repair workshop', keys);
  ok('a 1928 shopping arcade is not a bicycle workshop', photos.relevance({ words: '649. City Arcade, Birmingham (c.1928)' }, keys) === 0
    && photos.relevance({ words: 'Bike workshop - bicycle repair shop' }, keys) === 3);
  ok('NC, ND and GFDL are refused', ['CC BY-NC 2.0', 'by-nc-sa', 'CC BY-ND 4.0', 'GFDL'].every((l) => photos.licenceLabel(l) === null));
  const hostile = '<body><img src="x.jpg" data-dh-credit="&lt;script&gt;alert(1)&lt;/script&gt; by me, CC BY 2.0" data-dh-credit-href="javascript:alert(1)"></body>';
  const cred = photos.credits(hostile);
  ok('credit text is escaped and only https links are kept', !/<script>/.test(cred) && !/<a href="javascript:/.test(cred) && /&lt;script&gt;/.test(cred), cred);
  ok('credits rewritten with named entities are not escaped twice', /“Tools” by Ann/.test(photos.credits('<body><img src="a.jpg" data-dh-credit="&ldquo;Tools&rdquo; by Ann, CC BY 2.0"></body>')));
  ok('credit links take the line colour (default blue failed on dark pages)', /<a href="https:\/\/x\.org\/a" style="color:inherit">/.test(photos.credits('<body><img src="a.jpg" data-dh-credit="“A” by B, CC BY 2.0" data-dh-credit-href="https://x.org/a"></body>')));
  ok('credits follow the footer, outside its layout', /<footer><p>x<\/p><\/footer>\n<p data-dh-credits/.test(photos.credits('<body><img src="a.jpg" data-dh-credit="“A” by B, CC0"><footer><p>x</p></footer></body>')));
  ok('the credits line is rebuilt, not duplicated', (photos.credits(photos.credits('<body><img src="a.jpg" data-dh-credit="“A” by B, CC0"></body>')).match(/data-dh-credits/g) || []).length === 1);
  ok('the credits line goes when the photos do', !/data-dh-credits/.test(photos.credits('<body><p data-dh-credits>Photos: old.</p></body>')));

  const base = { id: 'p', attachments: [{ id: 'at_1' }] };
  const fresh = { id: 'p', attachments: [{ id: 'at_1' }, { id: 'at_user' }] };
  const mine = { id: 'p', attachments: [{ id: 'at_1' }, { id: 'at_photo' }] };
  const merged = store.mergeProject(fresh, mine, base).attachments.map((a) => a.id);
  ok('photos a run adds and uploads made meanwhile both survive the save', merged.includes('at_user') && merged.includes('at_photo'), merged);
  ok('an attachment deleted meanwhile stays deleted', !store.mergeProject({ id: 'p', attachments: [] }, mine, base).attachments.some((a) => a.id === 'at_1'));

  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffc0000b080001000101011100ffc4001f0000010501010101010100000000000000000102030405060708090a0bffc400b5100002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffda0008010100003f00fbd3ffd9', 'hex');
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    asked.push(new URL(u).host);
    if (u.includes('api.openverse.org')) return new Response(JSON.stringify({ results: [{ url: 'https://img.example-photos.org/loaf.jpg', width: 1600, height: 1000, title: 'Loaves', creator: 'Ana', license: 'by', license_version: '4.0', foreign_landing_url: 'https://example-photos.org/loaf', source: 'flickr' }] }), { headers: { 'content-type': 'application/json' } });
    if (u.includes('commons.wikimedia.org')) return new Response(JSON.stringify({ query: { pages: {} } }), { headers: { 'content-type': 'application/json' } });
    if (u.includes('img.example-photos.org')) return new Response(jpeg, { headers: { 'content-type': 'image/jpeg', 'content-length': String(jpeg.length) } });
    return new Response('no', { status: 404 });
  };
  process.env.DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS = '1'; // the stub host does not resolve
  try {
    const proj = store.createProject('photos');
    const r = await photos.fill('<body><img data-dh-photo="sourdough loaves" alt="Loaves"><img data-dh-photo="sourdough loaves" alt="Same"></body>', proj);
    ok('a photo slot is filled from the project attachments', r.filled.length === 2 && /src="\/api\/projects\/[\w]+\/attachments\/at_[0-9a-f]+"/.test(r.html), r);
    ok('the same subject is downloaded once', (proj.attachments || []).length === 1);
    ok('the attachment records where the photo came from', proj.attachments[0].photo.licence === 'CC BY 4.0' && proj.attachments[0].photo.creator === 'Ana');
    ok('the slot carries its credit', /data-dh-credit="“Loaves” by Ana, CC BY 4.0"/.test(r.html));
    ok('photo searches only reach the two archives and the image host', asked.every((h) => ['api.openverse.org', 'commons.wikimedia.org', 'img.example-photos.org'].includes(h)), asked);
    process.env.DRAFTHOUSE_PHOTOS = '0';
    const off = await photos.fill('<body><img data-dh-photo="rye" alt="x"></body>', proj);
    ok('photo search can be switched off', off.filled.length === 0 && asked.filter((h) => h === 'api.openverse.org').length === 1);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS;
    delete process.env.DRAFTHOUSE_PHOTOS;
  }
}

// Directions: a brief that names no look used to get none (or the first
// keyword hit), so builds converged; now three are dealt away from recent ones.
{
  let n = 0;
  const rand = () => ((n++ * 0.37) % 1);
  const recent = ['soft-product', 'alpine-minimal', 'dark-console'];
  const seen = new Set();
  for (let i = 0; i < 20; i++) for (const d of directions.deal('a landing page for a night bakery', recent, rand)) seen.add(d.id);
  ok('dealt directions avoid the three most recent', ![...seen].some((id) => recent.includes(id)), [...seen]);
  ok('three are dealt when the brief names no look', directions.deal('a landing page for a night bakery', [], rand).length === 3);
  ok('a keyword match is dealt alone', directions.deal('a developer infrastructure dashboard, dark terminal look').length === 1);
}

// DESIGN.md (the brand-rules file Impeccable and others keep in a repo) feeds repo imports.
{
  const dsimport = require('../lib/dsimport');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-dsmd-'));
  fs.writeFileSync(path.join(repo, 'DESIGN.md'), '# Design\n\n- **Primary**: #1f5eff\n- Ink: `#121417`\n\n## Rules\n- Sharp corners on every surface; radius is 2px at most.\n- One accent per screen, used only for the primary action.\n');
  const scan = dsimport.scanRepo(repo);
  ok('DESIGN.md colours join the token candidates', scan.cands.some((c) => c.name === '--primary' && c.value === '#1f5eff'));
  ok('DESIGN.md bullet rules are read', scan.design && scan.design.rules.length === 2, scan.design);
  fs.rmSync(repo, { recursive: true, force: true });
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
