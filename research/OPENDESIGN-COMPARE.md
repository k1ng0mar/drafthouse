# Drafthouse vs. OpenDesign — deep comparison (Nov 2026)

OD source studied at /tmp/od-study (README, docs/agent-adapters.md,
docs/critique-theater.md, roadmap). OD is the closest open-source cousin and the
source of our adapter pattern — this doc is the honest feature-by-feature reckoning.

## What OD is

"Collaborative AI design agent workspace." Apache 2.0, ~100K GitHub stars. A pnpm
monorepo: Electron desktop (mac/win; Linux from source only), a daemon (SQLite:
projects/conversations/messages/tabs), a web app, a plugin marketplace (261 official
plugins + community "Bazaar"), OpenDesign Cloud (their own paid model service), and
a large content catalog: 100+ skills, 151 design-system packages, 5 visual
directions, 5 device frames. Also: HyperFrames video pipeline (HTML+GSAP → MP4 via
headless Chrome + FFmpeg), live data dashboards, PPTX/PDF export, Claude Design ZIP
import.

## Architecture

| | OpenDesign | Drafthouse |
|---|---|---|
| Footprint | monorepo, Electron + daemon + web, SQLite | one zero-dep Node file set + JSON on disk |
| Install | desktop download / run from source | `node server.js`, port 7749 |
| Data | SQLite DB | plain `data/` files, git-diffable |
| Cloud | OpenDesign Cloud (paid credits) | none by design |
| License | Apache 2.0 | open, self-hosted |

Drafthouse's whole codebase is ~3.8K lines; OD is a product company's output. The
comparison that matters is per-door, not per-KLOC.

## Door by door

**Door 2 (harness drives studio).** OD: `od mcp install <agent>` for 26 CLIs, one
command, plus a question form, 5-direction picker, todo progress in the agent loop.
Drafthouse: manual MCP config + `drafthouse_skill` on-demand manual; REST harness
API. OD's installer reach is far ahead; our skill-as-MCP-tool is a good idea OD
doesn't have (their skills are files, ours is served in-band).

**Door 3 (studio drives harness).** OD: 27 runtime definitions with structured
streaming, model discovery, cancellation, session resume; DeepSeek Harness as a
first-class native runtime. Drafthouse: data-spec adapters (claude/codex/opencode/
hermes/copilot/gemini) + generic detection, version probes, sandboxed spawn.
OD is ahead on protocol depth (resume, cancellation, streaming); Drafthouse is
ahead on containment: OD runs agents against the user's project dir; we git-init a
throwaway cwd, override `$PWD`, harvest files, and proved (via opencode's own
worktree DB) why that matters — an unsandboxed run wrote into studio source.

**Door 1 (endpoints).** OD: BYOK proxy per-provider routes with SSRF guard at the
daemon edge + OpenDesign Cloud. Drafthouse: one generic OpenAI-compatible gateway,
per-provider tokenParam, keys server-side. OD's SSRF guard is worth copying
(block internal/link-local/CGNAT targets in the gateway when baseUrl is
user-supplied — we currently accept anything).

## The QA loop — the most interesting difference

**OD: Design Jury (Critique Theater).** Five panelists (Designer, Critic, Brand,
Accessibility, Copy) score every emitted artifact across rounds; a composite must
clear a threshold or the run iterates; the user watches a live lane per panelist
with a score ticker. Designer is weighted 0 in v1 — aesthetics are not ship gates.
Plus an artifact lint API as a pre-emit gate.

**Drafthouse: gate + optional vision critic.** Mechanical checks (contrast,
overflow, placeholders — deterministic, no model needed) + one design-director
critique, optionally vision-based, one fix round, then ship or revert.

Verdict: OD's loop is heavier and more legible in-flight; ours is cheaper per run
(one critic call vs five panelists × N rounds) and our mechanical gate catches
things LLM judges rationalize (the vision critic caught invented metrics the HTML
critic missed — but contrast math needs no model). Worth borrowing: the *lint
pre-emit gate* (fail fast before the critic spends tokens) and the *multi-lens
split* — our single critic could become two cheap lenses (brief-compliance +
accessibility) without OD's full panel cost.

## Design systems

OD: `DESIGN.md` as a portable interop format, 151-package catalog, brand-backed
generation, tracking spec. Drafthouse: builtin + model-generated + CSS-import
systems injected as hard prompt constraints, plus 7 direction tags. OD's DESIGN.md
is becoming a de-facto interchange — **supporting DESIGN.md import/export is the
single highest-leverage interop move** (it also unlocks their 151-system catalog
and the Claude Design ZIP import path they built).

## Feature gaps, both directions

OD has, Drafthouse lacks: desktop app, share/collaboration, video artifacts, live
data dashboards, PPTX/PDF export, device frames, plugin marketplace, cloud model
service, session-resume adapters, DESIGN.md interop.

Drafthouse has, OD lacks (per their own roadmap): **complete comment-mode surgical
edits** (OD: "partially shipped; reliable targeted patching in progress"),
**AI-emitted tweaks panel** (OD: "not yet implemented" — our sliders exist today),
themes for the studio UI itself, vision critic on any provider, artifact variants
as first-class versions (A/B/C takes), harness-run sandboxing, multi-model
self-review.

## What to borrow (ranked by leverage)

1. **DESIGN.md import/export** — interop with OD's catalog + their Claude Design
   import path. Cheap: our token JSON maps cleanly.
2. **Artifact lint as pre-emit gate** — run the mechanical gate before the critic
   round; saves a fix cycle when contrast/placeholder fails are trivial.
3. **SSRF guard on user-supplied baseUrls** — block internal/link-local/CGNAT in
   the gateway.
4. **Adapter session resume + cancellation** — at least cancellation on user abort
   (done this pass); resume is a bigger lift, park it.
5. **PPTX/PDF export via headless render** — we already screenshot with
   playwright-core; a PDF export is one `page.pdf()` away.

## What not to copy

Marketplace, cloud service, Electron shell, SQLite, video pipeline. Each is a
company-scale commitment that dilutes the actual differentiator: a small,
auditable studio where taste infrastructure (interview → directions → variants →
gate → critic) runs on any model and any harness, with the user's data on their
own disk.
