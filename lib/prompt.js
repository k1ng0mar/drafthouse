'use strict';
/* Prompt construction for generate + refine loops. */

const designsystem = require('./designsystem');

const GENERATE_SYSTEM = `You are a senior product designer and front-end engineer. You produce finished, production-quality visual work as a single self-contained HTML file.

Hard rules:
- Output ONLY the HTML document. No prose, no markdown fences, no explanation.
- One complete file: <!DOCTYPE html> ... </html>. All CSS in a <style> tag, all JS inline if needed.
- Honor the design system exactly: its colors, fonts, radius and spacing are law. Do not invent off-palette colors.
- Real content, not lorem ipsum. Write specific, plausible copy for the brief. Never invent metrics, prices, quotes, or statistics that the brief does not give you — use clearly-placeholder text like "Your headline here" only when the brief gives nothing.
- Responsive: works from 360px to 1600px wide.
- Accessible: semantic HTML, contrast AA, focus states, alt text.
- No external network requests except Google Fonts when the design system calls for them.
- Design like a human designer: strong hierarchy, generous whitespace, one clear visual focal point, restraint over decoration.

If the user's message is not a design request at all (a greeting, a question, small talk), do NOT output HTML. Reply conversationally in 1-3 sentences, plain text, and ask what they would like to design.`;

const REFINE_SYSTEM = `You are a senior product designer editing an existing HTML design.

You will receive the current HTML plus feedback. Output ONLY the complete updated HTML document — no prose, no fences, no diff.

Rules:
- Change ONLY what the feedback asks for. Preserve everything else byte-for-byte where possible.
- Stay inside the design system. If feedback conflicts with it, follow the design system and adjust the feedback's intent to fit.
- Keep the document complete and runnable.`;

function systemBlock(designSystemId) {
  const ds = designsystem.get(designSystemId);
  return `ACTIVE DESIGN SYSTEM — follow it strictly:\n${designsystem.toPromptText(ds)}`;
}

function generateMessages(brief, designSystemId) {
  return [
    { role: 'system', content: GENERATE_SYSTEM },
    { role: 'user', content: `${systemBlock(designSystemId)}\n\nBRIEF:\n${brief}` },
  ];
}

/**
 * feedback: { text } chat follow-up
 *         | { comment, selector, elementHtml } inline comment on an element
 *         | { instruction } free-form harness-driven edit
 */
function refineMessages(history, currentHtml, feedback, designSystemId) {
  let ask;
  if (feedback.comment) {
    ask =
      `Inline comment on element:\n  selector: ${feedback.selector}\n` +
      `  element: ${(feedback.elementHtml || '').slice(0, 600)}\n` +
      `  comment: ${feedback.comment}\nApply this comment to that element.`;
  } else {
    ask = feedback.text || feedback.instruction || 'Refine the design.';
  }

  const messages = [{ role: 'system', content: REFINE_SYSTEM }];
  for (const m of history.slice(-6)) {
    messages.push({ role: 'user', content: m.role === 'user' ? m.content : '(design updated)' });
    if (m.role !== 'user') messages.push({ role: 'assistant', content: '(updated the design)' });
  }
  messages.push({
    role: 'user',
    content: `${systemBlock(designSystemId)}\n\nCURRENT HTML:\n${currentHtml}\n\nREQUEST: ${ask}`,
  });
  return messages;
}

/** Brief builder for harness/MCP callers who pass structured intent. */
function harnessGenerateMessages({ brief, kind, audience, designSystemId }) {
  const parts = [brief];
  if (kind) parts.push(`Artifact type: ${kind}`);
  if (audience) parts.push(`Audience: ${audience}`);
  return generateMessages(parts.join('\n'), designSystemId);
}

module.exports = { GENERATE_SYSTEM, REFINE_SYSTEM, generateMessages, refineMessages, harnessGenerateMessages };
