'use strict';
/*
 * Design systems from real sources.
 *
 *   fromUrl(url)    → headless Chromium measures what the live site paints:
 *                     page ground, text, the filled call-to-action, fonts,
 *                     radius, borders.
 *   fromRepo(src)   → a GitHub (or any https git) URL is shallow-cloned, or a
 *                     local folder is read. Tokens come from CSS custom
 *                     properties, SCSS variables, Tailwind config and design
 *                     token JSON; component names come from the source tree.
 *
 * Candidates are mapped onto the studio's roles by name and by measurement.
 * When a model is configured it chooses roles from the candidates (it may not
 * invent values). Text pairs are then nudged until they pass WCAG AA, and
 * every nudge is recorded in the system's notes.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const oklch = require('./oklch');
const { assertPublicHost } = require('./netguard');

/** Clone and import limits. */
const CLONE_TIMEOUT_MS = 120000;
const MEASURE_TIMEOUT_MS = 90000;

const ROOT = path.join(__dirname, '..');
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function normHex(v) {
  const s = String(v || '').trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s.slice(1).split('').map((c) => c + c).join('');
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{8}$/.test(s)) return s.slice(0, 7);
  const rgb = s.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (rgb) return '#' + [rgb[1], rgb[2], rgb[3]].map((x) => Math.min(255, +x).toString(16).padStart(2, '0')).join('');
  // Space-separated channels used by shadcn/Tailwind themes: "222 47% 11%" (hsl) or "15 23 42" (rgb).
  const hsl = s.match(/^(?:hsl\(\s*)?([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%\s*\)?$/);
  if (hsl) return hslToHex(+hsl[1], +hsl[2], +hsl[3]);
  return null;
}

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

function lum(hex) { return oklch.luminanceOf(hex) || 0; }
function chroma(hex) {
  const c = oklch.hexToOklch(hex);
  return c ? c.c : 0;
}
const contrast = (a, b) => oklch.contrast(a, b) || 1;

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: opts.timeout || 120000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) }, cwd: opts.cwd }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message || '').toString().trim().split('\n').pop().slice(0, 240)));
      else resolve(stdout.toString());
    });
  });
}

/* ------------------------------------------------------------------ URL */

function measure(url) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'site-tokens.mjs'), url], { timeout: MEASURE_TIMEOUT_MS });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (e) => resolve({ ok: false, why: e.message }));
    child.on('close', () => {
      try { resolve(JSON.parse(out.trim().split('\n').pop())); }
      catch { resolve({ ok: false, why: 'the measuring browser returned nothing' }); }
    });
  });
}

