/* Studio theme contract: three curated palettes over one Drafthouse Atelier
 * type pairing, every one of them clearing WCAG AA on the pairs the studio
 * actually paints.
 *
 * The palette and type assertions used to lock the old Ink language (Zodiak /
 * Satoshi / Ranade, one typeface per theme). Atelier is a pairing rather than
 * three voices, so the contract is now: colour varies, voice does not — and the
 * contrast is computed from this file rather than taken on trust.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : String(detail).slice(0, 300)); }
}

const dots = [...html.matchAll(/data-theme-set="([^"]+)"/g)].map(m => m[1]);
ok('exactly three studio themes', dots.length === 3, dots);
ok('theme ids are ink, obsidian and midnight', dots.join() === 'ink,obsidian,midnight', dots);
ok('old four theme ids are gone', !['folio', 'paper', 'noir', 'slate'].some(id => dots.includes(id)), dots);

/* ── type: one pairing, declared once ─────────────────────── */
ok('Google Fonts supplies the Atelier pairing',
  /fonts\.googleapis\.com\/css2/.test(html)
  && ['Libre+Baskerville', 'Lato', 'Source+Code+Pro'].every(f => html.includes(f)),
  html.slice(0, 1200));
ok('the old Fontshare stylesheet for studio fonts is gone', !/api\.fontshare\.com\/v2\/css/.test(html));

const rootBlock = (() => {
  const start = css.indexOf(':root {');
  if (start < 0) return '';
  const end = css.indexOf('\n}', start);
  return css.slice(start, end < 0 ? '' : end + 2);
})();
const themeBlock = (name) => {
  const start = css.indexOf(`[data-theme="${name}"]`);
  if (start < 0) return '';
  const end = css.indexOf('\n}', start);
  return css.slice(start, end < 0 ? start + 1200 : end + 2);
};
ok('display is Libre Baskerville', /--font-display:\s*"Libre Baskerville"/.test(rootBlock));
ok('controls are Lato', /--font-body:\s*"Lato"/.test(rootBlock));
ok('tokens are Source Code Pro', /--font-mono:\s*"Source Code Pro"/.test(rootBlock));
ok('no theme overrides the pairing', !/--font-(?:body|display|mono)/.test(
  ['ink', 'obsidian', 'midnight'].map(themeBlock).join('\n')));

/* ── colour ───────────────────────────────────────────────── */
ok('default is Atelier light: alabaster ground, espresso ink, clay accent',
  ['#FEF8F6', '#F2EDEA', '#1D1B1A', '#463C31', '#B84B31'].every(c => rootBlock.includes(c)),
  rootBlock.slice(0, 600));
const obsidian = themeBlock('obsidian');
ok('obsidian is the spec\'s own dark palette',
  ['#141312', '#211F1E', '#E7E1DF', '#D3C4B5', '#988F87'].every(c => obsidian.includes(c)),
  obsidian.slice(0, 600));
const midnight = themeBlock('midnight');
ok('midnight is the spec\'s cool tertiary taken to a dark ground',
  ['#1E222C', '#282D39', '#E4E8F4', '#A9B2C8', '#52555D'].every(c => midnight.includes(c)),
  midnight.slice(0, 600));
ok('no theme carries the old Ink palette',
  !['#F2EEE7', '#171717', '#D6533D', '#A49B8D', '#111310', '#C4E66A', '#111827', '#5277D9']
    .some(c => css.includes(c)));

/* Status colours are reserved for check verdicts in every theme. */
for (const name of ['ink', 'obsidian', 'midnight']) {
  const b = themeBlock(name);
  ok(`${name} carries pass, warn and error verdict colours`,
    ['--ok:', '--warn:', '--error:'].every(t => b.includes(t)), b.slice(0, 400));
}

/* ── the gate holds generated designs to AA, so does this ─── */
const toRGB = (h) => {
  h = String(h).trim().replace('#', '');
  if (h.length === 3) h = [...h].map(c => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
};
const lum = (h) => {
  const rgb = toRGB(h);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)];
  if (x == null || y == null) return null;
  const [hi, lo] = x > y ? [x, y] : [y, x];
  return (hi + 0.05) / (lo + 0.05);
};
const varsOf = (block) => Object.fromEntries(
  [...block.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map(m => [m[1], m[2].trim()]));
const base = varsOf(rootBlock);

const TEXT = [
  ['on-surface', 'bg'], ['on-surface', 'surface'], ['on-surface', 'surface-low'],
  ['on-surface', 'surface-high'], ['on-surface', 'surface-highest'],
  ['on-surface-var', 'bg'], ['on-surface-var', 'surface-low'], ['on-surface-var', 'surface'],
  ['on-primary', 'primary'], ['on-primary-cont', 'primary-cont'],
  ['on-cta', 'cta'], ['on-ink-btn', 'ink-btn'],
  ['tertiary', 'bg'], ['tertiary', 'surface-low'],
  ['error', 'bg'], ['error', 'error-cont'],
  ['warn', 'bg'], ['ok', 'bg'], ['on-ok-cont', 'ok-cont'],
  ['on-surface', 'stage'], ['on-surface-var', 'stage'],
];
const UI = [
  ['tertiary', 'bg'], ['tertiary', 'surface'], ['tertiary', 'surface-low'], ['tertiary', 'stage'],
  ['outline', 'bg'], ['outline', 'surface'],
  ['cta', 'bg'], ['primary', 'bg'],
];

for (const name of ['ink', 'obsidian', 'midnight']) {
  const t = { ...base, ...varsOf(themeBlock(name)) };
  const bad = [];
  for (const [fg, bg] of TEXT) {
    const r = ratio(t[`--${fg}`], t[`--${bg}`]);
    if (r == null) bad.push(`${fg} on ${bg} has no value`);
    else if (r < 4.5) bad.push(`${fg} on ${bg} = ${r.toFixed(2)}:1`);
  }
  for (const [fg, bg] of UI) {
    const r = ratio(t[`--${fg}`], t[`--${bg}`]);
    if (r == null) bad.push(`${fg} on ${bg} has no value`);
    else if (r < 3) bad.push(`${fg} on ${bg} = ${r.toFixed(2)}:1`);
  }
  ok(`${name} clears WCAG AA on every text pair and 3:1 on every control`, bad.length === 0, bad);
}

/* ── motion ───────────────────────────────────────────────── */
ok('the studio honours prefers-reduced-motion',
  /@media \(prefers-reduced-motion: reduce\)/.test(css));
ok('state changes run at the spec\'s 120ms',
  /--dur-state:\s*120ms/.test(css) && /var\(--dur-state\)/.test(css));

/* ── app wiring ───────────────────────────────────────────── */
ok('app allows only the three themes', /\['ink',\s*'obsidian',\s*'midnight'\]/.test(app));
ok('app defaults to ink', /\|\|\s*'ink'\)/.test(app));
ok('saved old themes migrate', /folio[\s\S]{0,200}obsidian[\s\S]{0,200}midnight/.test(app));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
