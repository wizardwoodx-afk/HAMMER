# SelfImpulse frontend audit

Date: 2026-12-25
Branch: `frontend-premium-pass`
Scope: existing Electron + React renderer, production `out/renderer`, live Electron probes plus source review.

## 1. Inventory

### Routes and modules (40)
Home, Sessions, Inbox, Automations, Support, Desk, Agents, Organizations, Assemblers, Mission Control, Durable runs, Fleet, Apps, Goals, Review, Memory, Drive, Connected apps, Channels, Extensions, Computer, Browser, Proceeder, Analytics, Billing, FinOps, Security, Kernel, Accessibility, Docs, Spaces, Settings, Guide, What's new, Profile, Live, Checked work, Audit, People, Roadmap.

### Shell and floating surfaces
- Desktop sidebar (expanded, icon rail, resize handle, session list).
- Mobile navigation drawer (two levels: primary tabs + More places sheet).
- Top bar (window controls, search, notifications, account, approvals pill, theme picker at narrow widths).
- Orbit notification island (idle pill, note card, approval activity badge).
- Command palette (`Ctrl+K`), shortcuts overlay, cheat sheet, guided tour.
- Settings rail/search on desktop and horizontal section strip/search at narrow widths.
- Dialogs, sheets, popovers, dropdowns, confirm dialogs, model picker, permission picker.
- Module forms, filters, tables, empty/loading/error/retry states.

### Main user flows checked
- Launch and first paint (theme, motion mode, skip link).
- Navigate every module, including the mobile two-level drawer.
- Open and close the mobile drawer and command palette.
- Switch surfaces through the theme palette.
- Compose a message (empty, controls, mode/model/permission menus, send disabled state).
- Browse Drive, Extensions, Settings, FinOps, Agents, Organizations, Audit and Memory.
- Review baseline tests for async states, destructive confirmations and reduced motion.

## 2. Sweep evidence

- 40 modules visited at 390, 768, 1280 and 1920 px on the production build.
- Console/page errors: 0 across the sweeps.
- 1280 and 1920: no layout overflows or heading gaps found.
- 390: Home composer controls overflow (4 elements); Extensions cards overflow (48 elements); Settings mobile section strip scrolls intentionally inside its own overflow container; FinOps table scrolls inside `TableFrame`.
- 768: Drive toolbar overflows by 162 px (11 elements); Extensions two-column grid overflows (2 action chips); Settings desktop rail leaves too little content width and the default-model select overruns (4 elements).
- Theme probe: all six themes are registered; `color-scheme` follows the theme. No `theme-color` meta is shipped.
- Mobile drawer: opens as a dialog, locks body scroll, closes on Escape. Focus return is handled by the Radix sheet; retested after fixes with a real focused click.
- Static scan: no application `TODO/FIXME`, no `transition: all`, no clickable `div`s/`span`s, no native `alert/confirm/prompt`, no empty handlers. Focus is centralised by the unlayered global focus law.
- Motion scan: `materials.css` still animates layout properties for context map tiles and histogram bars; sidebar still transitions `width`.

## 3. Findings

| # | Location | Problem | Cause | Severity | Fix |
|---|---|---|---|---|---|
| 1 | Home composer bar at 390 px | Permission label, model picker and send button overlap and run past the viewport. | `.si-write-bar` is a non-wrapping flex row with a full permission label and a 200 px model cap. | High | Hide the permission word under `sm`, let the model picker shrink and truncate inside the available row, keep send fixed. |
| 2 | Drive local explorer toolbar at 768 px | Toolbar min-content forces the pane wider than the window; search and Open folder controls overrun. | Desktop search/filter and the text label appear at `sm` (640 px) even when the app sidebar leaves ~500 px. | High | Move desktop filter controls and Open folder label to `lg`; keep the full-width mobile search row below `lg`. |
| 3 | Extensions cards at 390 and 768 px | Cards overflow horizontally, up to ~2000 px at 390; action chips collide at 768. | Grid has no explicit single column below `sm` (auto column sizes to nowrap text) and forces two columns from `sm` while the pane is narrow. | High | Add `grid-cols-1` and only enable two columns from `lg` in both card grids. |
| 4 | Settings at 768 px | Desktop settings rail consumes most of the content pane; default model select extends past the viewport. | Rail switches on at `md` (768 px), while the workspace sidebar is still visible. | High | Keep the mobile search + section strip through `md`; show the rail from `lg`. Give row controls a safe max width. |
| 5 | Context map + histogram in session context pane | Layout properties (`left/top/width/height` and `height`) are animated. | Tile and bar styles transition box geometry. | Medium | Position tiles with transforms relative to their own box; animate bars with `transform: scaleY`; transition only transform/opacity. |
| 6 | Sidebar collapse | `width` is transitioned, forcing layout every frame. | Collapse uses `transition-[width]`. | Medium | Remove width transition; keep icons fixed and fade labels only. |
| 7 | App shell document metadata | No `theme-color` meta and it never follows theme changes. | `index.html` and `main.tsx` never publish the active canvas color. | Medium | Add the meta tag and sync it from the active theme's computed canvas. |
| 8 | Floating chrome | No `prefers-reduced-transparency` or `prefers-contrast` fallbacks. | Glass/backdrop effects are unconditional in CSS. | Medium | Add solid-background fallback for reduced transparency and a stronger border/focus fallback for high contrast. |
| 9 | Window close control | Hover uses raw `#C42B1C` and white. | Inline utility literals outside the token spine. | Low | Add a window-close token pair and consume it in the top bar. |
| 10 | Drawer safe areas | Mobile navigation sheet has no safe-area padding. | Sheet uses fixed 80vw sizing only. | Low | Add top/bottom safe-area padding to the sheet content. |

