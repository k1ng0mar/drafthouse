/**
 * Tell ledger — one fixture per AI tell, asserted against the static gate.
 *
 * The two tells that shipped (a single eyebrow, a static "Live" dot) got through
 * because rules were written as "flag it when repeated" or "flag it when
 * animated". The ledger removes that failure mode: every tell has a fixture that
 * must trip its rule, and a clean page must trip nothing.
 *
 *   node scripts/gate-tells.test.mjs
 *
 * Exit code 1 on any miss, so it can sit in CI next to the token audit.
 */
import { createRequire } from 'module';
const requireHere = createRequire(import.meta.url);
const gate = requireHere('../lib/gate.js');

const page = (body, css = '') => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>A page with a real title</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #fff; color: #111; }
  .wrap { max-width: 1000px; margin: 0 auto; padding: 48px; }
  h1 { font-size: 48px; }
  p { font-size: 17px; line-height: 1.6; }
  ${css}
</style>
</head>
<body><div class="wrap">
${body}
<p>This paragraph exists so the page has real sentences in it, describing the product in plain language rather than a slogan.</p>
</div></body></html>`;

/** Each case: the tell, the fixture that must trip it, and the rule expected. */
const CASES = [
  {
    tell: 'arrow on every button',
    rule: 'tell-arrows',
    html: page(Array.from({ length: 4 }, (_, i) => `<a class="btn" href="#">Action ${i + 1} →</a>`).join('\n')),
  },
  {
    tell: 'card for everything',
    rule: 'tell-cards',
    html: page(Array.from({ length: 9 }, (_, i) => `<div class="card">Card ${i + 1}</div>`).join('\n'),
      '.card { border: 1px solid #ddd; border-radius: 12px; padding: 16px; }'),
  },
  {
    tell: 'three-item icon row',
    rule: 'tell-icon-trio',
    html: page(`<div class="row">
      <div><svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg><h3>Speed</h3></div>
      <div><svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg><h3>Safety</h3></div>
      <div><svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg><h3>Simplicity</h3></div>
    </div>`),
  },
  {
    tell: 'single italic word in headline',
    rule: 'tell-italic-headline',
    html: page('<h1>Built for the <em>restless</em></h1>'),
  },
  {
    tell: 'trendy serif as body font',
    rule: 'tell-serif',
    html: page('<h1>Heading</h1>', 'body { font-family: "Instrument Serif", Georgia, serif; }'),
  },
  {
    tell: 'separator dots inside a heading',
    rule: 'tell-dots',
    html: page('<h2>Design · Build · Ship</h2>'),
  },
  {
    tell: 'sparkle glyph',
    rule: 'tell-sparkle',
    html: page('<h1>Made better with AI ✦</h1>'),
  },
  {
    tell: 'hero glow',
    rule: 'tell-glow',
    html: page('<div class="glow"></div>', '.glow { filter: blur(120px); background: #7c3aed; width: 400px; height: 400px; }'),
  },
  {
    tell: 'grain overlay',
    rule: 'tell-grain',
    html: page('<div class="grain"></div>', '.grain { background-image: url("data:image/svg+xml,<svg><filter id="n"><feTurbulence baseFrequency="0.8"/></filter><rect filter="url(%23n)"/></svg>"); }'),
  },
  {
    tell: 'pale cream ground',
    rule: 'tell-cream',
    html: page('<section class="a">A</section><section class="b">B</section>',
      '.a { background: #FBF3E8; } .b { background: #FAF4EA; }'),
  },
  {
    tell: 'eyebrow label, once',
    rule: 'tell-eyebrow',
    html: page('<p class="eyebrow">Private weather service</p><h1>Forecast for growers</h1>',
      '.eyebrow { text-transform: uppercase; letter-spacing: .12em; font-size: 11px; }'),
  },
  {
    tell: 'eyebrow built without a tell-name class',
    rule: 'tell-eyebrow',
    html: page('<span class="overline">Field notes</span><h1>Forecast for growers</h1><h2>Method</h2><span class="overline">Method</span>',
      '.overline { text-transform: uppercase; letter-spacing: .1em; font-size: 12px; }'),
  },
  {
    tell: 'buzzword copy',
    rule: 'tell-buzzwords',
    html: page('<h1>Effortlessly authentic, quietly confident</h1><p>A calmer, more intentional way to work.</p>'),
  },
  {
    tell: 'pulsing status dot',
    rule: 'tell-pulse-dot',
    html: page('<span class="live"><i class="dot"></i>Live</span>',
      '.live .dot { width: 8px; height: 8px; border-radius: 50%; background: #22c55e; animation: pulse 2s infinite; } @keyframes pulse { 50% { opacity: .4; } }'),
  },
  {
    tell: 'static "Live" green dot',
    rule: 'tell-status-dot',
    html: page('<span class="live"><i class="dot"></i>Live</span>',
      '.live .dot { width: 7px; height: 7px; border-radius: 50%; background: #22c55e; }'),
  },
  {
    tell: 'scroll fade-ins',
    rule: 'tell-fade-scroll',
    html: page('<div class="reveal">Content</div><script>new IntersectionObserver(() => {}).observe(document.body);</script>',
      '.reveal { opacity: 0; }'),
  },
  {
    tell: 'numbered sections',
    rule: 'tell-numbered',
    html: page('<h2>01 — Discover</h2><h2>02 — Design</h2><h2>03 — Ship</h2>'),
  },
  {
    tell: 'coloured side border on cards',
    rule: 'tell-side-border',
    html: page('<div class="card">One</div><div class="card">Two</div>',
      '.card { border-left: 4px solid #c2410c; padding: 16px; }'),
  },
  {
    tell: 'pill label',
    rule: 'tell-pill',
    html: page('<span class="pill">New</span><span class="pill">Beta</span><span class="pill">v2</span>',
      '.pill { border: 1px solid #ddd; border-radius: 999px; padding: 2px 10px; font-size: 11px; text-transform: uppercase; }'),
  },
  {
    tell: 'invented statistic',
    rule: 'tell-invented-stat',
    html: page('<p>97% of growers saw better yields in one season.</p>'),
    brief: 'landing page for a weather service for fruit growers, just build it',
  },
  // After Impeccable's slop catalogue.
  {
    tell: 'gradient-filled text',
    rule: 'tell-gradient-text',
    html: page('<h2 class="g">Frost alerts</h2>', '.g { background: linear-gradient(90deg, #f43f5e, #6366f1); -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; }'),
  },
  {
    tell: 'decorative grid background',
    rule: 'tell-pattern-bg',
    html: page('<section class="grid"><h2>Method</h2></section>', '.grid { background-image: linear-gradient(#eee 1px, transparent 1px), linear-gradient(90deg, #eee 1px, transparent 1px); background-size: 32px 32px; }'),
  },
  {
    tell: 'stripe background',
    rule: 'tell-pattern-bg',
    html: page('<section class="s"><h2>Method</h2></section>', '.s { background: repeating-linear-gradient(45deg, #f4f4f4 0 4px, #fff 4px 12px); }'),
  },
  {
    tell: 'auto-scrolling marquee',
    rule: 'tell-marquee',
    html: page('<div class="marquee"><div class="track">Orchard A · Orchard B · Orchard C</div></div>', '.track { animation: slide 30s linear infinite; } @keyframes slide { to { transform: translateX(-50%); } }'),
  },
  {
    tell: 'hard offset shadow',
    rule: 'tell-hard-shadow',
    html: page('<div class="box">Block 4</div>', '.box { border: 2px solid #111; box-shadow: 6px 6px 0 #111; }'),
  },
  {
    tell: 'blinking cursor on static copy',
    rule: 'tell-blink-cursor',
    html: page('<h2>Frost risk<span class="cursor">|</span></h2>', '.cursor { animation: blink 1s step-end infinite; } @keyframes blink { 50% { opacity: 0; } }'),
  },
];

// A page with none of the tells must produce no tell findings at all.
const CLEAN = page(`
<h1>Frost timing for four orchards</h1>
<p>We model ground temperature per block from the nearest station, then call you at 05:30 if the treeline is at risk.</p>
<h2>Method</h2>
<p>Three sensors per block, checked against ten seasons of local records.</p>
`);

const TAG_RULES = /^tell-/;
let failures = 0;
let checked = 0;

for (const c of CASES) {
  const report = gate.checkStatic(c.html, null, { type: 'website', brief: c.brief || null });
  const hit = report.findings.find((f) => f.rule === c.rule);
  checked++;
  if (!hit) {
    failures++;
    const got = report.findings.filter((f) => TAG_RULES.test(f.rule)).map((f) => f.rule);
    console.log(`MISS  ${c.tell.padEnd(42)} expected ${c.rule}${got.length ? ` · got ${got.join(', ')}` : ' · got nothing'}`);
  } else {
    console.log(`ok    ${c.tell.padEnd(42)} ${hit.severity}:${hit.rule}`);
  }
}

const clean = gate.checkStatic(CLEAN, null, { type: 'website', brief: 'a weather service for fruit growers' });
const cleanTells = clean.findings.filter((f) => TAG_RULES.test(f.rule));
checked++;
if (cleanTells.length) {
  failures++;
  console.log(`FAIL  clean page must stay clean              got ${cleanTells.map((f) => f.rule).join(', ')}`);
} else {
  console.log(`ok    clean page stays clean`);
}

console.log(`\n${checked - failures}/${checked} passed`);
process.exit(failures ? 1 : 0);
