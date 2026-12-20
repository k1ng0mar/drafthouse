'use strict';
/* The design pipeline: model turns through the harness, the gate loop with
 * repair, review and polish rounds, and the generate, refine and interview
 * runs that stream their progress over SSE. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const store = require('./store');
const gateway = require('./gateway');
const prompt = require('./prompt');
const gate = require('./gate');
const critic = require('./critic');
const types = require('./types');
const adapters = require('./adapters');
const workspace = require('./workspace');
const directions = require('./directions');
const compose = require('./compose');
const attachments = require('./attachments');
const knobs = require('./knobs');
const photos = require('./photos');
const { send, httpError, readBody, mustLoad, sseStart, sse } = require('./http');
const { mergeOverrides, pushVersion, landArtifact, extractSuggestions } = require('./artifacts');

/** How long the vision-review screenshot may take before review falls back to HTML. */
const SHOT_TIMEOUT_MS = 45000;

/** The one message a user sees when no harness is chosen. It must point at a
 *  screen that actually exists. There is no direct model endpoint to fall
 *  back on, so every model call fails here rather than somewhere downstream. */
const NO_HARNESS = 'No generation harness is configured. Open Setup and choose an installed harness.';

/* Delta event helper. Events carry only the new text plus append:true: a long
 * generation used to resend the whole document on every token, which cost tens
 * of megabytes for one page. */
function deltaHandler(res) {
  return { onDelta: (piece) => sse(res, { type: 'delta', text: piece, append: true }) };
}

/* Refine route needs project state, defined separately to keep routes table tidy. */
async function handleRefine(req, res) {
  const body = await readBody(req);
  if (!body.projectId) return send(res, 400, { error: 'projectId is required' });
  const project = mustLoad(body.projectId);
  const adapterId = body.adapter && adapters.DEFS[body.adapter] ? body.adapter : null;
  // Saves merge into the project as it is on disk then, so edits made while
  // this runs (rename, sliders, uploads) are kept.
  const saves = store.tracker(project);
  if (!project.artifact || !project.artifact.html) return send(res, 400, { error: 'Project has no artifact yet' });
  // Refine targets the active artboard unless another one is named.
  if (body.artboardId && body.artboardId !== project.activeArtboard) {
    const target = project.artboards.find((a) => a.id === body.artboardId);
    if (!target) return send(res, 404, { error: 'Artboard not found' });
    project.activeArtboard = target.id;
    project.artifact = { html: target.html, overrides: target.overrides };
  }
  // Read the session after the canvas is chosen: each canvas has its own ACP
  // conversation, so refining screen B must not load screen A's history.
  const targetId = project.activeArtboard;
  const resumeSessionId = adapterId ? workspace.readSession(project.id, adapterId, targetId) : null;
  // Claim before changing anything on disk: a refused request must leave no
  // trace. Everything after the claim sits in try/finally, so no failure,
  // however early, can leave the project locked.
  const release = claimProject(project.id);
  try {
  project.chat.push({ role: 'user', content: body.comment || body.text || body.instruction || 'refine' });
  // The user may be viewing a non-current variant take — refine what they see.
  const baseHtml = body.baseHtml || project.artifact.html;
  const baseMessages = resumeSessionId
    ? prompt.refineResumeMessages(body, project.designSystemId, project.direction, project.type)
    : prompt.refineMessages(project.chat, baseHtml, body, project.designSystemId, project.direction, project.type);
  const messages = attachments.attach(baseMessages, project, body.attachments);
  const acc = deltaHandler(res);
  sseStart(res);
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const adapter = adapterId;
    let syncedHtml = null;
    const full = await modelTurn(messages, {
      onDelta: adapter ? null : acc.onDelta, adapter, temperature: 0.4, timeoutMs: 900000, signal: abort.signal,
      attach: { project, ids: body.attachments },
      project, persistent: Boolean(adapter), resumeSessionId, save: saves.save, artboardId: targetId,
      onSyncedHtml: (html) => { syncedHtml = html; },
      onImagesDropped: () => sse(res, { type: 'notice', text: 'This model could not read the attached image, so it only saw the file name. Remove the attachment or use a harness whose model can read images.' }),
    });
    const html0 = gateway.extractHtml(full) || syncedHtml;
    if (!html0) {
      project.chat.push({ role: 'assistant', content: full });
      saves.save();
      sse(res, { type: 'chat', text: full, projectId: project.id });
    } else {
      const { html: gated, report, critique: criticReport } = await gateLoop(html0, project.designSystemId, (e) => sse(res, e), project.direction, body.comment || body.text || '', {
        project,
        signal: abort.signal,
        type: project.type || 'website',
        paletteId: body.palette || project.palette || null,
        typographyId: body.typography || project.typography || null,
        tint: project.tint || null,
      });
      const { html, suggestions } = extractSuggestions(gated);
      const merged = mergeOverrides(project.artifact.overrides, body.overrides);
      merged.knobs = knobs.sanitize(knobs.read(html).knobs, merged.knobs);
      const ab = landArtifact(project, html, merged, targetId);
      ab.gate = report; ab.critic = criticReport;
      project.gate = report;
      project.critic = criticReport;
      project.suggestions = suggestions;
      const v = pushVersion(project, body.comment || body.text || body.instruction || 'refinement', ab);
      project.chat.push({ role: 'assistant', content: `Updated to v${v}.` });
      saves.save();
      sse(res, { type: 'done', html, projectId: project.id, gate: report, critic: criticReport, version: v, suggestions, artboardId: ab.id, artboards: project.artboards.map((a) => ({ id: a.id, name: a.name, hasHtml: !!a.html })) });
    }
  } catch (e) {
    sse(res, { type: 'error', message: abort.signal.aborted ? 'Cancelled' : e.message });
  }
  res.end();
  } finally { release(); }
}

