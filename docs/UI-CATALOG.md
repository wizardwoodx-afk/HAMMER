# UI-CATALOG

**What this is:** the adoption map for the `selfimpulse-ui` v1.0.0 catalog into SelfImpulse's renderer. It decides which selfimpulse-ui families replace what, in what order, with what risk, and defines what "use it fully" means so the phrase cannot be read as "swap everything".

**Status:** in-repo and partially integrated. The `selfimpulse-ui` v2.0.0 tree lives at `src/renderer/src/selfimpulse-ui/`; integrated families are re-exported through `src/renderer/src/app/components/selfimpulse-ui-adapter/` behind the scoped `.si-ui-scope` CSS boundary. The verdicts below remain the map for what is not yet integrated. Owner: UI-CATALOG.

> **Integration update:** the bundled tree now carries the selfimpulse-ui v2.0.0 families as a superset of v1 (76 new UI families + 11 new charts), keeping the app's scoped `.si-ui-scope` CSS boundary and leaving the package's stores/lib/CSS unimported. EDAO and RSIRALS planes are integrated under `src/shared/edao` and `src/shared/rsirals`; the EDAO condition DSL runs in trigger admission (`src/main/triggers/condition.ts`) and the RSIRALS injection patterns run in the gateway output sanitizer (`src/main/selfimpulse/trust/untrustedOutput.ts`). See `docs/RESEARCH-INTEGRATION.md`.
>
> **Cleanup update (2026-12-25):** the bundled catalog still ships every family under `src/renderer/src/selfimpulse-ui/`, but the app's adapter layer now keeps only the live adapters (`badge`, `empty`, `message`, `tool-card`, `trace`, `token-meter`, `scope`, `layer-root`). The 20 adapters that had no app importers (and their tests, plus `forms/field-frame.tsx` and `forms/validation.ts`) were archived; `ui/toggle-group.tsx` and `selfimpulse-ui/shared/types.ts` were also archived as unreferenced. Verdicts below that say ADOPT describe catalog availability, not an active app import.

---

## 0. Method and source roots

Two source trees were read for this map:

| Root | Path | What it is |
|---|---|---|
| **APP** | `D:\selfimpulse\source` | The shipping Electron + React 19 desktop app (this repo). |
| **SELFIMPULSE** | `C:\Users\HARSHEN\AppData\Local\Temp\selfimpulse\selfimpulse-ui\selfimpulse-ui` | The owner's `selfimpulse-ui` v1.0.0 component catalog, extracted source-first. |

**What was actually read (not inferred):**

- APP: `AGENTS.md`, `package.json`, `vitest.config.mts`, `src/renderer/src/styles.css`, `app/globals.css`, `app/scale.css`, `app/main.tsx`, `app/lib/themes.ts` (via grep), `app/lib/roving-tabs.ts`, `ui/button.tsx`, `ui/dialog.tsx`, `ui/command.tsx`, `ui/sonner.tsx`, `ui/icons.tsx`, `primitives/index.ts`, `primitives/copy-button.tsx`, `data/data-table.tsx`, `markdown/markdown-renderer.tsx`, `markdown/code-block.tsx`, `conversation/index.ts`, `agent-ui/gallery.tsx`, `blobatar/hash.ts`, `os/primitives/index.tsx`, `os/shell/index.ts`, `os/shell/os-shell.tsx`, `os/shell/app-sidebar.tsx`, `os/shell/status-bar.tsx`, `os/shell/theme-picker.tsx`, `os/modules/home/composer.tsx`, `charts/index.ts`, `loaders/index.ts`, `transitions/index.ts`, `a11y.test.ts`.
- SELFIMPULSE: `README.md`, `MANIFEST.md`, `CONVENTIONS.md`, `package.json`, `styles/global.css`, `design/types.ts`, `design/css-vars.ts`, `themes/builder.ts`, `_shared/a11y.ts`, `primitives/button.tsx`, and these `ui/` families: accordion, agent-status, attachment, avatar, badge, blobatar (engine), code-block, combobox, command, data-table, dialog, direction, empty, field, agent-ui (+registry), glimpse, hitl-approval, hover-card, input-group, message, message-scroller, progress, questionnaire, radio-group, sidebar, slider, snippet, status, tabs, theme-switcher, thinking, toast, tool-card, trace; plus `charts/index.ts`, `charts/chart-frame.tsx`, `loaders/index.ts`, `effects/index.ts`, `composer/composer.tsx`, `shell/app-shell.tsx`; plus the directory inventory of `hooks/`, `stores/`, `physics/`, `lib/`, `themes/`, `design/`, `styles/`.

**Verdict vocabulary used below:**

| Verdict | Meaning |
|---|---|
| **ADOPT** | Bring selfimpulse-ui's family in as the app's one implementation. |
| **KEEP** | Keep the app's implementation; do not import selfimpulse-ui's. |
| **MERGE** | Take named parts from selfimpulse-ui into the app's implementation (or vice versa), not the whole family. |
| **DROP** | Do not bring it in; no product need or actively harmful duplication. |

A family with no app counterpart is not automatically ADOPT: a missing component is only worth adopting if a real screen needs it (see §3).

