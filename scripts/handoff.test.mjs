/**
 * Handoff manifest tests: every number in the document must come from the
 * project, not from the writer.
 *
 *   node scripts/handoff.test.mjs
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const handoff = require('../lib/handoff.js');
const gate = require('../lib/gate.js');

const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Honey</title>
<script type="application/json" id="dh-props">{"props":[{"key":"headline","label":"Headline","type":"text","default":"Hives on your roof"},{"key":"showProof","label":"Show proof","type":"boolean","default":true}]}</script>
</head><body><h1 data-prop="headline">Hives on your roof</h1><section data-prop-if="showProof"><p>Real words.</p></section></body></html>`;

const project = {
  id: 'abc123',
  name: 'Rooftop beekeeping landing page for Rotterdam offices',
  type: 'website',
  palette: 'braun-anodized',
  typography: 'cabinet-switzer',
  activeArtboard: 'ab_1',
  artboards: [
    { id: 'ab_1', name: 'Hero', html, gate: { pass: false, modes: ['static', 'rendered'], rounds: 2, findings: [{ severity: 'P0', rule: 'tell-eyebrow', message: 'eyebrow label over the heading' }] } },
  ],
};

const md = handoff.build(project);
let fails = 0;
const check = (name, ok, detail = '') => {
  if (ok) console.log('ok    ' + name);
  else { fails++; console.log('FAIL  ' + name + (detail ? ' · ' + detail : '')); }
};

check('has a readable title', /^# Rooftop beekeeping landing page/.test(md));
check('long names are trimmed', md.split('\n')[0].length < 90, String(md.split('\n')[0].length));
check('screen map names the artboard', /\| Hero \| `ab_1` \| blocked \|/.test(md));

// colour table: every ratio must equal the gate's own maths
const rows = [...md.matchAll(/\| `--text` \| body copy \| `(#[0-9a-f]{6})` \| ([\d.]+):1/g)];
check('text row printed', rows.length === 1);
const pal = require('../lib/palettes.js').byId('braun-anodized');
// Independent WCAG maths (not the gate's function), so a shared bug cannot hide.
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const L = (h) => { const n = parseInt(h.slice(1), 16); return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
const [la, lb] = [L(pal.tokens.text), L(pal.tokens.background)];
const expected = ((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)).toFixed(2);
check('printed ratio equals measured ratio', rows[0] && rows[0][2] === expected, rows[0] ? `${rows[0][2]} vs ${expected}` : 'no row');

check('worst-pair verdict present', /worst [\d.]+:1 \(AA needs 4\.5:1\)/.test(md));
check('type pairing section has licence', /ITF-FFL-2\.0/.test(md) && /does not bundle or redistribute font files/.test(md));
check('props table lists the schema', /`headline` \| Headline \| text/.test(md) && /`showProof` \| Show proof \| boolean/.test(md));
check('gate section reports the blocker', /\*\*blocked\*\*/.test(md) && /`tell-eyebrow`/.test(md));
check('gate is dated as historical', /Recorded during the last generation/.test(md));
check('no invented screens', (md.match(/\| `ab_\d+` \|/g) || []).length === 1);

// empty project must not throw
const bare = handoff.build({ id: 'x', name: 'Untitled', type: 'website', artifact: { html: '<p>hi</p>' } });
check('minimal project still builds', bare.includes('## Colour tokens') && bare.includes('no editable fields'));

console.log(`\n${12 - fails}/12 passed`);
process.exit(fails ? 1 : 0);