## 4. Scores (baseline, 0–4)

| Area | Score | Reason |
|---|---|---|
| Accessibility | 3 | Strong semantics, labels, skip link, global focus law, reduced-motion store, live regions. Gaps: touch targets below 44 px at narrow widths, no high-contrast/reduced-transparency fallbacks, theme metadata missing. |
| Performance | 3 | Mostly transform/opacity motion and no `transition: all`. Gaps: layout-animating context tiles, bars and sidebar width. |
| Theming | 3 | Six themes, token spine, contrast tests, `color-scheme` works. Gaps: no `theme-color`, raw window-control hover color, no reduced-transparency/contrast path. |
| Responsiveness | 2 | 1280/1920 clean, but four real overflow/overlap failures at 390/768 and no safe-area padding in the mobile sheet. |

## 5. Fix order

1. Broken layout/data-loss class: findings 1–4.
2. Missing states and resilience: focus return, safe areas, metadata, reduced transparency/contrast.
3. Design consistency: tokens, typography, contrast, motion findings 5–9.
4. Re-run full sweep, tests, build and package; record what remains.

## 6. Resolution and verification

All findings 1–10 were fixed. Additional layout-property animations found during the cleanup were converted to transforms or removed (view-tab thumb, chart bars, treemap plots, organization meter, confirmation countdown, progress bars, text-reveal track, live step markers, sidebar section reveals, skeleton signal, orbit pill).

Final verification was scoped to the shipped desktop application (`minWidth: 980`), per product decision:

- Production build at `1024x768` and `1280x900`: all 40 modules swept; no overflow, heading-gap, or document-width findings. `Sessions` is not exposed through the module launcher used by the probe, so that one navigation step reported `ok=false` without any page defect. Console/page errors: 0.
- Production build at `1920x1080`: key modules (`Home`, `Extensions`, `Settings`, `FinOps`, `Agents`, `Organizations`, `Audit`, `Memory`) clean; `Drive` probe navigation returned `ok=false` without a layout finding. Console/page errors: 0.
- Sidebar: fold to rail measured `244 -> 64` px, stored `selfimpulse:sidebar-collapsed:v1 = 1`, expand restored `244` px and stored `0`; computed transition duration is `0s` (no width animation).
- Themes: all six surfaces (`Graphite`, `Paper`, `AMOLED`, `Signature`, `Lagoon`, `Dune`) switched successfully; `meta[name="theme-color"]` matched the computed canvas color in every theme; `color-scheme` reported dark/light correctly; console errors: 0.
- Narrow-width (390/768) fixes were exercised during the initial regression pass: Home composer, Extensions cards, Drive toolbar and Settings model select no longer overflow. The narrow-width drawer/responsive paths remain as defensive hardening; the full narrow-width sweep was not repeated after verification was scoped to desktop.
- Static scans after cleanup: no transitions/animations on width, height, top, left, or `all`; no `scale(0)`; no `transition: all`; no raw window-close colors.
- `npm run typecheck`: OK.
- ESLint on changed renderer files: clean.
- `npm run verify:files`: 0 unexplained files.
- Vitest: 29 files / 200 tests (Phase 1 areas), 80 files / 591 tests (motion/shell/chart/module areas), and 7 files / 35 tests (view tabs, toast placement, context pane) all passed.
- `npm run build`: succeeded.