/**
 * Keep a mechanical repair? Yes if it removes must-fix findings, or keeps
 * their number and adds no notes (a token rewrite can fix one pair and quietly
 * break another).
 */
function noWorse(a, b) {
  const p0 = (r) => r.findings.filter((f) => f.severity === 'P0').length;
  return p0(b) < p0(a) || (p0(b) === p0(a) && b.findings.length <= a.findings.length);
}


/**
 * Model turn that must produce a document. If the reply carries no HTML (a
 * stray comment, a truncated answer, a conversational dodge) ask once more,
 * firmly, before giving up on the round.
 */
async function turnForHtml(messages, opts) {
  const full = await modelTurn(messages, opts);
  const html = gateway.extractHtml(full);
  if (html) return { full, html };
  const nudge = [
    ...messages,
    { role: 'assistant', content: String(full).slice(0, 1200) || '(empty)' },
    { role: 'user', content: 'Output the complete self-contained HTML document now — <!DOCTYPE html> through </html>. No prose, no commentary, no code fences.' },
  ];
  try {
    const second = await modelTurn(nudge, { ...opts, onDelta: null });
    const html2 = gateway.extractHtml(second);
    if (html2) return { full: second, html: html2 };
  } catch { /* fall through to the original reply */ }
  return { full, html: null };
}

/**
 * The gate loop: after a model writes an artifact, check it (static and
 * rendered) and start the design review on that draft; meanwhile repair what
 * can be repaired mechanically. Then one rewrite fixes the gate's findings and
 * the review's must-fix items together, and a second rewrite runs only if a
 * must-fix gate finding still stands. The best version seen ships, with an
 * honest report.
 */
