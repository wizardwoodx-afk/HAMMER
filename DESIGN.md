# SelfImpulse Design System — Proposals & Token Specification

Status: **Awaiting user direction approval (Phase 2 stop gate).**
Sources: Apple HIG (WWDC26 / macOS 27 two-layer Liquid Glass refinement), Microsoft Fluent Windows 11 desktop conventions (native caption controls, Mica/layering, `Ctrl` shortcuts), WCAG 2.2 AA (`2.5.8` 24×24 targets, `1.4.11` 3:1 UI boundaries, `2.4.7`/`2.4.13` visible focus), plus installed `.agents/skills/` (`frontend-design`, `gemini-frontend-design`, `impeccable`, `emil-design-eng`, `web-design-guidelines`).

---

## The Product-Native Idea: **Live Matrix**

SelfImpulse is not a chatbot wrapper — it is a local-first desk where autonomous agents run on your machine, ask permission when an action is risky, and leave verifiable work behind.

Right now the 3×3 dot grid on Home is a static `92×92px` `aria-hidden` ornament. **Replace it with a live instrument driven strictly by real backend state:**

| Agent state (real IPC) | Cell visual in 3×3 matrix | Meaning |
|---|---|---|
| No agent assigned | Faint hollow hairline dot (`--border`) | Open slot |
| Idle / resting | Calm solid neutral dot (`--ink-muted`, low luminance) | Ready |
| Working / streaming | Slow subtle luminance pulse (`opacity` only, `2.4s`, GPU) | Running a task |
| Waiting for approval | Amber ring (`--status-warn`, solid 2px stroke) | Needs your decision |
| Failed / blocked | Crisp hollow square (`--status-danger`) | Stopped with error |

- Clicking any active cell jumps directly to that agent's running session or pending approval.
- Reduced motion (`html[data-motion-mode='reduced']`) renders static state shapes with zero pulse.
- **Zero fake animation, zero decorative sparkles.** If nothing is running, the matrix is calm and quiet.

---

## Three Genuinely Different Directions

### Direction A — **Quiet Instrument** *(Recommended)*
*Idea:* A calibrated hardware desk instrument in a dim studio — flat, precise, calm, and unmistakably Windows-native with Apple-grade two-layer restraint. The canvas stays dark matte charcoal (never collapsed `#000000` soup), chrome stays quiet, and only one warm amber signal (`#d9a441` dark / `#9a6b0e` light) marks active attention, send-readiness, and approvals.

- **Palette:**
  - *Dark (default):* Floor `#0d0f11` · Canvas `#14171a` · Raised control `#1b1f23` · Ink `#eceff2` · Secondary ink `#9aa3ad` (6.8:1 AA) · Accent `#d9a441` (dark ink `#111315` on accent = 8.9:1) · Hairline `rgba(255,255,255,0.09)`
  - *Light:* Floor `#eef0f3` · Canvas `#ffffff` · Raised control `#f5f6f8` · Ink `#15181c` · Secondary ink `#56606b` (6.3:1 AA) · Accent `#9a6b0e` (white ink = 4.9:1) · Hairline `rgba(15,20,28,0.10)`
- **Typography (installed fonts only):** `Manrope Variable` for UI, headings & numbers (`tabular-nums`), `Spline Sans Mono` strictly for code/paths/hashes. Strict 3-size body scale: `15px` prose/composer · `13px` UI rows & labels · `11.5px` meta/timestamps (never tiny `<11px` or tracked all-caps). Display headline: `28px` / `600` / `-0.03em`.
- **Signature element:** The **Live Matrix** embedded compactly (`42×42px` in title/header rail or Home masthead) + **single-line chronological chat list** where agent avatar/name only appear when distinct or grouped cleanly under collapsible agent sections (eliminating repetition!).
- **Layout sketch (1280×800, Windows 11 native caption controls top-right):**
```text
┌──────────────────────────────────────────────────────────────────────┐
│ [≡] SelfImpulse         [Live Matrix: 2 working]       ─  □  ×      │ ← 36px native drag bar (no floating pill collision)
├───────────────┬──────────────────────────────────────────────────────┤
│ [Search CtrlK]│                                                      │
│ [+ New chat]  │              [:::]  SelfImpulse                      │
│               │         2 agents ready · 1 waiting approval          │
│ Agents (3×3)  │                                                      │
│ [o][o][o]     │   ┌──────────────────────────────────────────────┐   │
│ [o][o][o]     │   │ Ask Scout to research, write, or inspect…    │   │
│               │   │                                              │   │
│ Today         │   │ [+] [Ask when risky ▾] [No folder] [Model][↑]│   │
│  Supplier list│   └──────────────────────────────────────────────┘   │
│  Q4 memo   2m │                                                      │
│  Bug triage   │   Activity · 30 days  [Sessions | Credits]           │
│               │   ▁▂▄▆▅▃▂▅▇▆▃▂▁▁▄▆▃▂ (aligned to composer edge)     │
│ [Home][Desk]  │                                                      │
│ [Live][Auto]  │                                                      │
└───────────────┴──────────────────────────────────────────────────────┘
```
- **Why recommended:** Directly solves all 9 Home defects, eliminates card-in-card nesting (sidebar is flat floor with crisp hairline separator, no inner bordered chat card boxes!), keeps native Windows 11 controls, supports all 14 themes cleanly on one token spine, and hits crisp readability for both non-tech CEOs and power users.

