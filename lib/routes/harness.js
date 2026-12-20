'use strict';
/* Headless harness API: any agent can generate or refine without a project. */

const store = require('../store');
const gateway = require('../gateway');
const prompt = require('../prompt');
const { send, readBody } = require('../http');
const { pushVersion, extractSuggestions } = require('../artifacts');
const { quickModel, gateLoop } = require('../pipeline');

const routes = [
  /* --- headless harness API (any agent, any harness) --- */
  ['POST /api/harness/generate', async (req, res) => {
    const body = await readBody(req);
    if (!body.brief) return send(res, 400, { error: 'brief is required' });
    try {
      const messages = prompt.harnessGenerateMessages(body);
      const raw = await quickModel(messages, { temperature: 0.7, delivery: '\n\nReturn only the complete HTML document in one code block.' });
      const html0 = gateway.extractHtml(raw);
      if (!html0) return send(res, 502, { error: 'Model returned no HTML document' });
      const { html: gated, report, critique: criticReport } = await gateLoop(html0, body.designSystemId, null, null, body.brief, { type: body.type || 'website' });
      const { html, suggestions } = extractSuggestions(gated);
      const project = store.createProject(body.name || body.brief.slice(0, 60), body.designSystemId);
      project.chat.push({ role: 'user', content: body.brief });
      project.artifact = { html, overrides: { vars: {}, texts: {} } };
      project.gate = report;
      project.critic = criticReport;
      project.suggestions = suggestions;
      pushVersion(project, body.brief);
      store.saveProject(project);
      send(res, 200, { projectId: project.id, html, gate: report, critic: criticReport, suggestions });
    } catch (e) { send(res, 502, { error: e.message }); }
  }],

  ['POST /api/harness/refine', async (req, res) => {
    const body = await readBody(req);
    if (!body.html || !(body.instruction || body.comment)) {
      return send(res, 400, { error: 'html and (instruction|comment) are required' });
    }
    try {
      const messages = prompt.refineMessages([], body.html, body, body.designSystemId);
      const raw = await quickModel(messages, { temperature: 0.4, delivery: '\n\nReturn only the complete HTML document in one code block.' });
      const html = gateway.extractHtml(raw);
      if (!html) return send(res, 502, { error: 'Model returned no HTML document' });
      send(res, 200, { html });
    } catch (e) { send(res, 502, { error: e.message }); }
  }],
];

module.exports = { routes };
