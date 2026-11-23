# Drafthouse Studio (v2)

An open-source Claude Design–style studio that works with **any model and any harness**.

Chat + live canvas: describe what you want, watch the design generate in real time,
then refine it three ways — conversation, inline element comments, direct text edits —
plus adjustment sliders. Every generation is checked against an active **design system**
so output looks like your brand, not a template. Export standalone HTML.

## Quick start

```bash
node server.js            # → http://localhost:7749
```

No dependencies, no build step. Requires Node 18+.

1. Open the URL. Click **Settings** and add a model provider — any OpenAI-compatible
   endpoint (`base URL` + `API key` + `model id`). A Hermes router on
   `127.0.0.1:8015/v1` is auto-detected from `HERMES_CUSTOM_LLM_ROUTER_API_KEY`.
2. Optionally click **＋ System** to create a design system (describe the brand, or
   paste your site's CSS and tokens are extracted).
3. Type a brief — "a one-pager for a solar installation startup" — and watch the
   canvas. Then refine: chat, **Comment** mode (click any element), **Edit text**
   mode (type on the canvas), or the **Sliders**.

## Architecture

```
public/          browser UI (chat panel + live canvas iframe, vanilla JS)
server.js        zero-dep Node server: static + REST + SSE streaming
lib/gateway.js   model gateway — any OpenAI-compatible endpoint
lib/prompt.js    generate/refine prompt construction
lib/critic.js    self-review: design-director critique (text or vision)
lib/gate.js      mechanical checks: contrast, overflow, placeholders
lib/directions.js  7 visual directions with deterministic token sets
lib/types.js     7 artifact types with build contracts
lib/designsystem.js  design systems: builtin, CSS import, model-generated
lib/store.js     disk persistence (data/ — projects, systems, config)
mcp-server.js    stdio MCP server so external harnesses can drive the studio
```

Projects are stored on disk under `data/projects/<id>/project.json` — full chat
history, current artifact HTML, and slider overrides. `data/config.json` holds
provider endpoints/keys (chmod 600, gitignored).

## Model providers — nothing is hardwired

The studio speaks plain OpenAI-compatible HTTP: `POST {baseUrl}/chat/completions`
and `GET {baseUrl}/models`. Hermes, OpenRouter, OpenAI, vLLM, Ollama, Pantheon
proxies — all just providers in Settings (`baseUrl + apiKey + model`, one is
active). The Hermes router entry you may see is only a seeded default on
machines where its env var exists; delete it and add anything else.

Optional: set a **self-review model** in Settings — any multimodal model id on
any provider. The critic then screenshots the rendered design and reviews the
pixels (standard OpenAI `image_url` content format), falling back to HTML-only
review if the model refuses or errors.

## Harness bridge — plug in any agent

Any harness can use the studio headlessly:

**REST**

```bash
curl -s localhost:7749/api/harness/generate -H 'content-type: application/json' \
  -d '{"brief":"a pricing page for a coffee subscription","name":"Coffee"}' | jq -r .html
```

**MCP** — add to your harness config:

```yaml
mcp_servers:
  drafthouse:
    command: node
    args: [/path/to/studio/mcp-server.js]
```

Tools: `drafthouse_generate`, `drafthouse_refine`, `drafthouse_projects`, `drafthouse_export`.

Because the model gateway speaks plain OpenAI-compatible HTTP, the same studio runs
on Hermes router, OpenRouter, OpenAI, vLLM, Ollama, LM Studio — no code changes.

## Design systems

- **Default** ships builtin (calm editorial).
- **Generate**: describe a brand → the model returns token JSON (colors, fonts,
  radius, guidance), validated before save.
- **Import CSS**: paste CSS → heuristics extract dominant colors/fonts/radius into
  a draft token set.
- The active system is injected into every generate/refine call as a hard constraint.

## API reference

| Route | Purpose |
|---|---|
| `GET/POST /api/config` | model providers (keys masked on read) |
| `POST /api/config/test` | verify endpoint + list models |
| `GET/POST /api/projects`, `GET/DELETE /api/projects/:id` | project CRUD |
| `POST /api/projects/:id` | save name / system / artifact / overrides |
| `POST /api/generate` | SSE: brief → streamed HTML |
| `POST /api/refine` | SSE: feedback (text / comment+selector) → streamed HTML |
| `GET/POST/DELETE /api/design-systems` | design systems |
| `GET /api/projects/:id/export` | final HTML with overrides baked |
| `POST /api/harness/generate`, `/api/harness/refine` | non-streaming harness API |

## Status

v2.0.0 — working core: streaming generation, three refinement paths, sliders,
design systems (builtin/generated/CSS-import), export, harness REST + MCP.
