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
    buildArgs: (prompt) => ['-z', prompt],
    promptViaStdin: false,
    maxPromptArgBytes: 100000,
    note: 'Agent binary — one-shot prompt via -z.',
  },
  copilot: {
    name: 'Copilot CLI',
    bin: 'copilot',
    versionArgs: ['--version'],
    buildArgs: () => ['--allow-all-tools'],
    promptViaStdin: true,
    note: 'GitHub OAuth — --allow-all-tools avoids headless approval prompts.',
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
function which(bin) {
  return new Promise((resolve) => {
    execFile('which', [bin], { timeout: 3000 }, (err, stdout) => resolve(err ? null : String(stdout).trim() || null));
  });
}

function probeVersion(binPath, versionArgs, timeoutMs) {
  return new Promise((resolve) => {
    // stdin must be ignored: CLIs like hermes block reading an open, idle pipe.
    execFile(binPath, versionArgs, { timeout: timeoutMs || 15000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] }, (err, stdout, stderr) => {
      // A CLI that launches but rejects its version flag stays available.
      const text = String(stdout || '') + String(stderr || '');
      const m = text.match(/v?\d+\.\d+[\w.-]*/);
      resolve(err && !text ? { ok: false, version: null } : { ok: true, version: m ? m[0] : null });
    });
  });
}

async function detectAdapters() {
  const ids = Object.keys(DEFS);
  const results = await Promise.all(ids.map(async (id) => {
    const def = DEFS[id];
    try {
      const bin = await which(def.bin);
      if (!bin) return { id, name: def.name, available: false, bin: null, version: null, note: def.note };
      const v = await probeVersion(bin, def.versionArgs, def.versionTimeoutMs);
      return { id, name: def.name, available: v.ok, bin, version: v.version, note: def.note };
    } catch {
      return { id, name: def.name, available: false, bin: null, version: null, note: def.note };
    }
  }));
  return results;
}

/* ---- invocation: spawn the harness, deliver the prompt, capture stdout ---- */
function runAdapter(adapterId, prompt, opts = {}) {
  const def = DEFS[adapterId];
  if (!def) return Promise.reject(new Error(`Unknown adapter: ${adapterId}`));
  const timeoutMs = opts.timeoutMs || 600000;
  return new Promise((resolve, reject) => {
    let argv;
    try {
      argv = def.buildArgs(prompt);
    } catch (e) { return reject(e); }
    if (!def.promptViaStdin && def.maxPromptArgBytes && Buffer.byteLength(prompt) > def.maxPromptArgBytes) {
      return reject(new Error(`Prompt too large for ${def.name} argv (${Buffer.byteLength(prompt)} bytes)`));
    }
    // ISOLATED cwd: a live agent with write tools must never see the studio's
    // own source. (A harness once overwrote index.html with its artifact.)
    // Each run gets a throwaway directory; the artifact comes back on stdout.
    const runDir = opts.cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'dh-harness-'));
    // git init: harnesses that discover their workspace via git roots stay here.
    try { execFileSync('git', ['init', '-q'], { cwd: runDir }); } catch {}
    const stdio = def.promptViaStdin ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'];
    // PWD must match the sandbox — agents read $PWD, and the inherited value
    // still points at the studio root.
    const child = spawn(def.bin, argv, { cwd: runDir, env: { ...process.env, PWD: runDir, OLDPWD: runDir }, stdio });
    if (opts.signal) opts.signal.addEventListener('abort', () => { try { child.kill('SIGKILL'); } catch {} }, { once: true });
    let stdout = '', stderr = '', settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch {} reject(new Error(`${def.name} timed out after ${timeoutMs / 1000}s`)); }
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d;
      if (opts.onDelta) try { opts.onDelta(String(d)); } catch {}
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(new Error(`${def.name} failed to launch: ${e.message}`)); }
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      // Harvest any HTML files the agent wrote into its sandbox — agentic CLIs
      // often write the artifact to disk instead of printing it.
      const htmlFiles = [];
      const walk = (dir) => {
        let entries = []; try { entries = fs.readdirSync(dir); } catch { return; }
        for (const e of entries) {
          if (e === 'node_modules' || e.startsWith('.')) continue;
          const fp = path.join(dir, e);
          let st; try { st = fs.statSync(fp); } catch { continue; }
          if (st.isDirectory()) walk(fp);
          else if (/\.html?$/i.test(e) && st.size > 200) htmlFiles.push({ path: fp, mtime: st.mtimeMs, size: st.size });
        }
      };
      walk(runDir);
      htmlFiles.sort((a, b) => b.mtime - a.mtime);
      const files = htmlFiles.map((f) => { try { return { name: path.basename(f.path), content: fs.readFileSync(f.path, 'utf8') }; } catch { return null; } }).filter(Boolean);
      try { fs.rmSync(runDir, { recursive: true, force: true }); } catch {}
      if (code === 0 || stdout.trim() || files.length) resolve({ stdout, stderr, code, files });
      else reject(new Error(`${def.name} exited ${code}: ${(stderr || '(no output)').slice(-400)}`));
    });
    if (def.promptViaStdin) {
      child.stdin.write(prompt);
      child.stdin.end();
    }
  });
}

module.exports = { DEFS, detectAdapters, runAdapter };