async function gateLoop(html, designSystemId, sseFn, directionId, brief, opts = {}) {
  // Colour, type and structure are separate axes; the gate must judge the same
  // composition the prompt was built from.
  const { system, dir } = compose.composeSystem({
    designSystemId,
    directionId,
    paletteId: opts.paletteId,
    typographyId: opts.typographyId,
    tint: opts.tint || null,
  });
  // Attachment URLs only resolve inside the studio; the headless gate and the
  // critic's screenshot need the images inlined to see the real layout.
  const standalone = (h) => (opts.project ? attachments.inline(h, opts.project) : h);
  // Deliberate-rule choices belong to the project, never to a generated
  // document: a model that writes data-dh-ignore into its own HTML must not be
  // able to skip the taste rules it is being judged on.
  const allowedIgnored = (opts.project && opts.project.ignored) || opts.ignored || [];
  const gateOpts = { type: opts.type || 'website', brief: opts.brief || brief || null, renderHtml: opts.project ? standalone : null, ignored: allowedIgnored };
  // Photo slots the model marked are filled with credited, openly licensed
  // photographs before every check, so the gate judges the page with them.
  // Near-miss colours snap onto the system's tokens: a mechanical repair with
  // no model call and no render, so it runs on every document the model writes.
  const snap = (h) => gate.autoFixTokens(h, system).html;
  const withPhotos = async (h) => snap(gate.sanitizeIgnored(await photos.prepare(h, opts.project || null, {
    signal: opts.signal,
    onFilled: (r) => {
      if (!sseFn) return;
      if (r.filled.length) sseFn({ type: 'notice', text: `Found ${r.filled.length} openly licensed photo${r.filled.length === 1 ? '' : 's'} (credited on the page).` });
      if (r.missing.length) sseFn({ type: 'notice', text: `No usable photo found for: ${r.missing.slice(0, 3).join('; ')}.` });
    },
  })));
  html = await withPhotos(html);
  let report = await gate.run(html, system, gateOpts);
  let rounds = 1;
  if (sseFn) sseFn({ type: 'gate', status: 'checked', report: { ...report, rounds } });
  const firstDraft = html;
  const firstReport = report;
  /* Design review (self-critique) runs through the same ACP harness. Best
     effort: never blocks delivery. */
  const critiqueOf = async (h, rep) => {
    try {
      // The review should judge the rendered page, not only its markup: the
      // gate has already paid for a browser, and the vision rubric is inert
      // without an image. Without Chrome the shot is null and the critic
      // falls back to reading the HTML.
      const shot = await screenshot(standalone(h));
      const messages = critic.criticMessages(h, brief, rep, shot);
      const raw = await quickModel(messages, {
        temperature: 0.2,
        signal: opts.signal,
        delivery: '\n\nReply with only the drafthouse-critique block. No HTML, no prose outside the block.',
      });
      const c = critic.parseCritic(raw);
      return c ? { ...c, rounds: 1 } : null;
    } catch (e) {
      return { verdict: 'skip', summary: `Critic unavailable: ${e.message}`, issues: [], rounds: 0 };
    }
  };
  // Start the review now; it runs while the mechanical repairs below re-check.
  const reviewing = critiqueOf(firstDraft, firstReport);
  // Mechanical first: structure and colour problems are repaired without a
  // model call, then re-checked before spending a round. No automatic repair
  // may increase the number of P0s.
  const structFix = gate.autoFixStructure(html);
  if (structFix.changed) {
    html = structFix.html;
    rounds++;
    report = await gate.run(html, system, gateOpts);
    if (sseFn) sseFn({ type: 'gate', status: 'auto-fixed', report: { ...report, rounds, changes: structFix.changes } });
  }
  const auto = gate.autoFixContrast(html, report.findings);
  if (auto.changed) {
    const before = report;
    const candidate = auto.html;
    const after = await gate.run(candidate, system, gateOpts);
    // Keep the repair only if it makes nothing worse: no new must-fix and no
    // more findings overall (a token rewrite can fix one pair and break another).
    if (noWorse(before, after)) {
      html = candidate;
      rounds++;
      report = after;
      if (sseFn) sseFn({ type: 'gate', status: 'auto-fixed', report: { ...report, rounds, changes: auto.changes } });
    }
  }
  // The review reads the checked draft while the mechanical repairs above
  // re-check; its must-fix items join the gate's findings in ONE rewrite.
  // Running them as separate rounds (gate fix, then review, then a polish
  // rewrite) cost about two minutes per design for no better result.
  if (sseFn) sseFn({ type: 'gate', status: 'critic', report: { ...report, rounds } });
  let critique = await reviewing;
  if (critique && sseFn) sseFn({ type: 'critic', report: critique });

  const p0 = (r) => r.findings.filter((f) => f.severity === 'P0').length;
  const blocking = (r) => r.findings.some((f) => f.severity === 'P0');
  const reviewMustFix = critique && critique.verdict === 'fix' ? (critique.issues || []).filter((i) => i.severity === 'P0') : [];
  // At most two model rewrites per design: one for everything, one more only
  // for must-fix gate findings still standing after it.
  let rewrites = 0;
  // The latest version wins unless it has more must-fix findings than an
  // earlier one: a rewrite may break what the draft had right.
  let best = { html, report };
  const keepBest = () => { if (p0(report) <= p0(best.report)) best = { html, report }; };

  // Round one: gate findings and the review's must-fix items together.
  if (blocking(report) || reviewMustFix.length) {
    try {
      if (sseFn) sseFn({ type: 'gate', status: 'fixing', report: { ...report, rounds } });
      const msgs = prompt.gateFixMessages(html, report.findings, designSystemId, directionId, { ...opts, review: reviewMustFix });
      const fixedHtml = gateway.extractHtml(await quickModel(msgs, { temperature: 0.3, signal: opts.signal, delivery: '\n\nReturn only the complete HTML document in one code block.' }));
      if (fixedHtml) {
        html = await withPhotos(fixedHtml);
        rounds++;
        rewrites++;
        report = await gate.run(html, system, gateOpts);
        if (reviewMustFix.length) critique = { ...critique, rounds: 2, applied: true };
        if (sseFn) sseFn({ type: 'gate', status: 'fixed', report: { ...report, rounds } });
        keepBest();
      }
    } catch (e) {
      // No model for fix rounds (harness-only setup) or the call failed: the
      // findings stay advisory; delivery is never blocked on them.
      if (sseFn) sseFn({ type: 'gate', status: 'fix-skipped', report: { ...report, rounds, why: e.message } });
    }
  }
  // Round two, only for must-fix gate findings that are still standing.
  if (p0(report) && rewrites === 1) {
    try {
      if (sseFn) sseFn({ type: 'gate', status: 'fixing', report: { ...report, rounds } });
      const msgs = prompt.gateFixMessages(html, report.findings, designSystemId, directionId, opts);
      const fixedHtml = gateway.extractHtml(await quickModel(msgs, { temperature: 0.3, signal: opts.signal, delivery: '\n\nReturn only the complete HTML document in one code block.' }));
      if (fixedHtml) {
        html = await withPhotos(fixedHtml);
        rounds++;
        report = await gate.run(html, system, gateOpts);
        if (sseFn) sseFn({ type: 'gate', status: 'fixed', report: { ...report, rounds } });
        keepBest();
      }
    } catch (e) {
      if (sseFn) sseFn({ type: 'gate', status: 'fix-skipped', report: { ...report, rounds, why: e.message } });
    }
  }
  // A rewrite may break what the draft had right: ship the best version seen.
  if (best.html !== html) {
    html = best.html;
    report = best.report;
    if (critique) critique = { ...critique, reverted: true };
    if (sseFn) sseFn({ type: 'gate', status: 'post-critic', report: { ...report, rounds } });
  }
  if (critique && sseFn) sseFn({ type: 'critic', report: critique });

  // Final net: rewrites often bring new colour pairs, so repair any contrast
  // finding mechanically once more (one re-check, no model call).
  if (report.findings.some((f) => f.rule === 'render-contrast')) {
    const bis = report;
    const lastChance = gate.autoFixContrast(html, report.findings);
    if (lastChance.changed) {
      const candidate = lastChance.html;
      const after = await gate.run(candidate, system, gateOpts);
      if (noWorse(bis, after)) {
        html = candidate;
        report = after;
        if (sseFn) sseFn({ type: 'gate', status: 'auto-fixed', report: { ...report, rounds, changes: lastChance.changes } });
      }
    }
  }
  // Gate P0s are BINDING: the critic may flag new issues, but it cannot ship
  // while a mechanical P0 stands. Mark the ship as blocked so the UI shows it.
  if (report.findings.some((f) => f.severity === 'P0')) {
    critique = {
      ...critique,
      verdict: 'fix',
      gateBlocked: true,
      summary: (critique && critique.summary ? critique.summary + ' ' : '') +
        `Blocked: mechanical P0s remain (${report.findings.filter((f) => f.severity === 'P0').map((f) => f.rule).join(', ')}).`,
    };
    if (sseFn) sseFn({ type: 'critic', report: critique });
  }
  return { html, report: { ...report, rounds }, critique };
}

