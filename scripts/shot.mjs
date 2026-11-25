#!/usr/bin/env node
/*
 * Screenshot an HTML file for the vision critic. Writes a PNG to stdout-path.
 *
 * Usage: node shot.mjs <file.html> <out.png> [width] [height]
 *
 * playwright-core resolution order (same as gate-render.mjs):
 *   1. studio's own node_modules
 *   2. $DRAFTHOUSE_PW_PATH
 *   3. the web-designer skill folder, if present
 */
import fs from 'node:fs';
import { findPlaywright, launchGuarded } from './pw.mjs';

const file = process.argv[2];
const out = process.argv[3] || 'shot.png';
const width = Number(process.argv[4]) || 1440;
const height = Number(process.argv[5]) || 900;


try {
  const pw = findPlaywright();
  if (!pw) { console.error('playwright-core not found'); process.exit(2); }
  const html = fs.readFileSync(file, 'utf8');
  // The critic sees remote https images, as the canvas shows them.
  const render = await launchGuarded(pw);
  const page = await render.browser.newPage({ viewport: { width, height } });
  await render.lock(page);
  await page.setContent(html, { waitUntil: 'load', timeout: 15000 }).catch((e) => { if (!/timeout/i.test(e.message)) throw e; });
  await page.waitForTimeout(500); // fonts / layout settle
  // The whole page: the critic judges the full scroll, not just the first screen.
  await page.screenshot({ path: out, fullPage: true });
  await render.close();
  console.log(out);
} catch (e) {
  console.error('shot failed:', e.message);
  process.exit(2);
}