**Integration note (current):** the catalog lives at `src/renderer/src/selfimpulse-ui/` and is imported through the `@renderer/selfimpulse-ui/...` alias. App code consumes it through `src/renderer/src/app/components/selfimpulse-ui-adapter/` (adapters keep the app's exports and prop shapes while rendering the bundled family). The `@/` alias resolves to `src/renderer/src/app` (`APP vitest.config.mts`). The package's global stylesheet, theme registry and stores are not loaded; components render inside the `.si-ui-scope` boundary (see `selfimpulse-ui-adapter/scope.tsx`).

---

## 1. Inventory

### 1.1 selfimpulse-ui

Census from `SELFIMPULSE MANIFEST.md` (machine-measured, not hand-written): **473 source files**, **61,220 LOC**, **82 component families** in `ui/`, **454 exported React components/hooks/utilities**, **1,316 tests across 150 test files** (vitest reports 1,314). Gates: `tsc --noEmit` 0 errors; `vitest run` 150/150 files green.

**Catalog groups** (from `SELFIMPULSE README.md`):

| Domain | Families |
|---|---|
| Foundations | button-group · card · item · separator · skeleton · kbd · label · typography · aspect-ratio · empty · spinner-family loaders |
| Overlays | dialog · alert-dialog · popover · hover-card · drawer · sheet · dropdown-menu · context-menu · marker (tooltip) · command (⌘K) · menubar · navigation-menu · toast |
| Forms | field · input · input-group · input-otp · textarea · checkbox · radio-group · switch · slider · toggle · toggle-group · select · combobox · native-select · date-picker · calendar · questionnaire · rating · tags · dropzone |
| Data display | table · data-table · pagination · scroll-area · resizable · tree · tabs · accordion · collapsible · carousel · breadcrumb · code-block · avatar · badge · bubble · marker · relative-time · status |
| SelfImpulse display | announcement · marquee · counter · snippet · copy-button · credit-card · theme-switcher · glimpse · direction (RTL) |
| Agent & Agent UI | message · message-scroller · trace · tool-card · hitl-approval · agent-status · thinking · agent-ui · attachment · composer |
| Identity | blobatar |
| Charts | 17: line · area · bar · stacked-bar · donut · radar · gauge · scatter · bubble · funnel · boxplot · candlestick · heatwave · leaderboard · treemap · waffle · activity-heatmap |
| Motion & effects | ink transitions · 3D surfaces · aurora/glass effects · 16 loaders |

**Support domains** (from `SELFIMPULSE MANIFEST.md` and directory inventory):

| Domain | Content |
|---|---|
| `_shared/` | `a11y.ts` (focus trap, roving tabindex, typeahead), `layer.tsx`, `overlay.tsx`, `popper.ts`, `variant.ts` — the overlay/a11y engine every selfimpulse-ui overlay reuses (`SELFIMPULSE src/renderer/components/_shared/a11y.ts`). |
| `primitives/` | button, chip, spinner, surface, tooltip, typography (`SELFIMPULSE src/renderer/components/primitives/index.ts`). |
| `icons/` | House `makeIcon` engine, 173 exports (`SELFIMPULSE MANIFEST.md`). No icon package. |
| `charts/` | 17 chart components + `chart-frame.tsx` + `charts-math` (pure, exported math) (`SELFIMPULSE src/renderer/components/charts/index.ts`). |
| `loaders/` | 16 loaders + `LiveBadge` (`SELFIMPULSE src/renderer/components/loaders/index.ts`). |
| `effects/` | aurora/glass surfaces, 3D surfaces, transitions, ink transition (`SELFIMPULSE src/renderer/components/effects/index.ts`). |
| `composer/` | Composer pill, live status, run hooks (`SELFIMPULSE src/renderer/components/composer/composer.tsx`). |
| `shell/` | AppShell, console view, shortcuts overlay, gallery/insights/sessions/settings/theme-lab views (`SELFIMPULSE src/renderer/components/shell/app-shell.tsx`). |
| `design/` + `themes/` | `ThemeTokens` contract (`SELFIMPULSE src/renderer/design/types.ts`), 8 themes derived from a seed through one builder (`SELFIMPULSE src/renderer/themes/builder.ts`), CSS-variable compilation (`SELFIMPULSE src/renderer/design/css-vars.ts`). |
| `hooks/` | 24 hooks with co-located tests (controllable state, disclosure, hover intent, scroll info, hotkeys, …) (`SELFIMPULSE src/renderer/hooks/`). |
| `physics/` | Pure math: color, easing, format, math, measure, rng, spring, ticks (`SELFIMPULSE src/renderer/physics/`). |
| `stores/` | 6 zustand stores: activity, commands, notifications, run, sessions, theme (`SELFIMPULSE src/renderer/stores/`). |
| `styles/` | `fonts.css`, `global.css` (`@theme inline` bridge from `--si-*` to Tailwind utilities) (`SELFIMPULSE src/renderer/styles/global.css`). |

Si's stack: React 19, TypeScript 5.9 strict, Tailwind 4 (peer), framer-motion `^15.0.3`, zustand `^5.1.0`, zod `^4.6.7`; no Radix, no icon library, no chart library, no clsx (`SELFIMPULSE package.json`).

### 1.2 Main app renderer

The renderer's component root is `APP src/renderer/src/app/components/` (17 directories at top level: `agent-ui`, `animations`, `blobatar`, `charts`, `chat`, `command`, `diff`, `forms`, `lab`, `loaders`, `markdown`, `observability`, `os`, `selfimpulse-ui-adapter`, `skeletons`, `transitions`, `ui`). Roles, from the directory inventory plus the files read:

| Directory | Role |
|---|---|
| `ui/` | shadcn/Radix base vocabulary: alert-dialog, button, chart, checkbox, collapsible, command (cmdk), dialog, dropdown-menu, icons (HugeIcons bridge), input, popover, select, sheet, sonner (toast), switch, table, textarea, toggle, tooltip (`APP src/renderer/src/app/components/ui/`). `toggle-group` was archived on 2026-12-25. |
| `forms/` | form state and the typed field set (`APP src/renderer/src/app/components/forms/`). `field-frame.tsx` and `validation.ts` were archived on 2026-12-25 when the unused `field` adapter retired. |
| `charts/` | Chart renderers and helpers (`APP src/renderer/src/app/components/charts/index.ts`). |
| `loaders/` + `skeletons/` | Loopable loaders with a shared spin phase and clock, plus page-shaped skeletons (`APP src/renderer/src/app/components/loaders/index.ts`, `.../skeletons/`). |
| `markdown/` | react-markdown pipeline, streaming markdown, code-block, table block (`APP src/renderer/src/app/components/markdown/markdown-renderer.tsx`, `.../code-block.tsx`). |
| `chat/` | Chat-thread and activity surfaces (`APP src/renderer/src/app/components/chat/`). |
| `agent-ui/` | Agent interface patterns: context meter, sources list, trace, test results, gallery (`APP src/renderer/src/app/components/agent-ui/`). |
| `observability/` | Agent timeline, execution views, log surface, span/trace views (`APP src/renderer/src/app/components/observability/`). |
| `os/` | The desktop OS layer: `shell/` (OsShell, sidebar, top bar, module outlet, status bar, theme picker, workspaces, notifications), `windows/`, `overlays/` (boot ceremony, search palette, cheat sheet, tour), `modules/` (38 product modules: activity, agents, analytics, apps, assemblers, audit, billing, browser, channels, computer, connectors, desk, docs, drive, enterprise, extensions, goals, guide, home, inbox, live, memory, people, proceeder, profile, proof, review, roadmap, schedule, security, session, sessions, settings, sovereign, spaces, support, whatsnew), and `primitives/`. |
| `selfimpulse-ui-adapter/` | Live `.si-ui-scope` adapters: `badge`, `empty`, `message`, `tool-card`, `trace`, `token-meter`, `scope`, `layer-root`, plus 20 adapters archived on 2026-12-25 because the app had no importers for them. |
| `diff/`, `blobatar/`, `lab/`, `command/` | Product-specific surfaces. |
| `animations/` + `transitions/` | Ambient effect components and craft-level transition primitives with an easing law (`APP src/renderer/src/app/components/transitions/index.ts`). |

**Test baseline:** the app runs two vitest projects (`main` on node, `renderer` on happy-dom) from `APP vitest.config.mts`. Counting `it(`/`test(` across `src/**` finds **≈17,731 cases in 1,560 test files** (measured at time of writing) - the "18k passing tests" baseline this map must not break. The renderer project includes `src/renderer/**/*.test.tsx`, so any selfimpulse-ui tests would join it automatically if placed under `src/renderer/` (`APP vitest.config.mts`).

---

## 2. Mapping table

Rows are selfimpulse-ui families; "app equivalent" is the nearest existing thing in APP (verified by search/read). Reasons are one line; contested families get a full best-of note in §2.6.

### 2.1 Foundations & display atoms

| selfimpulse-ui family | app equivalent | Verdict | Reason |
|---|---|---|---|
| `card` | none as a family | **ADOPT** | No card family exists; os modules compose raw divs. |
| `item` | none | **ADOPT** | Generic list-row primitive; fills a real gap under settings/inbox lists. |
| `separator` | none (raw `<hr>`/borders) | **ADOPT** | Trivial, zero-risk leaf. |
| `kbd` | `primitives/kbd.tsx` | **KEEP** | App already owns a kbd primitive. |
| `label` | none | **ADOPT** | No label family; selfimpulse-ui's wires `htmlFor` through `Field`. |
| `typography` | type scale in `styles.css` (`--t-*`) | **ADOPT** | The app has tokens but no typography components; selfimpulse-ui's `Typography` consumes them as a family. |
| `aspect-ratio` | none | **ADOPT** | Tiny utility; needed by media/artifact previews. |
| `empty` | `os/primitives` `EmptyState` | **MERGE** | Both exist; keep the app's `actionLabel/onAction/size` API, take selfimpulse-ui's dashed-frame visual (see §2.6). |
| `skeleton` | `loaders/motion-loaders.tsx` + `skeletons/` | **KEEP** | The app has a far larger skeleton suite than selfimpulse-ui's one family. |
| `button-group` | `primitives/button-group.tsx` | **KEEP** | App already has it. |
| `collapsible` | `ui/collapsible.tsx` (Radix) | **KEEP** | Radix-backed and in use. |
| `accordion` | none (Radix package installed, never imported) | **ADOPT** | No wrapper exists; selfimpulse-ui's implements the full WAI-ARIA accordion contract (`SELFIMPULSE src/renderer/components/ui/accordion/accordion.tsx`). |
| `tabs` | none (only `app/lib/roving-tabs.ts` keyboard helper) | **ADOPT** | The app has the keyboard hook but no Tabs family; selfimpulse-ui's adds the sliding `layoutId` indicator (`SELFIMPULSE src/renderer/components/ui/tabs/tabs.tsx`). |
| `marquee` | `animations/marquee.tsx` | **KEEP** | App already has one. |
| `counter` | `animations/number-ticker.tsx` | **MERGE** | Both count numbers; selfimpulse-ui's adds thousands formatting (`1.2k`, `10k+`), app's is spring-driven. |
| `status` | status dots inline in `os/shell/status-bar.tsx` | **ADOPT** | App has ad-hoc dots, no reusable tone+label atoms. |
| `relative-time` | `timeAgo` in `os/primitives` | **MERGE** | Keep app's formatter, take selfimpulse-ui's live-ticking wrapper only if it adds it. |

### 2.2 Forms

| selfimpulse-ui family | app equivalent | Verdict | Reason |
|---|---|---|---|
| `field` | `forms/field-frame.tsx` + `form-state.tsx` | **MERGE** | Si's Field owns id/hint/error wiring via context (`SELFIMPULSE src/renderer/components/ui/field/field.tsx`); port `useField` onto the app's field frame rather than replacing it. |
| `input` | `ui/input.tsx` | **KEEP** | Base primitive already in use (27 non-test imports). |
| `input-group` | none | **ADOPT** | Composite prefix/suffix/action field (`SELFIMPULSE src/renderer/components/ui/input-group/input-group.tsx`); the app's URL/unit inputs are hand-assembled. |
| `input-otp` | `primitives/otp-input.tsx` | **KEEP** | App already has an OTP input. |
| `textarea` | `ui/textarea.tsx` | **KEEP** | In use (11 non-test imports). |
| `checkbox` | `ui/checkbox.tsx` (Radix) | **KEEP** | Radix-backed, in use. |
| `radio-group` | none | **ADOPT** | No radio group exists; selfimpulse-ui's is a full WAI-ARIA group with committed selection on arrows (`SELFIMPULSE src/renderer/components/ui/radio-group/radio-group.tsx`). |
| `switch` | `ui/switch.tsx` (Radix) | **KEEP** | In use (19 non-test imports). |
| `slider` | `forms/slider-field.tsx` only | **ADOPT** | No standalone slider; selfimpulse-ui's is a re-skinned native range (`SELFIMPULSE src/renderer/components/ui/slider/slider.tsx`). |
| `toggle` | `ui/toggle.tsx` | **KEEP** | Radix-backed, in use. `toggle-group` was unreferenced and archived on 2026-12-25. |
| `select` | `ui/select.tsx` (Radix) | **KEEP** | In use (21 non-test imports). |
| `combobox` | none | **ADOPT** | Real gap; selfimpulse-ui's keeps the WAI-ARIA combobox contract with filtered-list enter (`SELFIMPULSE src/renderer/components/ui/combobox/combobox.tsx`). |
| `native-select` | none | **ADOPT** | Lightweight select for dense settings rows. |
| `date-picker` / `calendar` | `primitives/date-picker.tsx`, `forms/calendar.ts` (react-day-picker) | **KEEP** | App's is already integrated with date-fns and the calendar module. |
| `questionnaire` | none | **ADOPT** | Structured agent intake over house controls (`SELFIMPULSE src/renderer/components/ui/questionnaire/questionnaire.tsx`); no app equivalent. |
| `rating` | `primitives/rating-stars.tsx` | **KEEP** | App already has rating. |
| `tags` | none | **ADOPT** | Tag input/display is missing; used by memory and settings surfaces. |
| `dropzone` | `primitives/file-upload-dropzone.tsx` | **KEEP** | App already has a dropzone. |

### 2.3 Overlays & navigation

| selfimpulse-ui family | app equivalent | Verdict | Reason |
|---|---|---|---|
| `dialog` | `ui/dialog.tsx` (Radix) | **KEEP** | Radix handles focus/aria; selfimpulse-ui's hand-rolled trap would be a second modal engine (see §2.6). |
| `alert-dialog` | `ui/alert-dialog.tsx` (Radix) | **KEEP** | In use (8 non-test imports). |
| `popover` | `ui/popover.tsx` (Radix) | **KEEP** | In use (9 non-test imports). |
| `hover-card` | none | **ADOPT** | No hover preview exists; selfimpulse-ui's has hover-intent + touch suppression (`SELFIMPULSE src/renderer/components/ui/hover-card/hover-card.tsx`). |
| `drawer` | `ui/sheet.tsx` covers side panels; `vaul` is installed but unwrapped | **ADOPT** | Bottom-sheet drawer is genuinely missing; adopting selfimpulse-ui's avoids a third overlay library. |
| `sheet` | `ui/sheet.tsx` (Radix Dialog) | **KEEP** | In use by the shell and modules. |
| `dropdown-menu` | `ui/dropdown-menu.tsx` (Radix) | **KEEP** | In use (16 non-test imports). |
| `context-menu` | one module-local `os/modules/agents/context-menu.tsx` | **ADOPT** | No generic context menu; selfimpulse-ui's is the shared family. |
| `marker` | none | **ADOPT** | Text highlight/marker used by command matching; small leaf. |
| `command` | `ui/command.tsx` (cmdk) + search palette | **KEEP** | In use by the OS search palette; see §2.6 for merge notes. |
| `menubar` | `primitives/menu-bar.tsx` | **KEEP** | App already has a menubar-shaped primitive. |
| `navigation-menu` | none | **DROP** | The desktop shell navigates via the sidebar/rail, not a top navigation menu; no screen needs it. |
| `toast` | `ui/sonner.tsx` (sonner) | **KEEP** | Sonner is deeply integrated with composer clearance and the toast law (§2.6). |
| `direction` | none | **ADOPT** | The app has no RTL support; selfimpulse-ui's provider + toggle is the cheap i18n win (`SELFIMPULSE src/renderer/components/ui/direction/direction.tsx`). |

### 2.4 Data display

| selfimpulse-ui family | app equivalent | Verdict | Reason |
|---|---|---|---|
| `table` | `ui/table.tsx` | **KEEP** | Base table already in use. |
| `data-table` | `data/data-table.tsx` + `use-table.ts` + `table-kit/` | **KEEP** | App's engine (filter AST, grouping, multi-sort, row window) is far deeper than selfimpulse-ui's typed columns; port selfimpulse-ui's `aria-sort`/`th scope` semantics (§2.6). |
| `pagination` | `primitives/pagination.tsx` | **KEEP** | App already has it. |
| `scroll-area` | `primitives/scroll-area.tsx` | **KEEP** | App already has it. |
| `resizable` | `primitives/resizable-handle.tsx` + react-resizable-panels | **KEEP** | App has the library-backed path. |
| `tree` | `observability/file-tree-explorer.tsx`, `json-tree-inspector.tsx` (product-specific) | **ADOPT** | No generic WAI-ARIA tree; selfimpulse-ui's has full `aria-level/setsize/posinset` and distinct expand vs select (`SELFIMPULSE src/renderer/components/ui/tree/tree.tsx`). |
| `breadcrumb` | none | **ADOPT** | Used by session lineage and module headers; no family exists. |
| `code-block` | `markdown/code-block.tsx` (Prism) | **KEEP** | App's has lazy grammars and a wrap toggle; selfimpulse-ui's local tokenizer is weaker (see §2.6). |
| `avatar` | module-local `os/modules/agents/avatar.tsx` only | **ADOPT** | No shared avatar family; selfimpulse-ui's adds deterministic tone + group stacking (`SELFIMPULSE src/renderer/components/ui/avatar/avatar.tsx`). |
| `badge` | none | **ADOPT** | Missing everywhere; selfimpulse-ui's has semantic variants + counter formatting (`SELFIMPULSE src/renderer/components/ui/badge/badge.tsx`). |
| `bubble` | none | **DROP** | Si `message` already covers transcript shapes; two bubble systems would diverge. |
| `carousel` | `primitives/carousel.tsx` (embla) | **KEEP** | App has the library-backed carousel. |

### 2.5 SelfImpulse display

| selfimpulse-ui family | app equivalent | Verdict | Reason |
|---|---|---|---|
| `announcement` | none | **ADOPT** | Dismissible announcement bar for "what's new"; no app equivalent. |
| `snippet` | none | **ADOPT** | Install/command snippet with tabbed package managers (`SELFIMPULSE src/renderer/components/ui/snippet/snippet.tsx`). |
| `copy-button` | `primitives/copy-button.tsx` | **KEEP** | App's has clipboard fallback + live region. |
| `credit-card` | none | **DROP** | Visual credit-card display has no product surface; billing module does not render card faces. |
| `theme-switcher` | `os/shell/theme-picker.tsx` | **KEEP** | App's picker is richer (families, swatches, cycle) and wired to 22 themes. |
| `glimpse` | none | **ADOPT** | Inline link preview card (`SELFIMPULSE src/renderer/components/ui/glimpse/glimpse.tsx`); useful in docs and citations. |

### 2.6 Agent & Agent UI

| selfimpulse-ui family | app equivalent | Verdict | Reason |
|---|---|---|---|
| `message` | none generic (conversation/ has thread controls, not a message primitive) | **ADOPT** | Four transcript voices + tool column (`SELFIMPULSE src/renderer/components/ui/message/message.tsx`); nothing equivalent exists. |
| `message-scroller` | none generic | **ADOPT** | Telemetry-gated auto-follow + jump-to-latest (`SELFIMPULSE src/renderer/components/ui/message-scroller/message-scroller.tsx`); the app's session thread has its own scroll logic but no reusable viewport. |
| `thinking` | `skeletons/ThinkingSkeleton.tsx` | **ADOPT** | Si's is a live reasoning indicator with a polite live region (`SELFIMPULSE src/renderer/components/ui/thinking/thinking.tsx`); app's is a static skeleton. |
| `agent-status` | `os/shell/status-bar.tsx`, `activity-pill.tsx` | **ADOPT** | Si's is a reusable run-state strip with a fixed state machine and ticking clock (`SELFIMPULSE src/renderer/components/ui/agent-status/agent-status.tsx`); app's is shell-specific. |
| `tool-card` | `observability/mcp-invocation-card.tsx`, `terminal-block.tsx`, activity feed | **MERGE** | Si's generic tool chrome (header strip, disclosure, cancel-outside-toggle) complements the app's domain cards (`SELFIMPULSE src/renderer/components/ui/tool-card/tool-card.tsx`); do not replace the domain cards. |
| `trace` | `observability/trace-waterfall.tsx`, `agent-timeline.tsx`, `span-tree.tsx` | **MERGE** | Si's Trace is a simple span timeline with nested groups; the app's waterfall/span views are richer for real telemetry. Use selfimpulse-ui's where a lightweight inline trace is enough. |
| `hitl-approval` | `conversation/ask-user-question-card.tsx`, `plan-approval-sheet.tsx` | **MERGE** | Si's approve/reject + note keyboard contract (Enter approves, Escape rejects, pending double-send gate) is worth porting into the app's approval surfaces (`SELFIMPULSE src/renderer/components/ui/hitl-approval/hitl-approval.tsx`). |
| `agent-ui` | `artifacts/` viewers only; no agent-action registry | **ADOPT** | The highest-value gap: `defineAgentAction` + `AgentUiRenderer` + `ToolFallback` lets tool calls render real components (`SELFIMPULSE src/renderer/components/ui/agent-ui/agent-ui.tsx`, `.../registry.ts`). The app renders artifacts, not live tool-call UI. |
| `attachment` | `motion/ComposerAttachments.tsx` (product-bound) | **ADOPT** | Reusable file chip with kind inference + progress (`SELFIMPULSE src/renderer/components/ui/attachment/attachment.tsx`); the app's is welded to the composer. |
| `composer` | `os/modules/home/composer.tsx`, `session-composer.tsx` | **KEEP** | The app's composer is wired to engines, agents, models, permissions, attachments and stores; selfimpulse-ui's binds to selfimpulse-ui's own zustand run store (`SELFIMPULSE src/renderer/components/composer/composer.tsx`). Adopt only its attachment chip and live-status vocabulary. |

### 2.7 Identity, charts, motion, loaders, shell

| selfimpulse-ui domain | app equivalent | Verdict | Reason |
|---|---|---|---|
| `blobatar` | `blobatar/` (hash, traits, render, expression, morph, styles) | **KEEP** | selfimpulse-ui uses xmur3/sfc32 (`SELFIMPULSE src/renderer/components/ui/blobatar/engine.ts`) while the app uses a streaming murmur3 finalizer (`APP src/renderer/src/app/components/blobatar/hash.ts`). Swapping the engine re-rolls every agent's face - a breaking identity change. Optionally adopt selfimpulse-ui's mood/face layer later. |
| `charts` (17) | `charts/` (45 modules, 40+ renderers) | **MERGE** | The app's set is larger (sankey, sunburst, icicle, gantt, waterfall, context treemap). Adopt only selfimpulse-ui types the app lacks: `boxplot-chart`, `leaderboard-chart`, `heatwave-chart` (`SELFIMPULSE src/renderer/components/charts/index.ts`). |
| `loaders` (16) | `loaders/` (33+) | **KEEP** | The app has more loaders and a shared clock/spin phase (`APP src/renderer/src/app/components/loaders/index.ts`). |
| `effects` (aurora, glass, 3D, transitions, ink) | `animations/` + `transitions/` (21 primitives) | **MERGE** | The app's transition vocabulary is larger (`APP src/renderer/src/app/components/transitions/index.ts`); selfimpulse-ui's `InkTransitionLayer` (theme morph from a point) is the one genuinely different idea (`SELFIMPULSE src/renderer/components/effects/index.ts`). |
| `shell` | `os/shell/` (OsShell, sidebar, top bar, status bar, overlays) | **KEEP** | The app shell is wired to stores, windows, boot ceremony and workspaces (`APP src/renderer/src/app/components/os/shell/os-shell.tsx`); selfimpulse-ui's AppShell is a gallery shell bound to selfimpulse-ui's own stores (`SELFIMPULSE src/renderer/components/shell/app-shell.tsx`). |
| `sidebar` | `os/shell/app-sidebar.tsx` | **KEEP** | App's is product-wired; port selfimpulse-ui's collapsed-label fade technique if desired (`SELFIMPULSE src/renderer/components/ui/sidebar/sidebar.tsx`). |

### 2.8 Support domains & design system

| selfimpulse-ui domain | app equivalent | Verdict | Reason |
|---|---|---|---|
| `primitives/` (button, chip, spinner, surface, tooltip, typography) | `ui/button.tsx`, `ui/tooltip.tsx`, `os/primitives/` | **MERGE** | Keep the app's Radix-backed Button/Dialog base; port selfimpulse-ui's loading/`aria-busy` and press physics (`SELFIMPULSE src/renderer/components/primitives/button.tsx` vs `APP src/renderer/src/app/components/ui/button.tsx`). |
| `_shared/a11y` | Radix focus management + `APP src/renderer/src/a11y.test.ts` | **MERGE (bounded)** | Si's hand-built trap (`SELFIMPULSE src/renderer/components/_shared/a11y.ts`) is good, but it must never run inside a Radix overlay (two traps). Use it only in selfimpulse-ui-native overlays that are not nested in Radix trees. |
| `icons` | `ui/icons.tsx` (HugeIcons bridge) | **KEEP (isolated)** | Two icon engines; selfimpulse-ui icons stay inside selfimpulse-ui components, app icons stay in app surfaces (`APP src/renderer/src/app/components/ui/icons.tsx`). |
| `design/`, `themes/`, `stores/` | app tokens (`styles.css`, `globals.css`), 22 themes (`app/lib/themes.ts`), app zustand stores (`app/lib/stores`) | **KEEP** | Do not adopt selfimpulse-ui's theme registry or stores; retarget selfimpulse-ui components to app tokens (§5). |
| `physics/` | app `lib/utils.ts` etc. | **MERGE** | Pure math (color, easing, rng, spring) is safe to reuse where the app lacks it. |
| `docs/` | n/a | **DROP** | Dev-only gallery pages; not shipped (`SELFIMPULSE src/renderer/components/docs/`). |

---

## 3. What the app lacks and selfimpulse-ui has - ranked gap list

Ranked by expected use in real screens (shell, session thread, settings, modules), not by catalog order.

### Tier A - highest value (used by the most real screens)

1. **`agent-ui`** (registry + renderer + fallback). Every agent tool call in the session thread and coworker runs could render a live component; today the app only has artifact viewers (`APP src/renderer/src/app/components/artifacts/`). This is the single largest capability gap.
2. **`message` + `message-scroller` + `thinking` + `agent-status`**. The transcript primitives: four message voices, a viewport that never yanks a back-reading user, a reasoning indicator with a live region, and a run-state strip with a ticking clock (`SELFIMPULSE src/renderer/components/ui/message/message.tsx`, `.../message-scroller/message-scroller.tsx`, `.../thinking/thinking.tsx`, `.../agent-status/agent-status.tsx`). The session view spreads these concerns across `conversation/`, `skeletons/` and shell widgets today (`APP src/renderer/src/app/components/conversation/index.ts`).
3. **`tabs` + `accordion` + `separator` + `label` + `badge` + `avatar` + `progress` + `radio-group` + `slider`**. Foundational chrome that settings panels, module pages, inspectors and forms all need; the app has no family for any of them (verified: no `export (const|function) <Name>` in the renderer for these).
4. **`combobox`**. Filterable pickers appear in model/agent/tool pickers; the app has none (`SELFIMPULSE src/renderer/components/ui/combobox/combobox.tsx`).
5. **`tool-card` + `trace` + `hitl-approval`**. Generic tool chrome, inline traces and the approval-with-note keyboard contract for approval gates (`SELFIMPULSE src/renderer/components/ui/tool-card/tool-card.tsx`, `.../trace/trace.tsx`, `.../hitl-approval/hitl-approval.tsx`).

### Tier B - strong value (specific screens)

6. **`field` + `input-group` + `tags` + `questionnaire`**. Form architecture and structured agent intake (`SELFIMPULSE src/renderer/components/ui/field/field.tsx`, `.../input-group/input-group.tsx`, `.../questionnaire/questionnaire.tsx`).
7. **`tree` + `context-menu` + `drawer` + `hover-card` + `breadcrumb`**. Navigation/disclosure surfaces (`SELFIMPULSE src/renderer/components/ui/tree/tree.tsx`, `.../hover-card/hover-card.tsx`).
8. **`attachment` + `glimpse`**. Composer chips and inline previews (`SELFIMPULSE src/renderer/components/ui/attachment/attachment.tsx`, `.../glimpse/glimpse.tsx`).
9. **`direction`**. RTL support is entirely absent from the app (`SELFIMPULSE src/renderer/components/ui/direction/direction.tsx`).

### Tier C - nice to have (few screens)

10. **`announcement` + `snippet` + `counter` + `status` + `relative-time` + `item` + `aspect-ratio` + `typography`**. Display atoms that improve consistency where they are used (`SELFIMPULSE MANIFEST.md`).
11. **Missing charts**: `boxplot-chart`, `leaderboard-chart`, `heatwave-chart` (`SELFIMPULSE src/renderer/components/charts/index.ts` vs `APP src/renderer/src/app/components/charts/index.ts`).
12. **`navigation-menu`** - dropped: no top-navigation surface in a desktop shell.
13. **`credit-card`** - dropped: no card-face surface.

---

## 4. Migration plan

**Guiding rule:** replace by family, behind a wrapper, one at a time; never rewrite call sites in bulk. Every phase must leave `npm run typecheck`, eslint and the two vitest projects green (`APP AGENTS.md` invariant 2).

### Phase 0 - prerequisites (must land before any selfimpulse-ui component renders)

| Item | Work | Evidence |
|---|---|---|
| Token namespace | Decided: scope selfimpulse-ui under the `.si-ui-scope` container and map `--si-canvas/surface/ink/...` onto the app's tokens. Do **not** load `SELFIMPULSE src/renderer/styles/global.css` as-is. | `APP src/renderer/src/styles.css` (lines 1448-1507) already defines `--si-bg`, `--si-surface-1..4`, `--si-ink`, `--si-accent`, `--si-accent-soft`; `SELFIMPULSE src/renderer/design/css-vars.ts` defines `--si-canvas`, `--si-surface`, `--si-ink`, `--si-accent`. Both `@theme inline` blocks declare `--color-canvas`, `--color-surface`, `--color-ink`, `--color-accent` (`APP src/renderer/src/app/globals.css` lines 17-77, `SELFIMPULSE src/renderer/styles/global.css` lines 14-53). |
| Motion boundary | Pin selfimpulse-ui to the app's framer-motion 14.14.0 and run selfimpulse-ui's own suite against it. Do not upgrade the app to 15 in this project. | `APP package.json` (`framer-motion ^14.4.0`, `motion 14.14.0`); `SELFIMPULSE package.json` (`framer-motion ^15.0.3`); 133 app source files import framer-motion or motion. Si only imports APIs that exist in 14: `motion`, `AnimatePresence`, `useReducedMotion`, `useMotionValue`, `useSpring`, `useTransform`, `TargetAndTransition` (grep over `SELFIMPULSE src/renderer`). |
| Overlay boundary | Document: selfimpulse-ui overlays never mount inside Radix overlays, and vice versa. One focus-trap engine per layer tree. | `SELFIMPULSE src/renderer/components/_shared/a11y.ts` (hand-built trap) vs `APP src/renderer/src/app/components/ui/dialog.tsx` (Radix). |
| Test placement | Vendor selfimpulse-ui tests beside their sources under `src/renderer/src/selfimpulse-ui/` so the `renderer` vitest project picks them up, or give selfimpulse-ui its own project entry. | `APP vitest.config.mts` (`renderer` project includes `src/renderer/**/*.test.ts(x)`). |

Rollback: Phase 0 changes only configuration/wrappers; revert the wrapper and nothing renders.

### Phase 1 - leaves (low risk, few call sites)

**Adopt:** badge, separator, label, status, typography, aspect-ratio, item, tags, breadcrumb, avatar, progress, announcement, snippet, glimpse, direction.
**Merge:** relative-time, counter, empty. **Keep:** kbd, marquee.

**Screens affected:** settings rows, module page headers, inbox/memory list rows, status strips, docs/citation panes. No shell or session-critical surface.

**Tests that change:** none of the app's existing suites should change - these are additive imports. New selfimpulse-ui tests (~100+ across the adopted families by `SELFIMPULSE MANIFEST.md`'s per-family census) join the renderer project. The app's `EmptyState` consumers keep their API if the merge preserves it (`APP src/renderer/src/app/components/os/primitives/index.tsx` line 666).

