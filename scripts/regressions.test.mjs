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
const compose = require('../lib/compose');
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
  ok('the direction prompt asks for one heading family, not two', /Gambetta/.test(craft) && !/Iowan Old Style/.test(craft) && !/Heading font:/.test(craft));
  const dirSystem = compose.composeSystem({ directionId: 'editorial-print' }).system;
  ok('an auto-dealt direction composes a full palette, focus ring included',
    Boolean(dirSystem.palette) && Boolean(dirSystem.tokens.colors.focusRing) && Boolean(dirSystem.tokens.colors.surfaceSunken)
    && require('../lib/oklch').deltaE(dirSystem.tokens.colors.focusRing, dirSystem.tokens.colors.accent) >= 8);
  const wfCraft = prompt.generateMessages('b', null, 'editorial-print', 'wireframe')[1].content;
  ok('wireframe prompt keeps structure only', !/Craft contract/.test(wfCraft) && /WIREFRAME MODE/.test(wfCraft));
  const inferred = prompt.generateMessages('a dashboard for analytics metrics', null, null, null)[1].content;
  ok('an unspecified type is inferred from the brief, not left without a contract', /Dashboard: prioritize information architecture/.test(inferred));
  const harnessPrompt = prompt.harnessGenerateMessages({ brief: 'a dashboard for analytics metrics' })[1].content;
  ok('headless harness generation gets the inferred artifact contract too', /Dashboard: prioritize information architecture/.test(harnessPrompt));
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
  const fake = path.join(process.cwd(), 'scripts', 'fake-acp-agent.js');
  const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('dh-harness-')).length;
  // An agent that dies before it answers must reject on its own. It used to
  // leave the prompt pipe broken, and an unhandled EPIPE killed the server.
  adapters.DEFS.__early = { name: 'Early exit', bin: 'sh', acpArgs: ['-c', 'exit 3'], transport: 'acp', versionArgs: [] };
  let msg = null;
  const t0 = Date.now();
  try { await adapters.runAdapter('__early', 'x'); msg = '(resolved)'; } catch (e) { msg = e.message; }
  ok('a harness that dies before answering rejects instead of hanging', msg !== '(resolved)' && Date.now() - t0 < 5000, { msg, ms: Date.now() - t0 });
  adapters.DEFS.__slow = { name: 'Slow', bin: 'sh', acpArgs: ['-c', 'sleep 30'], transport: 'acp', versionArgs: [] };
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 300);
  const t = Date.now();
  try { await adapters.runAdapter('__slow', 'x', { signal: ctl.signal }); msg = null; } catch (e) { msg = e.message; }
  ok('closing the tab stops the harness', msg === 'Cancelled' && Date.now() - t < 5000, { msg, ms: Date.now() - t });
  const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('dh-harness-')).length;
  ok('harness run folders are removed however the run ends', after <= before, { before, after });
  // A caller that prepared a workspace (a smoke-test sandbox, an attachment
  // turn) owns it: the runner must not delete a directory it did not create.
  const callerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-cwd-'));
  adapters.DEFS.__keep = { name: 'Keep cwd', bin: process.execPath, acpArgs: [fake], transport: 'acp', versionArgs: [] };
  await adapters.runAdapter('__keep', 'x', { cwd: callerDir });
  ok('a caller-provided workspace survives the run', fs.existsSync(callerDir));
  fs.rmSync(callerDir, { recursive: true, force: true });
  delete adapters.DEFS.__keep;
  delete adapters.DEFS.__early; delete adapters.DEFS.__slow;
}

