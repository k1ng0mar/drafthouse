'use strict';
/*
 * Harness adapter — the studio drives an installed agent CLI to run the
 * design loop. Hermes is the only harness, and it speaks ACP, so one
 * transport does the detecting, launching and artifact extraction.
 *
 * There is no direct-API path and no bring-your-own-key door: generation,
 * fix rounds and the design review all run through this harness, on its own
 * login, on this machine.
 */

const { spawn } = require('child_process');
const { runAcp } = require('./acp');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* ---- the data spec: one entry, Hermes ---- */
const DEFS = {
  hermes: {
    name: 'Hermes',
    bin: 'hermes',
    versionArgs: ['--version'],
    versionTimeoutMs: 45000, // Python bootstrap + update check — slow but alive
    transport: 'acp',
    acpArgs: ['acp'],
    note: 'ACP session with streaming replies and cancellation.',
  },
};

/* ---- detection: probe every def in parallel, fault-isolated ---- */

/** First executable named `bin` on PATH (no `which` process). */
function which(bin) {
  // Connection tests pass process.execPath, so check absolute paths directly.
  if (path.isAbsolute(bin)) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      if (fs.statSync(bin).isFile()) return bin;
    } catch { /* not an executable file */ }
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const fp = path.join(dir, bin);
    try {
      fs.accessSync(fp, fs.constants.X_OK);
      if (fs.statSync(fp).isFile()) return fp;
    } catch { /* not in this dir */ }
  }
  return null;
}

/**
 * Run `bin --version` and read a version number. stdin is closed: some CLIs
 * (hermes) block forever reading an open, idle pipe. execFile cannot close
 * stdin, so this uses spawn.
 */
function probeVersion(binPath, versionArgs, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    let child;
    try { child = spawn(binPath, versionArgs, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return resolve({ ok: false, version: null }); }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish({ ok: Boolean(out), version: (out.match(/v?\d+\.\d+[\w.-]*/) || [null])[0] }); }, timeoutMs || 15000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', () => finish({ ok: false, version: null }));
    // A CLI that launches but rejects its version flag still counts as
    // installed if it says anything; a silent failure means it is broken.
    child.on('close', (code) => finish({ ok: code === 0 || Boolean(out.trim()), version: (out.match(/v?\d+\.\d+[\w.-]*/) || [null])[0] }));
  });
}

async function detectAdapter(id) {
  const def = DEFS[id];
  if (!def) return null;
  // ACP is the only transport: every harness the studio offers speaks it.
  const transport = def.transport || 'acp';
  const acp = transport === 'acp';
  const bin = which(def.bin);
  if (!bin) return { id, name: def.name, available: false, bin: null, version: null, note: def.note, transport, acp };
  const v = await probeVersion(bin, def.versionArgs, def.versionTimeoutMs);
  return { id, name: def.name, available: v.ok, bin, version: v.version, note: def.note, transport, acp };
}

async function detectAdapters() {
  const ids = Object.keys(DEFS);
  return Promise.all(ids.map(detectAdapter));
}

/* ---- invocation: spawn the harness, deliver the prompt, capture stdout ---- */

/**
 * Run one harness turn. The harness works in a throwaway directory (a live
 * agent with write tools must never see the studio's own source; one once
 * overwrote index.html), which is removed when the run ends, however it ends.
 *
 * opts: { timeoutMs, onDelta(text), signal, cwd } — `cwd` is a directory the
 * caller prepared (attachments copied in); it is owned and removed here.
 * Resolves { stdout, stderr, code, files } where files are HTML documents the
 * agent wrote; rejects on launch failure, timeout, abort, or an exit with no
 * output at all.
 */
function runAdapter(adapterId, prompt, opts = {}) {
  const def = DEFS[adapterId];
  if (!def) return Promise.reject(new Error(`Unknown adapter: ${adapterId}`));
  const timeoutMs = opts.timeoutMs || 600000;
  if (opts.signal && opts.signal.aborted) {
    if (opts.cwd && !opts.persistent) fs.rmSync(opts.cwd, { recursive: true, force: true });
    return Promise.reject(new Error('Cancelled'));
  }
  const runDir = opts.cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'dh-harness-'));
  // A directory the caller prepared (attachments, a smoke-test sandbox) is
  // theirs to remove; a directory this run created is removed here, however
  // the run ends.
  const ownsDir = !opts.persistent && !opts.cwd;
  const cleanup = () => { if (ownsDir) { try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* best effort */ } } };
  return runAcp(def, prompt, {
    ...opts,
    timeoutMs,
    cwd: runDir,
    env: harnessEnv(runDir),
    reseedOnResumeFailure: true,
  }).then(
    (r) => {
      // The agent often writes the artifact to disk instead of printing it.
      const files = harvestHtml(runDir);
      cleanup();
      if (r.code === 0 || r.stdout.trim() || files.length) {
        return { ...r, files, cwd: runDir };
      }
      throw new Error(`${def.name} ACP produced no output`);
    },
    (err) => { cleanup(); throw err; }
  );
}

/**
 * The environment a harness runs with. It keeps the user's own setup (PATH,
 * HOME, credentials the CLI reads from the environment, proxies, locale), as
 * when they run the CLI themselves, and drops the studio's settings: where its
 * data lives, its port, and the switch that opens private-network imports.
 */
function harnessEnv(runDir) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(DRAFTHOUSE_|DH_)/.test(k) || k === 'PORT' || k === 'INIT_CWD' || k.startsWith('npm_')) continue;
    env[k] = v;
  }
  // PWD must match the sandbox: agents read $PWD, and the inherited value
  // still points at the studio root.
  env.PWD = runDir;
  env.OLDPWD = runDir;
  return env;
}

/** HTML files (over 200 bytes) an agent wrote into its run directory, newest first. */
function harvestHtml(runDir) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walk(fp, depth + 1);
      else if (e.isFile() && /\.html?$/i.test(e.name)) {
        try {
          const st = fs.statSync(fp);
          if (st.size > 200) found.push({ path: fp, mtime: st.mtimeMs });
        } catch { /* vanished */ }
      }
    }
  };
  walk(runDir, 0);
  found.sort((a, b) => b.mtime - a.mtime);
  return found.map((f) => {
    try { return { name: path.basename(f.path), content: fs.readFileSync(f.path, 'utf8') }; } catch { return null; }
  }).filter(Boolean);
}

module.exports = { DEFS, detectAdapter, detectAdapters, probeVersion, runAdapter, which, harnessEnv };