---

### Direction B — **Editorial Folio**
*Idea:* A calm literary workspace inspired by bound notebooks and Craft/iA Writer — serif headlines, warm off-white daylight default, generous reading column, and agents framed as quiet collaborators sitting in the margin rather than tiles in a dock.

- **Palette:**
  - *Light (default):* Floor `#f3f1ec` · Canvas `#fbfaf7` · Control `#eeebe4` · Ink `#1d1b18` · Secondary ink `#5b564e` (6.5:1) · Accent `#1f5e4b` (deep pine ink; white text = 7.4:1)
  - *Dark:* Floor `#141311` · Canvas `#1b1917` · Control `#24211d` · Ink `#edeae2` · Secondary ink `#a69e92` (6.2:1) · Accent `#5ab093`
- **Typography:** `Newsreader Variable` (display & long-form agent answers, `leading-relaxed`) + `Manrope Variable` (UI controls) + `Spline Sans Mono` (code).
- **Signature element:** Full-width **ruled hairline ledger** replacing cards everywhere; active chat row uses a single vertical ink tick on the left edge instead of a rounded box.
- **Layout sketch:**
```text
┌──────────────────────────────────────────────────────────────────────┐
│ SelfImpulse                              Search · Notices   ─  □  ×  │
├─────────────┬────────────────────────────────────────────────────────┤
│ Workspaces  │        Good morning.                                   │
│  Scout    ● │        Three drafts wait on your desk.                 │
│  Builder  · │                                                        │
│             │        ──────────────────────────────────────          │
│ Recent      │        │ Write a note to Scout…             │          │
│  Supplier…  │        │ [+] [Risky: ask] [No folder]  [↑]  │          │
│  Q4 memo    │        ──────────────────────────────────────          │
│             │                                                        │
│ Home · Desk │        Recent output        Activity                   │
│ Live · More │        · Vendor PDF         14 runs this week          │
└─────────────┴────────────────────────────────────────────────────────┘
```
- **Trade-off:** Beautiful for reading/writing workflows, less suited to dense monitoring/ops views (Live, Durable runs, Mission Control).

---

### Direction C — **Command Console**
*Idea:* Raycast/Linear keyboard-first instrument desk built for power operators running parallel agent swarms. Ultra-tight vertical rhythm, zero wasted canvas on Home, split right-edge live inspector rail, single cobalt-steel signal.

- **Palette:**
  - *Dark (default):* Floor `#090b0f` · Canvas `#101319` · Control `#171b24` · Ink `#e8ecf4` · Secondary ink `#929cad` (6.6:1) · Accent `#4d8dff` (dark ink `#071022` = 6.2:1)
  - *Light:* Floor `#eef1f6` · Canvas `#ffffff` · Control `#f2f4f8` · Ink `#11151d` · Secondary ink `#525c6e` (6.6:1) · Accent `#1d5fd6` (white text = 5.9:1)
- **Typography:** `Manrope Variable` (tight `-0.015em` UI) + `Spline Sans Mono` for run IDs, latencies, model names, and keyboard chords (`Ctrl K`, `G L`).
- **Signature element:** Persistent **slim command ribbon** at the bottom of the main pane showing live active runs, elapsed time, and one-key jump shortcuts.
- **Layout sketch:**
```text
┌──────────────────────────────────────────────────────────────────────┐
│ SelfImpulse │ > Jump to chat, agent, or command (Ctrl+K)    ─  □  ×  │
├─────────────┼──────────────────────────────────┬─────────────────────┤
│ AGENTS      │ [Composer anchored top-center]   │ LIVE MATRIX   [:::] │
│ · Scout  ▶  │  What should run next?     [↑]   │  Scout    01:14 run │
│ · Builder   │                                  │  Builder  approval  │
│             │ Queue                            │                     │
│ CHATS       │  Q4 supplier check     Scout 2m  │ Activity (30d)      │
│  Supplier…  │  Fix auth test         Build 9m  │ ▁▃▅▇▄▂▁▄▆▄          │
└─────────────┴──────────────────────────────────┴─────────────────────┘
```
- **Trade-off:** Super fast for technical operators, feels denser/more intimidating for non-technical executives.

