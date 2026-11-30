'use strict';
/* Design system routes: list, read, import or generate, delete. */

const store = require('../store');
const designsystem = require('../designsystem');
const dsimport = require('../dsimport');
const designmd = require('../designmd');
const { send, readBody } = require('../http');
const { quickModel } = require('../pipeline');

const routes = [
  ['GET /api/design-systems', async (req, res) => send(res, 200, { systems: store.listSystems() })],

  ['GET /api/design-systems/:id', async (req, res, params) => {
    let system;
    try { system = store.loadSystem(params.id); } catch (e) {
      if (e.status) throw e;
      if (e.code === 'ENOENT') return send(res, 404, { error: 'Design system not found' });
      throw e;
    }
    send(res, 200, system);
  }],

  ['GET /api/design-systems/:id/design.md', async (req, res, params) => {
    let system;
    try { system = store.loadSystem(params.id); } catch (e) {
      if (e.status) throw e;
      if (e.code === 'ENOENT') return send(res, 404, { error: 'Design system not found' });
      throw e;
    }
    res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="DESIGN.md"', 'cache-control': 'no-store' });
    res.end(designmd.build(system));
  }],

  ['POST /api/design-systems', async (req, res) => {
    const body = await readBody(req);
    if (body.url || body.repo) {
      // A configured model picks roles from what was found; without one the
      // name and measurement heuristics decide. Either way no value is invented.
      let chat = null;
      try { chat = (msgs) => quickModel(msgs, { temperature: 0.1, delivery: '\n\nReply with only the JSON object. No prose.' }); } catch { chat = null; }
      try {
        const draft = body.url
          ? await dsimport.fromUrl(String(body.url), { name: body.name, chat })
          : await dsimport.fromRepo(String(body.repo), { name: body.name, chat });
        return send(res, 200, store.saveSystem(draft));
      } catch (e) { return send(res, 422, { error: e.message }); }
    }
    if (body.css) {
      const draft = designsystem.fromCss(body.name, body.css);
      const saved = store.saveSystem(draft);
      return send(res, 200, saved);
    }
    if (body.description) {
      try {
        const draft = await designsystem.generateFromPrompt(
          (msgs) => quickModel(msgs, { temperature: 0.4, delivery: '\n\nReply with only the JSON object. No prose.' }),
          body.name, body.description
        );
        return send(res, 200, store.saveSystem(draft));
      } catch (e) { return send(res, 502, { error: e.message }); }
    }
    send(res, 400, { error: 'Pass url, repo, css or description' });
  }],

  ['DELETE /api/design-systems/:id', async (req, res, params) => {
    if (params.id === 'default') return send(res, 400, { error: 'Cannot delete the default system' });
    store.deleteSystem(params.id);
    send(res, 200, { ok: true });
  }],
];

module.exports = { routes };
