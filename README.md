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

1. Open the URL. On first run a **setup screen** appears with two doors:
   **Detected on this machine** — scans for installed agent harnesses and local
   model endpoints (env keys stay server-side, OAuth credentials are never read);
   or **Connect an API** — any OpenAI-compatible endpoint (`base URL` + key +
   model id, plus an optional self-review model).
2. Optionally click **＋ System** to create a design system (describe the brand, or
   paste your site's CSS and tokens are extracted).
3. Type a brief — "a one-pager for a solar installation startup" — and watch the
   canvas. Then refine: chat, **Comment** mode (click any element), **Edit text**
   mode (type on the canvas), or the **Sliders**.
4. Pick a look with the **theme swatches** in the topbar (Folio / Paper / Noir /
   Slate) — the UI itself is themeable, independent of the design being made.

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
lib/adapters.js  data-spec adapters: the studio drives installed harness CLIs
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

## Three doors

1. **Studio uses model endpoints** — any OpenAI-compatible provider, configured in
   setup or Settings. Keys stay server-side; the browser never sees them.
2. **A harness drives the studio** — the MCP server (`drafthouse_skill` serves the
   workflow manual on demand) or the headless REST API. Works from Hermes, Claude
   Code, Codex, free-pi, anything that speaks MCP or HTTP.
3. **The studio drives harnesses** — detected harnesses (binary + config sweep,
   not a hardcoded list) get data-spec adapters (`lib/adapters.js`): the studio
   spawns the official CLI (`claude -p`, `codex exec`, `opencode run`, …) with the
   user's own login in a **throwaway sandbox directory** (git-inited, `$PWD`
   overridden) so a live agent can never touch studio source; the artifact comes
   back over stdout or as a harvested `design.html`. Harness runs use your own
   login in that CLI — that harness's terms apply (consumer plans may restrict
   automated use; an API key is the safe path).

## Design systems

- **Default** ships builtin (calm editorial).
- **Generate**: describe a brand → the model returns token JSON (colors, fonts,
  radius, guidance), validated before save.
- **Import CSS**: paste CSS → heuristics extract dominant colors/fonts/radius into
  a draft token set.
- The active system is injected into every generate/refine call as a hard constraint.

### Colour and type are separate axes

A pairing is not a design system. Directions supply structure and posture; colour
comes from `lib/palettes.js` (10 palettes) and typography from `lib/typography.js`
(6 Fontshare pairings). Any palette can be worn with any pairing — Carbon/Cobalt
with Gambetta, or Petrol/Persimmon with Cabinet Grotesk. Pick both in the composer
row, or leave them blank for the direction's default.

Typography presets carry more than font names: the weights each family actually
ships, a concrete scale in rem, what the pairing is for, and its licence record.
Fonts load from the Fontshare API (`api.fontshare.com`); Drafthouse never bundles
or redistributes the files. Licences are **ITF FFL 2.0** — free for commercial use,
web embedding and self-hosting allowed, redistribution of files not allowed.

`scripts/audit-tokens.js` fails the build if any direction, palette or user design
system drops below WCAG AA on text/background pairs.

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
| `GET /api/setup/detect`, `POST /api/setup/accept` | first-run detection / accept |
| `GET /api/adapters` | installed harness adapters (cached 120s) |

## Artifact types and gate profiles

Each type carries a build contract (structure and sizing the page must follow) and a
gate profile (which families of check apply). Rules fall into six families — structure,
colour, type, ornament, content, layout — plus `wire` for wireframe-only checks.

| type | why it exists |
|---|---|
| `website` | marketing or content page, one CTA, scroll narrative |
| `web-app` | clickable product UI with real states |
| `mobile-app` | phone-frame screens, native patterns, 44px targets |
| `dashboard` | data-dense metrics, tables, charts |
| `wireframe` | greyscale structure, labelled boxes, no brand yet |
| `design-system` | token sheet, type scale, components with states, rules |
| `slides` | 1920×1080 frames, one idea per slide |
| `one-pager` | single printable page: proposal, flyer, fact sheet |
| `social` | fixed-canvas marketing asset |

A wireframe skips the colour, type and ornament families entirely — it has no palette to
drift from and no pairing to respect — and gains three checks of its own: `wire-colour`
(any hue means the structure decision leaked into styling), `wire-imagery` (photos and
illustrations hide unresolved layout) and `wire-unlabelled` (every box must say what it
will hold).

A design system keeps the full gate (it is a brand artifact) but exempts `tell-cards` and
`tell-pill`, because specimens are legitimately card- and pill-shaped. It adds
`ds-states` (default/hover/focus/disabled must all be shown), `ds-values` (hex values
printed next to role names, not just swatches) and `ds-contrast` (every printed ratio must
match a real colour pair on the page). The ratios themselves are computed from the active
palette and handed to the model as facts, so the sheet cannot estimate them.

A render that fails or times out is reported as `P1 render-unverified` rather than being
dropped: without layout evidence the artifact is not clean, and silence there is how a
sideways-scrolling page ships as a pass.

```bash
npm run test:all      # tells ledger, profiles, token AA
```

## Editable props

Generated pages ship as templates, not snapshots. An artifact may declare a small
schema in its head, and bind values in the markup:

```html
<script type="application/json" id="dh-props">
{"props":[{"key":"headline","label":"Headline","type":"text","default":"…"},
          {"key":"contactUrl","label":"Contact link","type":"url","default":"mailto:…"},
          {"key":"showProof","label":"Show proof band","type":"boolean","default":true}]}
</script>
<h1 data-prop="headline">…</h1>
<a data-prop-href="contactUrl" href="mailto:…">Book</a>
<section data-prop-if="showProof">…</section>
```

The **Props** button in the canvas toolbar turns the schema into fields: text edits
apply into the frame immediately (no model round-trip), booleans hide and show
sections, and values are saved per project and applied on reload and on export.
`props-schema` and `props-refs` block a document whose schema and markup disagree;
`props-missing` is a note on website, web-app, dashboard and one-pager artifacts that
have no editable fields at all.

## Handoff manifest

**Handoff** in the top bar downloads `HANDOFF.md`: the artifact type, a screen→file
map, every colour token with its measured contrast on the page ground and on panels,
the type pairing with its licence and delivery note, the editable props, and the last
gate report with open findings. Ratios are computed at write time from the same maths
the gate uses — nothing in the file is estimated.

```
GET /api/projects/:id/handoff   → text/markdown (HANDOFF.md)
```

## Browser tests

```bash
node scripts/e2e-ui.mjs                 # full suite against PORT 7749
node scripts/e2e-ui.mjs --only=theme    # one test by name substring
DH_PROJECT=<project id> node scripts/e2e-ui.mjs
```

Eleven checks run in real Chromium: boot and console cleanliness, the palette/pairing
pickers and licence label, tint scrubbing, all four themes (including persistence across
reload), the device frame widths, the artboard filmstrip, the studio's own contrast,
keyboard focus rings, horizontal overflow at 1280/1024/768, CSS-variable resolution, and
an artifact rendered at 1280 and 390.

Every step saves a screenshot and the run writes `summary.json` to
`shots/tests/<timestamp>/`. `shots/` is git-ignored, so runs stay local — prune with
`ls -1dt shots/tests/*/ | tail -n +3 | xargs rm -rf`.

## Status

v2.0 — interview-first flow, artifact types + variants, streaming generation,
three refinement paths, sliders, vision self-review, design systems
(builtin/generated/CSS-import), export, first-run setup with behavioral harness
detection, adapter mode (studio drives harnesses), four UI themes, harness REST +
MCP.
