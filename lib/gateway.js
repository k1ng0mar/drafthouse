'use strict';
/*
 * Model gateway: talks to ANY OpenAI-compatible endpoint.
 * Config is just { baseUrl, apiKey, model } — Hermes router, OpenRouter,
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
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  if (!baseUrl) throw new Error('No model endpoint configured. Open Settings and set a base URL.');
  const body = {
    model: cfg.model || 'default',
    messages,
    stream: true,
    ...(opts.temperature != null ? { temperature: opts.temperature } : {}),
    ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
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
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      let json;
      try { json = JSON.parse(payload); } catch { continue; }
      const delta = json.choices && json.choices[0] && json.choices[0].delta;
      const piece = delta && (delta.content || '');
      if (piece) {
        full += piece;
        if (opts.onDelta) opts.onDelta(piece, full);
      }
    }
  }
  return full;
}

/** Non-streaming helper used by the harness API and MCP tools. */
async function chat(cfg, messages, opts = {}) {
  return chatStream(cfg, messages, { ...opts, onDelta: undefined });
}

/** List models on the configured endpoint (best effort). */
async function listModels(cfg) {
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  const headers = {};
  if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
  const res = await fetch(baseUrl + '/models', { headers });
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
  const fence = text.match(/```(?:html)?\s*\n([\s\S]*?)(?:```|$)/i);
  const candidate = fence ? fence[1] : text;
  const start = candidate.search(/<!doctype html|<html[\s>]/i);
  // No HTML document at all → this was a conversational reply, not a design.
  if (start < 0) return '';
  let html = candidate.slice(start);
  const end = html.toLowerCase().lastIndexOf('</html>');
  if (end >= 0) html = html.slice(0, end + '</html>'.length);
  return html.trim();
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

module.exports = { chatStream, chat, listModels, extractHtml, extractJson, normalizeBaseUrl };
