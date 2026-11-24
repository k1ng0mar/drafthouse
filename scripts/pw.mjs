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

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const PW_CACHE = path.join(os.homedir(), '.cache', 'drafthouse', 'pw', 'node_modules');

export function findPlaywright() {
  const bases = [
    process.env.DRAFTHOUSE_PW_PATH,
    PW_CACHE,
    path.join(ROOT, 'node_modules'),
    path.resolve(process.cwd(), 'node_modules'),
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

/* `node scripts/pw.mjs --cache` copies playwright-core into the local cache. */
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname) && process.argv.includes('--cache')) {
  const src = path.join(ROOT, 'node_modules', 'playwright-core');
  if (!fs.existsSync(src)) { console.error('Run npm install first: node_modules/playwright-core is missing.'); process.exit(1); }
  fs.mkdirSync(PW_CACHE, { recursive: true });
  fs.cpSync(src, path.join(PW_CACHE, 'playwright-core'), { recursive: true });
  console.log('playwright-core cached at ' + path.join(PW_CACHE, 'playwright-core'));
}