---

## Core Design Principles (Apple HIG + Windows 11 + Anti-Slop)

1. **Two-layer discipline (Apple WWDC26 / macOS 27):** Floating navigation, popovers, command palette, and active controls may use subtle translucent backing (`backdrop-filter: blur(18px) saturate(140%)`). **Content areas never use glass, and glass never stacks on glass.**
2. **Native Windows 11 respect:** Real top-right `─ □ ×` caption controls inside a single unobstructed `36px` drag strip (`-webkit-app-region: drag`). Standard `Ctrl` shortcuts. Zero fake macOS traffic lights or overlapping floating center islands.
3. **One container per group:** No bordered cards inside bordered cards. Sidebar rows sit directly on the floor surface separated by whitespace and a single hairline divider.
4. **Restrained hierarchy:** 90% neutral surface/ink; one accent at 3–5 purposeful placements per viewport (primary send button when ready, active tab indicator, approval ring, focus outline).
5. **Banned clichés:** Zero purple/blue gradients, glow blobs, decorative sparkles, identical rounded cards everywhere, emoji icons, mixed icon sets, fade-and-slide on every section, hover lift on cards, all-caps eyebrow labels, filler marketing copy, or fake activity/metrics.

---

## Token Spine (Direction A — Quiet Instrument)

### 1. Color (WCAG 2.2 AA verified targets)
```css
/* Dark (default) */
--bg-floor: #0d0f11;
--bg-canvas: #14171a;
--bg-control: #1b1f23;
--bg-control-hover: #23282e;
--bg-selected: #20252b;
--border-hairline: rgba(255, 255, 255, 0.09);
--border-strong: rgba(255, 255, 255, 0.18); /* >= 3:1 interactive controls */
--ink-primary: #eceff2;      /* ~15.4:1 on canvas */
--ink-secondary: #9aa3ad;    /* ~6.8:1 on canvas — fixes --col-meta failure */
--ink-disabled: #7d8690;     /* ~4.6:1 on canvas — fixes faint .si-send icon */
--accent: #d9a441;
--accent-ink: #111315;       /* ~8.9:1 on accent */
--status-ok: #3ea875;
--status-warn: #d9a441;
--status-danger: #e0615c;

/* Light */
--bg-floor: #eef0f3;
--bg-canvas: #ffffff;
--bg-control: #f5f6f8;
--bg-control-hover: #ebedf0;
--bg-selected: #e7ebf0;
--border-hairline: rgba(15, 20, 28, 0.10);
--border-strong: rgba(15, 20, 28, 0.24);
--ink-primary: #15181c;      /* ~17.8:1 on canvas */
--ink-secondary: #56606b;    /* ~6.3:1 on canvas */
--ink-disabled: #68737f;     /* ~4.8:1 on canvas */
--accent: #9a6b0e;
--accent-ink: #ffffff;       /* ~4.9:1 on accent */
--status-ok: #1d7a4f;
--status-warn: #9a6b0e;
--status-danger: #b5342e;
```
*(All 14 existing themes in `themes.ts` map onto these same tokens with parity checks and fixed `theme-init.js` + AMOLED `bright` card surface.)*

### 2. Typography (strict 3-size body discipline)
- **Display `<h1>` / View title:** `28px` / `600` / `-0.03em` / `1.15` (`Manrope Variable`)
- **Body / Composer / Prose:** `15px` / `400` / `-0.005em` / `1.55` (`<= 68ch`)
- **UI Row / Button / Nav:** `13px` / `500` / `-0.006em` / `1.35`
- **Meta / Timestamp / Badge:** `11.5px` / `500` / `0` / `1.2` (`font-variant-numeric: tabular-nums`)
- **Code / Path / Hash:** `12.5px` (`Spline Sans Mono`)

