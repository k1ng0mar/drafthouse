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
import path from 'node:path';
import { findPlaywright, findChrome as findChromePath } from './pw.mjs';
import os from 'node:os';

const file = process.argv[2];
const out = process.argv[3] || 'shot.png';
const width = Number(process.argv[4]) || 1440;
const height = Number(process.argv[5]) || 900;


try {
  const pw = findPlaywright();
  if (!pw) { console.error('playwright-core not found'); process.exit(2); }
  const html = fs.readFileSync(file, 'utf8');
  const browser = await pw.chromium.launch({ headless: true, executablePath: findChromePath() });
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(html, { waitUntil: 'load', timeout: 15000 });
  await page.waitForTimeout(500); // fonts / layout settle
  // Full page if it scrolls, else the viewport — the critic wants the whole look.
  await page.screenshot({ path: out, fullPage: true });
  await browser.close();
  console.log(out);
} catch (e) {
  console.error('shot failed:', e.message);
  process.exit(2);
}
