'use strict';
/* Token AA audit: every direction and design system must pass WCAG AA on the
 * pairs the gate checks. Run: node scripts/audit-tokens.js  (exits 1 on fail) */
const gate = require('../lib/gate');
const oklch = require('../lib/oklch');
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
  const t = p.tokens;
  check('palette', p.id, {
    text: t.text, muted: t.textMuted, background: t.background,
    surface: t.surface, accentText: t.onPrimary, accent: t.primary,
  });
  // Surfaces that hold text, and the action pair, must stand on their own.
  for (const [fg, bg] of [['text', 'surfaceRaised'], ['textMuted', 'surfaceRaised'], ['text', 'surfaceSunken'], ['textMuted', 'surfaceSunken'], ['text', 'primarySubtle'], ['textMuted', 'primarySubtle'], ['accent', 'background'], ['accent', 'surface'], ['onPrimary', 'primary'], ['onAccent', 'accent']]) {
    const r = gate.contrast(t[fg], t[bg]);
    if (r != null && r < 4.5) { bad++; console.log(`FAIL palette/${p.id} ${fg} ${t[fg]} on ${bg} ${t[bg]} = ${r.toFixed(2)}`); }
  }
  for (const bg of ['background', 'surface', 'surfaceRaised', 'surfaceSunken', 'primarySubtle']) {
    const r = gate.contrast(t.focusRing, t[bg]);
    if (r != null && r < 3) { bad++; console.log(`FAIL palette/${p.id} focusRing ${t.focusRing} on ${bg} ${t[bg]} = ${r.toFixed(2)}`); }
  }
  // A ring identical to the control it outlines is not a ring, whatever its contrast.
  if (oklch.deltaE(t.focusRing, t.primary) < 8) {
    bad++; console.log(`FAIL palette/${p.id} focusRing ${t.focusRing} too close to primary ${t.primary}`);
  }
}
console.log(bad ? `${bad} failing pair(s)` : 'All tokens pass AA');
process.exit(bad ? 1 : 0);