**Rollback:** delete the imports and the bundled family folders; zero data or IPC impact.

### Phase 2 - shared primitives & the agent layer

**Adopt:** tabs, accordion, radio-group, slider, hover-card, combobox, context-menu, drawer, field (merge), input-group, questionnaire, native-select, tree, message, message-scroller, thinking, agent-status, agent-ui, attachment, hitl-approval (merge), tool-card (merge), trace (merge).

**Screens affected:** session view and chat thread, coworker/agent runs, settings forms, command surfaces, file/knowledge browsers, approval gates.

**Tests that change:** app suites touching the replaced regions, notably `conversation/*.test.tsx`, `os/modules/session/*` suites, and any test that renders the affected modules. New selfimpulse-ui tests for each adopted family (agent/agent-ui families are among selfimpulse-ui's heavier test groups - e.g. `agent-ui` 15 tests, `tool-card` 9, `trace` 7 per `SELFIMPULSE MANIFEST.md`).

**Rollback:** keep each adopted family behind its own barrel (`selfimpulse-ui/agent/index.ts` etc.) and re-point the barrel to the app implementation. Because these are mostly additive (the app has no equivalent), rollback is deleting the import for most rows; the merged rows (field, hitl, tool-card, trace) need the app's original file retained untouched until the merge is proven.

### Phase 3 - base primitives, shell & session surfaces (only with adapters, one at a time)

**Candidates, in ascending blast radius:** command (1 non-test import), alert-dialog (8), tooltip (9), popover (9), dialog (14), dropdown-menu (16), switch (19), select (21), input (27), button (55). (Counts measured at time of writing over `src/renderer/src` excluding tests.)

**Screens affected:** everything.

**Rule:** for each, write an adapter that keeps the existing export names and API (`asChild`, Radix composition props, `data-slot` attributes) and swaps the internals, or don't swap at all. Si's hand-rolled Button/Dialog do not implement Radix's API surface (`APP src/renderer/src/app/components/ui/button.tsx` uses Radix `Slot`; `.../dialog.tsx` re-exports Radix parts), so a naive replacement breaks call sites even where tests pass.

**Tests that change:** each swapped primitive's consumers' suites - e.g. `ui/dropdown-menu.test.tsx`, `primitives/*.test.tsx`, and every module test that renders a Button/Select/Dialog. This phase should be scheduled as several separate changes, not one.

**Rollback:** the adapter flips back to the current implementation; call sites never notice.

**Shell/session surfaces:** adopt selfimpulse-ui *inside* the shell only where the app has no counterpart (e.g. an inline trace in a session inspector), never by replacing `OsShell` (`APP src/renderer/src/app/components/os/shell/os-shell.tsx`).

---

## 5. Risks

| # | Risk | Evidence | Severity | Mitigation |
|---|---|---|---|---|
| 1 | **Token namespace collision** | App `styles.css` lines 1448-1507 define `--si-*` names that overlap selfimpulse-ui's (`--si-accent`, `--si-ink`, `--si-surface-*` vs `--si-accent`, `--si-ink`, `--si-surface`); both `@theme` blocks define `--color-canvas/surface/ink/accent` (`APP app/globals.css`, `SELFIMPULSE styles/global.css`). Last-loaded stylesheet silently wins. | **BLOCKING** for rendering any selfimpulse-ui component that reads tokens. | Phase 0: prefix or scope; a token test that asserts no `--si-<name>` is defined twice with different values. |
| 2 | **Two overlay/a11y engines** | `SELFIMPULSE _shared/a11y.ts` hand-built trap vs Radix focus management in `APP ui/dialog.tsx`, `ui/popover.tsx`, `ui/dropdown-menu.tsx`. Nested traps fight over focus. | **BLOCKING** only where nested; otherwise manageable. | Boundary rule in Phase 0; lint/review rule "selfimpulse-ui overlays never inside Radix overlays". |
| 3 | **Two motion systems (framer-motion 14 vs 15)** | `APP package.json` has `framer-motion ^14.4.0` (+ `motion 14.14.0`), `SELFIMPULSE package.json` requires `^15.0.3`. 133 app files import motion. | **Manageable** (not blocking): selfimpulse-ui uses only APIs present in 14. | Run selfimpulse-ui's 1,314-test suite against 14 before Phase 1; treat the v15 upgrade as a separate app-wide project. |
| 4 | **Duplicate a11y implementations** | Si's `focusableIn`/`trapFocus`/`useRovingTabIndex`/typeahead (`SELFIMPULSE _shared/a11y.ts`) duplicate Radix's and the app's own `roving-tabs.ts` (`APP src/renderer/src/app/lib/roving-tabs.ts`). | Manageable | Prefer one engine per surface; use selfimpulse-ui's only in selfimpulse-ui-native families. |
| 5 | **Test-suite growth** | Si adds 1,314-1,316 tests in 150 files (`SELFIMPULSE MANIFEST.md`) to a ~17.7k-case suite. | Manageable | Separate vitest project for `src/renderer/src/selfimpulse-ui/**`; measure runtime before/after; keep selfimpulse-ui tests co-located so they gate only their families. |
| 6 | **CSS import collisions** | Si ships component CSS (`thinking.css`, loader keyframes like `si-thinking-sweep` in `SELFIMPULSE ui/thinking/thinking.tsx`/`thinking.css`) into a stylesheet that already has many keyframes (`APP src/renderer/src/styles.css`). | Manageable | Vendor CSS with a namespace and import once; no `@import 'tailwindcss'` from selfimpulse-ui's global.css. |
| 7 | **Two icon systems** | Si `makeIcon` (173 exports, `SELFIMPULSE MANIFEST.md`) vs app HugeIcons bridge (`APP ui/icons.tsx`). | Manageable | Isolate: selfimpulse-ui icons only inside selfimpulse-ui components; never mix in one control. |
| 8 | **Two theme registries** | Si: 8 themes through one builder (`SELFIMPULSE themes/builder.ts`); app: 22 themes (`APP src/renderer/src/app/lib/themes.ts`) via `data-theme` (`APP os/shell/theme-picker.tsx`). | Manageable | Do not adopt selfimpulse-ui's theme store/registry; retarget selfimpulse-ui components to app tokens. |
| 9 | **Duplicate zustand stores** | Si ships 6 stores (`SELFIMPULSE src/renderer/stores/`); app has its own store tree (`APP src/renderer/src/app/lib/stores/`). | Manageable | Never import selfimpulse-ui stores outside selfimpulse-ui demo/gallery code. |
| 10 | **Blobatar identity drift** | Different hash pipelines: xmur3/sfc32 (`SELFIMPULSE ui/blobatar/engine.ts`) vs streaming murmur3 (`APP blobatar/hash.ts`). | Manageable but user-visible | Keep the app engine; only port the face/mood layer if wanted. |
| 11 | **Stale catalog copy** | The catalog lives at `src/renderer/src/selfimpulse-ui` (v2.0.0 superset) and is updated in place, so drift is possible. | Manageable | Keep the catalog `README.md`/`CONVENTIONS.md` with the tree and update it deliberately; keep app call sites on the adapter layer. |

---

## 6. What "use it fully" must NOT mean

"Use it fully" should NOT mean a wholesale swap of the app's existing UI for selfimpulse-ui's. Specifically it must not mean:

- **Replacing the Radix-backed base primitives.** Button (55 non-test imports), Input (27), Select (21), Switch (19), DropdownMenu (16), Dialog (14) are load-bearing and have Radix API surfaces (`asChild`, composition, `data-slot`) that selfimpulse-ui's hand-rolled components do not implement (`APP src/renderer/src/app/components/ui/button.tsx`, `.../dialog.tsx`). A blind swap breaks call sites and the ~17.7k-case suite - the exact outcome the mission forbids.
- **Loading selfimpulse-ui's global stylesheet or theme registry.** Both define `--si-*` and `--color-*` tokens the app already owns (`APP src/renderer/src/styles.css` lines 1448+, `SELFIMPULSE src/renderer/styles/global.css`); importing both re-skins the app by accident and makes every screen's color depend on import order.
- **Replacing the app's charts, loaders, skeletons, markdown pipeline or diff viewers.** The app's sets are larger and purpose-built (45 chart modules vs selfimpulse-ui's 17; 33+ loaders vs 16; 30+ skeletons; Prism-based code blocks) (`APP .../charts/index.ts`, `.../loaders/index.ts`, `.../markdown/code-block.tsx`, `SELFIMPULSE MANIFEST.md`).
- **Replacing the OS shell, sidebar, window system or stores.** They are wired to the product's IPC bridge, boot ceremony, workspaces and windows (`APP .../os/shell/os-shell.tsx`); selfimpulse-ui's shell is a gallery bound to selfimpulse-ui's own stores (`SELFIMPULSE shell/app-shell.tsx`).
- **Replacing the composer or the blobatar engine.** The composer is product-wired (`APP .../os/modules/home/composer.tsx`); swapping the blobatar hash re-rolls every agent's face (`APP blobatar/hash.ts` vs `SELFIMPULSE ui/blobatar/engine.ts`).
- **Dropping the app's 22 themes for selfimpulse-ui's 8.** The app's theme picker and `data-theme` registry are a product feature (`APP .../os/shell/theme-picker.tsx`, `app/lib/themes.ts`).

"Fully" means: **every selfimpulse-ui family is accounted for in §2 with an explicit verdict** - adopted where it fills a real gap, merged where it adds a proven behavior, kept where the app's is stronger, dropped with a reason where it doesn't belong. Nothing is silently ignored, and nothing is swapped wholesale.

---

## 7. Recommendation

**Adopt selfimpulse-ui as a supplemental family catalog - its agent layer (agent-ui, message, message-scroller, thinking, agent-status, tool-card, trace, hitl-approval) and its missing form/data atoms (tabs, accordion, combobox, field, input-group, radio-group, slider, tree, badge, avatar, progress, breadcrumb, direction) retargeted to the app's tokens - while keeping the app's Radix-based primitives, 45-module chart and loader libraries, OS shell, composer, blobatar engine and 22-theme registry, and never loading selfimpulse-ui's global stylesheet, theme registry or stores.**
