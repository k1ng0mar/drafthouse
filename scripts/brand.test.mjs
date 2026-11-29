/* Brand mark is the real logo, not the old D placeholder. */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
const mark = fs.readFileSync(path.join(root, 'public/assets/drafthouse-mark.png'));

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : String(detail).slice(0, 200)); }
}

ok('favicon uses the brand mark', /rel="icon" href="\/assets\/drafthouse-mark\.png"/.test(html));
ok('topbar uses the brand mark', /<img class="brand-mark" src="\/assets\/drafthouse-mark\.png" alt="">/.test(html));
ok('setup rail uses the brand mark', (html.match(/<img class="brand-mark"/g) || []).length === 2);
ok('old D placeholders are gone', !html.includes('<span class="brand-mark">D</span>'));
ok('brand mark is a PNG', mark.slice(1, 4).toString() === 'PNG');
ok('brand mark has alpha', (mark[25] & 0x0f) === 6);
ok('brand mark keeps its box from growing', /\.brand-mark\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px;[^}]*object-fit:\s*contain;/s.test(css));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
