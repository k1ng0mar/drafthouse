/* Curated palette library: 15 presets, all AA-clean with distinct focus rings. */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const palettes = require('../lib/palettes');
const gate = require('../lib/gate');

const EXPECTED = [
  'braun-anodized', 'swiss-klein', 'celadon-sumi', 'limestone-drafting',
  'carbon-cobalt', 'ultramarine-lemon',
  'obsidian-precision', 'titanium-vermilion', 'nordic-fjord', 'phosphor-amber',
  'ink-ember', 'oxblood-bone', 'basalt-citron', 'midnight-signal', 'forest-brass',
];
const CUT = ['cobalt-editorial', 'oxide-blueprint', 'juniper-chartreuse', 'vermilion-graphite', 'concrete-signal', 'mulberry-pistachio', 'viridian-fuchsia'];
const TOKENS = palettes.CANON;
const PAIRS = [
  ['text', 'background'], ['textMuted', 'background'],
  ['text', 'surface'], ['textMuted', 'surface'],
  ['text', 'surfaceRaised'], ['textMuted', 'surfaceRaised'],
  ['text', 'surfaceSunken'], ['textMuted', 'surfaceSunken'],
  ['text', 'primarySubtle'], ['textMuted', 'primarySubtle'],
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
ok('ids match the final curation', EXPECTED.every((id) => ids.includes(id)), ids.filter((id) => !EXPECTED.includes(id)));
ok('cut and unlisted palettes are gone', CUT.every((id) => !ids.includes(id)), ids.filter((id) => CUT.includes(id)));
ok('six light and nine dark', palettes.byMode('light').length === 6 && palettes.byMode('dark').length === 9);

for (const p of list) {
  const t = p.tokens;
  ok(`${p.id}: canonical 15 tokens`, TOKENS.every((k) => /^#[0-9a-f]{6}$/i.test(t[k] || '')), TOKENS.filter((k) => !t[k]));
  const weak = PAIRS.filter(([a, b]) => (gate.contrast(t[a], t[b]) || 0) < 4.5);
  ok(`${p.id}: AA on every surface`, weak.length === 0, weak.map(([a, b]) => `${a}/${b}=${gate.contrast(t[a], t[b]).toFixed(2)}`));
  ok(`${p.id}: focus ring is distinct`, String(t.focusRing).toLowerCase() !== String(t.primary).toLowerCase());
  const weakRing = ['background', 'surface', 'surfaceRaised', 'surfaceSunken'].filter((k) => (gate.contrast(t.focusRing, t[k]) || 0) < 3);
  ok(`${p.id}: focus ring stays visible`, weakRing.length === 0, weakRing);
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
