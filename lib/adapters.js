'use strict';
/*
 * Harness adapters — the studio drives an installed agent CLI to run the
 * design loop, OpenDesign-style. An adapter is a DATA SPEC (no behavior):
 * the generic engine below does the detecting, launching, and artifact
 * extraction for every harness uniformly.
 *
 * This lets OAuth-only harnesses (Claude Code, Codex, Copilot) generate
 * through their own subscriptions — something direct API mode can never do.
 */

const { execFile, spawn } = require('child_process');
const { runAcp } = require('./acp');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* ---- the data spec: one object literal per harness ---- */
const DEFS = {
  claude: {
    name: 'Claude Code',
    bin: 'claude',
    versionArgs: ['--version'],
    // `claude -p` reads the prompt from stdin and prints the final text.
    buildArgs: () => ['-p'],
    promptViaStdin: true,
    note: 'OAuth — runs through the Claude subscription.',
  },
  codex: {
    name: 'Codex',
    bin: 'codex',
    versionArgs: ['--version'],
    buildArgs: (prompt) => ['exec', '--skip-git-repo-check', prompt],
    promptViaStdin: false,
    maxPromptArgBytes: 100000,
    note: 'ChatGPT OAuth — runs through the Codex subscription.',
  },
  opencode: {
    name: 'OpenCode',
    bin: 'opencode',
    versionArgs: ['--version'],
    buildArgs: () => ['run'],
    promptViaStdin: true,
    note: 'Uses OpenCode’s own configured providers.',
  },
  hermes: {
    name: 'Hermes',
    bin: 'hermes',
    versionArgs: ['--version'],
    versionTimeoutMs: 45000, // Python bootstrap + update check — slow but alive
    transport: 'acp',
    acpArgs: ['acp'],
    note: 'ACP session with streaming replies and cancellation.',
  },
  cline: {
    name: 'Cline',
    bin: 'cline',
    versionArgs: ['--version'],
    buildArgs: (prompt) => ['--yolo', prompt],
    promptViaStdin: false,
    maxPromptArgBytes: 100000,
    note: 'Yolo tools inside the throwaway run folder.',
  },
  openclaw: {
    name: 'OpenClaw',
    bin: 'openclaw',
    versionArgs: ['--version'],
    buildArgs: (prompt) => ['agent', 'exec', prompt],
    promptViaStdin: false,
    maxPromptArgBytes: 100000,
    note: 'Headless embedded agent turn.',
  },
  'kiro-cli': {
    name: 'Kiro CLI',
    bin: 'kiro-cli',
    versionArgs: ['--version'],
    buildArgs: (prompt) => ['chat', '--no-interactive', '--trust-workspace', '--trust-all-tools', prompt],
    promptViaStdin: false,
    maxPromptArgBytes: 100000,
    note: 'Headless chat, tools trusted inside the run folder.',
  },
  grok: {
    name: 'Grok Build',
    bin: 'agent',
    versionArgs: ['--version'],
    buildArgs: (prompt) => ['-p', prompt, '--always-approve'],
    promptViaStdin: false,
    maxPromptArgBytes: 100000,
    note: 'Single turn with tool approvals disabled.',
  },
  copilot: {
    name: 'Copilot CLI',
    bin: 'copilot',
    versionArgs: ['--version'],
    // Headless runs cannot answer approval prompts. Allow file writes (path
    // checks keep them inside the run folder) and refuse the shell outright.
    buildArgs: () => ['--allow-tool', 'write', '--deny-tool', 'shell', '--no-ask-user'],
    promptViaStdin: true,
    note: 'GitHub OAuth — file writes allowed, shell commands refused.',
  },
  gemini: {
    name: 'Gemini CLI',
    bin: 'gemini',
    versionArgs: ['--version'],
    buildArgs: (prompt) => ['-p', prompt],
    promptViaStdin: false,
    maxPromptArgBytes: 100000,
    note: 'OAuth — non-interactive via -p.',
  },
};

/* ---- detection: probe every def in parallel, fault-isolated ---- */

/** First executable named `bin` on PATH (no `which` process). */
function which(bin) {
  // A caller may pass an explicit absolute binary (the connection test does,
  // using process.execPath). PATH joining cannot resolve one, so check it
  // directly before the normal search.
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
  const transport = def.transport || 'cli';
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
  if (!def.promptViaStdin && def.maxPromptArgBytes && Buffer.byteLength(prompt) > def.maxPromptArgBytes) {
    if (opts.cwd) fs.rmSync(opts.cwd, { recursive: true, force: true });
    return Promise.reject(new Error(`Prompt too large for ${def.name} argv (${Buffer.byteLength(prompt)} bytes)`));
  }
  if (opts.signal && opts.signal.aborted) {
    if (opts.cwd) fs.rmSync(opts.cwd, { recursive: true, force: true });
    return Promise.reject(new Error('Cancelled'));
  }
  if (def.transport === 'acp') {
    const runDir = opts.cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'dh-harness-'));
    const ownsDir = !opts.persistent && !opts.cwd;
    const cleanup = () => { if (ownsDir) { try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* best effort */ } } };
    return runAcp(def, prompt, {
      ...opts,
      cwd: runDir,
      env: harnessEnv(runDir),
      reseedOnResumeFailure: true,
    }).then(
      (r) => {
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
  return new Promise((resolve, reject) => {
    const runDir = opts.cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'dh-harness-'));
    let settled = false;
    let timer = null;
    let child = null;
    const cleanup = () => { if (!opts.persistent) { try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* best effort */ } } };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
      cleanup();
      reject(err);
    };
    // Harnesses that find their workspace through a git root stay inside runDir.
    // A persistent workspace is reused across turns, so leave it untouched.
    const initGit = () => opts.persistent ? Promise.resolve() : new Promise((done) => execFile('git', ['init', '-q'], { cwd: runDir, timeout: 10000 }, (gitErr) => {
      if (gitErr && !settled) console.warn(`[adapters] git init in ${runDir} failed: ${gitErr.message}`);
      done();
    }));
    initGit().then(() => {
      if (settled) return;
      if (opts.signal && opts.signal.aborted) return fail(new Error('Cancelled'));
      let argv;
      try { argv = def.buildArgs(prompt); } catch (e) { return fail(e); }
      try {
        child = spawn(def.bin, argv, {
          cwd: runDir,
          env: harnessEnv(runDir),
          stdio: def.promptViaStdin ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) { return fail(new Error(`${def.name} failed to launch: ${e.message}`)); }
      if (opts.signal) opts.signal.addEventListener('abort', () => fail(new Error('Cancelled')), { once: true });
      timer = setTimeout(() => fail(new Error(`${def.name} timed out after ${timeoutMs / 1000}s`)), timeoutMs);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => {
        stdout += d;
        if (opts.onDelta) try { opts.onDelta(String(d)); } catch { /* a UI callback must not kill the run */ }
      });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (e) => fail(new Error(`${def.name} failed to launch: ${e.message}`)));
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // Agentic CLIs often write the artifact to disk instead of printing it.
        const files = harvestHtml(runDir);
        cleanup();
        if (code === 0 || stdout.trim() || files.length) resolve({ stdout, stderr, code, files, sessionId: null, resumed: false, cwd: runDir });
        else reject(new Error(`${def.name} exited ${code}: ${(stderr || '(no output)').slice(-400)}`));
      });
      if (def.promptViaStdin) {
        // A harness that exits before reading its prompt closes the pipe; the
        // EPIPE must not crash the server (close reports the failure).
        child.stdin.on('error', () => {});
        child.stdin.end(prompt);
      }
    });
  });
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
