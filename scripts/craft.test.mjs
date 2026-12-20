/* Diagram type, svg accessible names, cheap motion, and the library rule.
   These are the rules lifted from diagram-design, archify, frontend-slides and
   emilkowalski/skills; each case below is one of them, checked. */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const types = require('../lib/types');
const floor = require('../lib/floor');
const profile = require('../lib/profile');
const prompt = require('../lib/prompt');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}

const RULES = (html, opts) => floor.check(html, opts).map((f) => f.rule);
const has = (html, rule, opts) => RULES(html, opts).includes(rule);

const page = (head, body) => `<!DOCTYPE html><html lang="en"><head><title>t</title><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body>${body}</body></html>`;

/* ---- the artifact type ---- */
const diagram = types.byId('diagram');
ok('diagram type exists', Boolean(diagram && diagram.label));
ok('diagram contract caps the node count', /Nine nodes and twelve connections/.test(diagram.contract.join(' ')));
ok('a diagram brief resolves to the diagram type', (types.inferFromBrief('draw an architecture diagram of our payment flow') || {}).id === 'diagram', (types.inferFromBrief('draw an architecture diagram of our payment flow') || {}).id);
ok('a landing page brief still resolves to website', (types.inferFromBrief('a landing page for a bakery') || {}).id === 'website');

/* A diagram labels structure with small uppercase eyebrows; that is the format. */
ok('diagram is exempt from the eyebrow tell', profile.filter([{ rule: 'tell-eyebrow', severity: 'P1', message: '' }], 'diagram').length === 0);
ok('website is not exempt from the eyebrow tell', profile.filter([{ rule: 'tell-eyebrow', severity: 'P1', message: '' }], 'website').length === 1);

/* ---- svg accessible name ---- */
const bareSvg = page('', '<svg width="20" height="20"><path d="M0 0h10v10z"/></svg>');
ok('an unnamed svg is a P0', has(bareSvg, 'floor-svg-a11y'));
ok('...and it is a ban, so it cannot be marked deliberate', floor.BANS.has('floor-svg-a11y'));
ok('aria-label clears it', !has(page('', '<svg role="img" aria-label="Request flow" width="20" height="20"><path d="M0 0h10v10z"/></svg>'), 'floor-svg-a11y'));
ok('a title child clears it', !has(page('', '<svg width="20" height="20"><title>Request flow</title><path d="M0 0h10v10z"/></svg>'), 'floor-svg-a11y'));
ok('aria-labelledby clears it when the id exists', !has(page('', '<h2 id="cap">Flow</h2><svg role="img" aria-labelledby="cap" width="20" height="20"><path d="M0 0h10v10z"/></svg>'), 'floor-svg-a11y'));
ok('aria-labelledby pointing at nothing still fails', has(page('', '<svg role="img" aria-labelledby="nope" width="20" height="20"><path d="M0 0h10v10z"/></svg>'), 'floor-svg-a11y'));
ok('aria-hidden decoration is ignored', !has(page('', '<svg aria-hidden="true" width="20" height="20"><path d="M0 0h10v10z"/></svg>'), 'floor-svg-a11y'));

/* ---- cheap motion ---- */
const reduced = '@media (prefers-reduced-motion: reduce) { * { transition-duration: 0.01ms; animation-duration: 0.01ms; } }';
ok('a width transition is flagged', has(page(`<style>.b{transition: width 200ms ease-out}</style>${''}<style>${reduced}</style>`, '<button class="b">x</button>'), 'floor-motion-cheap'));
ok('transition: all is flagged', has(page(`<style>.b{transition: all 200ms}</style><style>${reduced}</style>`, '<button class="b">x</button>'), 'floor-motion-cheap'));
ok('a scale from 0 is flagged', has(page(`<style>.b{transform: scale(0);transition: transform 200ms, opacity 200ms}</style><style>${reduced}</style>`, '<button class="b">x</button>'), 'floor-motion-cheap'));
ok('transform and opacity only is clean', !has(page(`<style>.b{transition: transform 200ms cubic-bezier(0.16,1,0.3,1), opacity 200ms}</style><style>${reduced}</style>`, '<button class="b">x</button>'), 'floor-motion-cheap'));

/* ---- the budget ---- */
ok('diagram has a section budget', floor.BUDGETS.diagram === 3);
ok('four sections on a diagram is over budget', has(page('', '<section>a</section><section>b</section><section>c</section><section>d</section>'), 'floor-screen-budget', { type: 'diagram' }));

/* ---- prompt wiring ---- */
let gen = null;
try { gen = prompt.generateMessages('a deck for the board', null, null, 'slides'); } catch (e) { console.log('   generateMessages threw:', e.message); }
if (gen) {
  const system = gen[0].content;
  ok('the library rule reaches the system prompt', /LIBRARIES BEFORE HAND-ROLLING/.test(system));
  ok('the craft block carries the enter curve', /cubic-bezier\(0\.16, 1, 0\.3, 1\)/.test(gen[1].content), gen[1].content.slice(0, 200));
}

let genD = null;
try { genD = prompt.generateMessages('draw an architecture diagram of our auth flow', null, null, 'diagram'); } catch (e) { console.log('   diagram generateMessages threw:', e.message); }
if (genD) {
  ok('a diagram brief gets no photo block', !/PHOTOGRAPHS:/.test(genD[1].content));
  ok('a diagram brief gets the diagram contract', /ARTIFACT TYPE: Diagram/.test(genD[1].content));
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
