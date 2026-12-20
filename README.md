# Drafthouse Studio

An open-source design canvas driven by the Hermes agent harness. Describe what you want, attach screenshots, a logo or a brief, and watch the design render live. Then refine it by chatting, commenting on elements, editing text, dragging things into place, or moving sliders made for that design. Export to HTML, PDF, PowerPoint or a folder.

The work is done by the Hermes harness on your machine: the studio detects it, tests it with a tiny real turn, then gives each project its own workspace and ACP session. Every screen it writes still goes through the mechanical gate and the design review before you see it. Hermes can also drive the studio itself over MCP or HTTP. There is no bring your own key path and no other harness to pick from: fix rounds and the design review run through the same harness as generation.

Every design is checked before you see it. A mechanical gate checks contrast, overflow, placeholder copy and common AI-template tells, and a critic model reviews the draft at the same time. One rewrite then fixes the gate's findings and the review's must-fix items together; a second runs only if a must-fix gate finding still stands. The best version seen is the one you get.

## The gate

The gate runs without a model. Static checks read the HTML and CSS; rendered checks open the page in headless Chromium at 1280, 900 and 390 pixels. Several rules follow [Impeccable's slop catalogue](https://impeccable.style/slop).

- **Must pass:** text contrast (including text laid over a photo or illustration, measured against the pixels behind it), sideways scroll, clipped or covered text, content that stays invisible, empty or broken pages, placeholder copy and images, invented statistics.
- **Template tells:** eyebrow labels, status dots, pills, side-stripe cards, icon trios, gradient text, decorative grid and stripe backgrounds, cards nested in cards, marquees, sparkles, glow blobs, scroll fade-ins, cream grounds, stock fonts (Inter, Geist). On websites, slides and app screens these block the ship.
- **Copy:** buzzwords, "Not X. Y." slogans, an em dash in every sentence, links labelled with a raw address (`mailto:…`).
- **Notes:** flat type hierarchy, tight line height, long lines, justified text, skipped heading levels, cramped buttons, bouncy easing, hard offset shadows, colours outside the design system.
- **Repaired without a model:** colours within a hair of a system token are snapped onto it; failing text colours are moved until they pass, in the element's own rule when the colour also fills something else; an unclosed `<style>` is closed.
- **Stress:** when a page has editable text fields, it is rendered again with longer copy in each (three times the text plus one long unbroken word) to find layouts that break when a client edits them.

A taste rule a design breaks on purpose can be marked **Deliberate** next to the finding in the chat, or by hand with `data-dh-ignore="tell-hard-shadow"` on any element. The rule is then skipped for that design. Contrast, layout, structure and honesty rules cannot be skipped.

## Quick start

```bash
npm install               # one optional package: playwright-core (rendering)
node server.js            # http://127.0.0.1:7750
```

Requires Node 20 or newer and, for rendering, Chrome or Chromium. There is no build step. Without `playwright-core` the studio still runs, but the rendered checks, PDF, PowerPoint, screenshot review and website import are unavailable, and every design carries a `render-unverified` note.

The server listens on `127.0.0.1` only, on purpose: it has no login, and it can run agent CLIs on your behalf. Do not put it behind a proxy or bind it to another interface, unless the proxy authenticates every request itself (for example Cloudflare Access) and the hostname is added to `DRAFTHOUSE_ALLOWED_HOSTS`.

On first run, setup detects an ACP harness and connects it:

- **Agent harness on this machine.** The studio scans PATH and config folders for Hermes and offers a Test connection button that sends one real "reply ok" turn through it. Once connected, each project gets a workspace under `data/projects/<id>/workspace`. Briefs, fix rounds and the design review all run there through ACP. The studio MCP server stays available for agents that call Drafthouse themselves.

After setup the studio opens on its home screen. The prompt card has attach, a design system picker with swatches, three takes, the agent or model in use, and a send button. Under it is a template grid (blank plus the ten artifact types). Below that is the library: projects with live thumbnails or as a list, searchable, and design systems with import cards. Type a brief such as "a one-pager for a solar installation startup" and press Enter. Projects have their own address (`#/p/<id>`), so the back button and bookmarks work.

In a project, the chat sits on the left: messages, a progress checklist for each turn, and collapsible rows for what the checks and the review found. Above the canvas are file tabs, one per screen (double-click to rename, × to delete, + to add), plus a Source tab for the HTML. The toolbar has reload, undo and redo across versions, the Tweaks switch, the modes (view, comment, edit, arrange, fields), device widths, zoom (Ctrl +, Ctrl −, Ctrl 0) and Present, which shows the finished page full screen.

Rendering (the gate, PDF, PowerPoint, thumbnails for the critic) uses `playwright-core` and a local Chrome or Chromium. The server copies `playwright-core` to `~/.cache/drafthouse/pw` on start, because loading it from a network or synced folder can take minutes per render. `npm run pw:cache` does the same by hand.

## What you can make

| Type | Built as |
|---|---|
| `website` | marketing or content page, one primary CTA |
| `web-app` | clickable product UI with real states |
| `mobile-app` | phone-frame screens, 44px touch targets |
| `dashboard` | dense metrics, tables and charts |
| `diagram` | editorial diagram: nodes, labelled connections, one reading order |
| `wireframe` | greyscale structure with labelled boxes |
| `design-system` | token sheet, type scale, components with states |
| `slides` | 1920×1080 frames, one idea per slide |
| `one-pager` | single printable page |
| `social` | fixed-size marketing asset |

Open briefs start with a short interview instead of a guess: numbered questions, options that explain themselves, and a "Skip, you decide" button. Once answered, the form collapses to a summary of what was decided. You can ask for up to three variants of a brief, and a project can hold several artboards.

## Attachments

Attach files with the Attach button, by dropping them on the chat panel or home prompt, or by pasting.

- **Images** (PNG, JPG, WebP, GIF, SVG, up to 10 MB) go to the model as pixels. The model decides from what the image shows and what you say: a logo or product photo is placed in the design, and a screenshot is used as a layout reference. SVGs with scripts, event handlers, embedded HTML or `javascript:` links are refused.
- **Documents** (DOCX, PPTX, XLSX, TXT, MD, CSV, TSV, JSON, HTML, CSS, XML, YAML, up to 15 MB) are read as text and used as the content source: paragraphs and headings from Word, slide text and notes from PowerPoint, sheets as rows from Excel. Office files are read directly from their XML, with no extra dependencies.

A harness whose model cannot read images still gets the file names, and the chat tells you so. The harness gets the files copied into its sandbox. Files are listed in the Assets tab, and exports inline them so the HTML works on its own.

## Refining a design

- **Chat:** describe the change.
- **Comment mode:** click an element and say what to change about it.
- **Edit text mode:** type directly on the canvas.
- **Arrange mode:** click an element to select it, drag it to move, and use the handles to resize. Moves snap to the parent's edges and centre and to sibling edges. Shift locks the axis, Alt turns snapping off, arrow keys nudge, Tab selects the parent, and Ctrl+Z undoes. The toolbar aligns the element left, centre, right, top, middle or bottom within its parent. Changes are saved as plain inline CSS (`translate`, `width` and `height`, plus `max-width: none` and `flex-shrink: 0` on resized elements so the new size holds) and recorded as one version when you leave the mode. Later refinements keep them.
- **Tweaks:** each design declares 3 to 6 sliders for the values that shape it most, such as hero spacing, accent colour or column count. Each slider is a CSS custom property, so moving it is instant and needs no model call. Designs without declared sliders get them from their `:root` colour and size variables. Four page-wide sliders (text size, hue, corner radius, content width) sit below. Values are saved and baked into every export.
- **Props:** generated pages can declare editable fields (text, links, show/hide sections) that you change in a panel without a model call.
- **History, undo and redo:** every model write and every arrange session is a version (the last 20 per project are kept). Undo and redo in the toolbar step through the current screen's versions; History lists them all and restores any one onto the screen it came from.

## Look and brand

Design systems are injected into every generate and refine call as hard constraints. There are four ways to make one:

- **From a website:** headless Chromium opens the URL and measures what it actually paints: the page ground by area, text colours by amount of text, the filled call-to-action, link colour, borders, fonts, type sizes and corner radius. Only public sites can be imported: addresses on this machine or the local network are refused (see `DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS`).
- **From a repo:** a GitHub URL (including `/tree/<branch>/<folder>` links, branch names with slashes too), any https git URL, or a folder inside your home directory. The studio shallow-clones over https only, with hooks and submodules off, then reads CSS custom properties, SCSS and LESS variables, Tailwind config, design token JSON and theme files, and a `DESIGN.md` brand-rules file if there is one (its tokens and bullet rules). It also lists component names from the source tree. Private repos work if git on this machine has credentials.
- **Describe a brand** and the model writes the tokens.
- **Paste CSS** and colours, fonts and radius are extracted.

For website and repo imports, a configured model assigns roles (ground, text, accent and so on) but may only choose from values that were found. Without a model, name and measurement rules decide. Text pairs that miss WCAG AA are adjusted, and each adjustment is recorded on the system.

Structure, colour and type are separate choices:

- 7 directions (layout posture), for example editorial print, dark console, alpine minimal. When a brief names no look and no design system is chosen, a keyword match picks one; otherwise three are dealt from those your recent projects did not use and a short model call picks the best fit, so consecutive builds do not converge on one look.
- 15 colour palettes
- 18 built-in design systems in the picker: 15 palette/type pairings plus Ink, Obsidian and Midnight
- 6 type pairings from Fontshare (ITF Free Font Licence). Fonts load from the Fontshare API and are never bundled.

`npm run audit:tokens` fails if any checked text pair in a direction, palette or saved design system drops below WCAG AA, or if a focus ring stops being distinct.

The studio's own interface wears **Drafthouse Atelier**: warm alabaster surfaces, espresso-charcoal ink and a clay accent, with Libre Baskerville for display, Lato for controls and Source Code Pro for hex values, tokens and contrast ratios. Three palettes remain — Ink (the spec's light environment), Obsidian (its own dark palette) and Midnight (its cool tertiary taken down to a dark ground) — but all three share that one pairing, because Atelier is a pairing rather than three voices. Forest green and amber are reserved strictly for check verdicts — pass and advisory. Crimson is the failure verdict, and doubles for the studio's error states and its delete affordance, so it is the one of the three that is not verdict-only. Every text pair in every theme clears WCAG AA and every focus ring clears 3:1, which `scripts/theme.test.mjs` re-derives from the stylesheet on each run rather than taking on trust. Saved picks from the old four themes migrate to the closest new look.

