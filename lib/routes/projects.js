'use strict';
/* Project routes: projects, screens (artboards), attachments, knobs, props
 * and the handoff manifest. */

const store = require('../store');
const compose = require('../compose');
const gate = require('../gate');
const props = require('../props');
const handoff = require('../handoff');
const designmd = require('../designmd');
const attachments = require('../attachments');
const knobs = require('../knobs');
const { send, readBody, mustLoad, UPLOAD_LIMIT } = require('../http');
const { pickArtboard, pushVersion, landArtifact, extractSuggestions, projectForClient } = require('../artifacts');
const { gateLoop, claimProject } = require('../pipeline');

/** Static gate report for a hand-edited screen. Cheap enough to run on save,
 *  so an edit cannot leave a stale "pass" behind for export to trust. */
function staticGate(project, ab) {
  const composed = compose.composeSystem({
    designSystemId: project.designSystemId,
    directionId: project.direction,
    paletteId: project.palette,
    typographyId: project.typography,
    tint: project.tint || null,
  });
  return gate.checkStatic(ab.html, composed.system, {
    type: project.type || 'website',
    brief: (project.chat || []).length ? String((project.chat[project.chat.length - 1] || {}).content || '') : null,
    ignored: project.ignored || [],
  });
}

const routes = [
  ['GET /api/projects', async (req, res) => send(res, 200, { projects: store.listProjects() })],

  ['POST /api/projects/:id/check', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    const ab = (body.artboardId && project.artboards.find((a) => a.id === body.artboardId)) || store.activeArtboard(project);
    if (!ab || !ab.html) return send(res, 400, { error: 'This screen has no design yet' });
    const report = staticGate(project, ab);
    send(res, 200, { ok: true, report, artboardId: ab.id });
  }],

  ['POST /api/projects', async (req, res) => {
    const body = await readBody(req).catch(() => ({}));
    send(res, 200, store.createProject(body.name, body.designSystemId));
  }],

  ['PATCH /api/projects/:id', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    if (body.palette !== undefined) project.palette = body.palette || null;
    if (body.typography !== undefined) project.typography = body.typography || null;
    if (body.tint !== undefined) project.tint = body.tint && (body.tint.hue || body.tint.chroma) ? { hue: Number(body.tint.hue) || 0, chroma: Number(body.tint.chroma) || 0 } : null;
    store.saveProject(project);
    send(res, 200, { ok: true, palette: project.palette || null, typography: project.typography || null });
  }],
  ['GET /api/projects/:id', async (req, res, params) => {
    send(res, 200, projectForClient(mustLoad(params.id)));
  }],

  ['POST /api/projects/:id/restore', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    const version = (project.versions || []).find((x) => x.v === Number(body.v));
    if (!version) return send(res, 404, { error: 'Version not found' });
    // A version belongs to the screen it was taken on: restore it there.
    if (version.artboardId) {
      const home = project.artboards.find((a) => a.id === version.artboardId);
      if (!home) return send(res, 409, { error: `The screen “${version.artboardName || 'unknown'}” this version came from was deleted` });
      project.activeArtboard = home.id;
    }
    const current = store.activeArtboard(project);
    const ab = landArtifact(project, version.html, (current && current.overrides) || { vars: {}, texts: {} });
    // A restored document is a new document on disk: judge it now, so export
    // does not trust the gate report from whatever was there before.
    ab.gate = staticGate(project, ab);
    ab.critic = null;
    if (ab.id === project.activeArtboard) project.gate = ab.gate;
    // Undo/redo (step) move through history without adding to it; a restore
    // from History records itself as a new version.
    let v = null;
    if (body.step) ab.shownVersion = version.v;
    else v = pushVersion(project, `Restored v${version.v}: ${version.note}`, ab);
    store.saveProject(project);
    send(res, 200, { ok: true, html: version.html, restoredFrom: version.v, version: v, artboardId: project.activeArtboard });
  }],

  ['DELETE /api/projects/:id', async (req, res, params) => {
    mustLoad(params.id);
    store.deleteProject(params.id);
    send(res, 200, { ok: true });
  }],

  /* Save name, design system, slider/knob values, props, or a hand edit
     (text or arrange) without a model call. Edits name the screen they were
     made on (artboardId), so a save that lands after the user switched screens
     still goes to the right one; the active screen is left as it is. */
  ['POST /api/projects/:id', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    let ab = store.activeArtboard(project);
    if (body.artboardId) {
      ab = project.artboards.find((a) => a.id === body.artboardId);
      if (!ab) return send(res, 404, { error: 'Artboard not found' });
    }
    const isActive = ab && ab.id === project.activeArtboard;
    if (body.name) project.name = String(body.name).slice(0, 120);
    if (body.designSystemId !== undefined) project.designSystemId = body.designSystemId || null;
    if (body.artifact && body.artifact.html) {
      // Source edits and hand-authored writes land here. A `data-dh-ignore`
      // attribute the user typed is honoured; model drafts are sanitised in
      // the pipeline, where a generated document cannot grant itself one.
      ab.html = String(body.artifact.html);
      if (body.artifact.overrides) ab.overrides = body.artifact.overrides;
      ab.gate = staticGate(project, ab);
      if (isActive) project.gate = ab.gate;
      ab.updated = store.now();
      if (body.note) pushVersion(project, String(body.note), ab);
    } else if (body.overrides) {
      ab.overrides = {
        vars: body.overrides.vars || {},
        texts: body.overrides.texts || {},
        knobs: knobs.sanitize(knobs.read(ab.html || '').knobs, body.overrides.knobs || {}),
      };
      ab.updated = store.now();
    }
    if (body.props) {
      project.props = Object.assign({}, project.props || {}, body.props);
      ab.props = project.props;
      ab.updated = store.now();
    }
    // project.artifact mirrors the active screen for harness and MCP callers.
    if (isActive) project.artifact = { html: ab.html, overrides: ab.overrides, ...(project.props ? { props: project.props } : {}) };
    store.saveProject(project);
    send(res, 200, { ok: true });
  }],

  /* Canvas writes go through the gate loop. */
  ['POST /api/projects/:id/gated-save', async (req, res, params) => {
    const body = await readBody(req);
    const html = typeof body.html === 'string' ? body.html : '';
    if (!/^\s*(?:<!doctype html>|<html[\s>])/i.test(html)) return send(res, 400, { error: 'html must be a complete document' });
    const project = mustLoad(params.id);
    store.ensureArtboards(project);
    let ab = store.activeArtboard(project);
    if (body.artboardId) {
      ab = project.artboards.find((a) => a.id === body.artboardId);
      if (!ab) return send(res, 404, { error: 'Artboard not found' });
    }
    const lastBrief = [...(project.chat || [])].reverse().find((m) => m && m.role === 'user' && m.content);
    const brief = String(body.brief || (lastBrief && lastBrief.content) || body.note || '').slice(0, 2000);
    const tracker = store.tracker(project);
    // Claim like every other model run: the gate loop takes minutes of model
    // time and writes a version, so a generate or refine must not interleave
    // with it. A client that disconnects stops the run instead of burning it.
    const release = claimProject(project.id);
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const { html: gated, report, critique } = await gateLoop(html, project.designSystemId, null, project.direction, brief, {
        type: project.type || 'website',
        project,
        signal: abort.signal,
        paletteId: project.palette || null,
        typographyId: project.typography || null,
        tint: project.tint || null,
      });
      const { html: finalHtml, suggestions } = extractSuggestions(gated);
      const target = landArtifact(project, finalHtml, ab.overrides || { vars: {}, texts: {} }, ab.id);
      target.gate = report;
      target.critic = critique;
      if (target.id === project.activeArtboard) {
        project.gate = report;
        project.critic = critique;
        project.suggestions = suggestions;
      }
      const version = pushVersion(project, body.note || 'Written by harness', target);
      tracker.save();
      send(res, 200, { ok: true, html: finalHtml, report, critic: critique, version, artboardId: target.id });
    } finally { release(); }
  }],

  /* Mark a gate finding as deliberate: the rule goes into the design's
     data-dh-ignore list and leaves the saved report. Taste rules only. */
  ['POST /api/projects/:id/ignore', async (req, res, params) => {
    const body = await readBody(req);
    const rule = String(body.rule || '');
    if (!gate.IGNORABLE(rule)) return send(res, 400, { error: 'This check cannot be skipped: it covers contrast, layout, structure or honesty.' });
    const project = mustLoad(params.id);
    store.ensureArtboards(project);
    const ab = (body.artboardId && project.artboards.find((a) => a.id === body.artboardId)) || store.activeArtboard(project);
    if (!ab || !ab.html) return send(res, 400, { error: 'This screen has no design yet' });
    // The project list is the authoritative record: the attribute on the HTML
    // is cosmetic, and a generated document cannot grant itself an exemption.
    project.ignored = [...new Set([...(project.ignored || []), rule])];
    ab.html = gate.markIgnored(ab.html, rule);
    const drop = (g) => {
      if (!g || !Array.isArray(g.findings)) return g;
      const findings = g.findings.filter((f) => f.rule !== rule);
      return { ...g, findings, pass: !findings.some((f) => f.severity === 'P0'), ignored: [...new Set([...(g.ignored || []), rule])] };
    };
    ab.gate = drop(ab.gate);
    ab.updated = store.now();
    if (ab.id === project.activeArtboard) {
      project.artifact = { ...(project.artifact || {}), html: ab.html };
      project.gate = drop(project.gate);
    }
    store.saveProject(project);
    send(res, 200, { ok: true, gate: ab.gate, artboardId: ab.id });
  }],

  /* Attachments: images and documents for the model, images for the design. */
  ['POST /api/projects/:id/attachments', async (req, res, params) => {
    const body = await readBody(req, UPLOAD_LIMIT);
    // Load after the (slow) body read so a concurrent upload's save is not overwritten.
    const project = mustLoad(params.id);
    const files = Array.isArray(body.files) ? body.files : [];
    if (!files.length) return send(res, 400, { error: 'files: [{ name, data (base64) }] is required' });
    const added = [];
    const errors = [];
    for (const f of files) {
      try {
        const data = Buffer.from(String(f.data || '').replace(/^data:[^,]*,/, ''), 'base64');
        added.push(attachments.add(project, { name: f.name, data }));
      } catch (e) { errors.push({ name: f.name, error: e.message }); }
    }
    store.saveProject(project);
    send(res, added.length ? 200 : 400, { attachments: added, errors, error: added.length ? undefined : (errors[0] && errors[0].error) });
  }],
  ['GET /api/projects/:id/attachments', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    send(res, 200, { attachments: attachments.list(project) });
  }],
  ['GET /api/projects/:id/attachments/:aid', async (req, res, params) => {
    const project = store.loadProject(params.id);
    const a = project && attachments.get(project, params.aid);
    if (!a) return send(res, 404, { error: 'Attachment not found' });
    let data;
    try { data = attachments.readFile(project, a); } catch { return send(res, 404, { error: 'Attachment file missing' }); }
    // Uploaded SVG or HTML must never run as studio script: sandbox the response.
    res.writeHead(200, {
      'Content-Type': a.kind === 'image' ? a.mime : 'application/octet-stream',
      'Content-Length': data.length,
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
      ...(a.kind === 'image' ? {} : { 'Content-Disposition': `attachment; filename="${a.name.replace(/[^\w.-]+/g, '_')}"` }),
    });
    res.end(data);
  }],
  ['DELETE /api/projects/:id/attachments/:aid', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    if (!attachments.remove(project, params.aid)) return send(res, 404, { error: 'Attachment not found' });
    store.saveProject(project);
    send(res, 200, { ok: true, attachments: attachments.list(project) });
  }],

  /* Knobs: the design's own sliders, with current values. */
  ['GET /api/projects/:id/knobs', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const ab = pickArtboard(project, req);
    const { knobs: list, source } = knobs.read((ab && ab.html) || '');
    const values = knobs.sanitize(list, ((ab && ab.overrides) || {}).knobs || {});
    send(res, 200, { knobs: list, source, values });
  }],

  /* Editable props: the schema the artifact declares, with current values. */
  ['GET /api/projects/:id/props', async (req, res, params) => {
    const project = mustLoad(params.id);
    const ab = store.activeArtboard(project);
    const html = (ab && ab.html) || (project.artifact && project.artifact.html) || '';
    const schema = props.readSchemaSafe(html);
    const stored = (project.props || (ab && ab.props) || {});
    send(res, 200, { schema, values: props.valuesFor(schema, stored) });
  }],

  /* Handoff manifest: one file an engineer can build from. */
  ['GET /api/projects/:id/handoff', async (req, res, params) => {
    const md = handoff.build(mustLoad(params.id));
    res.writeHead(200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': 'attachment; filename="HANDOFF.md"',
      'cache-control': 'no-store',
    });
    res.end(md);
  }],

  /* DESIGN.md: the look this design was built with, for the harness that builds the product. */
  ['GET /api/projects/:id/design.md', async (req, res, params) => {
    const md = designmd.forProject(mustLoad(params.id));
    res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="DESIGN.md"', 'cache-control': 'no-store' });
    res.end(md);
  }],

  /* Artboard management: create, rename, delete. */
  ['POST /api/projects/:id/artboards', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    const ab = store.addArtboard(project, body.name);
    store.saveProject(project);
    send(res, 200, { ok: true, artboardId: ab.id, artboards: project.artboards.map(({ html, ...rest }) => rest) });
  }],
  ['POST /api/projects/:id/artboards/:ab', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    const ab = project.artboards.find((a) => a.id === params.ab);
    if (!ab) return send(res, 404, { error: 'Artboard not found' });
    if (body.name) ab.name = String(body.name).slice(0, 40);
    if (body.activate) {
      project.activeArtboard = ab.id;
      project.artifact = { html: ab.html, overrides: ab.overrides };
    }
    ab.updated = store.now();
    store.saveProject(project);
    send(res, 200, { ok: true, artboards: project.artboards.map(({ html, ...rest }) => rest), activeArtboard: project.activeArtboard });
  }],
  ['DELETE /api/projects/:id/artboards/:ab', async (req, res, params) => {
    const project = mustLoad(params.id);
    if (project.artboards.length <= 1) return send(res, 400, { error: 'A project needs at least one artboard' });
    const i = project.artboards.findIndex((a) => a.id === params.ab);
    if (i < 0) return send(res, 404, { error: 'Artboard not found' });
    project.artboards.splice(i, 1);
    if (project.activeArtboard === params.ab) project.activeArtboard = project.artboards[0].id;
    const ab = store.activeArtboard(project);
    project.artifact = { html: ab.html, overrides: ab.overrides };
    store.saveProject(project);
    send(res, 200, { ok: true, artboards: project.artboards.map(({ html, ...rest }) => rest), activeArtboard: project.activeArtboard });
  }],
];

module.exports = { routes };
