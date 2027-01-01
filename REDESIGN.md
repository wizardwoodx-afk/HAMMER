# Redesign: SelfImpulse desktop frontend (quality + maturity pass)

## Preserve (do not change without asking)
- Brand: SelfImpulse, Seed Sigil icon, existing `DESIGN.md` palette and 21 themes.
- Routes/IA: every existing module, shell pane, command-palette entry, CTA and form.
- Headings/semantics: existing information architecture; fix only skipped levels and labels.
- Copy voice: plain, sentence case, no fabricated metrics/quotes/certifications.
- Modes: Personal Space / Work Space switch stays in place; owner's non-negotiables in `.ui-craft/brief.md`.

## Scope
refresh — correctness, accessibility, responsiveness, token discipline and real-behaviour fixes over the existing round-eleven visual layer; no rebuild, no route removal.

## Direction
- Product: local-first desktop agent workspace where request → live activity → approval → delivery is the loudest path.
- Character: exact, restrained, tactile.
- World: instrument panel in a dim workroom; Moon black ground, one warm accent, mono tabular meta.
- Moments: composer instrument, Orbit pill, approval/verdict surfaces.
- Signature: GateMark + monospaced tabular meta + one premium composer.

## Tokens
- Spine: `src/renderer/src/app/globals.css` + `app/lib/themes.ts` (`--c-*`, `--t-*`, `--space-*`, `--r-*`, `--dur-*`).
- One accent `--c-brand`; warning/success/danger semantic tokens only; no raw palette literals.

## Gate log
- G1 scope: refresh — directed by owner ("fix the entire app completely... UI/UX laws", 2026-12-25).
- G2 direction: preserved from `DESIGN.md` / `.ui-craft/brief.md`.
- G3 ship: verified — typecheck OK, ESLint (renderer app) clean, full vitest suite
  green (1465 files, 17657 passed, 3 skipped), `verify:files` clean (0 unexplained),
  production build + `npm run pack` succeeded and the packaged app was relaunched,
  live Electron probe has zero console/page errors and keyboard focus stays visible
  on controls carrying `outline-none` utilities. Real fixes shipped:
  - solid-ink display/loader type (removed gradient-clipped text in `globals.css`/`lumen.css`),
  - keyboard focus indicator raised to 2px/78% contrast (the shared focus law),
  - `real-terminal.tsx` on token colors (no raw white/black),
  - heading hierarchy repairs in Proceeder, Security, Guide and engine reliability,
  - cursor glow no longer sits at `z-[9999]`; ElasticPop uses the calm curve,
  - markdown images lazy-loaded with intrinsic ratio, work-map tiles token-only
    shading, no raw reduced-motion media, honest "Unassigned" tile for retired agents
    that opens the roster instead of a dead agent detail.
  - second pass: deletion now asks first for automations, permission rules,
    context bundles and saved docs API keys (inline Keep / Confirm pair);
    implementation tables scroll horizontally instead of clipping on narrow windows;
    new schedule confirmation regression test.

## Detector
before: 154 flagged files (120 errors, 131 warnings) — ui-craft-detect v0.13.0
after: 150 flagged files (122 errors, 119 warnings) — ui-craft-detect v0.13.0
(the total stays flat because inline "Confirm delete" buttons trigger the same
destructive-button rule; real confirmation coverage increased and the clipped
implementation table finding dropped from 15 to 14)
Deferred/false positives (documented, not hidden):
- focus flags: the app centralises keyboard focus in one unlayered law in
  `globals.css`; per-control `outline-none` utilities are layered and lose to it.
- em-dash floods: counted comment dividers, not visible copy.
- "destructive" flags: most already show an inline confirm state (organizations,
  memory delete) or are reversible row removals.
- `transition-all` / `animate-bounce`: only appear in the motion contract test.
- wide tables: most sit inside `overflow-x-auto` wrappers; charts/markdown tables are bounded.
