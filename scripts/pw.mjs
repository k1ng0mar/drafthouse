/*
 * Shared Playwright and Chrome lookup for the render scripts.
 *
 * playwright-core is thousands of small files. Loading it from a network or
 * cloud-synced folder can take minutes, so a local cache is tried first:
 *   1. $DRAFTHOUSE_PW_PATH (a node_modules directory)
 *   2. ~/.cache/drafthouse/pw/node_modules   (filled by `npm run pw:cache`)
 *   3. the studio's own node_modules
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

import { fileURLToPath } from 'node:url';
import { startGuardProxy, guardedArgs } from './netproxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PW_CACHE = path.join(os.homedir(), '.cache', 'drafthouse', 'pw', 'node_modules');

export function findPlaywright() {
  const bases = [
    process.env.DRAFTHOUSE_PW_PATH,
    PW_CACHE,
    path.join(ROOT, 'node_modules'),
  ].filter(Boolean);
  for (const base of bases) {
    if (!fs.existsSync(path.join(base, 'playwright-core'))) continue;
    try { return createRequire(path.join(base, 'noop.js'))('playwright-core'); } catch {}
  }
  return null;
}

export function findChrome() {
  if (process.env.DH_CHROME && fs.existsSync(process.env.DH_CHROME)) return process.env.DH_CHROME;
  for (const p of ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) {
    if (fs.existsSync(p)) return p;
  }
  const base = path.join(os.homedir(), '.cache/ms-playwright');
  try {
    for (const d of fs.readdirSync(base).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
      for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const c = path.join(base, d, sub);
        if (fs.existsSync(c)) return c;
      }
    }
  } catch {}
  return undefined; // playwright's own lookup
}

/**
 * Chromium flags. The sandbox stays on: these scripts load model-written HTML
 * and third-party sites. Chrome refuses to start sandboxed as root, so only
 * then (or with DH_CHROME_NO_SANDBOX=1, e.g. in some containers) is it off.
 */
export function launchArgs() {
  const root = typeof process.getuid === 'function' && process.getuid() === 0;
  return root || process.env.DH_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
}

/** Hosts a design may load from while it is rendered: the font services the prompts name. */
const FONT_HOSTS = new Set(['api.fontshare.com', 'cdn.fontshare.com', 'fonts.googleapis.com', 'fonts.gstatic.com']);

/**
 * Render untrusted HTML offline: only inline content (data:, blob:, about:)
 * and https fonts from the services above. A design can then neither reach
 * services on this machine or network nor send its content anywhere.
 *
 * images: also let https images through. Only pass it for a browser started
 * by launchGuarded(), whose proxy refuses internal addresses.
 */
export async function lockDown(page, { images = false } = {}) {
  await page.route('**/*', (route) => {
    let u;
    try { u = new URL(route.request().url()); } catch { return route.abort(); }
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return route.continue();
    if (u.protocol === 'https:' && FONT_HOSTS.has(u.hostname)) return route.continue();
    if (images && u.protocol === 'https:' && route.request().resourceType() === 'image') return route.continue();
    return route.abort();
  });
}

/**
 * Start Chromium for a render that shows remote images the way the studio
 * canvas does. Every request goes through a guard proxy (https only, public
 * addresses only), and lock(page) applies lockDown with images allowed.
 * Returns { browser, lock(page), close() }.
 */
export async function launchGuarded(pw) {
  const proxy = await startGuardProxy({ allowHttp: false });
  let browser;
  try {
    browser = await pw.chromium.launch({ headless: true, executablePath: findChrome(), args: [...launchArgs(), ...guardedArgs(proxy.port)] });
  } catch (e) { await proxy.close(); throw e; }
  return {
    browser,
    lock: (page) => lockDown(page, { images: true }),
    close: async () => { try { await browser.close(); } catch {} await proxy.close(); },
  };
}

/* `node scripts/pw.mjs --cache` copies playwright-core into the local cache. */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--cache')) {
  const src = path.join(ROOT, 'node_modules', 'playwright-core');
  if (!fs.existsSync(src)) { console.error('Run npm install first: node_modules/playwright-core is missing.'); process.exit(1); }
  fs.mkdirSync(PW_CACHE, { recursive: true });
  fs.cpSync(src, path.join(PW_CACHE, 'playwright-core'), { recursive: true });
  console.log('playwright-core cached at ' + path.join(PW_CACHE, 'playwright-core'));
}
