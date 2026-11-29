/* Studio theme contract: three curated looks, each with its own Fontshare family. */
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
ok('Fontshare supplies Zodiak, Satoshi and Ranade', /api\.fontshare\.com\/v2\/css/.test(html) && ['zodiak', 'satoshi', 'ranade'].every(f => html.includes(f)), html.slice(0, 1200));
ok('Google Fonts link is gone', !/fonts\.googleapis\.com/.test(html));

const themeBlock = (name) => {
  const start = css.indexOf(`[data-theme="${name}"]`);
  if (start < 0) return '';
  const end = css.indexOf('\n}', start);
  return css.slice(start, end < 0 ? start + 1200 : end + 2);
};
ok('default uses Ink, Charcoal, Paper, Vermilion and Stone', ['#171717', '#252525', '#F2EEE7', '#D6533D', '#A49B8D'].every(c => css.slice(0, css.indexOf('/* ── themes')).includes(c)));
const obsidian = themeBlock('obsidian');
ok('obsidian uses the acid palette', ['#111310', '#20231E', '#E9E9DF', '#C4E66A', '#858B7C'].every(c => obsidian.includes(c)), obsidian.slice(0, 600));
const midnight = themeBlock('midnight');
ok('midnight uses the cobalt palette', ['#111827', '#1D2939', '#F3F0E9', '#5277D9', '#929BAA'].every(c => midnight.includes(c)), midnight.slice(0, 600));
ok('ink theme gets Zodiak', /\[data-theme="ink"\][^}]*--font-(?:body|display):\s*"Zodiak"/.test(css));
ok('obsidian theme gets Ranade', /\[data-theme="obsidian"\][^}]*--font-(?:body|display):\s*"Ranade"/.test(css));
ok('midnight theme gets Satoshi', /\[data-theme="midnight"\][^}]*--font-(?:body|display):\s*"Satoshi"/.test(css));
ok('app allows only the three themes', /\['ink',\s*'obsidian',\s*'midnight'\]/.test(app));
ok('app defaults to ink', /\|\|\s*'ink'\)/.test(app));
ok('saved old themes migrate', /folio[\s\S]{0,200}obsidian[\s\S]{0,200}midnight/.test(app));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
