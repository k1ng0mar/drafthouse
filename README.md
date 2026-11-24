# Drafthouse Studio

An open-source design canvas for agent harnesses such as Hermes and Pantheon. Describe what you want, attach screenshots, a logo or a brief, and watch the design render live. Then refine it by chatting, commenting on elements, editing text, dragging things into place, or moving sliders made for that design. Export to HTML, PDF, PowerPoint or a folder.

The work is done by an agent harness you already run: the studio finds the ones installed on this machine and hands each brief to the one you pick. Harnesses can also drive the studio themselves over MCP or HTTP. Bring your own key is the alternative: any endpoint that speaks the OpenAI chat API.

Every design is checked before you see it. A mechanical gate checks contrast, overflow, placeholder copy and common AI-template tells, and a critic model reviews the result. Blocking findings trigger a bounded fix round.

## Quick start

```bash
node server.js            # http://localhost:7749
```

Requires Node 18+. There are no runtime dependencies and no build step. The server binds to `127.0.0.1`; set `PORT` to change the port.

On first run, setup asks who should do the design work:

- **An agent harness on this machine** (recommended). The studio lists the harnesses it finds (Hermes, Pantheon, Claude Code, Codex, OpenCode, Copilot CLI and others), with what each can do: run briefs, expose a model endpoint, or drive the studio over MCP. Pick one and each brief goes to that CLI with its own login, in a throwaway folder. Fix rounds and the design review are quick model calls rather than agent work. They use the harness's own model endpoint when it has one (the Pantheon gateway), otherwise an endpoint you choose on the same screen: a detected bring-your-own-key endpoint, your current key, or none. With none, those passes are skipped. Each card also has the MCP wiring for the other direction.
- **Bring your own key.** Presets for OpenRouter, OpenAI, Ollama and LM Studio, one-click connect for endpoints already reachable with a key in your environment, or any base URL plus key. Pick a main model and, optionally, a review model that can see images. Keys stay on the server; OAuth credentials are never read.

After setup the studio opens on its home screen. The prompt card has attach, a design system picker with swatches, three takes, the agent or model in use, and a send button. Under it is a template grid (blank plus the nine artifact types). Below that is the library: projects with live thumbnails or as a list, searchable, and design systems with import cards. Type a brief such as "a one-pager for a solar installation startup" and press Enter. Projects have their own address (`#/p/<id>`), so the back button and bookmarks work.

In a project, the chat sits on the left: messages, a progress checklist for each turn, and collapsible rows for what the checks and the review found. Above the canvas are file tabs, one per screen (double-click to rename, × to delete, + to add), plus a Source tab for the HTML. The toolbar has reload, undo and redo across versions, the Tweaks switch, the modes (view, comment, edit, arrange, fields), device widths, zoom (Ctrl +, Ctrl −, Ctrl 0) and Present, which shows the finished page full screen.

Rendering (the gate, PDF, PowerPoint, thumbnails for the critic) uses `playwright-core` and a local Chrome or Chromium. The server copies `playwright-core` to `~/.cache/drafthouse/pw` on start, because loading it from a network or synced folder can take minutes per render. `npm run pw:cache` does the same by hand.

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

Open briefs start with a short interview instead of a guess: numbered questions, options that explain themselves, and a "Skip, you decide" button. Once answered, the form collapses to a summary of what was decided. You can ask for up to three variants of a brief, and a project can hold several artboards.

## Attachments

Attach files with the Attach button, by dropping them on the chat panel or home prompt, or by pasting.

- **Images** (PNG, JPG, WebP, GIF, SVG, up to 10 MB) go to the model as pixels. The model decides from what the image shows and what you say: a logo or product photo is placed in the design, and a screenshot is used as a layout reference. SVGs with scripts are refused.
- **Documents** (DOCX, PPTX, XLSX, TXT, MD, CSV, JSON, HTML, up to 15 MB) are read as text and used as the content source: paragraphs and headings from Word, slide text and notes from PowerPoint, sheets as rows from Excel. Office files are read directly from their XML, with no extra dependencies.

A model that can't read images still gets the file names, and the chat tells you so. Set a vision model to use images properly. Harness CLIs get the files copied into their sandbox. Files are listed in the Assets tab, and exports inline them so the HTML works on its own.

## Refining a design

- **Chat:** describe the change.
- **Comment mode:** click an element and say what to change about it.
- **Edit text mode:** type directly on the canvas.
- **Arrange mode:** click an element to select it, drag it to move, and use the handles to resize. Moves snap to the parent's edges and centre and to sibling edges. Shift locks the axis, Alt turns snapping off, arrow keys nudge, Tab selects the parent, and Ctrl+Z undoes. The toolbar aligns the element left, centre, right, top, middle or bottom within its parent. Changes are saved as plain inline CSS (`translate`, `width`, `height`) and recorded as one version when you leave the mode. Later refinements keep them.
- **Tweaks:** each design declares 3 to 6 sliders for the values that shape it most, such as hero spacing, accent colour or column count. Each slider is a CSS custom property, so moving it is instant and needs no model call. Designs without declared sliders get them from their `:root` colour and size variables. Four page-wide sliders (text size, hue, corner radius, content width) sit below. Values are saved and baked into every export.
- **Props:** generated pages can declare editable fields (text, links, show/hide sections) that you change in a panel without a model call.
- **History:** every model write is saved as a version you can restore.

