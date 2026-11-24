/**
 * Proof for the live hue/chroma scrub.
 *
 * The question was whether to move the theme engine onto OKLCH CSS variables so
 * users can drag hue/chroma without breaking contrast. This script takes the
 * answer that was implemented — hex storage, OKLCH *derivation* — and checks
 * every palette across a full hue rotation: nothing may drop below AA.
 *
 * Run: node scripts/scrub-demo.mjs
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const o = require('../lib/oklch');
const palettes = require('../lib/palettes');

const PAIRS = [
  ['text', 'background'], ['text', 'surface'], ['text', 'surfaceRaised'], ['text', 'surfaceSunken'],
  ['textMuted', 'background'], ['textMuted', 'surface'], ['textMuted', 'surfaceRaised'], ['textMuted', 'surfaceSunken'],
];

let worst = { ratio: Infinity };
let failures = 0;
let moved = 0;

for (const p of palettes.list()) {
  for (let dh = 0; dh < 360; dh += 30) {
    for (const dc of [-0.02, 0, 0.02]) {
      const out = o.retintNeutrals(p.tokens, { dh, dc });
      for (const [fg, bg] of PAIRS) {
        const r = o.contrast(out[fg], out[bg]);
        if (r < worst.ratio) worst = { ratio: r, palette: p.id, dh, dc, pair: `${fg}/${bg}` };
        if (r < 4.5) {
          failures++;
          if (failures <= 5) console.log(`FAIL ${p.id} dh=${dh} dc=${dc} ${fg}/${bg} = ${r.toFixed(2)}`);
        }
      }
      moved += Object.keys(p.tokens).filter((k) => out[k] !== p.tokens[k]).length;
    }
  }
}

const combos = palettes.list().length * 12 * 3;
console.log(`\n${combos} scrubbed variants across ${palettes.list().length} palettes`);
console.log(`worst text pair: ${worst.ratio.toFixed(2)}:1 (${worst.palette} ${worst.pair}, dh=${worst.dh}, dc=${worst.dc})`);
console.log(`${moved} token values moved in total`);
console.log(failures ? `\n${failures} AA failures — scrub is NOT safe to expose` : '\nEvery variant clears AA — scrub is safe to expose');
process.exit(failures ? 1 : 0);