## Photographs

Where a photo would help, the model marks a slot (`<img data-dh-photo="bicycle repair workshop">`) and the studio searches Wikimedia Commons and Openverse for it. Only public domain, CC0, CC BY and CC BY-SA photos are used, and a result must mention the subject in its title or tags. The photo is stored with the project's attachments (Assets tab) and the page gets a credits line naming each photo, its author and licence. `HANDOFF.md` lists them as stand-ins to replace with the client's own. Turn this off in Settings, or with `DRAFTHOUSE_PHOTOS=0`; without it, the model builds a designed field instead.

## Output

All formats start from the same document: props applied, slider values baked in, attachments inlined.

- **HTML:** one standalone file for the current screen. (Every screen in one tabbed file is available at `GET /api/projects/<id>/export/all`.)
- **PDF:** slide decks export one 1920×1080 page per slide. One-pagers print to A4 using their own print rules. Other screens become one tall page that matches the canvas.
- **PowerPoint:** every screen as slides. Decks split into their frames (`<section data-slide>`). Each slide is the rendered slide with its text removed, used as the background, plus native text boxes where the text was. The deck looks like the design and the words stay editable in PowerPoint, Keynote and Google Slides.
- **Folder (ZIP):** one HTML file per screen, images as real files under `assets/`, an index that tabs between screens, `HANDOFF.md` and `DESIGN.md`.
- **DESIGN.md:** the look as tokens (YAML) plus rules, in the [format Google Labs published](https://github.com/google-labs-code/design.md) for Stitch, so the agent that builds the real product keeps it. Design systems export the same way (`GET /api/design-systems/<id>/design.md`), and repo imports read it back.
- **Handoff notes:** `HANDOFF.md` with the screen map, every colour token with its measured contrast, the type pairing and licence, editable props, found photos with their credits, and the last gate report.

## Use it from an agent

**MCP.** Add the stdio server to your harness config:

```yaml
mcp_servers:
  drafthouse:
    command: node
    args: [/path/to/Drafthouse/mcp-server.js]
```

Studio mode tools: `drafthouse_generate`, `drafthouse_refine`, `drafthouse_projects`, `drafthouse_export`, and `drafthouse_skill`.

When Drafthouse injects the server into a harness run it sets `DRAFTHOUSE_MCP_MODE=canvas` and `DRAFTHOUSE_PROJECT_ID=<id>`. Canvas mode exposes only `drafthouse_project_get`, `drafthouse_screen_write`, `drafthouse_gate_check` and `drafthouse_skill`. It deliberately omits generate and refine: the harness is the generator, and those tools would make it call back into another model.

**REST.**

```bash
curl -s localhost:7750/api/harness/generate -H 'content-type: application/json' \
  -d '{"brief":"a pricing page for a coffee subscription","name":"Coffee"}' | jq -r .html
```

The MCP server talks to the studio at `DRAFTHOUSE_URL` (default `http://127.0.0.1:7750`), so the studio must be running.

**The other direction.** The studio runs Hermes itself as its generator. Each run happens in a throwaway sandbox directory, so the agent can't touch studio source. Those runs use your own Hermes login, and that tool's terms apply.

## Configuration

Everything has a working default; these environment variables change it.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `7750` | Port the studio listens on (always on `127.0.0.1`). |
| `DRAFTHOUSE_ALLOWED_HOSTS` | (unset) | Extra hostnames accepted in the `Host` header, comma separated. Only for a reverse proxy or tunnel in front of the studio. |
| `DRAFTHOUSE_DATA` | `./data` | Where projects, design systems and `config.json` live. |
| `DRAFTHOUSE_URL` | `http://127.0.0.1:7750` | Studio address used by `mcp-server.js`. |
| `DRAFTHOUSE_MCP_TIMEOUT_MS` | `900000` | How long the MCP server waits for one studio call. |
| `DRAFTHOUSE_PW_PATH` | (unset) | A `node_modules` folder holding `playwright-core`, tried first. |
| `DH_CHROME` | auto | Path to the Chrome or Chromium binary. |
| `DH_CHROME_NO_SANDBOX` | (unset) | `1` turns Chrome's sandbox off. Only for containers that require it; it is off automatically when running as root. |
| `DRAFTHOUSE_ALLOW_PRIVATE_IMPORTS` | (unset) | `1` lets website and repo imports reach intranet addresses. |
| `DRAFTHOUSE_IMPORT_ROOTS` | (unset) | Extra folders, separated like `PATH`, that local repo imports may read besides your home directory. |
| `DRAFTHOUSE_PHOTOS` | (unset) | `0` turns photo search off, whatever Settings says. |

The chosen harness and photo search are set in the studio (setup and Settings) and stored in `data/config.json`, which is written with mode 600 on every save. No API keys are stored there; the ACP harness uses its own login.

## Security model

The studio has no accounts: it trusts whoever can reach `127.0.0.1:<PORT>`. What it defends against is other websites open in the same browser, and untrusted content (model-written designs, uploaded files, imported sites and repos).

- **Other websites:** requests whose `Host` name is not `127.0.0.1`, `localhost` or `[::1]` are refused, which defeats DNS rebinding (any port is fine, so SSH forwards work). Writes from another origin and cross-site API requests (by `Sec-Fetch-Site`) are refused; the one exception is loading attachment images, because designs render in an opaque-origin sandbox. The studio page cannot be framed.
- **Designs:** the canvas, thumbnails and Present run designs in sandboxed iframes, and exported HTML is served with `Content-Security-Policy: sandbox`, so a design's scripts never get the studio's origin. Headless renders allow only inline content and the Fontshare and Google Fonts hosts, plus, for exports and critic screenshots, https images. Those renders run behind a guard proxy that refuses private, loopback and link-local addresses. The gate's rendered checks stay fully offline.
- **Uploads:** Office files go through a ZIP reader that checks sizes, offsets, overlaps and CRCs, and XML is scanned in linear time, so hostile files fail fast instead of stalling the server. Attachments are served with a sandbox CSP and `nosniff`.
- **Imports:** website and repo imports resolve the host and refuse private, loopback and link-local addresses (IPv4 and IPv6, including mapped forms); the measuring browser sends every request, redirect hops included, through a guard proxy that resolves each host itself and refuses those addresses. Clones are https-only with hooks and submodules off. Local folder imports are limited to your home directory, not hidden folders.
- **Photos:** photo subjects the model writes are sent as search terms to `commons.wikimedia.org` and `api.openverse.org`. Downloads are https only, refuse internal addresses at every redirect, must be JPEG, PNG or WebP, and are capped at 8 MB.
- **Harnesses:** Hermes runs inside the project's workspace folder and is stopped when you close the tab. `project.json` and the studio source tree are outside that folder. Session handles are stored in `sessions.json` with mode 600; credentials are never copied there. It runs with your environment, minus the studio's own settings, and its own login, so it can do whatever it allows in headless mode. Choose a harness you trust.

## Layout

```
server.js          starts the server and dispatches requests
lib/http.js        responses, request bodies, SSE, static files, Host/Origin checks
lib/routes/        the REST API, one file per area: setup, projects, exports, systems, harness
lib/pipeline.js    generate, refine and interview runs; the gate loop; model turns
lib/artifacts.js   screens, versions, slider overrides, standalone documents for export
mcp-server.js      stdio MCP server
public/            browser UI, vanilla JS: home, workspace, canvas runtime, setup
lib/prompt.js      generate and refine prompts
lib/gate.js        mechanical checks and per-type gate profiles
lib/critic.js      design-director review (HTML or screenshot)
lib/types.js       artifact types and their build contracts
lib/directions.js  visual directions
lib/palettes.js    colour palettes
lib/typography.js  type pairings
lib/compose.js     composes system + direction + palette + type + tint into one system
lib/oklch.js       colour maths (OKLCH, WCAG contrast); the one place it lives
lib/profile.js     which gate rule families apply to which artifact type
lib/designsystem.js  design systems: builtin, generated, CSS import
lib/dsimport.js    design systems from a live site or a repo
lib/netguard.js    refuses private and loopback addresses for imports
lib/photos.js      openly licensed photos for data-dh-photo slots, and their credits
scripts/netproxy.mjs  guard proxy for headless Chromium: checks every request, redirects included
lib/attachments.js uploads: storage, prompt parts, inlining
lib/extract.js     DOCX, PPTX, XLSX and text extraction, image sizes
lib/zip.js         ZIP reader and writer on node:zlib
lib/exporter.js    PDF, PPTX and ZIP exports
lib/pptx.js        PPTX writer
lib/knobs.js       per-design sliders: schema, derivation, gate checks
lib/props.js       editable props
lib/handoff.js     HANDOFF.md builder
lib/designmd.js    DESIGN.md export (tokens as YAML, rules as prose)
lib/adapters.js    drives installed agent CLIs
lib/connection-test.js  one real smoke turn through a harness, with a failure classification
lib/floor.js       the craft floor: bans and finish checks shared by prompt and gate
lib/gateway.js     extracts HTML and JSON from a model reply, flattens messages
lib/presetsystems.js  the built-in design systems and the three studio themes
lib/workspace.js   each project's harness workspace, sessions and canvas MCP descriptor
lib/store.js       disk storage under data/
scripts/           render workers (gate-render, shot, export-render, site-tokens, pw), tests, audits, the brief battery
scripts/craft.test.mjs  diagram type, svg names, cheap motion and the library rule
scripts/fixtures/  test files and the browser suite's seed data (e2e-data/)
```

A request goes `server.js` → a route in `lib/routes/` or `lib/pipeline.js` → `prompt.js` builds messages (with `attachments.attach`) → an ACP turn through `adapters.js` and `acp.js` → `gateLoop` in `pipeline.js` runs `gate.js` (static checks, then `scripts/gate-render.mjs` in Chromium), mechanical repairs and the critic, then at most two rewrites through the same harness → the result lands on the screen the run started on (`landArtifact` in `artifacts.js`) and becomes a version. Browser scripts share one global scope and load in order: `app.js`, `attach.js`, `panels.js`, `setup.js`, `settings.js`, `home.js`; `canvas.js` is injected into the design iframe.

Projects and design systems live in `data/`, which is git-ignored. `data/config.json` holds the chosen harness and photo preference, written with mode 600.

## Tests

```bash
npm test                 # unit, HTTP and rendered-gate tests, about two minutes (needs Chrome)
npm run test:e2e         # browser suite: starts its own studio on a spare port with seed data
npm run test:all         # both
npm run walkthrough      # a real generation with a real model against the studio on 7750
npm run battery          # six fixed briefs through a studio on its own data folder (DH_BASE)
```

The battery (`scripts/battery.mjs`) runs a landing page, a one-pager, a clinic site, a dashboard, an app screen and a deck with a real model, and records per brief the time to the first draft and in total, rewrites, gate findings by severity, the review's verdict, direction and photos. Results go to `shots/battery/`; `--compare=<file>` prints the change against an earlier run. Use it to judge a change to prompts, gate or pipeline by numbers. It refuses port 7750.

`npm test` runs, in order: file formats (ZIP, Office extraction, PPTX, knobs, imports), regressions (one check per defect fixed in the November 2026 audit), an HTTP suite that starts the server with a fake model endpoint (request guards, error codes, the generation lock, version numbering, key handling), gate tells, the rendered gate against two fixtures in `scripts/fixtures/render/`, gate profiles, props, craft, handoff, and the token contrast audit.

The browser suite copies `scripts/fixtures/e2e-data` into a temporary folder, starts `server.js` on it, and stubs the model stream where a test needs one, so it never touches your projects. It covers the home screen and starting a project from it, uploads, arrange, Tweaks, the props panel, every export format, the interview and the design system dialog, and the layout, theme, focus and contrast checks. To run it against a studio you started yourself, set `DH_BASE`; port 7750 is refused unless `DH_ALLOW_LIVE=1`, because the suite edits and restores its fixtures. Screenshots go to `shots/`, which is git-ignored.

## Troubleshooting

- **Every design says `render-unverified`.** `playwright-core` or Chrome is missing. Run `npm install`, install Chrome or Chromium, or point `DH_CHROME` at the binary. In a container running as root, Chrome needs `--no-sandbox`, which the studio adds automatically for root.
- **Renders take minutes.** The project folder is on a slow or synced drive. The server caches `playwright-core` in `~/.cache/drafthouse/pw` at start; run `npm run pw:cache` once if the cache is missing.
- **`config.json is not valid JSON` at start.** The studio refuses to overwrite a damaged config. Fix the file or move it away and run setup again.
- **403 "Unknown Host header".** Open the studio at `http://127.0.0.1:<PORT>` or `http://localhost:<PORT>`. Other hostnames are refused on purpose.
- **A harness never answers.** Each harness run times out after 15 minutes. Check that Hermes works on its own (`hermes -z "hi"`), and that its login has not expired.

## Contributing

There are no runtime dependencies to add, and the intent is to keep it that way: Node's standard library on the server, plain browser JavaScript in `public/`. Before sending a change, run `npm run test:all`. When you fix a defect, add a check to `scripts/regressions.test.mjs` that fails without the fix. Code style is the existing one: two-space indent, single quotes, comments that explain why rather than what.