## Look and brand

Design systems are injected into every generate and refine call as hard constraints. There are four ways to make one:

- **From a website:** headless Chromium opens the URL and measures what it actually paints: the page ground by area, text colours by amount of text, the filled call-to-action, link colour, borders, fonts, type sizes and corner radius.
- **From a repo:** a GitHub URL (including `/tree/<branch>/<folder>` links), any https git URL, or a local folder. The studio shallow-clones it with hooks disabled, then reads CSS custom properties, SCSS and LESS variables, Tailwind config, design token JSON and theme files. It also lists component names from the source tree. Private repos work if git on this machine has credentials.
- **Describe a brand** and the model writes the tokens.
- **Paste CSS** and colours, fonts and radius are extracted.

For website and repo imports, a configured model assigns roles (ground, text, accent and so on) but may only choose from values that were found. Without a model, name and measurement rules decide. Text pairs that miss WCAG AA are adjusted, and each adjustment is recorded on the system.

Structure, colour and type are separate choices:

- 7 directions (layout posture), for example editorial print, dark console, alpine minimal
- 12 colour palettes
- 6 type pairings from Fontshare (ITF Free Font Licence). Fonts load from the Fontshare API and are never bundled.

`npm run audit:tokens` fails if any direction, palette or saved design system drops below WCAG AA contrast.

The studio's own interface has four themes: Folio, Paper, Noir and Slate.

## Output

All formats start from the same document: props applied, slider values baked in, attachments inlined.

- **HTML:** one standalone file for the current screen, or every screen in a tabbed file.
- **PDF:** slide decks export one 1920×1080 page per slide. One-pagers print to A4 using their own print rules. Other screens become one tall page that matches the canvas.
- **PowerPoint:** every screen as slides. Decks split into their frames (`<section data-slide>`). Each slide is the rendered slide with its text removed, used as the background, plus native text boxes where the text was. The deck looks like the design and the words stay editable in PowerPoint, Keynote and Google Slides.
- **Folder (ZIP):** one HTML file per screen, images as real files under `assets/`, an index that tabs between screens, and `HANDOFF.md`.
- **Handoff notes:** `HANDOFF.md` with the screen map, every colour token with its measured contrast, the type pairing and licence, editable props, and the last gate report.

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
public/            browser UI, vanilla JS: home, workspace, canvas runtime, setup
lib/gateway.js     OpenAI-compatible model client
lib/prompt.js      generate and refine prompts
lib/gate.js        mechanical checks and per-type gate profiles
lib/critic.js      design-director review (HTML or screenshot)
lib/types.js       artifact types and their build contracts
lib/directions.js  visual directions
lib/palettes.js    colour palettes
lib/typography.js  type pairings
lib/designsystem.js  design systems: builtin, generated, CSS import
lib/dsimport.js    design systems from a live site or a repo
lib/attachments.js uploads: storage, prompt parts, inlining
lib/extract.js     DOCX, PPTX, XLSX and text extraction, image sizes
lib/zip.js         ZIP reader and writer on node:zlib
lib/exporter.js    PDF, PPTX and ZIP exports
lib/pptx.js        PPTX writer
lib/knobs.js       per-design sliders: schema, derivation, gate checks
lib/props.js       editable props
lib/handoff.js     HANDOFF.md builder
lib/adapters.js    drives installed agent CLIs
lib/store.js       disk storage under data/
scripts/           tests and audits
```

Projects, design systems and provider config live in `data/`, which is git-ignored. `data/config.json` holds API keys and is written with mode 600.

## Tests

```bash
npm run test:all                    # formats, gate tells, gate profiles, props, handoff, token AA
node scripts/e2e-ui.mjs             # browser suite against a running studio
DH_BASE=http://localhost:7750 node scripts/e2e-ui.mjs   # against another port
```

The browser suite covers the home screen, starting a project from it (with a stubbed model stream), uploads, arrange mode, the Tune panel, every export format, the interview and the design system dialog, plus the existing layout, theme and contrast checks. It uses two fixture projects (`DH_PROJECT` overrides one). The arrange and upload tests write to them and put them back, so run the suite against a copy of your data: `DRAFTHOUSE_DATA=/tmp/dh-data PORT=7750 node server.js`.

The browser tests need `playwright-core` (`npm install`) and a local Chromium. Screenshots go to `shots/`, which is git-ignored.
