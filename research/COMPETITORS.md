# Drafthouse vs. the field — November 2026

Sourced from vendor pages and third-party comparisons (links inline). Facts checked
2026-11-23. Drafthouse's position in one line: **the open-source, model-agnostic,
harness-agnostic studio with QA built into the loop** — nobody else in the field is
more than one of those.

## The market shape (what the tests say)

An 8-tool same-prompt shootout (superdesign.dev, Jun 2026) found that **first drafts
have converged** — v0, Lovable, Bolt, Stitch, Figma Make all produce a usable dark
dashboard from one prompt. The real differences now live *after* draft one:
iteration quality, design-system consistency across screens, editable output, and
exploration volume. That is exactly the axis Drafthouse is built on (interview →
directions → variants → gate → critic), which is the right race to be in.

Another 2026 survey (aiusecases.dev) notes: **"Best open-source: none — every tool
tracked for this job is closed source."** Drafthouse is the outlier: zero-dep Node,
vanilla JS, MIT-style freedom, data on your disk.

## Competitor-by-competitor

### Claude Design (Anthropic) — the original blueprint
- Now a template inside Claude on **every plan including Free**; the standalone
  claude.ai/design closes Dec 14, 2026 (support.claude.com).
- Strengths: Opus-class vision model; design systems imported from your codebase /
  GitHub / design files; comment + direct-edit + sliders (Drafthouse copied these
  deliberately); drag/resize/align; connectors (Canva, Adobe, Miro, Wix, HubSpot);
  exports PPTX/PDF/HTML; share links; mobile apps; `/design` in Claude Code;
  web-capture tool for importing your real site's look.
- Weaknesses (from Drafthouse's seat): Claude models only; your prompts and designs
  live on Anthropic's servers; closed source; no self-review loop exposed to the
  user; no harness story.
- Drafthouse deltas: any model (OpenAI-compatible), any harness (MCP/REST/adapters),
  local-first data, visible gate + critic pipeline, open source. Loses on: polish,
  connectors, mobile, drag/resize canvas editing, PPTX/PDF export, share links.

### Google Stitch (Labs)
- Free, daily credits; exports Figma **and** HTML/CSS (Tailwind); has MCP, SDK and
  CLI surfaces (sitepeel.dev, Nov 2026); Mar 2026 update added voice + infinite
  canvas (nxcode.io).
- Strengths: free, fast, Figma handoff, Google distribution.
- Weaknesses: experimental, limited iteration, Gemini-only, single-screen bias.
- Drafthouse deltas: real multi-turn refinement (Stitch is generate-then-tweak),
  design systems as hard constraints, self-review. Loses on: Figma export (roadmap:
  multi-artboard), zero cost (Drafthouse costs whatever your endpoint costs).

### v0 (Vercel)
- React/Next.js + Tailwind + shadcn/ui; 7 free messages/day, $30/mo; one-click
  Vercel deploy; API access.
- Strengths: production-grade component code, ecosystem pull.
- Weaknesses: React-only worldview, Vercel gravity, subscription-bound.
- Drafthouse deltas: framework-neutral standalone HTML (works anywhere, forever),
  bring-your-own-endpoint. Loses on: component-grade code output (different goal).

### Lovable / Bolt.new
- Full-stack app builders (React+Supabase / multi-framework in-browser IDE).
  Lovable 5 credits/day free, $25/mo; Bolt from ~$18–25/mo.
- Strengths: they ship working apps, not designs.
- Weaknesses: credit-hungry debugging loops; app scaffolding you may not want when
  the job is *design*.
- Drafthouse deltas: purer design intent (artifact types, taste rules, QA gate)
  vs. "it compiles" as the bar. Loses on: actually running software.

### Pen (pen.dev) — closest architectural cousin
- Studied in depth: research/PEN.md. Same three-door thesis (studio ⇄ harnesses ⇄
  endpoints); delegates the agent loop to official runtimes (claude-agent-sdk,
  codex-sdk, pi) — Drafthouse's adapter engine does the same via CLI data-specs.
- Closed source. Drafthouse's open, auditable take on the same idea is the delta.

### OpenDesign (open-source study, /tmp/od-study)
- The adapter data-spec pattern Drafthouse adopted comes from here. It is an agent
  *framework*, not a finished design studio: no interview, no gate/critic, no
  design systems, no canvas UX. Drafthouse = OpenDesign's transport layer +
  Claude Design's procedure.
- Deep dive: research/OPENDESIGN-COMPARE.md — door-by-door reckoning, their Design
  Jury QA loop (5 panelists, scored rounds), DESIGN.md interop opportunity, and a
  ranked borrow-list (lint pre-emit gate, SSRF guard, DESIGN.md, PDF export).

## Honest scorecard

| Dimension | Drafthouse | Claude Design | Stitch | v0 | Lovable/Bolt |
|---|---|---|---|---|---|
| Any model endpoint | ✅ | ❌ (Claude only) | ❌ (Gemini) | ❌ | ❌ |
| Any harness (MCP/REST/adapters) | ✅ 3 doors | partial (Claude Code) | MCP/SDK/CLI | API | ❌ |
| Open source, local data | ✅ | ❌ | ❌ | ❌ | ❌ |
| Interview-first flow | ✅ | ✅ | ❌ | ❌ | ❌ |
| Variants / exploration | ✅ (N takes) | ✅ | limited | ✅ | ❌ |
| Mechanical QA gate | ✅ visible | internal | ❌ | ❌ | ❌ |
| Self-review (vision critic) | ✅ optional | internal | ❌ | ❌ | ❌ |
| Design systems as constraints | ✅ | ✅ | ❌ | shadcn themes | ❌ |
| Comment / edit-text / sliders | ✅ | ✅ + drag/resize | ❌ | ✅ | ✅ |
| Export | HTML | PPTX/PDF/HTML | Figma+HTML | React/Next | full apps |
| Cost | your endpoint | Claude plan | free | $30/mo | $25/mo |

## What this says about the roadmap

1. **Multi-artboard + Figma-ish export** closes the biggest visible gap (Stitch owns
   Figma handoff; Claude Design owns multi-screen).
2. **Drag/resize/align on canvas** is Claude Design's moat for fine control — our
   comment/edit/sliders cover the same intent cheaper.
3. **Share links / hosted export** — deliberately not built (local-first is the
   positioning); a static-file bundle export is the compatible middle ground.
4. **First-draft convergence** means taste infrastructure (gate, critic, direction
   tags, skill) is the durable differentiator — keep investing there, not in
   prompt-to-UI raw quality.
5. **Openness is the moat nobody else has**: every tracked competitor is closed
   source and endpoint-locked. Say it loudly on the README's first screen.
