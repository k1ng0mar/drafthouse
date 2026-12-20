'use strict';
/*
 * Model output extraction. Generation, fix rounds and the design review all
 * run through the harness in lib/adapters.js, so there is no direct model
 * endpoint here — no base URL, no API key, no bring-your-own-key door. What
 * every path shares is the job of pulling a deliverable out of whatever text
 * the model produced, and that lives here.
 */

/** Text of a message whether its content is a string or an array of parts. */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n\n');
}

/**
 * Pull a complete HTML document out of model output.
 * Handles code fences, prose before/after, and truncated tails.
 */
function extractHtml(text) {
  if (!text) return '';
  const closeTag = '</html>';
  const cut = (s) => {
    const start = s.search(/<!doctype html|<html[\s>]/i);
    if (start < 0) return '';
    let html = s.slice(start);
    const end = html.toLowerCase().lastIndexOf(closeTag);
    return end >= 0 ? html.slice(0, end + closeTag.length).trim() : html.trim();
  };
  // Agentic harnesses chatter before (and around) the code. Scan every fenced
  // block, LAST full document wins — the final version is the deliverable.
  const blocks = [...text.matchAll(/```(?:html)?\s*\n([\s\S]*?)(?:```|$)/gi)].map((m) => m[1]);
  for (let i = blocks.length - 1; i >= 0; i--) {
    const html = cut(blocks[i]);
    if (html) return html;
  }
  // Unfenced fallback: bare HTML in the stream.
  const html = cut(text);
  return html;
}

/** Extract a JSON object from model output (handles fences + prose). */
function extractJson(text) {
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
}

module.exports = { extractHtml, extractJson, contentText };
