/**
 * Drafthouse Studio — browser test suite.
 *
 * By default it starts its own studio on a spare port with a fresh copy of
 * scripts/fixtures/e2e-data, so it never touches real projects, then drives it
 * with Chromium. Every step keeps a screenshot so a failure can be looked at
 * rather than guessed.
 *
 *   npm run test:e2e                        # full suite, isolated server
 *   node scripts/e2e-ui.mjs --only=theme    # one test by name substring
 *   DH_BASE=http://127.0.0.1:7750 node scripts/e2e-ui.mjs   # an already running studio
 *     (that studio must hold the fixture projects; port 7750 is refused unless
 *      DH_ALLOW_LIVE=1, because the suite edits and restores its fixtures)
 *
 * Screenshots + summary land in shots/tests/<timestamp>/
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { findPlaywright, findChrome, launchArgs } from './pw.mjs';

const pw = findPlaywright();
if (!pw) { console.error('playwright-core is not installed: run npm install'); process.exit(2); }
const { chromium } = pw;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.DH_CHROME || findChrome();

/** Start a throwaway studio on a free port with a copy of the fixture data. */
async function startStudio() {
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-e2e-'));
  fs.cpSync(path.join(ROOT, 'scripts', 'fixtures', 'e2e-data'), data, { recursive: true });
  fs.chmodSync(path.join(data, 'config.json'), 0o600);
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(port), DRAFTHOUSE_DATA: data },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(base + '/'); if (r.ok) return { base, child, data }; } catch { /* not up yet */ }
    if (child.exitCode != null) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error('The test studio did not start:\n' + log.slice(-2000));
}

