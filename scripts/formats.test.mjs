/*
 * Unit tests for the file formats and token logic behind attachments,
 * exports, knobs and design-system import. No browser, no model.
 *
 *   node scripts/formats.test.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
// Local-folder imports are limited to home; let the test use the temp dir.
process.env.DRAFTHOUSE_IMPORT_ROOTS = os.tmpdir();
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const FX = path.join(ROOT, 'scripts', 'fixtures');
const zip = require('../lib/zip');
const extract = require('../lib/extract');
const pptx = require('../lib/pptx');
const knobs = require('../lib/knobs');
const dsimport = require('../lib/dsimport');
const oklch = require('../lib/oklch');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}

/* ---- zip ---- */
{
  const big = 'design '.repeat(500);
  const buf = zip.write([{ name: 'a.txt', data: big }, { name: 'dir/b.bin', data: Buffer.from([0, 1, 2, 255]) }, { name: 'ünïcode.md', data: 'ok' }]);
  const back = zip.read(buf);
  ok('zip round-trips text', back.get('a.txt').toString() === big);
  ok('zip round-trips binary', Buffer.compare(back.get('dir/b.bin'), Buffer.from([0, 1, 2, 255])) === 0);
  ok('zip keeps UTF-8 names', back.has('ünïcode.md'));
  ok('zip compresses repetitive text', buf.length < big.length / 4, buf.length);
  ok('crc32 matches the known value', zip.crc32(Buffer.from('123456789')) === 0xcbf43926);
  let threw = null;
  try { zip.read(Buffer.from('not a zip at all, just text that is long enough')); } catch (e) { threw = e.message; }
  ok('zip rejects non-zip input', /Not a ZIP/.test(threw || ''), threw);
}

/* ---- document extraction ---- */
{
  const docx = extract.documentText(fs.readFileSync(path.join(FX, 'brief.docx')), 'brief.docx');
  ok('docx text extracted in order', /^Harbour Bakery proposal\nWe bake sourdough/.test(docx.text), docx.text);
  const xlsx = extract.documentText(fs.readFileSync(path.join(FX, 'menu.xlsx')), 'menu.xlsx');
  ok('xlsx sheet name decoded', xlsx.text.startsWith('--- Menu & prices ---'), xlsx.text);
  ok('xlsx shared strings with rich runs joined', /Rye loaf/.test(xlsx.text));
  ok('xlsx keeps empty cells as columns', /Rye loaf\t\t5\.2/.test(xlsx.text), xlsx.text);
  const ppt = extract.documentText(fs.readFileSync(path.join(FX, 'deck.pptx')), 'deck.pptx');
  ok('pptx slides in numeric order (2 before 10)', ppt.text.indexOf('Slide 2') < ppt.text.indexOf('Slide 10'), ppt.text);
  ok('pptx entities decoded', /Route & timing/.test(ppt.text));
  const html = extract.documentText(Buffer.from('<html><style>p{}</style><script>x()</script><p>Hi &amp; bye</p></html>'), 'a.html');
  ok('html attachment reduced to text', html.text === 'Hi & bye', html.text);
  ok('png size read from header', JSON.stringify(extract.imageSize(fs.readFileSync(path.join(FX, 'logo.png')), 'png')) === '{"width":120,"height":40}');
  ok('unsupported types classified as null', extract.classify('tool.exe') === null && extract.classify('a.JPG').kind === 'image');
}

