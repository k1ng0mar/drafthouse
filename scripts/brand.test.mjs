/* Official lockups: serif wordmark in the topbar, D/play mark in favicon and setup. */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
const mark = fs.readFileSync(path.join(root, 'public/assets/drafthouse-mark.png'));
const wordmark = fs.readFileSync(path.join(root, 'public/assets/drafthouse-wordmark.png'));

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : String(detail).slice(0, 200)); }
}

ok('favicon uses the brand mark', /rel="icon" href="\/assets\/drafthouse-mark\.png"/.test(html));
ok('topbar uses the serif wordmark', /<img class="brand-wordmark" src="\/assets\/drafthouse-wordmark\.png" alt="Drafthouse">/.test(html));
ok('setup rail uses the brand mark', (html.match(/<img class="brand-mark"/g) || []).length === 1);
ok('old D placeholders are gone', !html.includes('<span class="brand-mark">D</span>'));
ok('brand mark is a PNG with alpha', mark.slice(1, 4).toString() === 'PNG' && (mark[25] & 0x0f) === 6);
ok('wordmark is a PNG with alpha', wordmark.slice(1, 4).toString() === 'PNG' && (wordmark[25] & 0x0f) === 6);
ok('wordmark keeps its box from growing', /\.brand-wordmark\s*\{[^}]*width:\s*auto;[^}]*height:\s*22px;[^}]*object-fit:\s*contain;/s.test(css));
ok('dark themes invert the wordmark', /data-theme="obsidian"\]\s+\.brand-wordmark,\s*\[data-theme="midnight"\]/.test(css));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
