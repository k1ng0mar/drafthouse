/* Curated palette library: 15 presets, AA text, visible focus rings. */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const palettes = require('../lib/palettes');
const gate = require('../lib/gate');
const oklch = require('../lib/oklch');

const EXPECTED = [
  'braun-anodized', 'swiss-klein', 'celadon-sumi', 'limestone-drafting',
  'carbon-cobalt', 'ultramarine-lemon',
  'obsidian-precision', 'titanium-vermilion', 'nordic-fjord', 'phosphor-amber',
  'ink-ember', 'oxblood-bone', 'basalt-citron', 'midnight-signal', 'forest-brass',
];
const TOKENS = [
  'background', 'surface', 'surfaceRaised', 'surfaceSunken',
  'text', 'textMuted', 'borderSubtle', 'borderStrong',
  'primary', 'primaryHover', 'onPrimary', 'primarySubtle',
  'accent', 'onAccent', 'focusRing',
];
const PAIRS = [
  ['text', 'background'], ['textMuted', 'background'],
  ['text', 'surface'], ['textMuted', 'surface'],
  ['text', 'surfaceRaised'], ['textMuted', 'surfaceRaised'],
  ['text', 'surfaceSunken'], ['textMuted', 'surfaceSunken'],
  ['text', 'primarySubtle'], ['textMuted', 'primarySubtle'],
  ['accent', 'background'], ['accent', 'surface'],
  ['onPrimary', 'primary'], ['onAccent', 'accent'],
];

let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : String(detail).slice(0, 200)); }
}

const list = palettes.list();
const ids = list.map((p) => p.id);
ok('library has 15 curated palettes', list.length === 15, ids.length);
ok('ids match the final curation and order', JSON.stringify(ids) === JSON.stringify(EXPECTED), ids);
ok('six light and nine dark', palettes.byMode('light').length === 6 && palettes.byMode('dark').length === 9);

for (const mode of ['light', 'dark']) {
  const group = palettes.byMode(mode);
  let min = Infinity;
  let pair = '';
  for (let i = 0; i < group.length; i++) {
    for (let j = i + 1; j < group.length; j++) {
      const d = oklch.deltaE(group[i].tokens.primary, group[j].tokens.primary);
      if (d < min) { min = d; pair = `${group[i].id}/${group[j].id}`; }
    }
  }
  ok(`${mode}: action colours stay separated`, min >= 4.5, `${pair} ${min.toFixed(1)}`);
}

for (const p of list) {
  const t = p.tokens;
  const l = (key) => oklch.hexToOklch(t[key]).l;
  ok(`${p.id}: canonical 15 tokens`, TOKENS.every((k) => /^#[0-9a-f]{6}$/i.test(t[k] || '')), TOKENS.filter((k) => !t[k]));
  const weak = PAIRS.filter(([a, b]) => (gate.contrast(t[a], t[b]) || 0) < 4.5);
  ok(`${p.id}: AA on every text pair`, weak.length === 0, weak.map(([a, b]) => `${a}/${b}=${gate.contrast(t[a], t[b]).toFixed(2)}`));
  ok(`${p.id}: focus ring is distinct`, oklch.deltaE(t.focusRing, t.primary) >= 8, oklch.deltaE(t.focusRing, t.primary).toFixed(1));
  const weakRing = ['background', 'surface', 'surfaceRaised', 'surfaceSunken', 'primarySubtle'].filter((k) => (gate.contrast(t.focusRing, t[k]) || 0) < 3);
  ok(`${p.id}: focus ring stays visible`, weakRing.length === 0, weakRing);
  ok(`${p.id}: sunken sits behind the page`, l('surfaceSunken') < l('background'), `${l('surfaceSunken').toFixed(3)} >= ${l('background').toFixed(3)}`);
  if (p.mode === 'dark') ok(`${p.id}: selected tint lifts off surface`, l('primarySubtle') - l('surface') >= 0.03, (l('primarySubtle') - l('surface')).toFixed(3));
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
