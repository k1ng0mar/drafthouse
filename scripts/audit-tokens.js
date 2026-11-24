'use strict';
/* Token AA audit: every direction and design system must pass WCAG AA on the
 * four pairs the gate checks. Run: node scripts/audit-tokens.js  (exits 1 on fail) */
const gate = require('../lib/gate');
const directions = require('../lib/directions');
const designsystem = require('../lib/designsystem');
const store = require('../lib/store');
const palettes = require('../lib/palettes');

const PAIRS = [['text', 'background'], ['muted', 'background'], ['text', 'surface'], ['accentText', 'accent']];
let bad = 0;

function check(kind, id, colors) {
  for (const [a, b] of PAIRS) {
    if (!colors[a] || !colors[b]) continue;
    const r = gate.contrast(colors[a], colors[b]);
    if (r != null && r < 4.5) {
      bad++;
      const alt = gate.compliantColor(colors[a], colors[b], 4.5);
      console.log(`FAIL ${kind}/${id} ${a} ${colors[a]} on ${b} ${colors[b]} = ${r.toFixed(2)}${alt ? ` (use ${alt} for ${a})` : ''}`);
    }
  }
}

for (const d of directions.DIRECTIONS || []) check('direction', d.id, (d.tokens || {}).colors || {});
const systems = (() => {
  try { return store.listSystems() || []; } catch { return []; }
})();
if (!systems.length) check('system', 'default', ((designsystem.DEFAULT_SYSTEM || {}).tokens || {}).colors || {});
for (const s of systems) check('system', s.id, (s.tokens || {}).colors || {});
// Palettes are an independent axis: each must stand on its own for AA.
for (const p of palettes.list()) {
  check('palette', p.id, {
    text: p.tokens.text, muted: p.tokens.muted, background: p.tokens.bg,
    surface: p.tokens.surface, accentText: p.tokens.accentText, accent: p.tokens.accent,
  });
}
console.log(bad ? `${bad} failing pair(s)` : 'All tokens pass AA');
process.exit(bad ? 1 : 0);
