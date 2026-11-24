/**
 * Props tests: the schema is a contract, and the export must honour it exactly.
 *
 *   node scripts/props.test.mjs
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const props = require('../lib/props.js');
const gate = require('../lib/gate.js');

const doc = (body, schema) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Template</title>
<script type="application/json" id="dh-props">${schema}</script>
<style>body{font-family:system-ui;background:#fff;color:#111}</style>
</head><body>${body}</body></html>`;

const SCHEMA = JSON.stringify({
  props: [
    { key: 'headline', label: 'Headline', type: 'text', default: 'Hives on your roof', section: 'Content' },
    { key: 'contactUrl', label: 'Contact URL', type: 'url', default: 'mailto:hi@example.com', section: 'Store' },
    { key: 'showProof', label: 'Show proof section', type: 'boolean', default: true, section: 'Sections' },
  ],
});

const GOOD = doc(`
  <h1 data-prop="headline">Hives on your roof</h1>
  <a data-prop-href="contactUrl" href="mailto:hi@example.com">Book a survey</a>
  <section data-prop-if="showProof"><h2>Trusted by 40 buildings</h2><p>Real words here for the rendered gate.</p></section>
  <p>Plenty of readable sentences so the page is not empty at all.</p>
`, SCHEMA);

let fails = 0;
const check = (name, ok, detail = '') => {
  if (ok) console.log('ok    ' + name);
  else { fails++; console.log('FAIL  ' + name + (detail ? ' · ' + detail : '')); }
};

// 1. schema parsing
const schema = props.readSchema(GOOD);
check('schema parses three props', schema.length === 3, JSON.stringify(schema.map((p) => p.key)));
check('types survive', schema.map((p) => p.type).join(',') === 'text,url,boolean');

// 2. references
check('binds are discovered', props.referencedKeys(GOOD).sort().join(',') === 'contactUrl,headline,showProof');
check('a clean template audits clean', props.audit(GOOD).length === 0, JSON.stringify(props.audit(GOOD)));

// 3. mismatches are caught
const TYPO = GOOD.replace('data-prop="headline"', 'data-prop="headlin"');
check('unknown binding is P1', props.audit(TYPO).some((f) => f.rule === 'props-refs' && f.severity === 'P1'));
const BROKEN = GOOD.replace(/"props":\[/, '"props":['); // valid JSON, still fine
const BROKEN_JSON = GOOD.replace('{"props":', '{props:');
check('broken JSON is P1', props.audit(BROKEN_JSON).some((f) => f.rule === 'props-schema' && f.severity === 'P1'));
check('refs without schema is P1', props.audit(GOOD.replace(/<script[\s\S]*?<\/script>/, '')).some((f) => f.rule === 'props-schema'));

// 4. application is deterministic and escapes
const out = props.apply(GOOD, { headline: 'Bees <script> & honey', contactUrl: 'https://example.com/x?a=1&b=2', showProof: false });
check('text prop applied and escaped', out.includes('Bees &lt;script&gt; &amp; honey'));
check('url prop applied', out.includes('href="https://example.com/x?a=1&amp;b=2"'));
check('false boolean hides the section', /<section[^>]*hidden/.test(out));
const on = props.apply(GOOD, { showProof: true });
check('true boolean leaves it visible', !/<section[^>]*hidden/.test(on));
check('the schema itself is untouched', /id="dh-props"/.test(out));

// 5. defaults come back when nothing is stored
const vals = props.valuesFor(schema, {});
check('defaults resolve', vals.headline === 'Hives on your roof' && vals.showProof === true);
check('stored values override, coerced', props.valuesFor(schema, { showProof: 'false' }).showProof === false);

// 6. the gate sees it, and a website without a template is only a note
const g1 = gate.checkStatic(GOOD, null, { type: 'website' });
check('gate accepts a clean template', !g1.findings.some((f) => f.rule.startsWith('props-')), JSON.stringify(g1.findings.map((f) => f.rule)));
const g2 = gate.checkStatic(TYPO, null, { type: 'website' });
check('gate blocks a mismatched binding', g2.findings.some((f) => f.rule === 'props-refs' && f.severity === 'P1'));

console.log(`\n${13 - fails}/13 passed`);
process.exit(fails ? 1 : 0);
