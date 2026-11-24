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
        focus: document.activeElement && document.activeElement.id,
        exportHidden: getComputedStyle(document.getElementById('btn-export')).display === 'none' || !document.getElementById('btn-export').offsetParent,
      }));
      return {
        shots: [s], notes: info,
        checks: [
          ['opens on home, not the canvas', info.view === 'home' && info.workspaceHidden],
          ['recent projects listed with live thumbnails', info.cards > 0 && info.thumbs > 0],
          ['design systems shown with import cards', info.systems > 0 && info.importCards === 3],
          ['template grid offers blank plus all nine types', info.types === 9 && info.blank === 1],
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
      const s = await shot(page, 'export-menu');
      const items = await page.$$eval('#export-menu [data-export]', (els) => els.map((e) => e.dataset.export));
      const formats = await page.evaluate(async (id) => {
        const out = {};
        for (const [k, u] of [['pdf', 'export.pdf'], ['pptx', 'export.pptx'], ['zip', 'export.zip']]) {
          const r = await fetch('/api/projects/' + id + '/' + u);
          const b = new Uint8Array(await r.arrayBuffer());
          out[k] = { status: r.status, type: r.headers.get('content-type'), magic: String.fromCharCode(...b.slice(0, 4)) };
        }
        return out;
      }, realDesign);
      return {
        shots: [s], notes: { items, formats },
        checks: [
          ['menu lists HTML, PDF, PowerPoint, ZIP and handoff', ['html', 'pdf', 'pptx', 'zip', 'handoff'].every((k) => items.includes(k))],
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