let studio = null;
let BASE = process.env.DH_BASE;
if (BASE) {
  if (/:7750\b/.test(BASE) && process.env.DH_ALLOW_LIVE !== '1') {
    console.error('Refusing to run against port 7750 (live data). Leave DH_BASE unset to use an isolated studio, or set DH_ALLOW_LIVE=1.');
    process.exit(2);
  }
} else {
  studio = await startStudio();
  BASE = studio.base;
}
const stopStudio = () => {
  if (!studio) return;
  try { studio.child.kill(); } catch { /* gone */ }
  fs.rmSync(studio.data, { recursive: true, force: true });
  studio = null;
};
process.on('exit', stopStudio);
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
  // Panels enter on a 220ms opacity animation. A screenshot taken mid-flight
  // catches the popover half-transparent with the artboard bleeding through,
  // which reads as a rendering bug rather than a timing artefact.
  await page.waitForFunction(() => {
    for (const el of document.querySelectorAll('.popover, .menu, dialog')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (parseFloat(cs.opacity) < 0.999) return false;
    }
    return true;
  }, null, { timeout: 3000 }).catch(() => {});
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
  // Projects open by route (#/p/<id>); without one the studio shows its home.
  await page.goto(BASE + '/' + (projectId ? '#/p/' + projectId : ''), { waitUntil: 'networkidle' });
  await page.waitForFunction((id) => document.documentElement.dataset.ready === '1' && (id ? document.documentElement.dataset.project === id : document.documentElement.dataset.view === 'home'), projectId, { timeout: 30000 });
  await page.waitForTimeout(800);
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
      const state = await page.evaluate(async () => ({
        palettes: [...document.querySelectorAll('#pick-palette option')].filter((o) => o.value).length,
        typography: [...document.querySelectorAll('#pick-typography option')].filter((o) => o.value).length,
        systems: (await (await fetch('/api/design-systems')).json()).systems.length,
        license: (document.getElementById('axis-license') || {}).textContent || '',
        licenseTitle: (document.getElementById('axis-license') || {}).title || '',
      }));
      const s = await shot(page, 'axes');
      return {
        shots: [s],
        notes: state,
        checks: [
          ['15 palettes listed', state.palettes === 15],
          ['18 built-in design systems listed', state.systems >= 18],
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
      // Palette, type and tint sit behind the Style toggle.
      if (await page.locator('#axes-bar.hidden').count()) await page.click('#btn-style');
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
      const themes = ['ink', 'obsidian', 'midnight'];
      const seen = [];
      for (const t of themes) {
        await page.click(`[data-theme-set="${t}"]`);
        await page.waitForTimeout(350);
        seen.push(await page.evaluate(() => ({
          theme: document.documentElement.dataset.theme,
          bg: getComputedStyle(document.body).backgroundColor,
          color: getComputedStyle(document.body).color,
          font: getComputedStyle(document.body).fontFamily,
        })));
        shots.push(await shot(page, 'theme-' + t));
      }
      await page.click('[data-theme-set="midnight"]');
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
          ['all three themes apply', checking],
          ['each theme has its own background', distinct === 3],
          ['every theme wears the Atelier pairing', seen.every((x) => /Lato/.test(x.font))],
          ['choice survives reload', persisted === 'midnight'],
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
      const second = await page.$('#filmstrip .file-tab-wrap:nth-child(2) .artboard-chip');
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

  {
    name: 'home-screen',
    async run(page) {
      await openStudio(page, null);
      await page.waitForSelector('.project-card', { state: 'attached', timeout: 10000 });
      await page.waitForTimeout(1200);
      const s = await shot(page, 'home');
      const info = await page.evaluate(() => ({
        view: document.documentElement.dataset.view,
        workspaceHidden: getComputedStyle(document.getElementById('workspace')).display === 'none',
        cards: document.querySelectorAll('.project-card').length,
        thumbs: document.querySelectorAll('.project-thumb iframe').length,
        systems: document.querySelectorAll('.system-card:not(.add)').length,
        importCards: document.querySelectorAll('.system-card.add').length,
        types: document.querySelectorAll('#tpl-grid .tpl[data-type]').length,
        blank: document.querySelectorAll('#tpl-grid .tpl.blank').length,
        examples: document.querySelectorAll('.example-chip').length,
        focus: document.activeElement && document.activeElement.id,
        exportHidden: getComputedStyle(document.getElementById('btn-export')).display === 'none' || !document.getElementById('btn-export').offsetParent,
      }));
      return {
        shots: [s], notes: info,
        checks: [
          ['opens on home, not the canvas', info.view === 'home' && info.workspaceHidden],
          ['recent projects listed with live thumbnails', info.cards > 0 && info.thumbs > 0],
          ['design systems shown with import cards', info.systems > 0 && info.importCards === 3],
          ['template grid offers blank plus all ten types', info.types === 10 && info.blank === 1],
          ['example briefs offered under the grid', info.examples === 5],
          ['prompt box focused', info.focus === 'home-input'],
          ['project-only controls hidden', info.exportHidden],
          ['no uncaught page errors', page.__errors.length === 0],
        ],
      };
    },
  },
  {
    name: 'home-start-flow',
    async run(page) {
      // Stand in for the model: a short SSE stream ending in a finished design.
      const doc = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>t</title><style>:root{--accent:#1f5eff;--pad:48px}body{margin:0;font:18px system-ui}main{padding:var(--pad)}h1{color:var(--accent)}</style></head><body><main><h1>Test bakery</h1><p>Fresh bread at night for hospital staff, delivered before the shift starts.</p></main></body></html>';
      let seen = null;
      await page.route('**/api/generate', async (route) => {
        seen = JSON.parse(route.request().postData() || '{}');
        const ev = (o) => 'data: ' + JSON.stringify(o) + '\n\n';
        await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' },
          body: ':ok\n\n' + ev({ type: 'delta', text: doc, append: true }) + ev({ type: 'done', html: doc, projectId: seen.projectId, version: 1, gate: { pass: true, findings: [], modes: ['static'] } }) });
      });
      await openStudio(page, null);
      await page.click('.type-pill[data-type="one-pager"]');
      await page.fill('#home-input', 'A one-pager for a night bakery');
      await page.click('#home-start');
      await page.waitForFunction(() => /^#\/p\//.test(location.hash) && document.documentElement.dataset.view === 'project', null, { timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('#canvas') && document.querySelector('#canvas').srcdoc.includes('Test bakery'), null, { timeout: 15000 });
      await page.waitForTimeout(600);
      const s = await shot(page, 'home-start');
      const info = await page.evaluate(() => ({ hash: location.hash, user: [...document.querySelectorAll('.msg.user .bubble')].map((b) => b.textContent) }));
      return {
        shots: [s], notes: { ...info, sent: seen && { type: seen.type, brief: seen.brief } },
        checks: [
          ['start creates a project and opens it', /^#\/p\/[\w-]+$/.test(info.hash)],
          ['brief and type reach generate', seen && seen.type === 'one-pager' && /night bakery/.test(seen.brief)],
          ['design lands on the canvas', true],
          ['the brief shows in the chat', info.user.some((t) => /night bakery/.test(t))],
        ],
      };
    },
  },
  {
    name: 'attach-upload',
    async run(page) {
      await openStudio(page, realDesign);
      await page.setInputFiles('#attach-input', [path.join(ROOT, 'scripts/fixtures/logo.png'), path.join(ROOT, 'scripts/fixtures/brief.docx')]);
      await page.waitForFunction(() => document.querySelectorAll('.attach-chip.ready').length === 2, null, { timeout: 15000 });
      const s = await shot(page, 'attach');
      const info = await page.evaluate(() => [...document.querySelectorAll('.attach-chip')].map((c) => c.querySelector('.attach-meta').textContent));
      // Remove both again so the fixture project is left as it was.
      for (let i = 0; i < 2; i++) await page.click('.attach-chip .attach-remove');
      await page.waitForTimeout(400);
      const left = await page.evaluate(async (id) => (await (await fetch('/api/projects/' + id + '/attachments')).json()).attachments.length, realDesign);
      return {
        shots: [s], notes: { meta: info, left },
        checks: [
          ['image chip shows its pixel size', info.some((m) => /^120×40$/.test(m))],
          ['document chip shows extracted text size', info.some((m) => /chars/.test(m))],
          ['removing an unsent file deletes it', left === 0],
        ],
      };
    },
  },
  {
    name: 'arrange-drag',
    async run(page) {
      await openStudio(page, realDesign);
      const before = await page.evaluate(async (id) => (await (await fetch('/api/projects/' + id)).json()).artifact.html, realDesign);
      await page.click('#mode-arrange');
      const frame = page.frameLocator('#canvas');
      const h = frame.locator('h1').first();
      const box = await h.boundingBox();
      await page.mouse.click(box.x + 20, box.y + 10);
      await page.waitForTimeout(200);
      await page.mouse.move(box.x + 20, box.y + 10);
      await page.mouse.down();
      await page.mouse.move(box.x + 60, box.y + 40, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(900);
      const s = await shot(page, 'arrange');
      const live = await frame.locator('h1').first().evaluate((el) => el.style.translate);
      const bar = await page.evaluate(() => ({ visible: !document.getElementById('arrange-bar').classList.contains('hidden'), target: document.getElementById('arrange-target').textContent }));
      await page.click('#mode-view');
      await page.waitForTimeout(800);
      const saved = await page.evaluate(async (id) => (await (await fetch('/api/projects/' + id)).json()), realDesign);
      const html = saved.artifact.html;
      const clean = !/__dh_|data-dh-sel|Drafthouse canvas runtime|contenteditable/.test(html);
      const lastNote = (saved.versions || []).slice(-1)[0];
      // Put the fixture back exactly as it was.
      await page.evaluate(async ({ id, html }) => { await fetch('/api/projects/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ artifact: { html } }) }); }, { id: realDesign, html: before });
      return {
        shots: [s], notes: { live, bar, lastNote: lastNote && lastNote.note },
        checks: [
          ['arrange toolbar shows the selection', bar.visible && /h1/.test(bar.target)],
          ['drag moves the element with translate', /px/.test(live || '')],
          ['saved html carries the move', /translate:\s*-?\d+px/.test(html)],
          ['saved html has no studio residue', clean],
          ['leaving arrange records a version', lastNote && /Arranged by hand/.test(lastNote.note)],
        ],
      };
    },
  },
  {
    name: 'tune-knobs',
    async run(page) {
      await openStudio(page, realDesign);
      await page.click('#btn-sliders');
      await page.waitForSelector('[data-knob]', { timeout: 8000 });
      const s1 = await shot(page, 'tune');
      const count = await page.locator('[data-knob]').count();
      const source = await page.textContent('#knob-source');
      const color = page.locator('[data-knob] input[type=color]').first();
      const varName = await page.evaluate(() => knobState.knobs.find((k) => k.type === 'color').var);
      await color.evaluate((el) => { el.value = '#ff0000'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForTimeout(300);
      const applied = await page.frameLocator('#canvas').locator('html').evaluate((el, v) => getComputedStyle(el).getPropertyValue(v).trim(), varName);
      await page.click('#sl-reset');
      await page.waitForTimeout(900);
      return {
        shots: [s1], notes: { count, source, varName, applied },
        checks: [
          ['design sliders listed', count > 0],
          ['source of the sliders is stated', /design|CSS/.test(source || '')],
          ['moving a knob changes the live CSS variable', applied === '#ff0000'],
        ],
      };
    },
  },
  {
    name: 'export-menu',
    async run(page) {
      await openStudio(page, realDesign);
      await page.click('#btn-export');
      // The menu lives inside #filebar; when that had overflow:hidden the
      // dropdown was clipped to a 1px sliver, so Export looked broken and
      // elementFromPoint at the menu's centre returned the canvas iframe.
      const menuState = await page.evaluate(() => {
        const m = document.getElementById('export-menu');
        const r = m.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { hitTestable: !!(hit && (m === hit || m.contains(hit))),
          fullyInClip: (() => {
            for (let el = m.parentElement; el; el = el.parentElement) {
              const b = el.getBoundingClientRect(), cs = getComputedStyle(el);
              if (!/(hidden|clip)/.test(cs.overflow + cs.overflowX + cs.overflowY)) continue;
              if (r.top < b.top || r.bottom > b.bottom || r.left < b.left || r.right > b.right) return false;
            }
            return true;
          })() };
      });
      const s = await shot(page, 'export-menu');
      const items = await page.$$eval('#export-menu [data-export]', (els) => els.map((e) => e.dataset.export));
      const formats = await page.evaluate(async (id) => {
        const out = {};
        // The fixture has been edited by earlier checks; the export formats are
        // what this test covers, so use the explicit override the UI asks for
        // when a standing P0 would otherwise block the door.
        for (const [k, u] of [['pdf', 'export.pdf?force=1'], ['pptx', 'export.pptx?force=1'], ['zip', 'export.zip?force=1']]) {
          const r = await fetch('/api/projects/' + id + '/' + u);
          const b = new Uint8Array(await r.arrayBuffer());
          out[k] = { status: r.status, type: r.headers.get('content-type'), magic: String.fromCharCode(...b.slice(0, 4)) };
        }
        return out;
      }, realDesign);
      return {
        shots: [s], notes: { items, formats, menuState },
        checks: [
          ['menu lists HTML, PDF, PowerPoint, ZIP and handoff', ['html', 'pdf', 'pptx', 'zip', 'handoff'].every((k) => items.includes(k))],
          ['export menu is rendered where a click can reach it', menuState.hitTestable && menuState.fullyInClip],
          ['PDF downloads as a PDF', formats.pdf.status === 200 && formats.pdf.magic === '%PDF'],
          ['PPTX downloads as a ZIP container', formats.pptx.status === 200 && formats.pptx.magic.startsWith('PK')],
          ['folder downloads as a ZIP', formats.zip.status === 200 && formats.zip.magic.startsWith('PK')],
        ],
      };
    },
  },
  {
    name: 'interview-and-systems-dialog',
    async run(page) {
      await openStudio(page, realDesign);
      await page.evaluate(() => renderInterview([
        { id: 'output', label: 'What should this be?', type: 'radio', options: ['Website', 'Slide deck'], defaultValue: 'Website', help: 'Sets the build contract.' },
        { id: 'direction', label: 'Visual direction', type: 'radio', options: ['Editorial print', 'Dark console'], defaultValue: 'Dark console', optionHelp: { 'Editorial print': 'Serif headlines, ink on paper', 'Dark console': 'Dense, mono labels, one signal colour' } },
      ]));
      await page.waitForTimeout(300);
      const s1 = await shot(page, 'interview');
      const tiles = await page.locator('.iq-opts.tiles .opt-help').count();
      await page.click('#btn-new-system');
      await page.waitForTimeout(200);
      const s2 = await shot(page, 'systems-dialog');
      const tabs = await page.$$eval('#system-dialog .tab', (els) => els.map((e) => e.dataset.tab));
      return {
        shots: [s1, s2], notes: { tiles, tabs },
        checks: [
          ['options that need explaining show their reason inline', tiles === 2],
          ['questions are numbered', (await page.locator('.iq-num').count()) === 2],
          ['system dialog offers website, repo, describe and CSS', ['url', 'repo', 'describe', 'import'].every((t) => tabs.includes(t))],
        ],
      };
    },
  },

  {
    name: 'props-panel',
    async run(page) {
      const id = 'e2e0props001';
      await openStudio(page, id);
      await page.click('#btn-props');
      await page.waitForSelector('#props-fields .prop-row', { timeout: 8000 });
      const fields = await page.$$eval('#props-fields .prop-row', (rows) => rows.map((r) => r.querySelector('span').textContent));
      const frame = page.frameLocator('#canvas');
      await page.fill('#props-fields .prop-row textarea, #props-fields .prop-row input[type="text"]', 'Frost warnings before dawn');
      await page.waitForTimeout(700);
      const after = await frame.locator('h1').first().innerText();
      const visibleBefore = await frame.locator('section[data-prop-if]').first().isVisible();
      await page.click('#props-fields .prop-row input[type="checkbox"]');
      await page.waitForTimeout(700);
      const visibleAfter = await frame.locator('section[data-prop-if]').first().isVisible();
      const s = await shot(page, 'props');
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForFunction((pid) => document.documentElement.dataset.project === pid, id, { timeout: 30000 });
      await page.waitForTimeout(1200);
      const persisted = await page.frameLocator('#canvas').locator('h1').first().innerText();
      const exported = await page.evaluate(async (pid) => (await fetch('/api/projects/' + pid + '/export')).text(), id);
      return {
        shots: [s], notes: { fields, after: after.slice(0, 40), persisted: persisted.slice(0, 40) },
        checks: [
          ['panel lists the declared fields', fields.length === 3],
          ['typing a field changes the page without a model call', /Frost warnings before dawn/.test(after)],
          ['a boolean field hides its section', visibleBefore && !visibleAfter],
          ['values persist across reload', /Frost warnings before dawn/.test(persisted)],
          ['export bakes the values in', /data-prop="headline">Frost warnings before dawn</.test(exported) && /data-prop-if="showProof"[^>]*hidden/.test(exported)],
        ],
      };
    },
  },

  {
    name: 'edit-saves-to-its-own-screen',
    async run(page) {
      // Seed a second screen with its own design, through the API.
      const pid = realDesign;
      await openStudio(page, pid);
      const seeded = await page.evaluate(async (id) => {
        const p = await (await fetch('/api/projects/' + id)).json();
        const first = p.artboards[0];
        const r = await (await fetch('/api/projects/' + id + '/artboards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Second' }) })).json();
        await fetch('/api/projects/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ artboardId: r.artboardId, artifact: { html: '<!DOCTYPE html><html lang="en"><head><title>Second</title></head><body><h1 id="h">Second screen heading</h1></body></html>' } }) });
        await fetch('/api/projects/' + id + '/artboards/' + r.artboardId, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ activate: true }) });
        return { first: first.id, second: r.artboardId };
      }, pid);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForFunction((id) => document.documentElement.dataset.project === id, pid, { timeout: 30000 });
      await page.waitForTimeout(1000);
      await page.click('#mode-edit');
      await page.waitForTimeout(300);
      const h = page.frameLocator('#canvas').locator('#h');
      await h.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' EDITED');
      await page.click('#mode-view'); // blur commits the edit; the save is debounced
      await page.click('#filmstrip .file-tab-wrap:nth-child(1) .artboard-chip');
      await page.waitForTimeout(1800);
      const html = await page.evaluate(async (id) => {
        const p = await (await fetch('/api/projects/' + id)).json();
        return Object.fromEntries(p.artboards.map((a) => [a.id, a.html || '']));
      }, pid);
      const s = await shot(page, 'edit-own-screen');
      // Put the fixture back: drop the seeded screen.
      await page.evaluate(async ({ id, ab }) => { await fetch('/api/projects/' + id + '/artboards/' + ab, { method: 'DELETE' }); }, { id: pid, ab: seeded.second });
      return {
        shots: [s], notes: { second: /EDITED/.test(html[seeded.second]), first: /EDITED/.test(html[seeded.first]) },
        checks: [
          ['the edit is saved on the screen it was made on', /Second screen heading EDITED/.test(html[seeded.second])],
          ['the screen switched to is untouched', !/EDITED/.test(html[seeded.first])],
        ],
      };
    },
  },
  {
    name: 'undo-redo',
    async run(page) {
      await openStudio(page, realDesign);
      // Two hand edits, each recorded as a version via arrange's version note.
      const pid = realDesign;
      await page.evaluate(async (id) => {
        const p = await (await fetch('/api/projects/' + id)).json();
        const base = p.artboards[0].html;
        for (const n of [1, 2]) {
          const html = /<\/body>/i.test(base) ? base.replace(/<\/body>/i, `<p id="marker">step ${n}</p></body>`) : base + `<p id="marker">step ${n}</p>`;
          await fetch('/api/projects/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ artifact: { html }, note: 'step ' + n }) });
        }
      }, pid);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForFunction((id) => document.documentElement.dataset.project === id, pid, { timeout: 30000 });
      await page.waitForTimeout(800);
      const marker = () => page.frameLocator('#canvas').locator('#marker').textContent().catch(() => null);
      const before = { undo: await page.isDisabled('#btn-undo'), redo: await page.isDisabled('#btn-redo'), m: await marker() };
      const countBefore = await page.evaluate(() => state.project.versions.length);
      await page.click('#btn-undo');
      await page.waitForTimeout(1200);
      const afterUndo = { m: await marker(), redo: await page.isDisabled('#btn-redo') };
      await page.click('#btn-undo');
      await page.waitForTimeout(1200);
      const afterTwo = await marker();
      await page.click('#btn-redo');
      await page.waitForTimeout(1200);
      const afterRedo = await marker();
      const countAfter = await page.evaluate(() => state.project.versions.length);
      const s = await shot(page, 'undo-redo');
      return {
        shots: [s], notes: { before, afterUndo, afterTwo, afterRedo, countBefore, countAfter },
        checks: [
          ['undo is available and redo is not at the newest version', !before.undo && before.redo && before.m === 'step 2'],
          ['undo goes back one version', afterUndo.m === 'step 1' && !afterUndo.redo],
          ['a second undo goes back again (it used to bounce forward)', afterTwo === null],
          ['redo comes forward again', afterRedo === 'step 1'],
          ['stepping does not add versions', countAfter === countBefore],
        ],
      };
    },
  },

  {
    name: 'edits-save-source-not-runtime',
    async run(page) {
      const pid = realDesign;
      await openStudio(page, pid);
      const original = await page.evaluate(async (id) => (await (await fetch('/api/projects/' + id)).json()).artboards[0].html, pid);
      const design = '<!DOCTYPE html><html lang="en"><head><title>Runtime test</title></head><body><h1 id="h">Source heading</h1>'
        + '<script>document.body.insertAdjacentHTML("beforeend", "<p id=\\"gen\\">built by script</p>");</script></body></html>';
      await page.evaluate(async ({ id, html }) => {
        await fetch('/api/projects/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ artifact: { html }, note: 'runtime test' }) });
      }, { id: pid, html: design });
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForFunction((id) => document.documentElement.dataset.project === id, pid, { timeout: 30000 });
      await page.waitForTimeout(800);
      const frame = page.frameLocator('#canvas');
      const builtLive = await frame.locator('#gen').count();
      await page.click('#mode-edit');
      await page.waitForTimeout(300);
      await frame.locator('#h').click();
      await page.keyboard.press('End');
      await page.keyboard.type(' EDITED');
      await page.click('#mode-view');
      await page.waitForTimeout(1500);
      const saved = await page.evaluate(async (id) => (await (await fetch('/api/projects/' + id)).json()).artboards[0].html, pid);
      // An edit on script-built content is refused, not saved.
      await page.click('#mode-edit');
      await page.waitForTimeout(300);
      await frame.locator('#gen').click();
      await page.keyboard.type('X');
      await page.click('#mode-view');
      await page.waitForTimeout(1200);
      const note = await page.evaluate(() => [...document.querySelectorAll('.msg.system-note')].some((n) => /built by the design/.test(n.textContent)));
      const s = await shot(page, 'edit-source');
      await page.evaluate(async ({ id, html }) => {
        await fetch('/api/projects/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ artifact: { html } }) });
      }, { id: pid, html: original });
      return {
        shots: [s], notes: { builtLive, saved: saved.slice(0, 300) },
        checks: [
          ['the design script ran in the canvas', builtLive === 1],
          ['the text edit is saved', /Source heading EDITED/.test(saved)],
          ['script-built content is not saved into the source', !/id="gen"/.test(saved)],
          ['the design script is kept, once', (saved.match(/insertAdjacentHTML/g) || []).length === 1],
          ['no studio markers in the source', !/data-dh-i|contenteditable|__dh_/.test(saved)],
          ['editing script-built content is refused with a note', note],
        ],
      };
    },
  },
];

const selected = TESTS.filter((t) => !only || t.name.includes(only));

log(`Drafthouse UI tests → ${path.relative(ROOT, OUT)}`);
log(`target ${BASE} · ${selected.length} test(s)\n`);

browser = await chromium.launch({ executablePath: CHROME, args: launchArgs() });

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
stopStudio();

const failed = results.filter((r) => !r.passed);
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ stamp, base: BASE, results }, null, 2));
log(`\n${results.length - failed.length}/${results.length} passed · ${failed.length ? failed.map((f) => f.name).join(', ') : 'all green'}`);
log(`summary: ${path.relative(ROOT, path.join(OUT, 'summary.json'))}`);
process.exit(failed.length ? 1 : 0);
