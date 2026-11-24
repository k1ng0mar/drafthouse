'use strict';
/*
 * Model gateway: talks to ANY OpenAI-compatible endpoint.
 * Config is just { baseUrl, apiKey, model }: OpenRouter,
 * OpenAI, Anthropic-compatible proxies, vLLM, Ollama all fit.
 */

function normalizeBaseUrl(url) {
  return String(url || '').replace(/\/+$/, '');
}

/**
 * Stream a chat completion. Returns the full text; calls onDelta(chunk) live.
 * messages: [{role, content}] — content may be string or array parts.
 */
async function chatStream(cfg, messages, opts = {}) {
  // A pooled endpoint can hand one request to an upstream whose credentials have
  // lapsed and the next request to a healthy one. Retry once, but only when no
  // text has arrived yet — retrying after a partial answer would duplicate copy.
  // A model that cannot read images gets one more try with the images replaced
  // by a note, and the caller hears about it through onImagesDropped.
  const withImages = hasImages(messages);
  let msgs = messages;
  let stripped = false;
  let attempt = 0;
  const max = withImages ? 3 : 2;
  for (;;) {
    attempt++;
    let got = 0;
    try {
      return await chatOnce(cfg, msgs, { ...opts, onDelta: (piece, full) => { got += piece.length; if (opts.onDelta) opts.onDelta(piece, full); } });
    } catch (e) {
      if (got > 0 || (opts.signal && opts.signal.aborted)) throw e;
      // Fall back to text only when the failure is about the request itself
      // (4xx, or a message naming images), never for rate limits or outages.
      if (withImages && !stripped && (imageRejected(e) || (!retryable(e) && /^Model endpoint 4\d\d/.test(String(e.message))))) {
        stripped = true;
        msgs = stripImages(messages);
        if (opts.onImagesDropped) opts.onImagesDropped(e);
        continue;
      }
      if (attempt >= max || !retryable(e)) throw e;
      if (opts.onRetry) opts.onRetry(e);
      await sleep(RETRY_DELAY_MS, opts.signal);
    }
  }
}

function hasImages(messages) {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p && p.type === 'image_url'));
}

function imageRejected(e) {
  return /image|vision|multimodal|image_url|content part|content type|unsupported content/i.test(String(e && e.message || ''));
}

function stripImages(messages) {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const n = m.content.filter((p) => p && p.type === 'image_url').length;
    const text = m.content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n\n');
    return { ...m, content: n ? `${text}\n\n(${n} attached image${n === 1 ? '' : 's'} could not be shown to this model. Work from the file names and the user's words.)` : text };
  });
}

/** Text of a message whether its content is a string or an array of parts. */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n\n');
}

const RETRY_DELAY_MS = 1500;
/** Listing models is a quick probe; a hung endpoint must not hang setup. */
const LIST_TIMEOUT_MS = 15000;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('Cancelled'));
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('Cancelled')); }, { once: true });
  });
}

/**
 * Worth one more try: server errors, throttling, auth that a pooled endpoint
 * may route differently next time (401/403), and network failures. Other 4xx
 * (400, 404, 422) mean the request itself is wrong and would fail again.
 */
function retryable(e) {
  const m = String(e && e.message || '');
  if (/^Model endpoint (5\d\d|408|409|425|429|401|403)\b/.test(m)) return true;
  if (/^Model endpoint 4\d\d/.test(m)) return false;
  return /expired|reauthenticate|rate limit|overloaded|timed? ?out|ECONNRESET|ECONNREFUSED|fetch failed|socket hang up|terminated/i.test(m);
}

async function chatOnce(cfg, messages, opts = {}) {
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  if (!baseUrl) throw new Error('No model endpoint configured. Open Settings and set a base URL.');
  // Provider-declared request shape (learned from pen.dev's custom providers):
  // endpoints disagree on the token parameter name; let each provider say so.
  const tokenParam = cfg.tokenParam || 'max_tokens';
  const maxTokens = opts.maxTokens || cfg.maxTokens;
  const body = {
    model: cfg.model || 'default',
    messages,
    stream: true,
    ...(opts.temperature != null ? { temperature: opts.temperature } : {}),
    ...(maxTokens ? { [tokenParam]: maxTokens } : {}),
  };
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;

  const res = await fetch(baseUrl + '/chat/completions', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Model endpoint ${res.status}: ${text.slice(0, 400) || res.statusText}`);
  }
  if (!res.body) throw new Error('Model endpoint returned no stream body.');

  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  let finished = false;
  const handleLine = (raw) => {
    const line = raw.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') { finished = true; return; }
    let json;
    try { json = JSON.parse(payload); } catch { return; }
    // Some routers report failures inside the stream instead of via a status.
    if (json.error) {
      const msg = typeof json.error === 'string' ? json.error : (json.error.message || JSON.stringify(json.error));
      throw new Error('Model endpoint error: ' + String(msg).slice(0, 300));
    }
    const choice = json.choices && json.choices[0];
    if (choice && choice.finish_reason) finished = true;
    const piece = choice && choice.delta && (choice.delta.content || '');
    if (piece) {
      full += piece;
      if (opts.onDelta) opts.onDelta(piece, full);
    }
  };
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      handleLine(line);
    }
  }
  // The last event may arrive without a trailing newline.
  buf += decoder.decode();
  if (buf) handleLine(buf);
  if (!finished && !full) throw new Error('Model endpoint closed the stream without sending anything');
  return full;
}

/** Non-streaming helper used by the harness API and MCP tools. */
async function chat(cfg, messages, opts = {}) {
  return chatStream(cfg, messages, { ...opts, onDelta: undefined });
}

/** List models on the configured endpoint (best effort). */
async function listModels(cfg) {
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('Base URL must start with http:// or https://');
  const headers = {};
  if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
  const res = await fetch(baseUrl + '/models', { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Model endpoint ${res.status}: ${res.statusText}`);
  const json = await res.json();
  return (json.data || []).map((m) => m.id);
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

module.exports = { chatStream, chat, listModels, extractHtml, extractJson, normalizeBaseUrl, contentText, retryable };