function firstFamily(stack) {
  return String(stack || '').split(',')[0].replace(/["']/g, '').trim();
}

/** Roles from a measured page. */
function rolesFromMeasure(m) {
  const pick = (list) => (list && list[0] ? normHex(list[0].value) : null);
  const background = pick(m.grounds) || '#ffffff';
  const dark = lum(background) < 0.2;
  // Text: the most-painted colour that reads on the ground; muted: the next one with less contrast.
  const texts = (m.texts || []).map((t) => normHex(t.value)).filter(Boolean).filter((t) => contrast(t, background) >= 3);
  const text = texts.sort((a, b) => contrast(b, background) - contrast(a, background))[0] || (dark ? '#f2f2f2' : '#111111');
  const muted = (m.texts || []).map((t) => normHex(t.value)).filter((t) => t && t !== text && chroma(t) < 0.06 && contrast(t, background) >= 3)[0] || null;
  const cta = (m.actions || []).find((a) => a.kind === 'chroma') || (m.actions || [])[0];
  const link = (m.links || []).map((l) => normHex(l.value)).find((l) => l && chroma(l) > 0.05);
  const accent = (cta && normHex(cta.bg)) || link || null;
  const accentText = cta && normHex(cta.fg) || null;
  const surface = (m.surfaces || []).map((s) => normHex(s.value)).find((s) => s && s !== background) || null;
  const border = (m.borders || []).map((b) => normHex(b.value)).find((b) => b && b !== text) || null;
  const radius = (m.radii || [])[0] ? m.radii[0].value : null;
  return {
    colors: { background, surface, text, muted, accent, accentText, border },
    fonts: {
      heading: (m.fontsHead || [])[0] ? m.fontsHead[0].value : (m.fontsBody || [])[0] ? m.fontsBody[0].value : null,
      body: (m.fontsBody || [])[0] ? m.fontsBody[0].value : null,
    },
    radius,
    typeSizes: (m.sizes || []).map((s) => s.value).filter((v) => v >= 12).sort((a, b) => a - b),
  };
}

async function fromUrl(url, opts = {}) {
  let u;
  try { u = new URL(url); } catch { throw new Error('That is not a valid URL'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https URLs can be imported');
  await assertPublicHost(u.hostname);
  const m = await measure(u.href);
  if (!m.ok) throw new Error(`Could not read ${u.host}: ${m.why}`);
  const roles = rolesFromMeasure(m);
  const varCandidates = candidatesFromVars(m.vars || {});
  const chosen = opts.chat ? await modelRoles(opts.chat, { measured: roles, candidates: varCandidates.slice(0, 120), source: u.href }).catch(() => null) : null;
  const merged = mergeRoles(roles, chosen, varCandidates);
  const sys = finalize({
    name: opts.name || (m.title ? String(m.title).split(/[|–—-]/)[0].trim() : u.host).slice(0, 60) || u.host,
    source: 'url-import',
    roles: merged,
    origin: { kind: 'url', url: String(m.url || u.href).slice(0, 300), title: String(m.title || '').slice(0, 120), hasLogo: Boolean(m.hasLogo) },
    guidanceBits: [
      `Measured from ${u.host}${m.title ? ` (${m.title.slice(0, 60)})` : ''}.`,
      roles.typeSizes.length ? `Type sizes in use: ${[...new Set(roles.typeSizes)].slice(0, 6).join(', ')}px.` : '',
      chosen && chosen.guidance ? chosen.guidance : '',
    ],
  });
  return sys;
}

/* ----------------------------------------------------------------- repo */

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', 'coverage', 'vendor', '.turbo', '.cache', 'storybook-static']);
const MAX_FILES = 4000;
const MAX_FILE = 256 * 1024;

function walk(dir, files = [], rel = '') {
  if (files.length >= MAX_FILES) return files;
  let entries;
  try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return files; }
  for (const e of entries) {
    if (files.length >= MAX_FILES) break;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      walk(dir, files, r);
    } else if (e.isFile()) files.push(r);
  }
  return files;
}

function addCand(list, name, value, from) {
  const v = String(value || '').trim().replace(/\s*!default\s*$/, '').replace(/^['"]|['"]$/g, '');
  if (!v || v.length > 160) return;
  list.push({ name: String(name).trim(), value: v, from });
}

/** CSS / SCSS / LESS: custom properties and variables. */
function scanStyles(text, file, out) {
  // The last declaration in a block may have no semicolon: end at ; or }.
  // Bounded value length and no lazy quantifier across newlines: on a
  // hostile 500 KB stylesheet the unbounded form took over a minute.
  const re = /(--[\w-]{1,80})[ \t]*:[ \t]*([^;{}\n]{1,160})(?=[;}\n])/g;
  let m;
  while ((m = re.exec(text))) addCand(out, m[1], m[2].trim(), file);
  const sv = /(?:^|[;{\n])[ \t]*([$@][\w-]{1,80})[ \t]*:[ \t]*([^;{}\n]{1,160})(?=[;}\n])/g;
  while ((m = sv.exec(text))) addCand(out, m[1], m[2].trim(), file);
}

/** Tailwind config: colors and fontFamily entries, nested keys joined with '-'. */
function scanTailwind(text, file, out) {
  const grab = (key) => {
    const i = text.search(new RegExp(`\\b${key}\\s*:\\s*\\{`));
    if (i < 0) return '';
    let depth = 0;
    for (let j = text.indexOf('{', i); j < text.length; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}' && --depth === 0) return text.slice(text.indexOf('{', i) + 1, j);
    }
    return '';
  };
  const colors = grab('colors');
  const stack = [];
  const tokenRe = /(['"]?[\w-]+['"]?)\s*:\s*(\{|['"][^'"]+['"]|\[[^\]]*\])|(\})/g;
  let m;
  while ((m = tokenRe.exec(colors))) {
    if (m[3]) { stack.pop(); continue; }
    const key = m[1].replace(/['"]/g, '');
    if (m[2] === '{') { stack.push(key); continue; }
    const name = [...stack, key].filter((k) => k !== 'DEFAULT').join('-');
    addCand(out, 'tw-' + name, m[2].replace(/^['"]|['"]$/g, ''), file);
  }
  const fonts = grab('fontFamily');
  const fre = /(['"]?[\w-]+['"]?)\s*:\s*\[([^\]]*)\]/g;
  while ((m = fre.exec(fonts))) addCand(out, 'tw-font-' + m[1].replace(/['"]/g, ''), m[2].replace(/['"]/g, '').replace(/\s*,\s*/g, ', '), file);
  const radius = grab('borderRadius');
  const rre = /(['"]?[\w-]+['"]?)\s*:\s*['"]([^'"]+)['"]/g;
  while ((m = rre.exec(radius))) addCand(out, 'tw-radius-' + m[1].replace(/['"]/g, ''), m[2], file);
}

/** Design-token JSON (Style Dictionary, Tokens Studio, W3C draft). */
function scanTokenJson(obj, file, out, trail = []) {
  if (!obj || typeof obj !== 'object' || trail.length > 8) return;
  const val = obj.$value != null ? obj.$value : obj.value;
  if (val != null && typeof val !== 'object') { addCand(out, trail.join('-'), val, file); return; }
  for (const [k, v] of Object.entries(obj)) if (!k.startsWith('$')) scanTokenJson(v, file, out, [...trail, k]);
}

function componentNames(files) {
  const names = new Set();
  for (const f of files) {
    if (/\.(test|spec|stories)\.\w+$|\/(examples?|demo|docs?|__tests__)\//i.test(f)) continue;
    const m = f.match(/(?:^|\/)components?\/(?:ui\/)?([A-Za-z][\w-]*?)(?:\/index)?\.(?:tsx|jsx|vue|svelte)$/);
    if (!m) continue;
    const pascal = m[1].split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
    if (pascal.length > 1) names.add(pascal);
    if (names.size >= 60) break;
  }
  return [...names];
}

/** Is `p` (after resolving symlinks) inside `dir`? */
function inside(p, dir) {
  try {
    const real = fs.realpathSync(p);
    const base = fs.realpathSync(dir);
    return real === base || real.startsWith(base + path.sep);
  } catch { return false; }
}

/**
 * For github.com/<o>/<r>/tree/<rest>, find which leading part of <rest> is a
 * branch or tag (branch names may contain slashes) and which is a folder.
 */
async function splitTreePath(cloneUrl, rest) {
  const parts = rest.split('/').filter(Boolean);
  let refs = [];
  try {
    const out = await run('git', ['ls-remote', '--heads', '--tags', '--', cloneUrl], { timeout: 30000 });
    refs = out.split('\n').map((l) => (l.split('\t')[1] || '').replace(/^refs\/(heads|tags)\//, '').replace(/\^\{\}$/, '')).filter(Boolean);
  } catch { /* fall back to the first segment */ }
  for (let n = parts.length; n >= 1; n--) {
    const ref = parts.slice(0, n).join('/');
    if (refs.includes(ref)) return { branch: ref, sub: parts.slice(n).join('/') };
  }
  return { branch: parts[0] || null, sub: parts.slice(1).join('/') };
}

/**
 * A folder on this machine may be imported only from the user's home (or the
 * roots in DRAFTHOUSE_IMPORT_ROOTS, separated like PATH), and not from a
 * hidden folder (~/.ssh, ~/.config …). The studio is reachable only from this
 * machine, but a request still should not be able to read any directory.
 */
function localImportRoot(s) {
  const roots = [os.homedir(), ...String(process.env.DRAFTHOUSE_IMPORT_ROOTS || '').split(path.delimiter)]
    .filter(Boolean).map((r) => { try { return fs.realpathSync(r); } catch { return null; } }).filter(Boolean);
  const p = path.resolve(s.replace(/^~(?=$|\/)/, os.homedir()));
  let real;
  try { real = fs.realpathSync(p); } catch { real = null; }
  const ok = real && fs.statSync(real).isDirectory() && roots.some((root) => {
    const rel = path.relative(root, real);
    return !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.split(path.sep).some((seg) => seg.startsWith('.'));
  });
  if (!ok) throw new Error(`Folder import works for folders inside your home directory (not hidden ones), or under DRAFTHOUSE_IMPORT_ROOTS. ${p} is not one.`);
  return real;
}

async function fetchRepo(src) {
  const s = String(src || '').trim();
  if (!s) throw new Error('Give a GitHub URL or a folder path');
  if (/^https:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { throw new Error('That is not a valid repository URL'); }
    await assertPublicHost(u.hostname);
    // github.com/owner/repo/tree/branch/sub → clone the repo, read the sub-folder.
    let cloneUrl = u.href;
    let sub = '';
    let branch = null;
    const gh = u.host === 'github.com' && u.pathname.match(/^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/(.+?))?\/?$/);
    if (gh) {
      cloneUrl = `https://github.com/${gh[1]}/${gh[2]}.git`;
      if (gh[3]) ({ branch, sub } = await splitTreePath(cloneUrl, gh[3]));
    }
    if (branch && branch.startsWith('-')) throw new Error('That branch name is not valid');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-repo-'));
    // https only, no hooks, no submodules, shallow; blobs over 1 MB are skipped.
    const args = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'core.hooksPath=/dev/null',
      'clone', '--depth', '1', '--single-branch', '--no-recurse-submodules', '--filter=blob:limit=1m'];
    if (branch) args.push('--branch', branch);
    args.push('--', cloneUrl, dir);
    try { await run('git', args, { timeout: CLONE_TIMEOUT_MS }); }
    catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error(`Could not clone ${cloneUrl}: ${e.message || 'git failed'}. Private repos need git credentials on this machine.`); }
    const root = sub ? path.join(dir, sub) : dir;
    // A repo may contain a symlink pointing out of the clone: resolve before trusting it.
    if (!fs.existsSync(root) || !inside(root, dir)) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error(`No folder ${sub} in that repository`); }
    return { root: fs.realpathSync(root), label: gh ? `${gh[1]}/${gh[2]}${sub ? '/' + sub : ''}` : u.host + u.pathname, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }), url: s };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) throw new Error('Only https repository URLs or folders on this machine can be imported');
  const real = localImportRoot(s);
  return { root: real, label: path.basename(real), cleanup: () => {}, path: real };
}

function scanRepo(root) {
  const files = walk(root);
  const cands = [];
  let read = 0;
  for (const f of files) {
    const lower = f.toLowerCase();
    const isStyle = /\.(css|scss|sass|less|pcss)$/.test(lower);
    const isTw = /(^|\/)tailwind\.config\.(js|cjs|mjs|ts)$/.test(lower);
    const isTokens = /\.json$/.test(lower) && /(token|theme|design|colors?|palette|style)/.test(lower) && !/package(-lock)?\.json$|tsconfig|\.eslintrc/.test(lower);
    const isTheme = /\.(ts|js|mjs)$/.test(lower) && /(^|\/)(theme|tokens|colors|palette)\.(ts|js|mjs)$/.test(lower);
    if (!isStyle && !isTw && !isTokens && !isTheme) continue;
    let text;
    try {
      const st = fs.statSync(path.join(root, f));
      if (st.size > MAX_FILE) continue;
      text = fs.readFileSync(path.join(root, f), 'utf8');
    } catch { continue; }
    read++;
    if (isStyle) scanStyles(text, f, cands);
    else if (isTw) scanTailwind(text, f, cands);
    else if (isTokens) { try { scanTokenJson(JSON.parse(text), f, cands); } catch {} }
    else if (isTheme) {
      const re = /['"]?([\w-]+)['"]?\s*:\s*['"](#[0-9a-fA-F]{3,8}|rgba?\([^'"]+\)|hsl\([^'"]+\))['"]/g;
      let m;
      while ((m = re.exec(text))) addCand(cands, m[1], m[2], f);
    }
  }
  const design = readDesignDoc(root, files, cands);
  return { cands, components: componentNames(files), filesRead: read + (design ? 1 : 0), filesSeen: files.length, design };
}

/**
 * DESIGN.md: the brand-rules file some teams and agent tools keep in the repo
 * root (Impeccable writes one). Tokens written in it as `--name: value` or
 * "Primary: #hex" join the candidates; its bullet rules become guidance.
 */
function readDesignDoc(root, files, cands) {
  const doc = files.find((f) => /^(?:docs\/|\.github\/)?design\.md$/i.test(f));
  if (!doc) return null;
  let text;
  try {
    if (fs.statSync(path.join(root, doc)).size > MAX_FILE) return null;
    text = fs.readFileSync(path.join(root, doc), 'utf8');
  } catch { return null; }
  scanStyles(text, doc, cands);
  // Stitch's format: YAML front matter (colors:, typography: fontFamily, rounded:).
  const front = (text.match(/^---\s*\n([\s\S]*?)\n---/) || [])[1] || '';
  for (const m of front.matchAll(/^[ \t]*fontFamily:[ \t]*["']?([^"'\n]+?)["']?[ \t]*$/gm)) addCand(cands, '--font-family', m[1], doc);
  const md = (front.match(/^rounded:[\s\S]*?^[ \t]+md:[ \t]*["']?([\d.]+(?:px|rem))/m) || [])[1];
  if (md) addCand(cands, '--radius', md, doc);
  for (const m of text.matchAll(/^[ \t]*[-*|]?[ \t]*\**([A-Za-z][\w -]{1,40}?)\**[ \t]*[:|][ \t]*[`"']?(#[0-9a-fA-F]{3,8}|oklch\([^)]{3,60}\)|rgba?\([^)]{3,60}\))[`"']?/gm)) {
    addCand(cands, '--' + m[1].trim().toLowerCase().replace(/\s+/g, '-'), m[2], doc);
  }
  const rules = text.replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .filter((l) => /^\s*[-*]\s+\S/.test(l) && !/#[0-9a-f]{3,8}\b|oklch\(/i.test(l))
    .map((l) => l.replace(/^\s*[-*]\s+/, '').replace(/[*_`]/g, '').trim())
    .filter((l) => l.length > 12 && l.length < 200)
    .slice(0, 10);
  return { file: doc, rules };
}

/* ------------------------------------------------------- role mapping */

/** Resolve var(--x) references and normalise colours. */
function resolveCands(cands) {
  const byName = new Map();
  for (const c of cands) if (!byName.has(c.name)) byName.set(c.name, c.value);
  const resolve = (v, depth = 0) => {
    const m = String(v).match(/^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)$/);
    if (!m || depth > 5) return v;
    return byName.has(m[1]) ? resolve(byName.get(m[1]), depth + 1) : (m[2] || v);
  };
  const out = [];
  const seen = new Set();
  for (const c of cands) {
    const v = resolve(c.value);
    const hex = normHex(v);
    const key = c.name + '=' + v;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...c, value: v, hex });
  }
  return out;
}

function candidatesFromVars(vars) {
  return resolveCands(Object.entries(vars).map(([name, value]) => ({ name, value, from: ':root' })));
}

const NAME_RULES = [
  ['background', /(^|[-_$])(background|bg|canvas|base|page|body-bg|surface-0|paper)($|[-_])/i, /hover|active|muted|subtle|inverse|accent|primary|secondary|destructive|card|popover/i],
  ['surface', /(^|[-_$])(surface|card|panel|elevated|raised|popover|surface-1|layer)($|[-_])/i, /foreground|text|fg|border|hover/i],
  ['text', /(^|[-_$])(foreground|text|fg|ink|on-background|body-color|text-primary|content)($|[-_])/i, /muted|secondary|subtle|disabled|inverse|accent|primary-foreground|on-primary|link|placeholder|card-|popover-/i],
  ['muted', [/muted-foreground|text-muted|muted-text|secondary-text|text-secondary|text-subtle|text-weak|subdued/i, /(^|[-_$])(muted|subtle)($|[-_])|gr[ae]y-(500|600)/i], /background|bg|surface|border/i],
  ['accent', /(^|[-_$])(primary|brand|accent|action|cta|interactive|link|highlight)($|[-_])/i, /foreground|text|fg|hover|active|light|lighter|dark|darker|subtle|muted|bg-|contrast|50$|100$|200$|900$/i],
  ['accentText', /(primary-foreground|on-primary|primary-contrast|button-text|on-brand|on-accent|accent-foreground)/i, null],
  ['border', /(^|[-_$])(border|stroke|divider|outline|line|rule|separator|input)($|[-_])/i, /width|radius|style|focus|ring/i],
];

function byNames(cands) {
  const roles = {};
  for (const [role, res, not] of NAME_RULES) {
    for (const re of Array.isArray(res) ? res : [res]) {
      const hit = cands.find((c) => c.hex && re.test(c.name) && !(not && not.test(c.name)));
      if (hit) { roles[role] = hit.hex; break; }
    }
  }
  const font = (re) => {
    const c = cands.find((x) => re.test(x.name) && !/mono|code/i.test(x.name + ' ' + x.value.split(',')[0]) && /[a-z]/i.test(x.value) && !normHex(x.value) && !/^\d/.test(x.value) && !/var\(|^(inherit|initial|unset|revert|normal)$/i.test(x.value.trim()));
    return c ? c.value : null;
  };
  const radius = cands.find((c) => /radius|rounded/i.test(c.name) && /^[\d.]+(px|rem)$/.test(c.value) && !/full|pill|circle|none|0$/i.test(c.name));
  return {
    colors: roles,
    fonts: {
      heading: font(/font.*(heading|display|title|serif|head)|(heading|display).*font/i) || font(/font-?(sans|family|base|body)|tw-font-sans/i),
      body: font(/font-?(body|sans|base|family|text)|tw-font-sans|^\$font-family/i),
    },
    radius: radius ? radius.value : null,
  };
}

/** Ask the model to assign roles from candidates. It must quote values it was given. */
async function modelRoles(chat, { measured, candidates, components, source }) {
  const list = candidates.filter((c) => c.hex || /font|radius/i.test(c.name)).slice(0, 160)
    .map((c) => `${c.name}: ${c.hex || c.value}`).join('\n');
  if (!list && !measured) return null;
  const raw = await chat([
    { role: 'system', content: 'You map a product\'s existing design tokens onto a fixed set of roles. Output ONLY JSON: {"colors":{"background":"#hex","surface":"#hex","text":"#hex","muted":"#hex","accent":"#hex","accentText":"#hex","border":"#hex"},"fonts":{"heading":"css font stack","body":"css font stack"},"radius":"Npx","guidance":"2-3 sentences describing the visual language: density, shape, how colour is used"}. Every colour MUST be one of the given values. accent is the main brand/action colour; accentText is the text on it. If a role has no good match, use null. Never invent values.' },
    { role: 'user', content: `Source: ${source}\n${measured ? 'Measured on the rendered page:\n' + JSON.stringify(measured) + '\n' : ''}${components && components.length ? 'Components: ' + components.slice(0, 40).join(', ') + '\n' : ''}Tokens:\n${list || '(none)'}` },
  ]);
  const j = require('./gateway').extractJson(raw);
  if (!j || !j.colors) return null;
  const allowed = new Set([...candidates.map((c) => c.hex).filter(Boolean), ...Object.values((measured && measured.colors) || {}).filter(Boolean)]);
  const colors = {};
  for (const [k, v] of Object.entries(j.colors)) {
    const h = normHex(v);
    if (h && allowed.has(h)) colors[k] = h;
  }
  return { colors, fonts: j.fonts || {}, radius: typeof j.radius === 'string' ? j.radius : null, guidance: typeof j.guidance === 'string' ? j.guidance.slice(0, 400) : '' };
}

function mergeRoles(base, chosen, cands) {
  const named = byNames(cands || []);
  const colors = {};
  for (const k of ['background', 'surface', 'text', 'muted', 'accent', 'accentText', 'border']) {
    colors[k] = (chosen && chosen.colors && chosen.colors[k]) || (base && base.colors && base.colors[k]) || named.colors[k] || null;
  }
  const fonts = {
    heading: (chosen && chosen.fonts && chosen.fonts.heading) || (base && base.fonts && base.fonts.heading) || named.fonts.heading || null,
    body: (chosen && chosen.fonts && chosen.fonts.body) || (base && base.fonts && base.fonts.body) || named.fonts.body || null,
  };
  const radius = (chosen && chosen.radius) || (base && base.radius) || named.radius || null;
  return { colors, fonts, radius };
}

/** Fill gaps, repair contrast, and shape the result as a studio design system. */
function finalize({ name, source, roles, origin, guidanceBits }) {
  const c = { ...roles.colors };
  const notes = [];
  c.background = c.background || '#ffffff';
  const dark = lum(c.background) < 0.2;
  c.text = c.text || (dark ? '#f2f2f2' : '#141414');
  if (contrast(c.text, c.background) < 3) {
    const before = c.text;
    c.text = dark ? '#f2f2f2' : '#141414';
    notes.push(`text ${before} → ${c.text}: it could not be read on ${c.background}`);
  }
  c.surface = c.surface || oklch.shift(c.background, { dl: dark ? 0.05 : -0.025 }) || c.background;
  c.muted = c.muted || oklch.shift(c.text, { dl: dark ? -0.25 : 0.3 }) || c.text;
  c.accent = c.accent || c.text;
  c.border = c.border || oklch.shift(c.background, { dl: dark ? 0.12 : -0.1 }) || c.surface;
  if (!c.accentText) c.accentText = contrast('#ffffff', c.accent) >= contrast('#111111', c.accent) ? '#ffffff' : '#111111';
  const fix = (fgKey, bgKey, need) => {
    const before = c[fgKey];
    if (contrast(before, c[bgKey]) >= need) return;
    let next = oklch.towardContrast(before, c[bgKey], need);
    // Lightness alone cannot always get there (mid-tone grounds): fall back to
    // whichever of black or white passes, so the result is never left failing.
    if (contrast(next, c[bgKey]) < need) next = contrast('#000000', c[bgKey]) >= contrast('#ffffff', c[bgKey]) ? '#000000' : '#ffffff';
    c[fgKey] = next;
    notes.push(`${fgKey} ${before} → ${c[fgKey]} for ${need}:1 on ${bgKey}`);
  };
  fix('text', 'background', 4.5);
  fix('text', 'surface', 4.5);
  fix('muted', 'background', 4.5);
  fix('accentText', 'accent', 4.5);
  for (const k of Object.keys(c)) c[k] = normHex(c[k]) || c[k];

  // Font stacks end up in later prompts: keep them short and font-shaped.
  const okFont = (f) => {
    const v = String(f || '').trim().slice(0, 120);
    if (!v || /^(inherit|initial|unset|revert|normal)$/i.test(v) || /var\(/.test(v)) return null;
    return /^[\w\s,"'.-]+$/.test(v) ? v : null;
  };
  roles.fonts = { heading: okFont(roles.fonts.heading), body: okFont(roles.fonts.body) };
  const fonts = {
    heading: roles.fonts.heading || roles.fonts.body || 'system-ui, sans-serif',
    body: roles.fonts.body || roles.fonts.heading || 'system-ui, sans-serif',
  };
  // Web fonts the studio can't load fall back to their stack; say so in guidance.
  const families = [...new Set([firstFamily(fonts.heading), firstFamily(fonts.body)].filter(Boolean))];
  let radius = roles.radius && /^[\d.]+(px|rem|em)$/.test(String(roles.radius).trim()) ? String(roles.radius).trim() : '8px';
  if (/rem$/.test(radius)) radius = Math.round(parseFloat(radius) * 16) + 'px';
  if (parseFloat(radius) > 40) radius = '24px';
  const guidance = [
    ...guidanceBits.filter(Boolean),
    `Fonts in the source: ${families.join(' and ')}. If they are not available to the page, use the fallbacks in the stack; do not substitute a different personality.`,
    'Use the accent for actions and key highlights only; keep the ground and text exactly as given.',
  ].join(' ');
  return {
    id: null,
    name: String(name || 'Imported system').slice(0, 60),
    source,
    tokens: { colors: c, fonts, radius },
    guidance,
    origin: { ...origin, imported: new Date().toISOString(), contrastFixes: notes },
  };
}

async function fromRepo(src, opts = {}) {
  const repo = await fetchRepo(src);
  try {
    const scan = scanRepo(repo.root);
    const cands = resolveCands(scan.cands);
    const colourCount = cands.filter((c) => c.hex).length;
    if (!colourCount) throw new Error(`Read ${scan.filesRead} style file${scan.filesRead === 1 ? '' : 's'} in ${repo.label} but found no colour tokens. Point at the folder that holds the theme or styles.`);
    const named = byNames(cands);
    const chosen = opts.chat ? await modelRoles(opts.chat, { measured: null, candidates: cands, components: scan.components, source: repo.label }).catch(() => null) : null;
    const merged = mergeRoles(null, chosen, cands);
    // Without a model, fill any missing colour role from the palette itself.
    if (!merged.colors.accent) {
      const vivid = cands.filter((c) => c.hex && chroma(c.hex) > 0.08).sort((a, b) => chroma(b.hex) - chroma(a.hex))[0];
      if (vivid) merged.colors.accent = vivid.hex;
    }
    if (!merged.colors.background) {
      const light = cands.filter((c) => c.hex && lum(c.hex) > 0.85 && chroma(c.hex) < 0.03)[0];
      if (light) merged.colors.background = light.hex;
    }
    return finalize({
      name: opts.name || repo.label.split('/').slice(-1)[0],
      source: 'repo-import',
      roles: merged,
      origin: {
        kind: 'repo', repo: repo.url || repo.path, label: repo.label,
        tokensFound: cands.length, colourTokens: colourCount, filesRead: scan.filesRead,
        components: scan.components.slice(0, 40),
        namedRoles: Object.keys(named.colors),
      },
      guidanceBits: [
        `Built from ${cands.length} tokens in ${repo.label}.`,
        scan.components.length ? `The product's components: ${scan.components.slice(0, 24).join(', ')}. Name and shape page elements after these so the design maps onto real code.` : '',
        chosen && chosen.guidance ? chosen.guidance : '',
        scan.design && scan.design.rules.length ? `Rules from ${scan.design.file}: ${scan.design.rules.join('; ').slice(0, 900)}.` : '',
      ],
    });
  } finally { repo.cleanup(); }
}

module.exports = { fromUrl, fromRepo, scanRepo, resolveCands, byNames, rolesFromMeasure, finalize, normHex, scanTailwind, scanStyles };
