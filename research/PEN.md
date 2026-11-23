# Pen (pen.dev) & Pencil Skills — Research Notes

Sources: github.com/full-stack-skills/pencil-skills · docs.pen.dev · docs.pencil.dev
(npm @pen.dev/cli) · skills.sh listings. Researched 2026-11.

## What Pen is

pen.dev (formerly Pencil) is a vector design tool that ships three ways:
desktop app, IDE extension (VS Code/Cursor — `.pen` files open as a custom
editor), and a **headless CLI** (`@pen.dev/cli`, Node ≥ 22.19) running the same
editor engine. `.pen` documents are JSON object trees on an infinite 2D canvas:
flexbox-style layout (`layout`, `justifyContent`, `alignItems`), multi-fill
(solid/gradient/image/mesh_gradient), strokes, effects, and **components +
instances** (reusable sub-trees — the big difference vs HTML/SVG).
Git-friendly, portable. Docs explicitly say: never hand-edit the JSON; use the
app, CLI, or MCP tools.

## The three integration doors — same as ours

Pen's AI integration doc describes exactly the architecture Drafthouse
converged on independently:

1. **Integrated agent + custom providers** (= our API mode). Desktop composer
   with a model picker; Settings → Agents → Add custom provider takes Name,
   Base URL, API type (**OpenAI Completions, OpenAI Responses, or Anthropic
   Messages**), API key, model id, context window + max tokens. Advanced
   request-shape knobs (e.g. `max_tokens` vs `max_completion_tokens`).
2. **External MCP client** (= our harness-drives-studio door). The desktop/IDE
   host runs a local MCP server exposing the OPEN DOCUMENT. Supported clients:
   Claude Code CLI, Codex CLI (+ ChatGPT desktop), Gemini CLI, Antigravity,
   OpenCode CLI, Kiro CLI, Claude Desktop. Enable in Settings → MCP; the client
   then sees a `pencil` server.
3. **CLI agent mode** (= our studio-drives-harness door 3). `pen --out
   design.pen --prompt "..."` spawns an agent that edits the canvas headlessly;
   `--in` modifies an existing file, `--prompt-file` attaches images/text,
   `--library` imports `.lib.pen` design libraries (e.g. `pencil:shadcn.lib.pen`),
   `--agent`/`--model` choose the runtime, `pen --export design.png` exports,
   `pen interactive` is a tool shell, `pen --list-models` lists models.

**Smoking gun:** the CLI's npm dependencies include
`@anthropic-ai/claude-agent-sdk`, `@openai/codex-sdk`, AND
`@earendil-works/pi-coding-agent`. Pen's "agent mode" literally delegates the
loop to existing agent runtimes — the same thesis as OpenDesign's adapters, and
validation that door 3 (spawn a known agent runtime, feed it a prompt, parse
the result) is the industry pattern, not a hack.

## MCP surface: tiny and generic

Public server tools: `get_style`, `read_skill`, `get_app_state`, `execute`,
`save` (conditional), `browser`. The workhorse is `execute` — a generic escape
hatch that runs editor-API code against the document; `get_app_state` reads
structure/selection. Contrast with ours: Pen exposes *canvas-native node
operations* to the agent; Drafthouse exposes *document-level* generate/refine.
Their agent writes code against an editor API; ours writes the artifact itself.
Pen's granularity needs the skills layer below to be usable; ours needs less
scaffolding but gives the agent less spatial control.

Known operational gap (from a third-party repo's issue): several versions had
**no save tool** — agent `execute` edits stayed in memory until autosave or a
human ⌘S; the CLI (which could `save()` from `pen interactive`) was briefly
pulled after a Defender flag. Lesson for us: headless agent flows need explicit,
reliable persistence — our studio saving `project.json` every turn is the right
call.

## pencil-skills (the ecosystem layer)

28 Agent Skills (SKILL.md, on-demand loaded) wrapping the MCP tools, part of
PartMe.AI's "Full Stack Skills" catalog (788 skills / 51 packages). Install:
`npx skills add full-stack-skills/pencil-skills`. The useful patterns:

- **Eyes / Hands split**: `batch_get` (search/read nodes) vs `batch_design`
  (insert/update/move/delete, **max 25 ops per call** — split larger work into
  structure → content → style → verification passes).
- **Visual verification loop**: `get_screenshot` after operations to check the
  result — same loop as our rendered gate + vision critic.
- **Style guide flow**: `get_style_guide_tags` (browse directions: "Modern",
  "Dark Mode", "SaaS"…) → `get_style_guide(id|tags)` → apply palette/typography
  via tokens. Directly parallel to our direction library (7 curated directions
  with hex tokens); theirs is a searchable library with tag browsing.
- **Design tokens**: `get_variables` / set variables so agent edits stay
  token-bound — same discipline as our "tokens bind every turn" rule.
- **Guardrails written into skills**: `.pen` is encrypted — never parse it
  directly; read-before-write (`get_editor_state`/`batch_get` first); output a
  change plan before bulk operations (`replace_all_matching_properties`).
- **Intent gating**: skills refuse to fire unless the user explicitly says
  "Pencil" — anti-overtrigger discipline worth copying in our skill prompts.
- `pencil-design-from-stitch-html`: imports Stitch page HTML (parses DOM +
  Tailwind into canvas nodes) — precedent for our planned URL/HTML import.

## Takeaways for Drafthouse

1. Our three-door setup screen matches a shipping product's architecture —
   confidence in the design. Pen even uses the same custom-provider shape
   (baseUrl + key + model + limits).
2. **Add a `pen` adapter def** to `lib/adapters.js`:
   `pen --in in.pen --out out.pen --prompt <brief>` → export PNG for the
   vision critic. Medium-effort, real canvas-grade output; blocked on the
   CLI's auth (`pen login` / `PEN_CLI_KEY`).
3. **Tag-browsable direction library**: our 7 directions could get tags +
   a browse flow like `get_style_guide_tags` when the library grows.
4. **Component/instance model** is the one thing HTML artifacts can't express;
   if we ever need true design-file output, `.pen` (JSON, git-friendly) is a
   credible target format — via their CLI, not by writing the JSON.
5. Keep our MCP surface document-level; don't chase node-level `execute` —
   that path requires the whole skills scaffolding to be usable.
