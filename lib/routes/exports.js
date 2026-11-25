'use strict';
/* Export routes: standalone HTML, every screen, PDF, PowerPoint and ZIP. */

const { URL } = require('url');
const store = require('../store');
const exporter = require('../exporter');
const { send, mustLoad, sendDesign, sendFile } = require('../http');
const { pickArtboard, standaloneDoc, exportIndex } = require('../artifacts');

const routes = [
  /* Export: artifact HTML with slider overrides baked in. */
  ['GET /api/projects/:id/export', async (req, res, params) => {
    const project = mustLoad(params.id);
    const want = new URL(req.url, 'http://localhost').searchParams.get('artboard');
    let ab = want ? project.artboards.find((a) => a.id === want) : store.activeArtboard(project);
    // The active screen may be a fresh empty one: show the first screen that has a design.
    if (!want && (!ab || !ab.html)) ab = project.artboards.find((a) => a.html) || ab;
    if (!ab || !ab.html) return send(res, 404, { error: 'Artboard not found or empty' });
    sendDesign(res, standaloneDoc(project, ab));
  }],

  /* Export every artboard as one standalone HTML file with tab switching. */
  ['GET /api/projects/:id/export/all', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const abs = (project.artboards || []).filter((a) => a.html);
    if (!abs.length) return send(res, 400, { error: 'No artifact yet' });
    sendDesign(res, exportIndex(project, abs));
  }],

  /* PDF of one artboard (the active one unless ?artboard= names another). */
  ['GET /api/projects/:id/export.pdf', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const ab = pickArtboard(project, req);
    if (!ab || !ab.html) return send(res, 400, { error: 'Nothing to export yet' });
    try {
      const buf = await exporter.pdf(standaloneDoc(project, ab), project.type);
      sendFile(res, buf, 'application/pdf', `${exporter.slug(project.name)}${project.artboards.length > 1 ? '-' + exporter.slug(ab.name) : ''}.pdf`);
    } catch (e) { send(res, 500, { error: e.message }); }
  }],

  /* PPTX: every artboard, slide decks split into their frames, text editable. */
  ['GET /api/projects/:id/export.pptx', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const abs = (project.artboards || []).filter((a) => a.html);
    if (!abs.length) return send(res, 400, { error: 'Nothing to export yet' });
    try {
      const docs = abs.map((ab) => ({ name: ab.name, type: project.type, html: standaloneDoc(project, ab) }));
      const { buffer, slides } = await exporter.deck(docs, project.name);
      res.setHeader('X-Slide-Count', String(slides));
      sendFile(res, buffer, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', `${exporter.slug(project.name)}.pptx`);
    } catch (e) { send(res, 500, { error: e.message }); }
  }],

  /* ZIP folder: one HTML file per screen, images as files, HANDOFF.md. */
  ['GET /api/projects/:id/export.zip', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const abs = (project.artboards || []).filter((a) => a.html);
    if (!abs.length) return send(res, 400, { error: 'Nothing to export yet' });
    const docs = abs.map((ab) => ({ name: ab.name, html: standaloneDoc(project, ab, { inline: false }) }));
    const buf = exporter.folder(project, docs, exportIndex(project, abs));
    sendFile(res, buf, 'application/zip', `${exporter.slug(project.name)}.zip`);
  }],
];

module.exports = { routes };
