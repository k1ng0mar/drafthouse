/**
 * Drafthouse Studio — browser test suite.
 *
 * Runs against a live studio (PORT 7749 by default) with Chromium, asserts the
 * behaviours that are easy to break silently, and keeps a screenshot for every
 * step so a failure can be looked at rather than guessed.
 *
 *   node scripts/e2e-ui.mjs                 # full suite
 *   node scripts/e2e-ui.mjs --only=theme    # one test by name substring
 *
 * Screenshots + summary land in shots/tests/<timestamp>/
 */
import fs from 'fs';
import path from 'path';
// Resolve playwright-core from the project, not from a machine-specific path.
// DH_PLAYWRIGHT overrides it (e.g. a skill bundle or a global install).
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const pkg = require(process.env.DH_PLAYWRIGHT || 'playwright-core');
const { chromium } = pkg;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = process.env.DH_BASE || 'http://localhost:7749';
const CHROME = process.env.DH_CHROME || (() => {
  const base = path.join(process.env.HOME || '', '.cache/ms-playwright');
  try {
    const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const d of dirs) {
      const candidate = path.join(base, d, 'chrome-linux64/chrome');
      if (fs.existsSync(candidate)) return candidate;
      const alt = path.join(base, d, 'chrome-linux/chrome');
      if (fs.existsSync(alt)) return alt;
    }
  } catch {}
  return 'chrome';
})();
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = path.join(ROOT, 'shots', 'tests', stamp);
fs.mkdirSync(OUT, { recursive: true });

const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.split('=')[1] : null;

// Project fixtures: one with multiple artboards, one recent real design.
const multiArtboard = '616e6384361c';
const realDesign = process.env.DH_PROJECT || 'be2a0a0b122e';

const results = [];
let browser;

function log(...a) { console.log(...a); }

async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return path.relative(ROOT, file);
}

/** Contrast maths for the studio chrome (independent of the app's own code). */
const CONTRAST_FN = `(() => {
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (c) => { const [r,g,b] = c.match(/\\d+/g).map(Number); return 0.2126*lin(r)+0.7152*lin(g)+0.0722*lin(b); };
  window.__contrast = (fg, bg) => { const a = lum(fg), b = lum(bg); return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05); };
})();`;

async function newPage(opts = {}) {
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => {
    const t = String(e);
    if (!/sandboxed|sessionStorage|SecurityError/.test(t)) errors.push(t.slice(0, 200));
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (!/sandboxed|sessionStorage|SecurityError|favicon/.test(t)) errors.push('console: ' + t.slice(0, 160));
  });
  page.__errors = errors;
  return page;
}

async function openStudio(page, projectId) {
  if (projectId) {
    await page.addInitScript((id) => {
      try { sessionStorage.setItem('dh-project', JSON.stringify({ id })); } catch {}
    }, projectId);
  }
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1800);
  await page.evaluate(CONTRAST_FN);
}

