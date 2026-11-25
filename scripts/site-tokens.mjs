#!/usr/bin/env node
/*
 * Measure a live site's design tokens in headless Chromium: what the browser
 * actually paints, not what a stylesheet might say.
 *
 *   node scripts/site-tokens.mjs <url> [shot.jpg]
 *
 * Prints one JSON line: { ok, title, measured: {...}, vars: {...}, shot? }
 */
import { findPlaywright, findChrome, launchArgs } from './pw.mjs';
import { startGuardProxy, guardedArgs } from './netproxy.mjs';

const url = process.argv[2];
const shotPath = process.argv[3] || null;
const done = (o) => { console.log(JSON.stringify(o)); process.exit(0); };
if (!/^https?:\/\//i.test(url || '')) done({ ok: false, why: 'URL must start with http:// or https://' });
const pw = findPlaywright();
if (!pw) done({ ok: false, why: 'playwright-core is not installed. Run npm install in the studio folder.' });

let browser;
let proxy = null;
try {
  // The caller checked that the site's host is public. The page can still
  // pull in subresources, or be redirected, to this machine or the local
  // network. Every request, redirect hops included, goes through a guard
  // proxy that resolves each host itself and refuses internal addresses.
  const guarded = process.env.DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS !== '1';
  if (guarded) proxy = await startGuardProxy({ allowHttp: true });
  browser = await pw.chromium.launch({ headless: true, executablePath: findChrome(), args: [...launchArgs(), ...(proxy ? guardedArgs(proxy.port) : [])] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36 DrafthouseStudio' });
  const page = await ctx.newPage();
  if (guarded) {
    // Only web and inline content; the proxy then checks every web request.
    await page.route('**/*', (route) => {
      let u;
      try { u = new URL(route.request().url()); } catch { return route.abort(); }
      return /^(https?|data|blob|about):$/.test(u.protocol) ? route.continue() : route.abort();
    });
  }
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // A refused hop on the way to the page itself (a redirect to an internal
  // address) shows up as the proxy's 403 or a failed navigation.
  if (proxy && proxy.blocked.length && (!resp || resp.status() === 403) ) {
    await browser.close(); await proxy.close();
    done({ ok: false, why: `The site led to an address that is not public (${proxy.blocked[0]}). Imports only read public sites.` });
  }
  if (resp && resp.status() >= 400) { await browser.close(); if (proxy) await proxy.close(); done({ ok: false, why: `The site answered ${resp.status()}` }); }
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(500);

  const data = await page.evaluate(() => {
    const parse = (s) => {
      const m = String(s || '').match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
      return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : +m[4] } : null;
    };
    const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('');
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.1;
    };
    const tally = (map, key, w) => map.set(key, (map.get(key) || 0) + w);
    const top = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k, w]) => ({ value: k, weight: Math.round(w) }));

    // Ground: the opaque paint that covers the most area.
    const grounds = new Map();
    const W = document.documentElement.clientWidth;
    for (const el of [document.documentElement, document.body, ...document.querySelectorAll('body > *, main, main > *, section, header, footer')]) {
      if (!el || !visible(el)) continue;
      const c = parse(getComputedStyle(el).backgroundColor);
      if (!c || c.a < 0.9) continue;
      const r = el.getBoundingClientRect();
      if (r.width < W * 0.6) continue;
      tally(grounds, hex(c), r.width * Math.min(r.height, 4000));
    }
    const surfaces = new Map();
    for (const el of document.querySelectorAll('[class*=card], [class*=panel], [class*=tile], article, aside, [class*=box]')) {
      if (!visible(el)) continue;
      const c = parse(getComputedStyle(el).backgroundColor);
      if (!c || c.a < 0.9) continue;
      const r = el.getBoundingClientRect();
      tally(surfaces, hex(c), r.width * r.height);
    }
    // Text colours weighted by how much text they paint.
    const texts = new Map();
    const fontsBody = new Map();
    const fontsHead = new Map();
    const sizes = new Map();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n = 0;
    while (walker.nextNode() && n < 3000) {
      const t = walker.currentNode;
      const el = t.parentElement;
      const len = t.textContent.trim().length;
      if (!el || !len || !visible(el)) continue;
      n++;
      const cs = getComputedStyle(el);
      const c = parse(cs.color);
      if (c) tally(texts, hex(c), len);
      const fam = cs.fontFamily;
      if (el.closest('h1, h2, h3')) tally(fontsHead, fam, len);
      else tally(fontsBody, fam, len);
      tally(sizes, Math.round(parseFloat(cs.fontSize)), len);
    }
    // Calls to action: filled buttons and button-like links.
    const actions = new Map();
    const radii = new Map();
    for (const el of document.querySelectorAll('button, a[class*=btn], a[class*=button], [role=button], input[type=submit], a[class*=cta]')) {
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      const bg = parse(cs.backgroundColor);
      const fg = parse(cs.color);
      const r = el.getBoundingClientRect();
      tally(radii, cs.borderTopLeftRadius, r.width);
      if (!bg || bg.a < 0.9 || !fg) continue;
      const max = Math.max(bg.r, bg.g, bg.b), min = Math.min(bg.r, bg.g, bg.b);
      tally(actions, hex(bg) + '|' + hex(fg) + '|' + (max - min > 30 ? 'chroma' : 'neutral'), r.width * r.height);
    }
    const links = new Map();
    for (const el of document.querySelectorAll('a[href]')) {
      if (!visible(el) || el.closest('nav, header, footer')) continue;
      const c = parse(getComputedStyle(el).color);
      if (c) tally(links, hex(c), 1);
    }
    const borders = new Map();
    for (const el of document.querySelectorAll('hr, [class*=card], [class*=border], input, table, td, th, li, section')) {
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') { const c = parse(cs.borderTopColor); if (c && c.a > 0.2) tally(borders, hex(c), 1); }
      if (parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== 'none') { const c = parse(cs.borderBottomColor); if (c && c.a > 0.2) tally(borders, hex(c), 1); }
    }
    for (const el of document.querySelectorAll('[class*=card], img, input')) {
      if (!visible(el)) continue;
      tally(radii, getComputedStyle(el).borderTopLeftRadius, 1);
    }
    // Custom properties on :root (same-origin sheets, or computed on html).
    const vars = {};
    const rootCs = getComputedStyle(document.documentElement);
    for (let i = 0; i < rootCs.length && Object.keys(vars).length < 400; i++) {
      const p = rootCs[i];
      if (p.startsWith('--')) vars[p] = rootCs.getPropertyValue(p).trim().slice(0, 120);
    }
    const logo = [...document.querySelectorAll('header img, nav img, [class*=logo] img, img[alt*=logo i], img[src*=logo i], svg[class*=logo]')].find(visible);
    return {
      title: document.title,
      grounds: top(grounds).slice(0, 5),
      surfaces: top(surfaces).slice(0, 5),
      texts: top(texts).slice(0, 8),
      fontsBody: top(fontsBody).slice(0, 3),
      fontsHead: top(fontsHead).slice(0, 3),
      sizes: top(sizes).slice(0, 8),
      actions: top(actions).slice(0, 6).map((a) => { const [bg, fg, kind] = a.value.split('|'); return { bg, fg, kind, weight: a.weight }; }),
      links: top(links).slice(0, 4),
      borders: top(borders).slice(0, 4),
      radii: top(radii).filter((r) => r.value !== '0px').slice(0, 4),
      hasLogo: Boolean(logo),
      vars,
    };
  });
  let shot = null;
  if (shotPath) {
    await page.screenshot({ path: shotPath, type: 'jpeg', quality: 70 });
    shot = shotPath;
  }
  await browser.close();
  if (proxy) await proxy.close();
  done({ ok: true, url: page.url(), ...data, shot });
} catch (e) {
  try { if (browser) await browser.close(); } catch {}
  try { if (proxy) await proxy.close(); } catch {}
  if (proxy && proxy.blocked.length && /ERR_TUNNEL|ERR_PROXY|ERR_CONNECTION_REFUSED|ERR_EMPTY|ERR_HTTP_RESPONSE_CODE_FAILURE/i.test(String(e && e.message))) {
    done({ ok: false, why: `The site led to an address that is not public (${proxy.blocked[0]}). Imports only read public sites.` });
  }
  done({ ok: false, why: String(e && e.message || e).split('\n')[0].slice(0, 240) });
}
