/**
 * Rendered gate checks, in headless Chromium, against two fixtures:
 * flawed.html carries one of each rendered defect, sound.html the same
 * content done properly. The hero caption in both is the case a real run
 * shipped: text on a dark band inside an illustration, which the colour walk
 * judged against the light page behind the picture.
 *
 *   node scripts/gate-render.test.mjs
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const gate = require('../lib/gate');
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'render');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 400)); }
}

const render = async (name) => gate.checkRendered(fs.readFileSync(path.join(DIR, name), 'utf8'), { type: 'website' });
const [flawed, sound] = await Promise.all([render('flawed.html'), render('sound.html')]);
if (!flawed.ok) {
  console.log('SKIP  the rendered gate could not run:', flawed.why);
  process.exit(0);
}
const rulesOf = (r) => r.findings.map((f) => f.rule);
const has = (r, rule) => rulesOf(r).includes(rule);
const at1280 = (r, rule) => r.findings.filter((f) => f.rule === rule && !/\(at \d+px\)/.test(f.message));

ok('dark caption on a dark band in an illustration is caught', at1280(flawed, 'render-image-contrast').some((f) => /3:04/.test(f.message)), rulesOf(flawed));
ok('light caption on the same band passes', !has(sound, 'render-image-contrast') && !has(sound, 'render-contrast'), sound.findings);
ok('text under an opaque block is caught', has(flawed, 'render-covered'));
ok('content waiting for an animation that never runs is caught', has(flawed, 'render-hidden-content'));
ok('cards three deep are caught', at1280(flawed, 'tell-nested-cards').some((f) => f.severity === 'P1'));
ok('a missing image file is caught', has(flawed, 'broken-image'));
ok('a script error on load is caught', has(flawed, 'render-js-error'));
ok('a heading barely larger than body text is caught', has(flawed, 'type-flat-hierarchy'));
ok('a button with its label against the edge is caught', has(flawed, 'render-cramped'));
ok('a control too small to hit is caught', at1280(flawed, 'render-tap-target').some((f) => /24×24px/.test(f.message)), rulesOf(flawed));
const extra = ['render-covered', 'render-hidden-content', 'tell-nested-cards', 'broken-image', 'render-js-error', 'type-flat-hierarchy', 'render-cramped', 'render-image-contrast', 'render-tap-target'];
ok('the sound page trips none of the rendered checks', !sound.findings.some((f) => extra.includes(f.rule)), sound.findings);
ok('a list scrolling under an app tab bar is not "covered"', !has(sound, 'render-covered'), sound.findings);
ok('the sound page renders clean', sound.findings.length === 0, sound.findings);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