/** Every test is { name, run } and returns { notes, shots, checks }. */
const TESTS = [
  {
    name: 'boot-clean',
    async run(page) {
      await openStudio(page, realDesign);
      const s = await shot(page, 'boot');
      const state = await page.evaluate(() => ({
        canvas: !!document.querySelector('#canvas'),
        stage: !!document.querySelector('#canvas-stage'),
        projectName: (document.getElementById('project-name') || {}).value,
        gateStatus: (document.getElementById('gate-status') || {}).textContent,
        theme: document.documentElement.dataset.theme,
        composer: !!document.getElementById('composer-input'),
      }));
      return {
        shots: [s],
        notes: state,
        checks: [
          ['canvas present', state.canvas],
          ['composer present', state.composer],
          ['project opened from session', Boolean(state.projectName)],
          ['gate status rendered', /gate/i.test(state.gateStatus || '')],
          ['no uncaught page errors', page.__errors.length === 0],
        ],
      };
    },
  },
  {
    name: 'axes-and-license',
    async run(page) {
      await openStudio(page, realDesign);
      const state = await page.evaluate(() => ({
        palettes: [...document.querySelectorAll('#pick-palette option')].filter((o) => o.value).length,
        typography: [...document.querySelectorAll('#pick-typography option')].filter((o) => o.value).length,
        license: (document.getElementById('axis-license') || {}).textContent || '',
        licenseTitle: (document.getElementById('axis-license') || {}).title || '',
      }));
      const s = await shot(page, 'axes');
      return {
        shots: [s],
        notes: state,
        checks: [
          ['12 palettes listed', state.palettes === 12],
          ['6 pairings listed', state.typography === 6],
          ['licence shown', /ITF-FFL/.test(state.license)],
          ['licence links to source', /fontshare/.test(state.licenseTitle)],
        ],
      };
    },
  },
  {
    name: 'palette-tint-swatch',
    async run(page) {
      await openStudio(page, realDesign);
      await page.selectOption('#pick-palette', 'limestone-drafting');
      await page.waitForTimeout(700);
      const before = await page.evaluate(() => getComputedStyle(document.getElementById('tint-swatch')).backgroundColor);
      await page.evaluate(() => {
        const c = document.getElementById('tint-chroma');
        c.value = 30;
        c.dispatchEvent(new Event('input'));
        const h = document.getElementById('tint-hue');
        h.value = 120;
        h.dispatchEvent(new Event('input'));
      });
      await page.waitForTimeout(900);
      const after = await page.evaluate(() => getComputedStyle(document.getElementById('tint-swatch')).backgroundColor);
      const stored = await page.evaluate(() => localStorage.getItem('dh-tint'));
      const s = await shot(page, 'tint-shifted');
      return {
        shots: [s],
        notes: { before, after, stored },
        checks: [
          ['swatch updates on scrub', before !== after],
          ['tint persisted', Boolean(stored && stored !== '{}')],
        ],
      };
    },
  },
  {
    name: 'theme-switch',
    async run(page) {
      await openStudio(page, realDesign);
      const shots = [];
      const themes = ['folio', 'paper', 'noir', 'slate'];
      const seen = [];
      for (const t of themes) {
        await page.click(`[data-theme-set="${t}"]`);
        await page.waitForTimeout(350);
        seen.push(await page.evaluate(() => ({
          theme: document.documentElement.dataset.theme,
          bg: getComputedStyle(document.body).backgroundColor,
          color: getComputedStyle(document.body).color,
        })));
        shots.push(await shot(page, 'theme-' + t));
      }
      await page.click('[data-theme-set="noir"]');
      await page.waitForTimeout(250);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      const persisted = await page.evaluate(() => document.documentElement.dataset.theme);
      const checking = seen.every((x, i) => x.theme === themes[i] && x.bg && x.color);
      const distinct = new Set(seen.map((x) => x.bg)).size;
      shots.push(await shot(page, 'theme-after-reload'));
      return {
        shots,
        notes: { seen, persisted },
        checks: [
          ['all four themes apply', checking],
          ['each theme has its own background', distinct === 4],
          ['choice survives reload', persisted === 'noir'],
        ],
      };
    },
  },
  {
    name: 'device-preview',
    async run(page) {
      await openStudio(page, realDesign);
      const widths = {};
      for (const [id, label] of [['#device-desktop', 'desktop'], ['#device-tablet', 'tablet'], ['#device-mobile', 'mobile']]) {
        await page.click(id);
        await page.waitForTimeout(600);
        widths[label] = await page.evaluate(() => {
          // The preset sizes the frame wrapper; the iframe fills its content box.
          const w = document.querySelector('#canvas-frame-wrap');
          return w ? Math.round(w.getBoundingClientRect().width) : 0;
        });
        await shot(page, 'device-' + label);
      }
      return {
        shots: [],
        notes: widths,
        checks: [
          ['desktop is wide', widths.desktop > 900],
          ['tablet frame ≈ 768px', Math.abs(widths.tablet - 768) <= 4],
          ['mobile frame ≈ 390px', Math.abs(widths.mobile - 390) <= 4],
        ],
      };
    },
  },
  {
    name: 'artboard-filmstrip',
    async run(page) {
      await openStudio(page, multiArtboard);
      const chips = await page.evaluate(() => [...document.querySelectorAll('#filmstrip .artboard-chip')].map((c) => c.textContent.trim()));
      await shot(page, 'filmstrip');
      const second = await page.$('#filmstrip .artboard-chip:nth-child(2)');
      let activated = null;
      if (second) {
        await second.click();
        await page.waitForTimeout(900);
        activated = await page.evaluate(() => {
          const active = document.querySelector('#filmstrip .artboard-chip.active');
          return active ? active.textContent.trim() : null;
        });
        await shot(page, 'filmstrip-activated');
      }
      return {
        shots: [],
        notes: { chips, activated },
        checks: [
          ['filmstrip shows artboards', chips.length >= 2],
          ['clicking a chip activates it', Boolean(activated)],
        ],
      };
    },
  },
  {
    name: 'studio-chrome-contrast',
    async run(page) {
      // The studio's own text must clear AA too — a design tool that ships
      // unreadable chrome undercuts its whole argument.
      await openStudio(page, realDesign);
      const rows = await page.evaluate(() => {
        const pick = (sel) => document.querySelector(sel);
        const sample = [
          ['composer input', '#composer-input'],
          ['project name', '#project-name'],
          ['palette label', '.axes-bar .axis span'],
          ['gate status', '#gate-status'],
          ['chat log', '#chat-log'],
        ];
        const out = [];
        for (const [label, sel] of sample) {
          const el = pick(sel);
          if (!el) continue;
          const cs = getComputedStyle(el);
          // Walk up for the first opaque background.
          let node = el, bg = null;
          while (node) {
            const c = getComputedStyle(node).backgroundColor;
            if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; }
            node = node.parentElement;
          }
          if (!bg) continue;
          out.push({ label, ratio: +window.__contrast(cs.color, bg).toFixed(2), fg: cs.color, bg });
        }
        return out;
      });
      const worst = rows.reduce((m, r) => (r.ratio < m.ratio ? r : m), { ratio: 99 });
      const s = await shot(page, 'chrome-contrast');
      return {
        shots: [s],
        notes: { rows, worst },
        checks: [
          ['studio text clears AA', rows.every((r) => r.ratio >= 4.5)],
        ],
      };
    },
  },
  {
    name: 'focus-visible-ring',
    async run(page) {
      await openStudio(page, realDesign);
      await page.evaluate(() => document.getElementById('composer-input').focus());
      await page.keyboard.press('Tab');
      await page.waitForTimeout(200);
      const focus = await page.evaluate(() => {
        const el = document.activeElement;
        const cs = getComputedStyle(el);
        return {
          tag: el.tagName.toLowerCase(),
          id: el.id,
          outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor,
          ringVisible: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0,
        };
      });
      const s = await shot(page, 'focus-ring');
      return {
        shots: [s],
        notes: focus,
        checks: [
          ['focus moves with Tab', focus.tag !== 'body'],
          ['focused control has a visible ring', focus.ringVisible],
        ],
      };
    },
  },
  {
    name: 'responsive-no-overflow',
    async run(page) {
      const sizes = [[1280, 800], [1024, 768], [768, 900]];
      const shots = [];
      const rows = [];
      for (const [w, h] of sizes) {
        await page.setViewportSize({ width: w, height: h });
        await openStudio(page, realDesign);
        const info = await page.evaluate(() => ({
          docScroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
          composerVisible: !!document.getElementById('composer-input')?.getBoundingClientRect().width,
        }));
        rows.push({ w, ...info });
        shots.push(await shot(page, `responsive-${w}`));
      }
      return {
        shots,
        notes: rows,
        checks: rows.map((r) => [`no horizontal overflow at ${r.w}px`, r.docScroll <= r.inner + 1]),
      };
    },
  },
  {
    name: 'css-vars-resolve',
    async run(page) {
      // A var() that does not exist is silently invalid, and an invalid
      // shorthand resets the property — that is how a focus ring disappears.
      await openStudio(page, realDesign);
      const missing = await page.evaluate(() => {
        const names = new Set();
        const walk = (rules) => {
          for (const r of rules) {
            if (r.cssRules) { walk(r.cssRules); continue; }
            const text = r.cssText || '';
            for (const m of text.matchAll(/var\(\s*(--[\w-]+)/g)) names.add(m[1]);
          }
        };
        for (const sheet of document.styleSheets) {
          try { walk(sheet.cssRules); } catch {}
        }
        const root = getComputedStyle(document.documentElement);
        const absent = [...names].filter((n) => !root.getPropertyValue(n).trim());
        return { total: names.size, absent };
      });
      const s = await shot(page, 'css-vars');
      return {
        shots: [s],
        notes: missing,
        checks: [
          ['every CSS variable resolves', missing.absent.length === 0],
        ],
      };
    },
  },
  {
    name: 'artifact-render',
    async run(page) {
      // Render the stored artifact the way a client would see it.
      await openStudio(page, realDesign);
      const html = await page.evaluate(async (id) => {
        const r = await fetch('/api/projects/' + id);
        const d = await r.json();
        return (d.project || d).artifact.html;
      }, realDesign);
      const art = await newPage({ viewport: { width: 1280, height: 900 } });
      await art.setContent(html, { waitUntil: 'networkidle' });
      await art.waitForTimeout(900);
      const info = await art.evaluate(async () => {
        await document.fonts.ready;
        const h = document.querySelector('h1, h2');
        return {
          words: (document.body.innerText || '').trim().split(/\s+/).filter(Boolean).length,
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
          font: h ? getComputedStyle(h).fontFamily : null,
          bg: getComputedStyle(document.body).backgroundColor,
          styleClosed: /<\/style>/i.test(document.documentElement.outerHTML),
        };
      });
      const file = path.join(OUT, 'artifact-1280.png');
      await art.screenshot({ path: file, fullPage: true });
      await art.setViewportSize({ width: 390, height: 844 });
      await art.waitForTimeout(500);
      const mobileOverflow = await art.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      const mfile = path.join(OUT, 'artifact-390.png');
      await art.screenshot({ path: mfile, fullPage: true });
      await art.close();
      return {
        shots: [path.relative(ROOT, file), path.relative(ROOT, mfile)],
        notes: { ...info, mobileOverflow },
        checks: [
          ['page has real copy', info.words > 60],
          ['no horizontal overflow at 1280', !info.overflowX],
          ['no horizontal overflow at 390', !mobileOverflow],
          ['styles applied and closed', info.styleClosed && info.bg !== 'rgba(0, 0, 0, 0)'],
        ],
      };
    },
  },
];