// Hermes is the only harness, it speaks ACP, and nothing else is defined: the
// nine CLIs the studio used to drive, and the one-shot argv/stdin path that
// ran them, are gone.
{
  const { DEFS } = require('../lib/adapters');
  ok('Hermes is the only harness', Object.keys(DEFS).join() === 'hermes', Object.keys(DEFS));
  const hermes = DEFS.hermes;
  ok('Hermes has a runnable definition', Boolean(hermes && hermes.name && hermes.bin && hermes.versionArgs), hermes);
  ok('Hermes uses ACP instead of a one-shot prompt', hermes.transport === 'acp' && !hermes.buildArgs, hermes);
  ok('no harness is defined for a one-shot CLI turn', Object.values(DEFS).every((d) => !d.buildArgs && !d.promptViaStdin && !d.maxPromptArgBytes), Object.keys(DEFS));
  const setupDefs = require('../lib/routes/setup').HARNESS_DEFS;
  ok('the setup screen lists exactly the runnable catalog', Object.keys(setupDefs).join() === Object.keys(DEFS).join(), Object.keys(setupDefs));
  // The wizard builds its cards, config-dir hints and MCP wiring from these
  // two tables, so a leftover entry would offer a harness that cannot run.
  // The client copy and the README name harnesses in prose, and both had to
  // be rewritten when the catalog shrank to one.
  // "Claude Design" is a design lineage reference the codebase still cites;
  // the harness called Claude Code is what must be gone.
  const REMOVED = /\b(claude(?! design)|codex|opencode|cline|openclaw|kiro-cli|grok|copilot|gemini)\b/gi;
  const sources = ['../lib/routes/setup.js', '../public/setup.js', '../lib/adapters.js', '../README.md', '../mcp-server.js', '../package.json'];
  const leftovers = sources.flatMap((f) => {
    const text = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    return (text.match(REMOVED) || []).map((m) => `${f}:${m}`);
  });
  ok('nothing shipped still names a removed harness', leftovers.length === 0, leftovers);
}

