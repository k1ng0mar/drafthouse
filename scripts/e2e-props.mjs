import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = require(path.join(ROOT, 'node_modules/playwright-core'));
const ID = 'be2a0a0b122e';

// ── 1. give the stored artifact a props schema + bindings ────────────────────
const file = `${ROOT}/data/projects/${ID}/project.json`;
const project = JSON.parse(fs.readFileSync(file, 'utf8'));
let html = project.artifact.html;

const schema = {
  props: [
    { key: 'headline', label: 'Headline', type: 'text', default: '', section: 'Content' },
    { key: 'contactUrl', label: 'Contact link', type: 'url', default: 'mailto:hello@strandklimat.se', section: 'Store' },
    { key: 'showProof', label: 'Show proof band', type: 'boolean', default: true, section: 'Sections' },
  ],
};

const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
if (!h1) throw new Error('no h1');
schema.props[0].default = h1[1].replace(/<[^>]*>/g, '').trim().slice(0, 80);
html = html.replace(/<h1([^>]*)>/i, '<h1$1 data-prop="headline">');
html = html.replace(/<a([^>]*href="[^"]*"[^>]*)>/i, '<a$1 data-prop-href="contactUrl">');

// find a plausible proof band, or wrap the first section after the hero
const sectionMatch = [...html.matchAll(/<section[^>]*>/gi)][1];
if (sectionMatch) html = html.replace(sectionMatch[0], sectionMatch[0].replace(/>$/, ' data-prop-if="showProof">'));

html = html.replace('</head>', `<script type="application/json" id="dh-props">${JSON.stringify(schema)}</script>\n</head>`);
project.artifact.html = html;
project.props = {};                       // deterministic start
if (project.artboards && project.artboards[0]) {
  project.artboards[0].html = html;
  project.artboards[0].props = {};
}
fs.writeFileSync(file, JSON.stringify(project, null, 1));

// ── 2. drive the studio ─────────────────────────────────────────────────────
const browser = await chromium.launch({
  executablePath: '/home/ubuntu/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome',
  args: ['--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.addInitScript((id) => sessionStorage.setItem('dh-project', JSON.stringify({ id })), ID);
await page.goto('http://localhost:7749/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);

await page.click('#btn-props');
await page.waitForSelector('#props-fields .prop-row');
await page.waitForTimeout(400);
const fields = await page.$$eval('#props-fields .prop-row', (rows) => rows.map((r) => r.querySelector('span').textContent));
await page.screenshot({ path: `${ROOT}/shots/props-panel.png` });

const iframe = page.frameLocator('#canvas');
const before = await iframe.locator('h1').first().innerText();

await page.fill('#props-fields .prop-row textarea, #props-fields .prop-row input[type="text"]', 'Frost warnings before dawn');
await page.waitForTimeout(700);
const after = await iframe.locator('h1').first().innerText();

// boolean toggle
const sectionVisibleBefore = await iframe.locator('section[data-prop-if]').first().isVisible();
await page.click('#props-fields .prop-row input[type="checkbox"]');
await page.waitForTimeout(500);
const sectionVisibleAfter = await iframe.locator('section[data-prop-if]').first().isVisible();
await page.screenshot({ path: `${ROOT}/shots/props-applied.png` });

// persistence: reload and re-open
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const persisted = await page.frameLocator('#canvas').locator('h1').first().innerText();

console.log(JSON.stringify({
  fields,
  before: before.slice(0, 60),
  after: after.slice(0, 60),
  sectionHiddenByProp: sectionVisibleBefore && !sectionVisibleAfter,
  persistedAfterReload: persisted.includes('Frost warnings'),
  pageErrors: errors,
}, null, 1));

await browser.close();
