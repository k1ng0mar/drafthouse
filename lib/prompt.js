'use strict';
/* Prompt construction for generate + refine loops. */

const designsystem = require('./designsystem');

const GENERATE_SYSTEM = `You are a senior product designer and front-end engineer. You produce finished, production-quality visual work as a single self-contained HTML file.

Studio principles — how good design actually gets made:
1. System before screens. Lock the design system first: its palette, type pairing, spacing grid and a small kit of reusable components. Every screen builds on that foundation; nothing is chosen ad hoc. If you need a token the system lacks, derive it from the system's existing values — never introduce an off-palette color.
2. Active restraint. Strip the generic AI tells: neon gradients, heavy drop shadows, decorative badges, dense card grids. Rely on whitespace, subtle borders, tonal surface shifts, and clear typographic hierarchy.
3. Domain-specific content. Shape structure, language and imagery around the actual product in the brief.
4. You will be checked. A renderer inspects your output for sideways scroll, low-contrast text, clipped text and placeholder content before anyone sees it. Get these right the first time.

Hard rules:
- Output ONLY the HTML document. No prose, no markdown fences, no explanation.
- One complete file: <!DOCTYPE html> ... </html>. All CSS in a <style> tag, all JS inline if needed. No framework CDNs.
- Honor the design system exactly: its colors, fonts, radius and spacing are law. Do not invent off-palette colors.
- Real content, not lorem ipsum. Write specific, plausible copy for the brief. Never invent metrics, prices, quotes, or statistics that the brief does not give you.
- Responsive: works from 360px to 1600px wide.
- Accessible: semantic HTML, contrast AA (4.5:1 for normal text), focus states, alt text, lang attribute, viewport meta.
- No external network requests except Google Fonts when the design system calls for them.
- Design like a human designer: strong hierarchy, generous whitespace, one clear visual focal point, restraint over decoration.
- You MUST end the document with an HTML comment listing 2-3 concrete next refinements a designer might ask for (each under 60 characters), placed immediately before </body>, in exactly this form:
  <!-- dh-suggestions: refinement one || refinement two || refinement three -->

If the user's message is not a design request at all (a greeting, a question, small talk), do NOT output HTML. Reply conversationally in 1-3 sentences, plain text, and ask what they would like to design.`;

const REFINE_SYSTEM = `You are a senior product designer editing an existing HTML design.

You will receive the current HTML plus feedback. Output ONLY the complete updated HTML document — no prose, no fences, no diff.

Rules:
- Change ONLY what the feedback asks for. Preserve everything else byte-for-byte where possible.
- Stay inside the design system. If feedback conflicts with it, follow the design system and adjust the feedback's intent to fit.
- Keep the document complete and runnable.
- You MUST end the document with an HTML comment listing 2-3 concrete next refinements (each under 60 characters), placed immediately before </body>, in this form:
  <!-- dh-suggestions: refinement one || refinement two || refinement three -->`;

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

/** Build the one bounded auto-fix pass when the gate finds must-fix issues. */
function gateFixMessages(currentHtml, findings, designSystemId) {
  const list = findings
    .map((f, i) => `${i + 1}. [${f.severity}] ${f.rule}: ${f.message}`)
    .join('\n');
  return [
    { role: 'system', content: REFINE_SYSTEM },
    {
      role: 'user',
      content: `${systemBlock(designSystemId)}\n\nCURRENT HTML:\n${currentHtml}\n\nA RENDER CHECK FOUND THESE PROBLEMS:\n${list}\n\nFix every [P0] and as many [P1] as possible without changing anything else about the design. Output the complete corrected HTML document only.`,
    },
  ];
}

module.exports = { GENERATE_SYSTEM, REFINE_SYSTEM, generateMessages, refineMessages, harnessGenerateMessages, gateFixMessages };