// There is no bring-your-own-key door left: no direct endpoint to post to, no
// provider list to load, no key to mask on the way out.
{
  const gatewaySrc = fs.readFileSync(new URL('../lib/gateway.js', import.meta.url), 'utf8');
  const gw = require('../lib/gateway');
  ok('the gateway exports only output extraction', Object.keys(gw).sort().join() === 'contentText,extractHtml,extractJson', Object.keys(gw));
  ok('the gateway holds no endpoint or key', !/\bchatStream\b|\bchatOnce\b|\bnormalizeBaseUrl\b|cfg\.apiKey|cfg\.baseUrl/.test(gatewaySrc));
  const storeSrc = fs.readFileSync(new URL('../lib/store.js', import.meta.url), 'utf8');
  ok('there is no provider lookup left', !/\bactiveProvider\b/.test(storeSrc));
  const pipelineSrc = fs.readFileSync(new URL('../lib/pipeline.js', import.meta.url), 'utf8');
  ok('the pipeline never calls a direct endpoint', !/gateway\.(?:chat|chatStream)\(/.test(pipelineSrc));
  ok('a model turn without a harness says so instead of falling back', /if \(!opts\.adapter\) throw new Error\(NO_HARNESS\)/.test(pipelineSrc));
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
  store.saveConfig({ driver: 'hermes' });
  ok('config is written owner-only', (fs.statSync(cfgFile).mode & 0o777) === 0o600);
  fs.writeFileSync(cfgFile, '{ half-written');
  ok('a corrupt config is reported, not silently replaced', /not valid JSON/.test(throwsMsg(() => store.loadConfig()) || ''));
  ok('the corrupt file is left for the user to fix', fs.readFileSync(cfgFile, 'utf8') === '{ half-written');
  fs.unlinkSync(cfgFile);
  ok('a missing config defaults to the Hermes ACP harness', store.loadConfig().driver === 'hermes');

  // A config written before Hermes became the only harness still names a
  // driver the studio has no adapter for, and may carry the old
  // bring-your-own-key endpoint. Loading must migrate it rather than report
  // "no harness configured" while Hermes sits installed.
  fs.writeFileSync(cfgFile, JSON.stringify({
    driver: 'claude', baseUrl: 'https://byok.example/v1', apiKey: 'sk-stale-secret',
    providers: [{ id: 'p', baseUrl: 'https://byok.example/v1', apiKey: 'sk-stale-secret' }],
    active: 'p', reviewModel: null,
  }), { mode: 0o600 });
  const migrated = store.loadConfig();
  ok('a config naming a removed harness migrates to Hermes', migrated.driver === 'hermes', migrated.driver);
  ok('a stale bring-your-own-key endpoint is dropped', !('baseUrl' in migrated) && !('apiKey' in migrated) && !('providers' in migrated) && !('active' in migrated), migrated);
  const migratedOnDisk = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  ok('the migration is written back', migratedOnDisk.driver === 'hermes' && !('apiKey' in migratedOnDisk), migratedOnDisk);
  ok('config.json stays owner-only after migration', (fs.statSync(cfgFile).mode & 0o777) === 0o600);
  fs.unlinkSync(cfgFile);

  // A config from before harness selection has no `driver` key at all. The
  // endpoint keys used to be the whole file, so dropping them left an empty
  // object — which reads as "no harness" while Hermes is installed.
  fs.writeFileSync(cfgFile, JSON.stringify({ active: 'p', providers: [{ id: 'p', baseUrl: 'https://x/v1', apiKey: 'k' }] }), { mode: 0o600 });
  ok('a config with no harness key gains Hermes', store.loadConfig().driver === 'hermes', store.loadConfig().driver);
  fs.unlinkSync(cfgFile);
  // An explicit null is the studio's own "not chosen yet" state and opens
  // setup; migration must not paper over the user's choice.
  fs.writeFileSync(cfgFile, JSON.stringify({ driver: null }), { mode: 0o600 });
  ok('an explicitly cleared harness stays cleared', store.loadConfig().driver === null, store.loadConfig().driver);
  fs.unlinkSync(cfgFile);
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

// Harness runs: every harness used to inherit the studio's own settings —
// its data directory, its port, the private-network import switch.
{
  const adapters = require('../lib/adapters');
  const saved = { ...process.env };
  process.env.DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS = '1';
  process.env.PORT = '7750';
  const env = adapters.harnessEnv('/tmp/run-x');
  ok('harness env drops the studio settings', !('DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS' in env) && !('DRAFTHOUSE_DATA' in env) && !('PORT' in env));
  ok('harness env keeps the user setup the CLI needs', env.HOME === process.env.HOME && env.PATH === process.env.PATH);
  ok('harness env points PWD at the run folder', env.PWD === '/tmp/run-x');
  for (const k of ['DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS', 'PORT']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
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
  ok('a dimension is not an invented statistic', !rules(pg('<p>Built for a 4×4 track.</p>'), {}, { type: 'website', brief: 'a camper for rough tracks' }).includes('tell-invented-stat'));
  ok('a real invented multiplier is still caught', rules(pg('<p>Twice as fast: 8× the throughput.</p>'), {}, { type: 'website', brief: 'a fast queue' }).includes('tell-invented-stat'));
  ok('an image with no source is flagged', rules(pg('<img alt="Loaves" data-dh-photo="sourdough loaves">')).includes('broken-image'));
  ok('an inline image is not', !rules(pg('<img alt="x" src="data:image/png;base64,AA">')).includes('broken-image'));
  ok('an overshooting easing curve is flagged', rules(pg('<div class="c">x</div>', '.c{transition:transform .3s cubic-bezier(.34,1.56,.64,1)}')).includes('motion-bounce'));
  ok('a settling curve is not', !rules(pg('<div class="c">x</div>', '.c{transition:transform .3s cubic-bezier(.2,.8,.2,1)}')).includes('motion-bounce'));
  ok('a 1px border with a wide shadow is flagged', rules(pg('<div class="c">x</div>', '.c{border:1px solid #eee;box-shadow:0 12px 40px rgba(0,0,0,.08)}')).includes('tell-edge-and-shadow'));
  ok('Geist everywhere is the stock-font tell', require('../lib/typography').audit('<style>body{font-family:Geist,sans-serif}</style>', { name: 'x', headingFamily: 'Zodiak', bodyFamily: 'Switzer' }).some((f) => f.rule === 'type-inter'));

  const hard = pg('<div class="box">x</div>', '.box{box-shadow:6px 6px 0 #111}');
  ok('a deliberate rule can be marked on any element', !rules(hard.replace('<div class="box">', '<div class="box" data-dh-ignore="tell-hard-shadow">')).includes('tell-hard-shadow'));
  const forged = hard.replace('<div class="box">', '<div class="box" data-dh-ignore="tell-hard-shadow tell-pill">');
  const cleaned = gate.sanitizeIgnored(forged, []);
  ok('a generated document cannot grant itself an exemption', !cleaned.includes('data-dh-ignore') && rules(cleaned).includes('tell-hard-shadow'));
  ok('sanitizeIgnored keeps only rules the project authorised',
    gate.sanitizeIgnored(forged, ['tell-pill']).includes('data-dh-ignore="tell-pill"')
    && !gate.sanitizeIgnored(forged, ['tell-pill']).includes('tell-hard-shadow'));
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
  const exportGate = require('../lib/routes/exports').gateBlock;
  const block = exportGate([{ name: 'Home', gate: { pass: false, findings: [{ severity: 'P0', rule: 'tell-cream', message: 'cream' }] } }, { name: 'About', gate: { pass: true, findings: [] } }]);
  ok('a screen with a standing P0 blocks the export door', block && /Home/.test(block.error) && /tell-cream/.test(block.error), block);
  ok('clean screens do not block an export', exportGate([{ name: 'Home', gate: { pass: true, findings: [] } }]) === null);

  // Stress copy: editable text fields filled long, to find layouts that break.
  const withProps = '<script type="application/json" id="dh-props">{"props":[{"key":"h","label":"Headline","type":"text","default":"Night bread"},{"key":"u","label":"Link","type":"url","default":"https://x.nl"}]}</script><h1 data-prop="h">Night bread</h1>';
  const stressed = gate.stressedCopy(withProps);
  ok('stressedCopy lengthens text fields with an unbroken word', /Night bread Night bread Night bread Verkehrsinfrastrukturgesellschaft/.test(stressed));
  ok('stressedCopy is null without text fields', gate.stressedCopy('<h1>Plain</h1>') === null);
}

/* ---------------- craft floor (lib/floor.js) ---------------- */
{
  const floor = require('../lib/floor');
  const base = (body, css = '') => `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Night bakery</title><style>body{color:#111;background:#fff}${css}</style></head><body>${body}</body></html>`;
  const hits = (body, css, opts = {}) => gate.checkStatic(base(body, css), {}, opts).findings
    .filter((x) => x.rule.startsWith('floor-'));
  const rules = (body, css, opts = {}) => hits(body, css, opts).map((x) => x.rule);
  const sev = (body, css, opts = {}) => Object.fromEntries(hits(body, css, opts).map((x) => [x.rule, x.severity]));
  const clean = '<p>We bake from midnight and deliver at six.</p>';

  // Every ban, guarded by the exact input that should trip it.
  ok('a control with no focus styling is a P0 ban',
    sev('<a href="#shop">Shop</a>')['floor-focus'] === 'P0');
  ok('a :focus rule that removes the outline with nothing in its place is a ban',
    rules('<a href="#shop">Shop</a>', 'a:focus{outline:none}').includes('floor-focus'));
  ok('a visible :focus-visible ring clears the focus ban',
    !rules('<a href="#shop">Shop</a>', 'a:focus-visible{outline:2px solid #111;outline-offset:2px}').includes('floor-focus'));
  ok('motion with no prefers-reduced-motion fallback is a ban',
    sev('<p>x</p>', '.a{transition:transform .2s}')['floor-reduced-motion'] === 'P0');
  ok('a reduced-motion block clears the motion ban',
    !rules('<p>x</p>', '.a{transition:transform .2s}@media(prefers-reduced-motion:reduce){*{transition:none}}').includes('floor-reduced-motion'));
  ok('template punctuation on a heading is a ban',
    sev('<h1>Acme&#8482;</h1>')['floor-template-punct'] === 'P0');
  ok('template punctuation written as a literal character is caught too',
    rules('<h1>Acme™</h1>').includes('floor-template-punct'));
  ok('template punctuation in body copy is not a wordmark tell',
    !rules('<p>Acme™ has traded since 1974.</p>').includes('floor-template-punct'));
  ok('a tracked-caps label at any size is a ban',
    sev('<p class="k">Section one</p>', '.k{text-transform:uppercase;letter-spacing:.22em;font-size:20px}')['floor-tracked-caps'] === 'P0');
  ok('a small uppercase kicker stays with tell-eyebrow, not double-counted',
    !rules('<p class="k">Section one</p>', '.k{text-transform:uppercase;letter-spacing:.22em;font-size:11px}').includes('floor-tracked-caps'));
  ok('an asset loaded from another site is a ban',
    sev('<img src="https://cdn.example.com/loaf.jpg" alt="Loaf">')['floor-honored-source'] === 'P0');
  ok('an external srcset counts as an external asset',
    rules('<img srcset="https://cdn.example.com/a.jpg 1x, https://cdn.example.com/b.jpg 2x" alt="Loaf">').includes('floor-honored-source'));
  ok('a font stylesheet url is not an unshipped asset',
    !rules('<p>x</p>', '@font-face{font-family:x;src:url(https://fonts.gstatic.com/x.woff2)}').includes('floor-honored-source'));
  ok('a data-dh-photo slot the studio fills is not an external asset',
    !rules('<img alt="Loaves" data-dh-photo="sourdough loaves">').includes('floor-honored-source'));

  // Alt text: the prompt has always demanded it, so the gate has to check it.
  ok('an image with no alt attribute is a ban',
    sev('<img src="loaf.jpg">')['floor-alt-text'] === 'P0');
  ok('a file name standing in for a description is a ban too',
    sev('<img src="loaf.jpg" alt="img_6004_fdb73f.png">')['floor-alt-text'] === 'P0');
  ok('a URL standing in for a description is caught',
    rules('<img src="loaf.jpg" alt="https://cdn.example.com/loaf.jpg">').includes('floor-alt-text'));
  ok('a real description clears the ban',
    !rules('<img src="loaf.jpg" alt="Sourdough loaves cooling on a rack">').includes('floor-alt-text'));
  ok('alt="" marks a decorative image and is not a defect',
    !rules('<img src="texture.png" alt="">').includes('floor-alt-text'));
  ok('an image hidden from assistive tech needs no description',
    !rules('<img src="texture.png" aria-hidden="true">').includes('floor-alt-text')
    && !rules('<img src="texture.png" role="presentation">').includes('floor-alt-text'));

  // The finish checks: reported, never blocking.
  ok('a grid track declared 0px is reported',
    sev('<div class="g"></div>', '.g{display:grid;grid-template-columns:repeat(3,0px)}')['floor-grid-track'] === 'P1');
  ok('minmax(0, 1fr) — the recommended fix — is not read as a zero track',
    !rules('<div class="g"></div>', '.g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}').includes('floor-grid-track'));
  ok('a hex colour written inline instead of a token is reported',
    rules('<p style="color:#c0ffee">x</p>').includes('floor-metrics-token'));
  ok('an inline token reference is not a raw metric',
    !rules('<p style="color:var(--text)">x</p>').includes('floor-metrics-token'));
  ok('display type past 6rem is reported',
    sev('<h1>x</h1>', 'h1{font-size:132px}')['floor-display-cap'] === 'P1');
  ok('display type at the 6rem ceiling passes',
    !rules('<h1>x</h1>', 'h1{font-size:6rem}').includes('floor-display-cap'));
  ok('motion outside the 100ms-1500ms band is reported',
    rules('<p>x</p>', '.a{transition:transform 4s}@media(prefers-reduced-motion:reduce){.a{transition:none}}').includes('floor-motion-duration'));
  ok('the .01ms durations inside a reduced-motion block are the fix, not the fault',
    !rules('<p>x</p>', '.a{transition:transform .2s}@media(prefers-reduced-motion:reduce){.a{transition-duration:.01ms}}').includes('floor-motion-duration'));
  ok('a clip reveal sized to a viewport height is reported',
    rules('<div class="r">x</div>', '.r{clip-path:inset(0 0 100% 0)}').includes('floor-clip-viewport'));
  ok('the same reveal on hover is a real trigger, not a blank first paint',
    !rules('<div class="r">x</div>', '.r:hover{clip-path:inset(0 0 100% 0)}').includes('floor-clip-viewport'));
  ok('a second looping animation family is reported',
    rules('<div class="x"></div>', '@keyframes a{to{opacity:0}}@keyframes b{to{opacity:0}}.x{animation:a 1s infinite}.y{animation:b 1s infinite}').includes('floor-gesture'));
  ok('a spinner beside the signature motion is not a second gesture',
    !rules('<div class="x"></div>', '@keyframes spin{to{transform:rotate(360deg)}}@keyframes fade{to{opacity:0}}.x{animation:spin 1s infinite}.y{animation:fade 1s infinite}').includes('floor-gesture'));
  ok('a script that reads scroll and writes a transform is page-wide parallax',
    rules('<script>window.addEventListener("scroll",()=>{el.style.transform="translateY("+scrollY+"px)"})</script>').includes('floor-gesture'));

  // The screen budget: a note while over, a ban past twice the budget.
  ok('a one-pager past its section budget is reported',
    sev('<section></section>'.repeat(9), '', { type: 'one-pager' })['floor-screen-budget'] === 'P1');
  ok('a one-pager past twice its budget becomes a ban',
    sev('<section></section>'.repeat(15), '', { type: 'one-pager' })['floor-screen-budget'] === 'P0');
  ok('nested sections do not inflate the count',
    !rules('<section><section></section><section></section></section>'.repeat(3), '', { type: 'one-pager' }).includes('floor-screen-budget'));
  ok('a type with no section budget is not measured against one',
    !rules('<section></section>'.repeat(9), '', { type: 'dashboard' }).includes('floor-screen-budget'));

  // Type scoping and waivers.
  ok('a wireframe drops the ornament and type floors — it has no brand yet',
    !rules('<p class="k">S</p><h1>x</h1>', '.k{text-transform:uppercase;letter-spacing:.22em;font-size:20px}h1{font-size:132px}', { type: 'wireframe' })
      .some((r) => ['floor-tracked-caps', 'floor-display-cap'].includes(r)));
  ok('a design system is exempt from the kicker specimen it documents',
    !rules('<p class="k">S</p>', '.k{text-transform:uppercase;letter-spacing:.22em;font-size:20px}', { type: 'design-system' }).includes('floor-tracked-caps'));
  ok('a ban cannot be waived with data-dh-ignore',
    rules('<a href="#shop" data-dh-ignore="floor-focus">Shop</a>').includes('floor-focus'));
  ok('a project-authorized ban still cannot be skipped',
    gate.checkStatic(base('<a href="#shop">Shop</a>'), {}, { ignored: [...floor.BANS] }).findings.some((x) => x.rule === 'floor-focus'));
  ok('a craft check can be marked deliberate',
    !rules('<div class="g" data-dh-ignore="floor-grid-track"></div>', '.g{display:grid;grid-template-columns:repeat(3,0px)}').includes('floor-grid-track'));
  ok('a generated document cannot grant itself a floor exemption',
    !gate.sanitizeIgnored(base('<a href="#shop" data-dh-ignore="floor-focus">Shop</a>'), []).includes('data-dh-ignore'));

  // One source of truth: the prompt says exactly what the gate checks.
  ok('the generate system prompt carries every floor rule, bans and craft checks alike',
    /CRAFT FLOOR/.test(prompt.GENERATE_SYSTEM)
    && floor.FLOORS.every((x) => prompt.GENERATE_SYSTEM.includes(x.prompt)));
  ok('the gate fix round carries a fix line for every floor rule',
    floor.FLOORS.every((x) => prompt.gateFixMessages('<html></html>', [{ severity: 'P1', rule: x.rule, message: 'm' }], null, null, {})[1].content.includes(`For ${x.rule} findings:`)));
  ok('the refine prompt reminds the model the floor still holds', /craft floor still holds/.test(prompt.REFINE_SYSTEM));
  ok('every floor rule is registered in the gate profile, so none is silently dropped',
    floor.FLOORS.every((x) => require('../lib/profile').FAMILY[x.rule]));
  ok('the rendered tap-target check is registered too, so the layout profile keeps it',
    require('../lib/profile').FAMILY['render-tap-target'] === 'layout');
  ok('every ban is declared P0 and no craft check is',
    floor.FLOORS.every((x) => (x.ban ? x.severity === 'P0' : typeof x.severity === 'function' || x.severity === 'P1'))
    && floor.BANS.size === floor.FLOORS.filter((x) => x.ban).length);
  ok('a page that clears the floor reports nothing', hits(clean).length === 0, hits(clean));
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

/* ---------------- reliability and project switching ---------------- */
{
  // Setup detection sweeps the user's home; sync fs calls there stalled every
  // request on the event loop while the wizard scanned.
  const setupSrc = fs.readFileSync(new URL('../lib/routes/setup.js', import.meta.url), 'utf8');
  ok('setup detection does not block the event loop on home-directory I/O', !/\bfs\.(?:readFile|readdir|stat|exists)Sync\b/.test(setupSrc));
  ok('detection can be refreshed after installing a harness', /wantsRefresh\(req\)/.test(setupSrc) && (setupSrc.match(/wantsRefresh\(req\)/g) || []).length === 2);
  const setupUi = fs.readFileSync(new URL('../public/setup.js', import.meta.url), 'utf8');
  ok('an explicit rescan bypasses the detection cache', /setup\/detect' \+ q/.test(setupUi) && /scanHarnesses\(true\)/.test(setupUi));

  // A refused turn must not delete the persistent workspace it was handed.
  // There is one refusal left before a run starts — the caller aborted — and
  // it must keep the `!opts.persistent` half of its condition.
  const adapterSrc = fs.readFileSync(new URL('../lib/adapters.js', import.meta.url), 'utf8');
  const refusals = adapterSrc.match(/opts\.cwd && !opts\.persistent/g) || [];
  ok('a refused adapter turn keeps a persistent workspace', refusals.length === 1, refusals);

  // Client: a stream that outlived its project must not paint into the next.
  const appSrc = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  ok('leaving a project aborts the running generation', /if \(state\.streaming\) \{[\s\S]{0,200}state\.streamAbort\.abort\(\)/.test(appSrc));
  ok('generate and refine both refuse a second concurrent run', (appSrc.match(/if \(state\.streaming\) \{ addMsg\('system-note', 'A generation is already running\./g) || []).length === 2);
  ok('refine ignores events from a stream owned by a project you left', /state\.project\.id !== owner/.test(appSrc));
  ok('a forced export is confirmed before it leaves', /still has \$\{must\.length\} must-fix gate finding/.test(appSrc));

  const panelsSrc = fs.readFileSync(new URL('../public/panels.js', import.meta.url), 'utf8');
  ok('restoring a version refreshes the visible gate status', /setGateStatus\(state\.project\.gate\)/.test(panelsSrc));

  // ── Studio themes ────────────────────────────────────────────
  // The Atelier restyle shipped obsidian and midnight as two dark palettes
  // sitting 16 RGB apart on the ground — three theme ids, two identical looks.
  // The clay accent is excluded from the comparison because one system-wide CTA
  // is deliberate; what must stay distinct is the palette itself.
  const themeCss = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const themeVars = (name) => {
    const start = themeCss.indexOf(`[data-theme="${name}"]`);
    if (start < 0) return {};
    const end = themeCss.indexOf('\n}', start);
    const block = themeCss.slice(start, end < 0 ? start + 1200 : end + 2);
    return Object.fromEntries(
      [...block.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map((m) => [m[1], m[2].trim()]));
  };
  const hexToRgb = (h) => {
    h = String(h).trim().replace('#', '');
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    return /^[0-9a-f]{6}$/i.test(h)
      ? [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) : null;
  };
  const rgbDist = (a, b) => {
    const [x, y] = [hexToRgb(a), hexToRgb(b)];
    if (!x || !y) return 0;
    return Math.sqrt(x.reduce((s, v, i) => s + (v - y[i]) ** 2, 0));
  };
  const obsidian = themeVars('obsidian');
  const midnight = themeVars('midnight');
  const THEME_KEY = ['bg', 'surface', 'surface-highest', 'on-surface', 'primary', 'outline'];
  const meanDist = THEME_KEY.reduce(
    (s, k) => s + rgbDist(obsidian[`--${k}`], midnight[`--${k}`]), 0) / THEME_KEY.length;
  ok('the two dark themes read as two different looks', meanDist >= 30,
    `mean RGB distance ${meanDist.toFixed(1)} (need 30)`);
  // ── Studio stylesheet contract ───────────────────────────────
  // The restyle's closing report claimed three normalisations the sheet did
  // not fully carry: every state change on the 120ms token, every radius on
  // the Atelier scale, and every drop shadow tinted to the ink neutral. Each
  // check below fails if the un-normalised value comes back.
  const sheet = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const sheetNoComments = sheet.replace(/\/\*[\s\S]*?\*\//g, '');

  const transitions = sheetNoComments.match(/transition:[^;]+/g) || [];
  const offTokenMotion = transitions.filter(
    (d) => !/var\(--dur-state\)/.test(d) || !/var\(--ease\)/.test(d));
  ok('every studio transition runs on the motion tokens', transitions.length > 0 && !offTokenMotion.length,
    offTokenMotion);

  // spec `rounded`: sm 6 / DEFAULT 8 / md 12 / lg 16, plus `full` for pills.
  const radii = [...sheetNoComments.matchAll(/border-radius:\s*([^;]+)/g)].map((m) => m[1].trim());
  const onScale = new Set(['0', '6px', '8px', '12px', '16px', '99px', '999px', '9999px', '50%',
    'var(--r-sm)', 'var(--r-md)', 'var(--r-lg)', 'var(--r-xl)']);
  // A four-corner declaration is checked corner by corner, and a fallback
  // resolves to the value it would actually paint.
  const radiusParts = (r) => r
    .replace(/var\(--r-[a-z]+,\s*([^)]+)\)/g, '$1')
    .split(/\s+/);
  const offScaleRadii = radii.flatMap(radiusParts).filter((p) => !onScale.has(p));
  ok('every studio radius sits on the Atelier scale', radii.length > 0 && !offScaleRadii.length,
    offScaleRadii);

  // A fallback that disagrees with its token is a trap: miss the token and
  // the corner silently changes size.
  const tokenBlock = (sheetNoComments.match(/:root\s*\{[\s\S]*?\n\}/) || [''])[0];
  const tokenVals = Object.fromEntries(
    [...tokenBlock.matchAll(/(--r-[a-z]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const badFallbacks = [...sheetNoComments.matchAll(/var\((--r-[a-z]+),\s*([^)]+)\)/g)]
    .filter((m) => tokenVals[m[1]] && tokenVals[m[1]] !== m[2].trim())
    .map((m) => `${m[1]} fallback ${m[2].trim()} vs token ${tokenVals[m[1]]}`);
  ok('radius fallbacks agree with their tokens', !badFallbacks.length, badFallbacks);

  const blackShadows = (sheetNoComments.match(/box-shadow:[^;]*rgba\(\s*0\s*,\s*0\s*,\s*0/g) || []);
  ok('drop shadows are tinted to the ink neutral, not black', !blackShadows.length, blackShadows);

  // spec: label-sm 11/600 = 0.4px, mono = 0px. em tracking on an uppercase
  // label is how the old sheets drifted off the scale.
  const uppercaseRules = (sheetNoComments.match(/[^{}]+\{[^{}]*\}/g) || [])
    .filter((r) => /text-transform:\s*uppercase/.test(r));
  const emTracked = uppercaseRules
    .map((r) => (r.match(/letter-spacing:\s*[\d.]+em/) || [null])[0])
    .filter(Boolean);
  ok('no uppercase studio label carries em letter-spacing', uppercaseRules.length > 0 && !emTracked.length,
    emTracked);

  // The canvas runtime is injected into the generated page, where the
  // studio's tokens are not defined — so it owes the cadence as a literal.
  // A stray 60ms in there broke the same claim the stylesheet now keeps.
  const inlineCss = fs.readdirSync(new URL('../public/', import.meta.url))
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))
    .join('\n');
  const inlineTransitions = inlineCss.match(/transition:[^;'"`]+/g) || [];
  const inlineDurations = inlineTransitions.flatMap((d) => d.match(/\d+(?:\.\d+)?m?s/g) || []);
  const offCadence = inlineDurations.filter((v) => v !== '120ms');
  ok('inline studio transitions keep the 120ms cadence', inlineTransitions.length > 0 && !offCadence.length,
    { inlineTransitions, offCadence });

  // Green and amber are verdict-only; crimson deliberately is not — error
  // states and the delete affordance share it, which the README says out
  // loud. Lock the two halves that are actually reserved.
  const allRules = sheetNoComments.match(/[^{}]+\{[^{}]*\}/g) || [];
  const selectorUsing = (token) => allRules
    .filter((r) => new RegExp(`var\\(${token}\\)`).test(r))
    .map((r) => (r.match(/[^{}]+\{/) || [''])[0].replace('{', '').trim());
  const greenOffVerdict = selectorUsing('--ok').filter((s) => !/\.(\w+-)?ok\b|\.pass\b|\.done\b/.test(s));
  const amberOffVerdict = selectorUsing('--warn').filter((s) => !/\.(\w+-)?warn|\.partial\b/.test(s));
  ok('forest green appears only on pass verdicts', !greenOffVerdict.length, greenOffVerdict);
  ok('amber appears only on advisory verdicts', !amberOffVerdict.length, amberOffVerdict);

  // #export-menu is a descendant of #filebar. When #filebar declared
  // overflow:hidden the dropdown was clipped to a 1px sliver — Export looked
  // broken and elementFromPoint at the menu's centre returned the canvas.
  const filebarRules = (sheetNoComments.match(/#filebar\s*\{[^}]*\}/g) || []).join('\n');
  const filebarClips = (filebarRules.match(/overflow(?:-x|-y)?:\s*(hidden|clip)/g) || []);
  ok('#filebar does not clip the export menu', !!filebarRules.length && !filebarClips.length, filebarClips);
}

fs.rmSync(tmpData, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