/* ---- attachments: prompt parts, inlining, relinking ---- */
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-test-'));
  process.env.DRAFTHOUSE_DATA = tmp;
  const store = require('../lib/store');
  const attachments = require('../lib/attachments');
  const project = store.createProject('t');
  const logo = attachments.add(project, { name: 'logo.png', data: fs.readFileSync(path.join(FX, 'logo.png')) });
  const doc = attachments.add(project, { name: 'brief.docx', data: fs.readFileSync(path.join(FX, 'brief.docx')) });
  let svgErr = null;
  try { attachments.add(project, { name: 'x.svg', data: Buffer.from('<svg onload="alert(1)"></svg>') }); } catch (e) { svgErr = e.message; }
  ok('scripted SVG refused', /scripts, event handlers/.test(svgErr || ''), svgErr);
  const msgs = attachments.attach([{ role: 'system', content: 'S' }, { role: 'user', content: 'BRIEF' }], project, [logo.id, doc.id]);
  const parts = msgs[1].content;
  ok('turn with an image becomes text + image parts', Array.isArray(parts) && parts[0].type === 'text' && parts[1].type === 'image_url');
  ok('document text is in the prompt', /Harbour Bakery proposal/.test(parts[0].text));
  ok('prompt gives the exact src for the image', parts[0].text.includes(`/api/projects/${project.id}/attachments/${logo.id}`));
  ok('ids from another project are ignored', attachments.pick(project, ['at_ffffffffff']).length === 0);
  const html = `<img src="/api/projects/${project.id}/attachments/${logo.id}">`;
  ok('inline turns the URL into a data URL', attachments.inline(html, project).startsWith('<img src="data:image/png;base64,'));
  const rel = attachments.relink(html, project);
  ok('relink points at a relative asset file', /src="assets\/at_[0-9a-f]+-logo\.png"/.test(rel.html) && rel.files.length === 1, rel.html);
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ---- pptx ---- */
{
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64');
  const buf = pptx.build([
    { image: jpeg, imageExt: 'jpeg', boxes: [{ x: 96, y: 80, w: 900, h: 120, align: 'left', runs: [{ text: 'Night bread & <tea>', size: 96, color: 'rgb(20, 20, 20)', font: 'Zodiak', bold: true }] }] },
    { image: jpeg, imageExt: 'jpeg', boxes: [] },
  ], { title: 'Deck' });
  const files = zip.read(buf);
  ok('pptx has presentation, two slides and media', files.has('ppt/presentation.xml') && files.has('ppt/slides/slide2.xml') && files.has('ppt/media/slide1.jpeg'));
  const ct = files.get('[Content_Types].xml').toString();
  ok('content types declare both slides and jpeg', /slide1\.xml/.test(ct) && /slide2\.xml/.test(ct) && /Extension="jpeg"/.test(ct));
  const s1 = files.get('ppt/slides/slide1.xml').toString();
  ok('text box text is escaped XML', s1.includes('Night bread &amp; &lt;tea&gt;'));
  ok('96px type becomes 48pt (sz=4800)', s1.includes('sz="4800"'));
  ok('box position in EMU (80px = 508000 down)', /<a:off x="\d+" y="508000"\/>/.test(s1), s1.match(/<a:off[^>]+>/));
  ok('slide size is widescreen 16:9', files.get('ppt/presentation.xml').toString().includes('<p:sldSz cx="12192000" cy="6858000"/>'));
  // Every XML part must be well-formed: a stack-based tag matcher, so a
  // mismatched or unclosed tag fails (a count comparison would not notice).
  const malformed = [];
  for (const [name, data] of files) {
    if (!/\.xml$|\.rels$/.test(name)) continue;
    const t = data.toString().replace(/<\?[^>]*\?>/g, '');
    const stack = [];
    let bad = null;
    for (const m of t.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)[^>]*?(\/?)>/g)) {
      if (m[3] === '/') continue;
      if (m[1] === '/') { if (stack.pop() !== m[2]) { bad = m[2]; break; } } else stack.push(m[2]);
    }
    if (bad || stack.length) malformed.push(name + ':' + (bad || stack.pop()));
  }
  ok('every XML part is well-formed', malformed.length === 0, malformed);
  ok('colour parser reads rgba alpha', JSON.stringify(pptx.parseColor('rgba(255, 0, 16, 0.5)')) === '{"hex":"FF0010","alpha":0.5}');
}

/* ---- knobs ---- */
{
  const declared = `<html><head><script type="application/json" id="dh-knobs">{"knobs":[
    {"var":"--hero-pad","label":"Hero spacing","type":"range","min":32,"max":200,"step":4,"unit":"px","default":112},
    {"var":"--accent","label":"Accent","type":"color","default":"#1F5EFF"},
    {"var":"--cols","label":"Columns","type":"select","options":["2","3","4"],"default":"3"},
    {"var":"bad name","type":"range"}]}</script>
    <style>:root{--hero-pad:112px;--accent:#1f5eff;--cols:3}.hero{padding:var(--hero-pad) 0}a{color:var(--accent)}.g{grid-template-columns:repeat(var(--cols),1fr)}</style></head></html>`;
  const r = knobs.read(declared);
  ok('declared knobs read, invalid one dropped', r.source === 'design' && r.knobs.length === 3, r);
  ok('colour default normalised to lower case', r.knobs[1].default === '#1f5eff');
  ok('a fully bound schema passes the gate', knobs.audit(declared).length === 0, knobs.audit(declared));
  const unbound = declared.replace('a{color:var(--accent)}', '');
  ok('an unread knob is a P1 knobs-unbound', (knobs.audit(unbound)[0] || {}).rule === 'knobs-unbound');
  ok('an unread knob is left out of the panel', knobs.read(unbound).knobs.length === 2 && knobs.read(unbound).dropped === 1);
  ok('broken JSON is a P1 knobs-schema', (knobs.audit('<script id="dh-knobs" type="application/json">{oops</script>')[0] || {}).rule === 'knobs-schema');
  const vals = knobs.sanitize(r.knobs, { '--hero-pad': '999', '--accent': 'red;}body{display:none', '--cols': '4', '--evil': 'x' });
  ok('range values clamp and get their unit', vals['--hero-pad'] === '200px', vals);
  ok('unsafe colour and unknown keys dropped', !('--accent' in vals) && !('--evil' in vals) && vals['--cols'] === '4', vals);
  ok('css() writes a :root override', knobs.css({ '--hero-pad': '40px' }) === ':root { --hero-pad: 40px !important; }');
  const derived = knobs.read('<style>:root{--bg:#fafafa;--accent:#c00;--gutter:24px;--font-body:Inter;--unused:#123456}body{background:var(--bg);padding:var(--gutter)}a{color:var(--accent)}p{font-family:var(--font-body)}</style>');
  ok('undeclared designs derive knobs from :root', derived.source === 'derived' && derived.knobs.map((k) => k.var).join() === '--bg,--accent,--gutter', derived.knobs.map((k) => k.var));
  ok('3-digit hex expanded for colour inputs', derived.knobs[1].default === '#cc0000');
}

