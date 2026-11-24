# Drafthouse Studio

An open-source design canvas for AI. Describe what you want, watch the design render live, then refine it by chatting, commenting on elements, or editing text directly on the canvas. It works with any model that speaks the OpenAI chat API, and any agent harness can drive it over MCP or HTTP.

Every design is checked before you see it. A mechanical gate checks contrast, overflow, placeholder copy and common AI-template tells, and a critic model reviews the result. Blocking findings trigger a bounded fix round.

## Quick start

```bash
node server.js            # http://localhost:7749
```

Requires Node 18+. There are no runtime dependencies and no build step. The server binds to `127.0.0.1`; set `PORT` to change the port.

On first run a setup screen offers two paths:

- **Detected on this machine:** installed agent CLIs and local model endpoints. API keys stay on the server and OAuth credentials are never read.
- **Connect an API:** any OpenAI-compatible endpoint (base URL, key, model id), plus an optional vision model for screenshot review.

Then type a brief such as "a one-pager for a solar installation startup".

## What you can make

| Type | Built as |
|---|---|
| `website` | marketing or content page, one primary CTA |
| `web-app` | clickable product UI with real states |
| `mobile-app` | phone-frame screens, 44px touch targets |
| `dashboard` | dense metrics, tables and charts |
| `wireframe` | greyscale structure with labelled boxes |
| `design-system` | token sheet, type scale, components with states |
| `slides` | 1920×1080 frames, one idea per slide |
| `one-pager` | single printable page |
| `social` | fixed-size marketing asset |

Open briefs start with a short interview (clarifying questions with options) instead of a guess. You can ask for up to three variants of a brief, and a project can hold several artboards.

## Refining a design

- **Chat:** describe the change.
- **Comment mode:** click an element and say what to change about it.
- **Edit text mode:** type directly on the canvas.
- **Sliders:** font scale, hue, corner radius and line length, applied live without a model call.
- **Props:** generated pages can declare editable fields (text, links, show/hide sections) that you change in a panel without a model call.
- **History:** every model write is saved as a version you can restore.

## Look and brand

Design systems are injected into every generate and refine call as hard constraints. You can use the built-in default, describe a brand and let the model produce tokens, or paste your site's CSS to extract colours, fonts and radius.

Structure, colour and type are separate choices:

- 7 directions (layout posture), for example editorial print, dark console, alpine minimal
- 12 colour palettes
- 6 type pairings from Fontshare (ITF Free Font Licence). Fonts load from the Fontshare API and are never bundled.

`npm run audit:tokens` fails if any direction, palette or saved design system drops below WCAG AA contrast.

The studio's own interface has four themes: Folio, Paper, Noir and Slate.

## Output

- **Export:** standalone HTML with your slider and prop values applied, for one artboard or all of them.
- **Handoff:** `HANDOFF.md` with the screen map, every colour token with its measured contrast, the type pairing and licence, editable props, and the last gate report.

## Use it from an agent

**MCP.** Add the stdio server to your harness config:

```yaml
mcp_servers:
  drafthouse:
    command: node
    args: [/path/to/Drafthouse/mcp-server.js]
```

Tools: `drafthouse_generate`, `drafthouse_refine`, `drafthouse_projects`, `drafthouse_export`, and `drafthouse_skill`, which returns a workflow guide for the agent to read first.

**REST.**

```bash
curl -s localhost:7749/api/harness/generate -H 'content-type: application/json' \
  -d '{"brief":"a pricing page for a coffee subscription","name":"Coffee"}' | jq -r .html
```

**The other direction.** The studio can also run an installed agent CLI (`claude -p`, `codex exec`, `opencode run` and others) as its generator. Each run happens in a throwaway sandbox directory, so the agent can't touch studio source. Those runs use your own login in that CLI, and that tool's terms apply.

## Layout

```
server.js          HTTP server: static files, REST, SSE streaming
mcp-server.js      stdio MCP server
public/            browser UI, vanilla JS (chat, canvas, panels, setup)
lib/gateway.js     OpenAI-compatible model client
lib/prompt.js      generate and refine prompts
lib/gate.js        mechanical checks and per-type gate profiles
lib/critic.js      design-director review (HTML or screenshot)
lib/types.js       artifact types and their build contracts
lib/directions.js  visual directions
lib/palettes.js    colour palettes
lib/typography.js  type pairings
lib/designsystem.js  design systems: builtin, generated, CSS import
lib/props.js       editable props
lib/handoff.js     HANDOFF.md builder
lib/adapters.js    drives installed agent CLIs
lib/store.js       disk storage under data/
scripts/           tests and audits
```

Projects, design systems and provider config live in `data/`, which is git-ignored. `data/config.json` holds API keys and is written with mode 600.

## Tests

```bash
npm run test:all                    # gate tells, gate profiles, props, handoff, token AA
node scripts/e2e-ui.mjs             # browser suite against a running studio
DH_BASE=http://localhost:7750 node scripts/e2e-ui.mjs   # against another port
```

The browser tests need `playwright-core` (`npm install`) and a local Chromium. Screenshots go to `shots/`, which is git-ignored.