### 3. Spacing, Radius, Elevation
- **Spacing grid:** `4px` base (`--space-1: 4px`, `2: 8px`, `3: 12px`, `4: 16px`, `6: 24px`, `8: 32px`, `12: 48px`).
- **Layout:** Title bar `36px` · Sidebar `260px` (folds to `48px` icon rail) · Composer max `760px` · Min target size `24×24px` (WCAG `2.5.8`), primary controls `32–36px`.
- **Concentric radii:** Composer / Dialog `16px` (`--r-surface`) · Nav / Control / Button `8px` (`--r-control`) · Chip / Kbd `6px` (`--r-chip`) · Agent squircle `28%` of width (`8px` at `28px`).
- **Elevation (one top light):** Flat content on canvas; `--elev-popover` (`0 12px 32px rgba(0,0,0,0.36), 0 0 0 1px var(--border-hairline)`) only on floating menus/dialogs/palettes.

### 4. Motion (`emil-design-eng` rules)
- **Frequency gate:** Keyboard shortcuts & `Ctrl+K` palette toggle = **instant (0ms)**. Hover/focus/list nav = subtle color/opacity (`120ms`). Popovers/dialogs/drawers = `180–240ms`. Live Matrix pulse = calm `opacity` only (`2400ms`).
- **Curves:** `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` (enter/exit) · `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)` (on-screen morph). Never `ease-in`. Never `scale(0)` (start at `0.96`).
- **Properties:** `transform` & `opacity` only. Never `transition: all`, never animate `width`/`height`/`top`/`left`.
- **Reduced motion:** `html[data-motion-mode='reduced']` zeroes transitions and disables ambient pulse.

---

## Phase 3–4 Plan (Pending Your Approval)

1. **Critical Backend & Security Fixes (with Vitest tests):**
   - Seal `mcpServers[].headers`, `mcpServers[].env`, `channels[].whatsappVerifyToken` via `safeStorage`.
   - Enforce `nomosGate` / `classifySensitiveAction` / `planModeRule` / `guardRetrievedContent` in `coWorkAgentService` & `coworkEngine/web.ts`; confine non-virtual paths in `nodeHost.ts`; always wrap external fetched content in `contentGuard.ts`.
   - Expose `teammate.delete` in `src/shared/ipc.ts`, `src/main/ipc.ts`, and `src/preload/index.ts`; fix `detail-settings.tsx` to save per-agent `instructions`.
   - Fix `teammateToBootAgent` + `mergeAgentRows` + unified `<AgentAvatar>` resolver + shared `useTeammates()` store (eliminates `FOJ` duplicate avatars forever).
   - Fix `session-list-store.ts` (`isBootSession` gate & in-memory `renames`/`deleted`), `/fork` -> `IPC.taskBranch`, composer double-send/lost-message races, per-session `streamInFlight`.
   - Fix multiplicative retry storm (`backend/anthropic.ts`, `loop.ts`, `provider.ts`), `Retry-After` parsing, network-loss classification, duplicate streamed deltas, and missing `[DONE]` detection.
   - Wire `copyLegacyUserData`, add `fsync`/safe corrupt handling in `backend/store.ts` & `store.ts`, add schema versioning to `vaultStore.ts`, cap `searchCache` & `shell.ts` `jobs`, add timeout to `printHtmlToPdf`.
   - Wire `usageSeries` in `os-bridge.ts` (revives `Year in activity -> Credits` and `BillingTab` 30d chart) & connect `WorkspaceChip` + Settings `Workspace folder` to real `saveSettings` / `createTask`.
2. **Tokens & Core Shell Redesign (chosen direction across ALL screens):**
   - Fix `theme-init.js` (all 14 themes + light detection) & AMOLED `bright` `--card` regression; drop unused `motion` dependency; unify icon set.
   - Update `globals.css` / `materials.css` / `shell.css` / `column.css` / `composer.css` / `orbit.css` to token spine: fix `--col-meta` and `.si-send` contrast, fix sidebar overflow & double-border cards, move Live Matrix status cleanly into the unobstructed top bar & Home masthead, deduplicate agents on Home, align `YearHeatmap`, collapse repeated agent name/avatar in chat rows.
   - Audit & apply across every module (`Home`, `Session`, `Desk`, `Live`, `Automations`, `Agents`, `Settings`, `More`, `Notifications`, `Billing`, `Memory`, etc.), covering empty/loading/streaming/error/offline/permission states, virtualization for long lists, keyboard nav & visible focus.
3. **Prove It (Phase 4):**
   - Run `npm run lint`, `typecheck`, targeted + full `vitest` suite, and `npm run build`.
   - Drive the real app with Playwright, screenshot every screen & state at min size, 1280×800, maximized, and 100%/125%/150% DPI scaling, critique harshly, fix, and repeat.
   - Re-verify every row in `AUDIT.md` and report honestly (including anything unverified or remaining).
