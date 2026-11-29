/* Built-in design systems appear in the picker and survive a data wipe. */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const presets = require('../lib/presetsystems');
const palettes = require('../lib/palettes');
const typography = require('../lib/typography');
const store = require('../lib/store');
const compose = require('../lib/compose');
const gate = require('../lib/gate');

let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : String(detail).slice(0, 200)); }
}

const all = presets.list();
const ids = all.map((s) => s.id);
const paletteIds = palettes.list().map((p) => p.id);
const themeIds = ['theme-ink', 'theme-obsidian', 'theme-midnight'];
const COLOR_KEYS = ['background', 'surface', 'text', 'muted', 'border', 'accent', 'accentText'];
const PAIRS = [['text', 'background'], ['muted', 'background'], ['text', 'surface'], ['accentText', 'accent']];

ok('18 built-in systems', all.length === 18, all.length);
ok('ids are unique', new Set(ids).size === ids.length, ids);
ok('every palette is a system', paletteIds.every((id) => ids.includes(id)), paletteIds.filter((id) => !ids.includes(id)));
ok('three studio themes are systems', themeIds.every((id) => ids.includes(id)), themeIds.filter((id) => !ids.includes(id)));
ok('store lists every built-in', all.every((s) => store.listSystems().some((x) => x.id === s.id)));

for (const s of all) {
  const c = s.tokens.colors;
  ok(`${s.id}: token roles present`, COLOR_KEYS.every((k) => /^#[0-9a-f]{6}$/i.test(c[k] || '')), COLOR_KEYS.filter((k) => !c[k]));
  const weak = PAIRS.filter(([a, b]) => (gate.contrast(c[a], c[b]) || 0) < 4.5);
  ok(`${s.id}: AA token pairs`, weak.length === 0, weak.map(([a, b]) => `${a}/${b}=${gate.contrast(c[a], c[b]).toFixed(2)}`));
  ok(`${s.id}: store loads it`, store.loadSystem(s.id).name === s.name);
  const made = compose.composeSystem({ designSystemId: s.id });
  ok(`${s.id}: compose locks it`, made.system.tokens.colors.accent === c.accent && made.system.name === s.name);
  if (s.paletteId) ok(`${s.id}: type preset resolves`, Boolean(typography.byId(s.typographyId)), s.typographyId);
}

let refused = false;
try { store.deleteSystem('theme-ink'); } catch { refused = true; }
ok('built-in systems cannot be deleted', refused);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