/* ---- design-system import ---- */
{
  const cands = [];
  dsimport.scanStyles(':root{--background: 0 0% 100%;--foreground: 222 47% 11%;--muted:210 40% 96%;--muted-foreground:215 16% 47%;--primary:#2563eb;--primary-foreground:#ffffff;--border:#e2e8f0;--radius:0.5rem;--font-sans: "Inter", system-ui, sans-serif;--font-mono: "JetBrains Mono", monospace}', 'globals.css', cands);
  const resolved = dsimport.resolveCands(cands);
  const named = dsimport.byNames(resolved);
  ok('shadcn-style HSL channels converted', named.colors.background === '#ffffff' && named.colors.text === '#0f1729', named.colors);
  ok('muted text prefers muted-foreground over the muted fill', named.colors.muted !== dsimport.normHex('hsl(210 40% 96%)'), named.colors);
  ok('primary is the accent, primary-foreground its text', named.colors.accent === '#2563eb' && named.colors.accentText === '#ffffff');
  ok('sans font chosen over mono', /Inter/.test(named.fonts.body || ''), named.fonts);
  ok('rem radius found', named.radius === '0.5rem');
  const tw = [];
  dsimport.scanTailwind(`module.exports={theme:{extend:{colors:{brand:{DEFAULT:'#ff5a1f',dark:'#c2410c'},ink:'#111827'},fontFamily:{display:['Cabinet Grotesk','sans-serif']}}}}`, 'tailwind.config.js', tw);
  ok('tailwind nested colours flattened', tw.some((c) => c.name === 'tw-brand' && c.value === '#ff5a1f') && tw.some((c) => c.name === 'tw-brand-dark'), tw);
  ok('tailwind font families read', tw.some((c) => c.name === 'tw-font-display' && /Cabinet Grotesk/.test(c.value)));
  const sys = dsimport.finalize({ name: 'Low contrast', source: 'repo-import', roles: { colors: { background: '#ffffff', text: '#999999', accent: '#ffcc00', accentText: '#ffffff' }, fonts: {}, radius: '0.75rem' }, origin: {}, guidanceBits: [] });
  const c = sys.tokens.colors;
  ok('weak text pairs repaired to AA', oklch.contrast(c.text, c.background) >= 4.5 && oklch.contrast(c.accentText, c.accent) >= 4.5, c);
  ok('every repair is recorded', sys.origin.contrastFixes.length >= 2, sys.origin.contrastFixes);
  ok('rem radius converted to px', sys.tokens.radius === '12px');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-repo-test-'));
  fs.mkdirSync(path.join(repo, 'src/components/ui'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'node_modules/x'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src/styles.css'), ':root{--bg:#0b0b0c;--text:#f4f4f5;--brand:#7c3aed}');
  fs.writeFileSync(path.join(repo, 'node_modules/x/a.css'), ':root{--bg:#ff0000}');
  fs.writeFileSync(path.join(repo, 'src/components/ui/date-picker.tsx'), 'export {}');
  fs.writeFileSync(path.join(repo, 'src/components/Button.tsx'), 'export {}');
  const scan = dsimport.scanRepo(repo);
  ok('repo scan skips node_modules', !scan.cands.some((c) => c.value === '#ff0000'));
  ok('component names found and PascalCased', scan.components.includes('DatePicker') && scan.components.includes('Button'), scan.components);
  const local = await dsimport.fromRepo(repo, { name: 'Local' });
  ok('local folder import yields a dark system with the brand accent', local.tokens.colors.background === '#0b0b0c' && local.tokens.colors.accent === '#7c3aed', local.tokens.colors);
  fs.rmSync(repo, { recursive: true, force: true });
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
