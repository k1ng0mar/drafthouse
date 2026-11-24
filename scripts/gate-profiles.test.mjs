/**
 * Gate profile tests — a wireframe must not be judged on brand taste, and every
 * other type must still get the full gate.
 *
 *   node scripts/gate-profiles.test.mjs
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const gate = require('../lib/gate.js');

const page = (body, css = '') => `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wireframe</title>
<style>
  body { margin: 0; background: #fff; color: #111; font-family: system-ui, sans-serif; }
  .wrap { max-width: 1280px; margin: 0 auto; padding: 40px; }
  .box { border: 1px solid #d4d4d4; border-radius: 4px; padding: 16px; margin-bottom: 16px; color: #444; }
  ${css}
</style></head><body><div class="wrap">
${body}
<p>This paragraph carries enough real sentences for the page to be readable, describing the booking flow in plain words.</p>
</div></body></html>`;

const GREY_WIRE = page(`
  <div class="box">Hero image 1440×600</div>
  <div class="box">H1 · two lines, 44px</div>
  <div class="box">3 feature cards</div>
  <p class="eyebrow">Booking flow</p>
`, '.eyebrow { text-transform: uppercase; letter-spacing: .1em; font-size: 11px; }');

const SLOPPY_WIRE = page(`
  <div class="box">Hero image 1440×600</div>
  <div class="box"></div>
  <img src="https://example.com/photo.jpg" alt="office">
`, '.box { border-left: 4px solid #e11d48; background: #fdf6ec; }');

const WEBSITE_WITH_TELLS = page('<p class="eyebrow">Field notes</p><h1>A real headline</h1>',
  '.eyebrow { text-transform: uppercase; letter-spacing: .12em; font-size: 11px; }');


const cases = [
  {
    name: 'wireframe: eyebrow class is scaffolding, not a tell',
    html: GREY_WIRE,
    type: 'wireframe',
    absent: ['tell-eyebrow', 'tell-cream', 'token-contrast', 'type-preset', 'type-inter'],
    present: [],
  },
  {
    name: 'wireframe: photos, colour and empty boxes are caught',
    html: SLOPPY_WIRE,
    type: 'wireframe',
    present: ['wire-imagery', 'wire-colour', 'wire-unlabelled'],
    absent: ['palette-drift', 'tell-side-border'],
  },
  {
    name: 'website: the same eyebrow is still a tell',
    html: WEBSITE_WITH_TELLS,
    type: 'website',
    present: ['tell-eyebrow'],
    absent: [],
  },
  {
    name: 'no type given: full gate still applies',
    html: WEBSITE_WITH_TELLS,
    type: null,
    present: ['tell-eyebrow'],
    absent: [],
  },
];

// Design system: specimens are card- and pill-shaped by definition, so those two
// tells are exempt; state coverage, printed values and real ratios are not.
const DS_GOOD = page(`
  <h1>Colour tokens</h1>
  <div class="card">--text: #111111 on --bg: #ffffff · 18.9:1</div>
  <div class="card">--accent: #b4462a on --bg: #ffffff · 4.6:1</div>
  <div class="card">--muted: #5a5a5a on --bg: #ffffff · 7.1:1</div>
  <div class="card">--border: #d4d4d4 on --bg: #ffffff · 1.5:1</div>
  <div class="card">--surface: #f4f4f4 on --bg: #ffffff · 1.1:1</div>
  <div class="card">--ink-soft: #333333 on --bg: #ffffff · 12.6:1</div>
  <p class="eyebrow">Kicker specimen</p>
  <span class="pill">token</span><span class="pill">role</span><span class="pill">value</span>
  <button>Default</button><button disabled>Disabled</button>
`, `
  .card { border: 1px solid #d4d4d4; padding: 12px; }
  .pill { border-radius: 999px; border: 1px solid #d4d4d4; padding: 2px 8px; text-transform: uppercase; font-size: 11px; }
  .eyebrow { text-transform: uppercase; letter-spacing: .12em; font-size: 11px; }
  button:hover { background: #eee; }
  button:focus-visible { outline: 2px solid #111; }
`);

const DS_BAD = page(`
  <h1>Colour tokens</h1>
  <div class="swatch">Text</div><div class="swatch">Accent</div>
  <p>All colours are accessible. Text on background is 9.9:1.</p>
`);

cases.push({
  name: 'website: a leftover tell now blocks the ship',
  html: WEBSITE_WITH_TELLS,
  type: 'website',
  present: ['tell-eyebrow'],
  absent: [],
  expectFail: true,
});
cases.push({
  name: 'design system: card/pill specimens are exempt from the ornament tells',
  html: DS_GOOD,
  type: 'design-system',
  present: [],
  absent: ['tell-cards', 'tell-pill', 'tell-eyebrow'],
});
cases.push({
  name: 'design system: missing states and invented ratios are caught',
  html: DS_BAD,
  type: 'design-system',
  present: ['ds-states', 'ds-values', 'ds-contrast'],
  absent: [],
});


let fails = 0;

// checkStatic passing is not enough: run() layers render findings on top, and it
// used to empty the list while scoping it. Every type must keep its findings.
{
  const r = await gate.run(WEBSITE_WITH_TELLS, null, { type: 'website' });
  const kept = r.findings.some((f) => f.rule === 'tell-eyebrow');
  if (!kept || r.pass) {
    fails++;
    console.log(`FAIL  run() must keep findings and block on a tell (pass=${r.pass}, findings=${r.findings.length})`);
  } else {
    console.log('ok    run() keeps findings and blocks on a tell');
  }
}
for (const c of cases) {
  const report = gate.checkStatic(c.html, null, { type: c.type });
  const rules = report.findings.map((f) => f.rule);
  const missing = c.present.filter((r) => !rules.includes(r));
  const wrongPass = c.expectFail !== undefined && report.pass !== !c.expectFail;
  const extra = c.absent.filter((r) => rules.includes(r));
  if (missing.length || extra.length || wrongPass) {
    fails++;
    console.log(`FAIL  ${c.name}\n      missing: ${missing.join(', ') || '—'}\n      leaked:  ${extra.join(', ') || '—'}\n      got:     ${rules.join(', ') || '—'}${wrongPass ? ' · pass=' + report.pass : ''}`);
  } else {
    console.log(`ok    ${c.name}`);
  }
}

// Every rule the gate can emit must be classified, or a profile could drop a
// finding silently. Unknown rules pass through by design, so this check exists
// to make sure that is never the reason something disappeared.
const profile = require('../lib/profile.js');
const fs = require('fs');
const src = ['../lib/gate.js', '../scripts/gate-render.mjs']
  .map((f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
const emitted = new Set();
for (const m of src.matchAll(/add\('[^']+',\s*'([a-z0-9-]+)'/g)) emitted.add(m[1]);
for (const m of src.matchAll(/rule:\s*'([a-z0-9-]+)'/g)) emitted.add(m[1]);
const unmapped = [...emitted].filter((r) => !r.endsWith('-') && !profile.FAMILY[r]);
if (unmapped.length) {
  fails++;
  console.log(`FAIL  unclassified rule(s): ${unmapped.join(', ')}`);
} else {
  console.log(`ok    ${emitted.size} rules classified into families`);
}

console.log(`\n${cases.length + 1 - fails}/${cases.length + 1} passed`);
process.exit(fails ? 1 : 0);