const selected = TESTS.filter((t) => !only || t.name.includes(only));

log(`Drafthouse UI tests → ${path.relative(ROOT, OUT)}`);
log(`target ${BASE} · ${selected.length} test(s)\n`);

browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

for (const test of selected) {
  const page = await newPage();
  let outcome;
  try {
    outcome = await test.run(page);
  } catch (e) {
    outcome = { notes: { error: String(e).slice(0, 300) }, shots: [], checks: [['did not throw', false]] };
  }
  const passed = outcome.checks.every(([, ok]) => ok);
  results.push({ name: test.name, passed, ...outcome });
  log(`${passed ? 'PASS' : 'FAIL'}  ${test.name}`);
  for (const [label, ok] of outcome.checks) log(`        ${ok ? '✓' : '✗'} ${label}`);
  const notes = JSON.stringify(outcome.notes);
  if (notes && notes !== '{}') log(`        · ${notes.length > 300 ? notes.slice(0, 300) + '…' : notes}`);
  for (const s of outcome.shots || []) log(`        ▸ ${s}`);
  await page.close();
}

await browser.close();

const failed = results.filter((r) => !r.passed);
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ stamp, base: BASE, results }, null, 2));
log(`\n${results.length - failed.length}/${results.length} passed · ${failed.length ? failed.map((f) => f.name).join(', ') : 'all green'}`);
log(`summary: ${path.relative(ROOT, path.join(OUT, 'summary.json'))}`);
process.exit(failed.length ? 1 : 0);