/**
 * Screenshot a document for the vision review. Runs in a child process with a
 * private temp dir, never blocks the event loop, and always cleans up.
 * Returns a PNG data URL, or null when the screenshot could not be taken.
 */
function screenshot(html, width = 1440, height = 900) {
  return new Promise((resolve) => {
    let dir;
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-shot-')); } catch { return resolve(null); }
    const done = (v) => { fs.rmSync(dir, { recursive: true, force: true }); resolve(v); };
    const htmlFile = path.join(dir, 'page.html');
    const png = path.join(dir, 'page.png');
    try { fs.writeFileSync(htmlFile, html); } catch { return done(null); }
    execFile(process.execPath, [path.join(__dirname, '..', 'scripts', 'shot.mjs'), htmlFile, png, String(width), String(height)], { timeout: SHOT_TIMEOUT_MS }, (err) => {
      if (err) return done(null);
      try { done(`data:image/png;base64,${fs.readFileSync(png).toString('base64')}`); } catch { done(null); }
    });
  });
}

/* Run one model turn: through an installed harness CLI (adapter mode), or —
   only for pre-existing data/config.json files — the legacy direct endpoint. */
function flattenMessages(messages) {
  return messages.map((m) => gateway.contentText(m.content)).join('\n\n');
}

async function modelTurn(messages, opts = {}) {
  if (!opts.adapter) throw new Error(NO_HARNESS);
  // Dual-channel delivery: ask for stdout AND a file — agentic CLIs differ
  // in which they do, and narration sometimes replaces the printout.
  let cwd = null;
  let filesNote = '';
  const ids = opts.attach && opts.attach.ids;
  if (opts.project && opts.persistent) {
    cwd = workspace.prepare(opts.project);
  } else if (ids && ids.length) {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-harness-'));
  }
  if (ids && ids.length && cwd) {
    try {
      const copied = attachments.copyInto(opts.attach.project, ids, cwd);
      if (copied.length) filesNote = '\n\nATTACHED FILES (in the current directory): ' + copied.map((c) => `${c.rel} (${c.a.kind})`).join(', ') + '. Open the images to see them. In the HTML, reference an image by the studio src given above, not by this path.';
    } catch (e) {
      if (!opts.project || !opts.persistent) fs.rmSync(cwd, { recursive: true, force: true });
      throw e;
    }
  }
  // Images in the prompt (the critic's screenshot) cannot ride through a
  // CLI's text stdin: write them beside the prompt, as attachments are.
  const imageParts = [];
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content) if (p && p.type === 'image_url' && p.image_url && p.image_url.url) imageParts.push(p.image_url.url);
  }
  if (imageParts.length) {
    if (!cwd) cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-vision-'));
    const names = [];
    imageParts.forEach((url, i) => {
      const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(url);
      if (!m) return;
      const name = `image-${i + 1}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
      try { fs.writeFileSync(path.join(cwd, name), Buffer.from(m[2], 'base64')); names.push(name); } catch { /* skip an unwritable image */ }
    });
    if (names.length) filesNote += `\n\nIMAGES IN THE CURRENT DIRECTORY: ${names.join(', ')}. Open ${names.length === 1 ? 'it' : 'them'} to see the rendered design.`;
  }
  const tempCwd = Boolean(cwd) && !(opts.project && opts.persistent);
  const delivery = Object.prototype.hasOwnProperty.call(opts, 'delivery')
    ? opts.delivery
    : (opts.resumeSessionId
      ? '\n\nContinue the existing session. Read the current screen from the workspace, edit it, and write the finished HTML back to the same file. A short final message is fine.'
      : '\n\nDELIVERY: Your final message must include the complete HTML document in one code block. Also save the exact same document as design.html in the current working directory.');
  const flat = flattenMessages(messages) + filesNote + delivery;
  // The canvas is fixed for the whole turn: project.activeArtboard may move
  // while the harness runs and must not relabel the saved session.
  const canvasId = opts.artboardId || (opts.project && opts.project.activeArtboard) || null;
  let full;
  try {
    full = await adapters.runAdapter(opts.adapter, flat, {
      onDelta: opts.onDelta,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      cwd,
      persistent: Boolean(opts.project && opts.persistent),
      resumeSessionId: opts.resumeSessionId || null,
      mcpServers: opts.project && opts.persistent ? workspace.mcpServers(opts.project) : undefined,
    });
  } finally {
    // A per-turn sandbox (attachments or a review image) is ours to remove;
    // a persistent workspace is reused and must stay.
    if (tempCwd) { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
  if (opts.project && opts.persistent) {
    if (full.sessionId) workspace.writeSession(opts.project.id, opts.adapter, full.sessionId, canvasId);
    const changed = workspace.sync(opts.project);
    const save = typeof opts.save === 'function' ? opts.save : () => store.saveProject(opts.project);
    save();
    if (changed.includes(opts.project.activeArtboard) && typeof opts.onSyncedHtml === 'function') {
      const active = opts.project.artboards.find((a) => a.id === opts.project.activeArtboard);
      if (active && active.html) opts.onSyncedHtml(active.html);
    }
  }
  let text = full.stdout;
  if (!gateway.extractHtml(text) && full.files && full.files.length) {
    for (const f of full.files) {
      const fromFile = gateway.extractHtml(f.content);
      if (fromFile) { text = f.content; break; }
    }
  }
  return text;
}

/* Quick model calls (critic, fix rounds, import helpers) go through the same
 * ACP harness as generation. There is no user-facing endpoint to configure. */
async function quickModel(messages, opts = {}) {
  const cfg = store.loadConfig();
  const adapter = cfg.driver && adapters.DEFS[cfg.driver] ? cfg.driver : null;
  // Everything is harness-only. Without one this throws, and the gate loop
  // records the review as skipped rather than inventing a second model path.
  if (!adapter) throw new Error(NO_HARNESS);
  return modelTurn(messages, {
    adapter,
    delivery: opts.delivery || '',
    temperature: opts.temperature == null ? 0.2 : opts.temperature,
    signal: opts.signal,
    timeoutMs: opts.timeoutMs || 180000,
  });
}

/* Streaming generate: SSE to the browser. Supports N variants (A, B, C…). */
/* Per-project in-flight guard: two concurrent generate/refine runs on one
   project would interleave versions and chat history. Frontend already
   serializes; this protects harness/API callers. */
const busyProjects = new Set();
/**
 * Claim a project for one model run. Throws 409 when another run holds it.
 * Returns the release function, so only the holder can release: a rejected
 * second request must never free the first one's claim.
 */
function claimProject(id) {
  if (busyProjects.has(id)) throw httpError(409, 'A generation is already running for this project');
  busyProjects.add(id);
  let released = false;
  return () => { if (!released) { released = true; busyProjects.delete(id); } };
}

async function handleGenerate(req, res) {
  const body = await readBody(req);
  if (!body.brief) return send(res, 400, { error: 'brief is required' });
  const project = body.projectId ? mustLoad(body.projectId) : null;
  const proj = project || store.createProject((body.brief || 'Untitled').slice(0, 60), body.designSystemId);
  const saves = store.tracker(proj);
  // Claim before changing anything: a refused request must leave no trace.
  const release = claimProject(proj.id);
  try {
  if (body.type && types.resolve(body.type)) proj.type = types.resolve(body.type).id;
  store.ensureArtboards(proj);
  // artboard routing: 'new' adds a screen; an id targets that screen.
  if (body.artboard === 'new') {
    store.addArtboard(proj, body.artboardName);
  } else if (body.artboard && body.artboard !== 'active') {
    const target = proj.artboards.find((a) => a.id === body.artboard);
    if (!target) return send(res, 404, { error: 'Artboard not found' });
    proj.activeArtboard = target.id;
  }
  proj.chat.push({ role: 'user', content: body.brief });
  saves.save();
  const n = Math.max(1, Math.min(3, Number(body.variants) || 1));
    await runGenerate(res, proj, body.brief, body.designSystemId || proj.designSystemId, null, n, body.adapter, {
      paletteId: body.palette || body.paletteId || proj.palette || null,
      typographyId: body.typography || body.typographyId || proj.typography || null,
      tint: body.tint || proj.tint || null,
      attachments: attachments.pick(proj, body.attachments).map((a) => a.id),
      saves,
    });
  } finally { release(); }
}

/**
 * Choose one of the dealt directions for a brief. A short model call picks
 * the best fit; without a model (or on any failure) the first is used. Asking
 * the main generation to choose among three did not work: the model ignored
 * them and reached for its own cream-and-terracotta default.
 */
async function pickDirection(brief, ids, signal) {
  const options = ids.map((id) => directions.byId(id)).filter(Boolean);
  if (!options.length) return null;
  const messages = [
    { role: 'system', content: 'You choose a visual direction for a design brief. Reply with the id of the best fit and nothing else.' },
    { role: 'user', content: `BRIEF:\n${String(brief).slice(0, 2000)}\n\nDIRECTIONS:\n${options.map((d) => `${d.id}: ${d.mood}`).join('\n')}` },
  ];
  const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000);
  try {
    const raw = await quickModel(messages, { temperature: 0, signal: timeout, timeoutMs: 30000, delivery: '\n\nReply with only the direction id.' });
    const said = String(raw || '').toLowerCase();
    const hit = options.find((d) => said.includes(d.id));
    if (hit) return hit.id;
  } catch { /* no model, or it failed: take the first */ }
  return options[0].id;
}

/* Shared generate pipeline: stream, interview-check, gate, version.
   variants > 1 → run the brief N times; each result lands as its own version
   ("Variant A/B/C") and its own `variant` SSE event, then a final done. */
async function runGenerate(res, project, brief, dsId, directionId, variantCount = 1, adapterId = null, axes = {}) {
  const acc = deltaHandler(res);
  const save = axes.saves ? () => axes.saves.save() : () => store.saveProject(project);
  const targetId = project.activeArtboard; // where this run's designs land
  sseStart(res);
  // Abort the model call when the browser hangs up — otherwise a closed tab
  // keeps burning tokens into a dead socket.
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const configured = (() => { try { return store.loadConfig().driver; } catch { return null; } })();
    const picked = adapterId && adapters.DEFS[adapterId] ? adapterId : (configured && adapters.DEFS[configured] ? configured : null);
    const adapter = picked;
    // A new run resumes the conversation already held for this canvas. Variants
    // start fresh: they are meant to be visually different takes, not a chain.
    const resumeSessionId = adapter && variantCount === 1
      ? workspace.readSession(project.id, adapter, targetId)
      : null;
    if (adapter) sse(res, { type: 'chat', text: `Driving ${adapters.DEFS[adapter].name}${resumeSessionId ? ' (resuming)' : ''}…` });
    const variants = [];
    let imagesNoted = false;
    for (let i = 0; i < variantCount; i++) {
      const letter = String.fromCharCode(65 + i);
      const note = variantCount > 1 ? `${brief}\n\n(VARIANT ${letter} of ${variantCount}: make this take visibly DIFFERENT from the others — different layout structure and emphasis, same brief and type.)` : brief;
      // Sensible defaults when the user doesn't choose: infer direction from
      // brief keywords (only when no design system locks the look) and infer
      // the artifact type from brief keywords when the interview didn't set one.
      // Only a system the user chose locks the look. "default" is the picker's
      // starting value, not a choice; and designsystem.get(null) returns the
      // default system, which made every project count as locked, so no
      // direction was ever inferred.
      const chosenSystem = (id) => Boolean(id) && id !== 'default';
      const dsLocked = chosenSystem(dsId) || chosenSystem(project.designSystemId);
      // No direction chosen and nothing locking the look: deal one (a keyword
      // match) or three away from recent projects, and pick the best fit.
      // A chosen palette or pairing fixes part of the look, so no dealing then.
      let dirId = directionId || project.direction || null;
      const free = !dirId && !dsLocked && !(axes.paletteId || project.palette) && !(axes.typographyId || project.typography);
      if (free) {
        const recent = store.listProjects().filter((p) => p.id !== project.id).map((p) => p.direction).filter(Boolean).slice(0, 6);
        const dealt = directions.deal(brief, recent).map((d) => d.id);
        dirId = dealt.length === 1 ? dealt[0] : await pickDirection(brief, dealt, abort.signal);
      } else if (!dirId && !dsLocked) {
        dirId = (directions.inferFromBrief(brief) || {}).id || null;
      }
      if (!project.type) project.type = (types.inferFromBrief(brief) || {}).id || 'website';
      const paletteId = axes.paletteId || project.palette || null;
      const typographyId = axes.typographyId || project.typography || null;
      const tint = axes.tint || project.tint || null;
      if (paletteId) project.palette = paletteId;
      if (typographyId) project.typography = typographyId;
      const attachIds = axes.attachments || [];
      const resuming = Boolean(resumeSessionId) && i === 0;
      const asked = resuming
        ? prompt.generateResumeMessages(note, dsId, dirId, project.type, { paletteId, typographyId, tint })
        : prompt.generateMessages(note, dsId, dirId, project.type, { paletteId, typographyId, tint });
      const messages = attachments.attach(asked, project, attachIds);
      const { full, html: html0 } = await turnForHtml(messages, {
        onDelta: adapter ? null : acc.onDelta, adapter, temperature: 0.7 + i * 0.15, timeoutMs: 900000, signal: abort.signal,
        attach: { project, ids: attachIds },
        project, persistent: Boolean(adapter), save, artboardId: targetId,
        resumeSessionId: resuming ? resumeSessionId : null,
        onImagesDropped: () => { if (!imagesNoted) { imagesNoted = true; sse(res, { type: 'notice', text: 'This model could not read the attached image, so it only saw the file name. Remove the attachment or use a harness whose model can read images.' }); } },
      });
      const form = extractForm(full);
      if (form) {
        if (i > 0) continue; // interview only on the first round
        // Interview turn: the model asked clarifying questions instead of generating.
        directions.enrichFormQuestions(form.questions);
        types.enrichFormQuestions(form.questions);
        project.pendingForm = { brief, questions: form.questions, artboardId: targetId, attachments: axes.attachments || [] };
        project.chat.push({ role: 'assistant', content: full.replace(/<dh-form>[\s\S]*?<\/dh-form>/, '').trim() });
        save();
        sse(res, { type: 'form', questions: form.questions, projectId: project.id });
        sse(res, { type: 'done', form: true, projectId: project.id });
        res.end();
        return;
      }
      if (!html0) {
        if (i > 0) continue;
        // Conversational reply (greeting, question, clarification) — not a design.
        project.chat.push({ role: 'assistant', content: full });
        save();
        sse(res, { type: 'chat', text: full, projectId: project.id });
        res.end();
        return;
      }
      project.pendingForm = null;
      // The direction the model was given (or chose) is the one the gate and
      // every later refine judge against.
      const dirUsed = dirId;
      if (dirUsed && !project.direction) project.direction = dirUsed;
      const { html: gated, report, critique: criticReport } = await gateLoop(html0, dsId, (e) => sse(res, e), dirUsed, brief, { paletteId, typographyId, tint, project, signal: abort.signal, type: project.type || 'website' });
      const { html, suggestions } = extractSuggestions(gated);
      const isCurrent = i === variantCount - 1;
      // Land into the active artboard, then snapshot.
      const ab = landArtifact(project, html, { vars: {}, texts: {} }, targetId);
      ab.gate = report; ab.critic = criticReport;
      const v = pushVersion(project, variantCount > 1 ? `Variant ${letter} — ${brief.slice(0, 60)}` : brief, ab);
      if (isCurrent) {
        project.gate = report;
        project.critic = criticReport;
        project.suggestions = suggestions;
        project.chat.push({ role: 'assistant', content: variantCount > 1 ? `Generated ${variantCount} variants (v${v} is variant ${letter}).` : `Generated v${v}.` });
      }
      variants.push({ letter, version: v, html, gate: report, suggestions, critic: criticReport });
      save();
      if (variantCount > 1) sse(res, { type: 'variant', letter, version: v, html, projectId: project.id });
    }
    const last = variants[variants.length - 1];
    if (!last) { sse(res, { type: 'error', message: 'No variants generated' }); res.end(); return; }
    sse(res, {
      type: 'done', html: last.html, projectId: project.id, gate: last.gate,
      critic: last.critic, version: last.version, suggestions: last.suggestions,
      artboardId: targetId,
      artboards: project.artboards.map((a) => ({ id: a.id, name: a.name, hasHtml: !!a.html })),
      variants: variantCount > 1 ? variants.map((x) => ({ letter: x.letter, version: x.version })) : undefined,
    });
  } catch (e) {
    sse(res, { type: 'error', message: e.message });
  }
  res.end();
}

/* The model may emit <dh-form>{json}</dh-form> to interview the user.
   Tolerant: some models drop the wrapper tags and emit bare JSON — catch that too. */
function extractForm(text) {
  const parse = (raw) => {
    try { return JSON.parse(raw.trim()); }
    catch {
      try { return JSON.parse(raw.trim().replace(/,\s*([}\]])/g, '$1').replace(/'/g, '"')); }
      catch { return null; }
    }
  };
  const pick = (obj) => {
    const questions = (obj && obj.questions || []).filter((q) => q && q.id && q.label).slice(0, 5);
    return questions.length ? { questions } : null;
  };
  const m = text.match(/<dh-form>\s*([\s\S]*?)<\/dh-form>/i);
  if (m) { const obj = parse(m[1]); if (obj) return pick(obj); }
  // Bare-JSON fallback: only when the reply is not an HTML document.
  if (!/<html[\s>]|<!doctype/i.test(text)) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start && /"questions"/.test(text.slice(start, end + 1))) {
      const obj = parse(text.slice(start, end + 1));
      if (obj) return pick(obj);
    }
  }
  return null;
}

/* User answered the interview — resume generation with answers locked in. */
async function handleAnswers(req, res, params) {
  const body = await readBody(req);
  const project = mustLoad(params.id);
  const saves = store.tracker(project);
  if (!project.pendingForm) return send(res, 400, { error: 'No pending questions for this project' });
  // Claim before clearing the form: a refused request must not lose the interview.
  const release = claimProject(project.id);
  try {
  const { brief, questions } = project.pendingForm;
  const formArtboard = project.pendingForm.artboardId;
  const formAttachments = project.pendingForm.attachments || [];
  project.pendingForm = null;
  if (formArtboard && project.artboards.some((a) => a.id === formArtboard)) {
    project.activeArtboard = formArtboard;
    project.artifact = { html: project.artboards.find((a) => a.id === formArtboard).html, overrides: project.artboards.find((a) => a.id === formArtboard).overrides };
  }
  const lines = [];
  let directionId = null;
  for (const q of questions) {
    const a = body.answers && body.answers[q.id];
    const aVal = Array.isArray(a) ? a[0] : a;
    if (q.id === 'direction' || /direction|visual|style|look/i.test(q.id || '')) {
      const dir = directions.resolve(aVal);
      if (dir && !project.designSystemId) { directionId = dir.id; project.direction = dir.id; }
    }
    if (/^(output|type|artifact|kind)$/i.test(q.id || '') || /what should this be|artifact type|output type|type of/i.test(q.label || '')) {
      const t = types.resolve(aVal);
      if (t) project.type = t.id;
    }
    if (a != null && a !== '') lines.push(`- ${q.label}: ${Array.isArray(a) ? a.join(', ') : a}`);
  }
  const answersText = lines.length
    ? `${brief}\n\n[form answers]\n${lines.join('\n')}`
    : `${brief}\n\n[form answers]\n- The user chose "decide for me": use your recommended defaults and build.`;
  project.chat.push({ role: 'user', content: lines.length ? answersText : `${brief} (decide for me)` });
  saves.save();
    await runGenerate(res, project, answersText, project.designSystemId, directionId, 1, null, { attachments: formAttachments, saves });
  } finally { release(); }
}

module.exports = { deltaHandler, handleRefine, handleGenerate, handleAnswers, gateLoop, modelTurn, quickModel, turnForHtml, claimProject, screenshot, noWorse, runGenerate };
