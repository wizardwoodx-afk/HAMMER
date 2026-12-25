# MOTION INVENTORY

Status: living document · last full scan 2026-12-23 · scope `src/renderer`

The one place to look before adding motion: which tokens exist, what each
animation in the renderer does today, and which ones still need their owner to
fix them. Rows marked **owner** are outside the motion module's ownership and
are recorded here instead of being edited in place.

## How this was gathered

A full scan of `src/renderer/src` on 2026-12-23:

| Measure | Count |
|---|---|
| CSS sheets with animation/transition declarations | 20 |
| `@keyframes` defined | 197 |
| Modules importing `framer-motion` | 72 |
| Modules using an `animate-*` utility class | 88 |
| Keyframes used but never defined | 0 |

Every file in the tables below came out of that scan. Verdicts come from reading
the declarations, not from the names.

The authority chain for reduced motion is:

1. `<html data-motion-mode="reduced|full">` - the person's own Motion setting,
   painted by `lib/motion.ts` (`paintMotion`) and routed to JS by
   `app/motion/reduced-motion.ts`.
2. The OS `prefers-reduced-motion` query - only consulted when the setting is
   `system`, or when nothing has been painted yet.
3. `false`.

CSS must key off the attribute, never the OS query directly
(`html[data-motion-mode='reduced'] ...`). `@media (prefers-reduced-motion)`
in renderer CSS is a contract violation unless it also defers to the attribute.

## 1. The canonical token table

Owned by this system: `src/renderer/src/motion/timing.ts` (JS). The CSS half is
the `:root` motion block in `src/renderer/src/styles.css`; `timing.test.ts`
fails if the two files disagree.

| Intent | JS export | Duration | Band | Curve | Use |
|---|---|---|---|---|---|
| instant | `MOTION_TOKEN.instant` / `DURATION.feedback` | 100 ms | press | `EASE_ENTER` (ease-out) | hover, press, focus, colour-only |
| fast | `MOTION_TOKEN.fast` / `DURATION.enter` | 180 ms | toggle | `EASE_ENTER` (ease-out) | dropdowns, menus, toggles, small arrivals |
| base | `MOTION_TOKEN.base` / `DURATION.surface` | 250 ms | overlay | `EASE_HERO` (ease-out) | modals, sheets, panels |
| slow | `MOTION_TOKEN.slow` / `DUR_MODE_MS` | 380 ms | overlay | `EASE_HERO` (ease-out) | the rare moment: crossing between modes |
| exit | `MOTION_TOKEN.exit` / `DURATION.exit` | 130 ms | exit | `EASE_EXIT` (ease-in) | anything leaving; always < its entrance |
| pop | `DURATION.pop` (legacy mirror) | 200 ms | toggle | `EASE_HERO` (ease-out) | popovers, pills; kept for the CSS mirror |
| move | `TRANSITION.move` | 200 ms | toggle | `EASE_MOVE` (ease-in-out) | travelling between two known places |

Also in the module:

- `MOTION_BAND_MS` - the ceiling per band: press 100, toggle 250, overlay 400,
  exit 150. A token may sit at or under its ceiling, never above it.
- `EASING_DIRECTION` - `enter: out`, `hero: out`, `move: in-out`, `exit: in`,
  `loop: in-out`. The direction law is recorded next to the curves.
- `SPRING` - critically damped springs graded by weight (feedback 700 > enter
  380 > move 260 > surface 200 stiffness). `criticalSpring()` ceils the damping
  so nothing crosses its target.
- `STAGGER_STEP_MS = 24`, `STAGGER_CAP = 8` - a cascade never runs longer than
  192 ms, mirrored by `--stagger-step`/`--stagger-cap` in CSS.

## 2. Duration by frequency

Distilled from the house band and the 2026 motion guidance. Duration scales
with how often the interaction happens: the more often, the shorter.

| Frequency | Examples | Band ceiling | Tokens allowed |
|---|---|---|---|
| Pointer feedback | hover, press, focus ring, colour | 100 ms | instant (100) |
| Departure | anything leaving | 150 ms, and always shorter than its entrance | exit (130) |
| Toggle / menu | dropdown, popover, toggle, tooltip | 250 ms | fast (180), pop (200), move (200) |
| Overlay | modal, sheet, panel, mode crossing | 400 ms | base (250), slow (380) |
| Rare / ambient | boot ceremony, living loops | not bounded by the UI band | loader clocks, `--dur-ambient` |

Rules that go with the table:

- One load-bearing motion per interaction. If two things move, one of them is
  decoration.
- Exits are faster than entrances (130 < 180).
- Nothing a person touches a hundred times a day passes 300 ms.
- Loops are not UI transitions: they run on their own clock, and only while the
  state they depict is true.

## 3. Easing by direction

| Direction | Curve | Allowed for | Never for |
|---|---|---|---|
| Entering / user-triggered | `EASE_ENTER`, `EASE_HERO` - decelerating (ease-out) | arrivals, hovers, press feedback | - |
| Moving between two places | `EASE_MOVE` - symmetric (ease-in-out) | segmented pill, shared element, layout move | an entrance |
| Leaving | `EASE_EXIT` - accelerating (ease-in) | exits, dismissals | an entrance |
| Looping | `EASE_TURN_SOFT` - symmetric (ease-in-out) or `linear` | pulses, sweeps, spinners | an entrance |

Never ease-in on an entrance: it reads as the interface hesitating before it
commits. `timing.test.ts` walks every `TRANSITION` and fails if a non-exit intent
uses `EASE_EXIT`.

## 4. Competing token sets (owner)

There is more than one motion vocabulary in the renderer. They disagree, and a
component picking the wrong one gets a different feel for the same job.

| File | What it defines | Conflict | Verdict |
|---|---|---|---|
| `src/renderer/src/styles.css` (lines 889-915 and again 1587-1598) | `:root` motion tokens | The same `--ease-enter/exit/move/hero`, `--dur-*` and `--stagger-step` are declared twice. The second block omits `--ease-hover`, `--ease-turn-soft`, `--dur-exit`, `--stagger-cap`. | **fix (owner)** - delete the second block, keep one |
| `src/renderer/src/app/globals.css` (lines 91-123) | Second easing law (7 curves) and duration law (`--dur-instant 120`, `--dur-fast 180`, `--dur-base 260`, `--dur-slow 460`, `--dur-ambient 4200`) | A different "house beat" from the canonical 100/180/250/380. Two answers to "how long is base?". | **fix (owner)** - keep one law, alias the other |
| `src/renderer/src/styles/token-sets/root/tokens.css` (lines 20-22) | `--ease-out`, `--ease-in-out`, `--ease-drawer` | `--ease-out` == `--ease-enter`, `--ease-in-out` == `--ease-move`, `--ease-drawer` == `--ease-glide` in globals. Same curves under a third set of names. | **fix (owner)** - alias to canonical names |
| `src/renderer/src/app/components/loaders/motion-loaders.css` (lines 13-114) | `--si-motion-*` durations and `--si-ease-*` curves | Values corrupted: `cubic-bezier(0.22, html:not([data-motion-mode='reduced']) 1, ...)` and a duration block that is swallowed by the comment opened at line 1 (the first `*/` is line 117). Every `var(--si-motion-*)` used below is undefined. | **fix (owner)** - P0, see §8 |
| `src/renderer/src/styles/motion.css` (lines 51-54) | `--c-skeleton-shine: var(--c-skeleton-shine)` | Self-referential token, resolves to nothing. | **fix (owner)** |

## 5. Motion utilities (TS) inventory

| File | What moves | Current timing | Verdict |
|---|---|---|---|
| `motion/timing.ts` | Tokens, curves, springs, stagger | Scale + bands documented in file | **keep** (owned, upgraded) |
| `lib/motion.ts` | Reduced-motion authority; duration router | `motionDurationMs` returns 0 when reduced | **keep** (owned, upgraded) |
| `app/motion/reduced-motion.ts` | Reduced-motion source for loaders | Attribute > OS query > false | **keep** |
| `app/lib/use-app-reduced-motion.ts` | React hook: app mode wins over OS | MutationObserver + framer `useReducedMotion` fallback | **keep** |
| `app/motion/spring.ts` | Analytic damped spring | Default `zeta 0.86` (underdamped, ~0.5% overshoot) | **keep** - consumers pass `bounce: 0` or `zeta: 1`; default is a footgun to document, not a live bounce |
| `app/motion/waapi.ts` | `enter` (220 ms default), `slideFrom` (300 ms default) | `ease.out` = `cubic-bezier(.22,1,.36,1)`; reduced-motion aware | **fix (owner)** - `ease.pop` (`cubic-bezier(.34,1.36,.64,1)`) is an unused overshoot curve; remove or retire it |
| `app/motion/frame-loop.ts` | One rAF loop for every spring | Per-frame dt clamp 0.1 s | **keep** |
| `app/motion/segmented-indicator.ts` | Segmented pill state machine + spring | `visualDuration 0.15`, `bounce 0` | **keep** |
| `app/motion/segmented-pill.tsx` | Spring-driven pill | `Spring(omega 30, zeta 1)` | **keep** |
| `app/components/skeletons/motion/motion-context.tsx` | Reduced-motion context for bones | Reads app mode once | **keep** |
| `app/components/loaders/one-cell-motion.ts` | Frame sequences for one-cell loaders | 130-210 ms frames, intro and long-run slow-down | **keep** |
| `app/components/animations/premium-motion.tsx` | Ripple, shine headline, equalizer, word reveal | Ripple 700 ms; shine loop 5.2 s; word 620 ms | **fix (owner)** - ripple is 2.8× the overlay band; shine is a decorative loop |
| `app/components/lab/motion-lab.tsx` | Dev specimen shelf | 150-200 ms interactions, reduced-motion aware | **keep** - not a shipped surface |

## 6. CSS animation libraries

Counts are `@keyframes` defined and `animation: ... infinite` declarations in
the file. "Duration/easing" lists what the scan actually found.

| File | Keyframes / infinite | Duration/easing found | Verdict |
|---|---|---|---|
| `app/globals.css` | 132 / 63 | 0.01 ms-56 s; ease, linear, ease-in-out, steps(1), 4 beziers | **fix (owner)** - the `@theme` vocabulary is ~90 utilities, most of them decorative infinite loops. See §8 P1-4. |
| `styles.css` | 16 / 5 | 60 ms press depth, 120-260 ms entrances, 1.8 s breathing, 1.15 s caret, 26 s ambient | **keep** - the UI band is respected; the 5 loops are live indicators (breathing, caret, presence orbit) |
| `app/components/os/windows/windows.css` | 4 / 1 | in 200 ms ease-out, out 180 ms, taskbar 200 ms, snap pulse 640 ms infinite | **fix (owner)** - `os-snap-pulse 640ms ease-in-out infinite alternate` is a decorative loop on a snap guide |
| `app/components/os/overlays/boot-ceremony/boot-ceremony.css` | 4 / 0 | 280-460 ms entrances, 360 ms dissolve, 80/700 ms delays | **keep** - rare, one-time ceremony; the 420 ms rise is the one justified >400 ms entrance |
| `app/components/loaders/motion-loaders.css` | 5 / 4 | 100-500 ms tokens (undefined), 0.8-2 s loader clocks | **fix (owner)** - P0: token block swallowed by a comment (§8 P0-1); progress bar animates `width` (line 294) |
| `app/components/os/emotion/emotion.css` | 8 / 2 | sweep 1.2 s, pill 2.24 s, exit 0.28 s ease-in, dot pulse 1.9 s, voice breathe 2.4 s | **fix (owner)** - two decorative infinite loops; exit is correctly ease-in |
| `app/components/os/spatial/materials.css` | 3 / 0 | 460 ms transform/opacity, 900 ms sheen | **fix (owner)** - 900 ms sheen and 460 ms exceed the overlay band |
| `app/components/loaders/fade-glow-text.css` | 3 / 1 | 0.18 s **ease-in** hover transitions, 0.45 s entrance, 2 s glow loop, 1.6 s dot loop | **fix (owner)** - wrong direction on hover (ease-in), one decorative loop |
| `app/components/os/modules/agents/agents.css` | 5 / 1 | presence glow 1600 ms infinite alternate; in/back/flyout 180 ms | **fix (owner)** - decorative presence loop; also `@media (prefers-reduced-motion)` at line 100 asks the OS directly |
| `app/components/loaders/text-shimmer.css` | 2 / 0 | opacity swap, ease-out | **keep** |
| `app/components/skeletons/skeleton-reveal.css` | 0 / 0 | 200 ms opacity ease-out | **keep** |
| `app/components/loaders/text-reveal.css` | 0 / 0 | spring `cubic-bezier(0.34,1.08,0.64,1)` (lines 19-20), `width` transition (line 36) | **fix (owner)** - overshoot curve on text + layout-property transition |
| `app/components/loaders/soft-radar.css` | 2 / 2 | 1.8 s / 3.6 s linear | **keep** - loader, essential |
| `app/components/loaders/radar-spinner.css` | 1 / 1 | 3.6 s linear | **keep** - loader |
| `app/components/loaders/ring-loader.css` | 1 / 1 | spin | **keep** - loader |
| `app/components/os/modules/proceeder/proceeder.css` | 0 / 0 | 120 ms ease, 1000 ms linear `width` (line 870) | **fix (owner)** - layout-property transition |
| `app/components/os/shell/sidebar-reveal.css` | 2 / 0 | in 200 ms, out 150 ms, `--ease-snappy` | **keep** - exit faster than entrance |
| `styles/motion.css` | 9 / 1 | shimmer 1.6 s infinite ease-out | **fix (owner)** - OS media query instead of the app attribute (line 92) and the self-referential token at 51-54 |
| `components/loaders/skeleton.css` | 1 / 1 | 1.4 s sweep, reduced rule keyed to `data-motion-mode` | **keep** - loader, app-authority reduced rule present |
| `motion/ComposerAttachments.css` | 1 / 0 | thumb-in on `--dur-pop`, exit helper | **keep** - uses canonical tokens |
| `app/components/skeletons/bone-motion.css` | 0 / 0 | OS media query at line 16, but guarded by `html:not([data-motion-mode='full'])` | **keep** - the app setting wins; the query is only a fallback |

## 7. Framer Motion consumers

72 modules import `framer-motion`; 88 modules use `animate-*` utilities. The
following declare their own inline durations (seconds unless noted), which is
where drift from the token system lives. Rows without a note are in-band
entrances and exits.

### UI surfaces

| File | Inline duration | Verdict |
|---|---|---|
| `app/components/os/modules/session/approval-card.tsx` | 0.24, 0.24 | keep |
| `app/components/os/modules/session/generated-files-card.tsx` | 0.25 | keep |
| `app/components/os/modules/session/plan-card.tsx` | 0, 0.26, 0, 0.45 | fix - 450 ms entrance exceeds the overlay band |
| `app/components/os/modules/session/question-card.tsx` | 0, 0.26 | keep |
| `app/components/os/modules/session/session-composer.tsx` | 220 ms, 0.12 | keep |
| `app/components/os/modules/session/session-empty-state.tsx` | 0.45, 0.45, 0.45 (stagger 0.05/0.1) | fix - trim to ≤400 ms or justify as the one-time first run |
| `app/components/os/modules/home/composer.tsx` | 220 ms | keep |
| `app/components/os/modules/home/composer-controls.tsx` | 0 | keep |
| `app/components/os/modules/session/sub-agents-card.tsx` | 0.18, 0.18 | keep |
| `app/components/os/modules/session/inspector/views/sub-agents-view.tsx` | 0.18 | keep |
| `app/components/os/overlays/os-shortcuts-overlay.tsx` | 0.18 | keep |
| `app/components/os/overlays/tour/tour-spotlight.tsx` | 0.26, 0.18, 0.18, 0.2 | keep |
| `app/components/transitions/morph-pill.tsx` | 0 | keep - FLIP handoff |
| `app/components/transitions/status-morph.tsx` | 1.4 | fix - status is a state change, not a performance |
| `app/components/transitions/glowing-divider.tsx` | 2.6 | fix - decorative loop |
| `app/components/os/shell/notification-stack.tsx` | 0.12 | keep |
| `app/components/os/modules/sessions/components/sessions-board.tsx` | 180 ms | keep |
| `app/motion/segmented-pill.tsx` | spring (0.15 visual) | keep |

### Living visuals and loaders

| File | Inline duration | Verdict |
|---|---|---|
| `app/components/animations/connection-wires.tsx` | 3 | fix - decorative |
| `app/components/animations/count-morph.tsx` | 0.18, 0.34 | keep |
| `app/components/animations/cursor-glow.tsx` | 0.5 | fix - pointer glow should track, not lag |
| `app/components/animations/dot-field.tsx` | 26 | fix - decorative |
| `app/components/animations/noise-overlay.tsx` | 0.6 | fix - decorative |
| `app/components/animations/orbiting-system.tsx` | 8 | fix - decorative |
| `app/components/animations/premium-motion.tsx` | 0.7, 0.62 | fix - see §5 |
| `app/components/animations/spotlight-card.tsx` | 0.35 | keep - pointer-follow |
| `app/components/animations/AnimationsGallery.tsx` | 0.18 | keep |
| `app/components/loaders/countdown-ring-loader.tsx` | 1.3 | keep - loader |
| `app/components/loaders/hex-spinner-loader.tsx` | 3.6 | keep - loader |
| `app/components/loaders/morph-orb-loader.tsx` | 7, 15 | keep - loader |
| `app/components/loaders/orbital-loader.tsx` | 2.6, 4.2 | keep - loader |
| `app/components/loaders/rolling-number.tsx` | 0.375 zero-bounce spring | keep |
| `app/components/loaders/stream-loader.tsx` | 1.8 | keep - loader |
| `app/components/skeletons/motion/dot-matrix-bone.tsx` | 9 | keep - skeleton clock |
| `app/components/skeletons/ThinkingSkeleton.tsx` | 3.8 | keep - skeleton clock |
| `app/components/skeletons/TimelineSkeleton.tsx` | 2.9 | keep - skeleton clock |

The remaining FM importers and `animate-*` users declare no inline timing: they
inherit a CSS utility or `<MotionConfig>` from the resolved mode. They are
covered by the per-file verdicts in §6.

## 8. Top violations for other owners

Ordered by impact. Each is outside the motion module's ownership.

### P0 - motion that is broken or dead

1. **`app/components/loaders/motion-loaders.css` lines 1-117 - the token
   block is inside an unterminated comment.** The comment opened at line 1 is
   only closed by the `*/` on line 117. Lines 13-114 therefore never apply, and
   the easing values are corrupted anyway:
   `cubic-bezier(0.22, html:not([data-motion-mode='reduced']) 1, ...)`.
   Every `var(--si-motion-*)` in the file (skeleton breathe, spinner, pulse
   dots, progress, fade-in) resolves to nothing, so those animations do not
   run. Owner: loaders.
2. **`styles/motion.css` lines 51-54 - `--c-skeleton-shine: var(--c-skeleton-shine)`.**
   A token defined in terms of itself resolves to nothing; the skeleton
   highlight has no colour. Owner: styles.
3. **`styles/motion.css` line 92 - `@media (PREFERS-REDUCED-MOTION: reduce)`.**
   Asks the operating system instead of the app attribute the person set.
   Every other freeze in the renderer keys off `data-motion-mode`. Owner:
   styles.

### P1 - motion that moves the wrong way

4. **Two duration laws and three easing vocabularies** (§4). `globals.css`
   says base is 260 ms, `styles.css` says 250 ms, `tokens.css` renames the same
   curves, and `motion-loaders.css` carries a fifth set. Owner: styles +
   app.
5. **Decorative infinite loops on non-live surfaces.** 63 infinite animations
   in `globals.css`, plus `os-snap-pulse` (windows.css:234), `agent-presence-fade-glow`
   (agents.css:29), `os-emotion-dot-pulse`/`os-voice-breathe` (emotion.css:70,84),
   `si-glow-pulse`/`si-live-dot-pulse` (fade-glow-text.css), and the skeleton
   shimmer (styles/motion.css:76). A pulse belongs on something that is
   actually changing; anything else is a metronome. Owner: respective sheets.
6. **Wrong easing direction on hover.** `fade-glow-text.css` lines 17-18 use
   `ease-in` for opacity/transform on hover. Hover is user-triggered; it must be
   ease-out. Owner: loaders.
7. **Layout properties under transition.** `motion-loaders.css:294` (width),
   `text-reveal.css:36` (width), `proceeder.css:870` (width, 1000 ms). Width
   cannot composite; use transform/scale or a fixed track with an inner fill
   transform. Owner: loaders, proceeder.
8. **Overshoot curves on plain UI.** `waapi.ts:5` `ease.pop`
   (`cubic-bezier(.34,1.36,.64,1)`, unused), `text-reveal.css:19-20`
   (`cubic-bezier(0.34,1.08,0.64,1)`), `--animate-jelly-in`, `--animate-elastic-in`,
   `--animate-wiggle`, `--animate-dock-in`. No rebound on a control that has no
   physics to explain it. Owner: app.
9. **`hover:scale` on surfaces that are not buttons.**
   `spatial-stack.tsx:47` scales the whole stack down under the pointer
   (`group-hover/stack:not-hover:scale-[0.98]`). Scale on press is feedback;
   scale on hover of a card is a toy. The other eight hits are small controls
   (dots, stars, swatches) and are acceptable. Owner: spatial.
10. **`@media (prefers-reduced-motion)` in component CSS** -
    `agents.css:100`, `globals.css:5479`. Key off `data-motion-mode` instead.
    (`bone-motion.css:16` is the one acceptable form: it defers to
    `html:not([data-motion-mode='full'])`.)

### P2 - drift

11. Curve aliases that are the same bezier under different names:
    `--ease-bounce` == `--ease-out-expo` == `--ease-hero` (0.16,1,0.3,1);
    `--ease-pillow` == `waapi ease.out` (0.22,1,0.36,1); `--ease-smooth` ==
    `--ease-turn-soft` (0.4,0,0.2,1); `--ease-glide` == `--ease-drawer`
    (0.32,0.72,0,1).
12. `segmented-indicator`'s spring (visual 150 ms) and the CSS toggle band
    agree; keep them that way when either changes.
13. `@theme` in `globals.css` publishes ~90 `--animate-*` utilities, most
    infinite. New components should draw from the canonical intents in
    `motion/timing.ts`, not from that shelf.

## 9. What this change did in owned files

- `src/renderer/src/motion/timing.ts`
  - Added `MOTION_BAND_MS` (press 100, toggle 250, overlay 400, exit 150),
    `MOTION_TOKEN` (instant/fast/base/slow/exit with band and use documented per
    token), `MOTION_TOKENS`, `motionTokenMs`, and `EASING_DIRECTION`
    (the direction law next to the curves).
  - Added `TRANSITION.move` on `EASE_MOVE`, so the symmetric curve has an
    intent instead of being an unused export.
  - Documented the scale, the direction law and the reduced-motion router in
    the module header. Existing exports and values are unchanged.
- `src/renderer/src/lib/motion.ts`
  - Added `STATIC_MOTION_MS`, `motionDurationMs(token, resolved?)` and
    `motionDuration(token, resolved?)`: the one JS duration router. Reduced
    returns 0 for every token; full returns the token's own duration.
  - `paintMotion` tolerates a missing document; `readStoredMotion` tolerates a
    missing window.
  - `installMotionMediaQuery` and `initMotion` are idempotent.
  - The media-query shim now preserves the query string, answers
    `no-preference` with the inverse of `reduce`, honours `{ once: true }`, and
    routes change events per subscription instead of broadcasting one reduce
    answer to every listener.
- Tests
  - `lib/motion.test.ts`: reduced returns 0 for every token; every token fits
    its band; full returns each token's duration; `no-preference` polarity.
  - `motion/timing.test.ts`: scale ordering by frequency; no entrance on an
    ease-in curve; direction law; the move intent.
- `docs/MOTION-INVENTORY.md` - this document.

## 10. Verification

Run from `D:\selfimpulse\source`:

```powershell
npx vitest run src/renderer/src/lib/motion.test.ts src/renderer/src/motion/timing.test.ts src/renderer/src/app/motion/reduced-motion.test.ts src/renderer/src/motion.test.ts --maxWorkers=2
npx eslint src/renderer/src/lib/motion.ts src/renderer/src/lib/motion.test.ts src/renderer/src/motion/timing.ts src/renderer/src/motion/timing.test.ts
```

Results are recorded in the change report; re-run both after touching any
motion token.

## Appendix A - keyframes per CSS sheet

Every `@keyframes` found by the scan, grouped by file. Names alone are not a
verdict; the verdicts are in §6.

- `app/globals.css` (132): caret-blink, sheen, shimmer-sweep, grid-drift,
  float-y, pulse-glow, pulse-dot, aurora-drift, dash-flow, scan-sweep, flicker,
  breathe, meteor-fall, orbit, glow-breathe, wave-bar, border-spin, trail-dash,
  slide-in-right, slide-in-left, rise-in, module-enter, dock-in, bloom-in,
  fade-in, scale-in, ticker, walk-steps, gradient-pan, text-shine, pop-in,
  jelly-in, sway, equalize, ripple-out, hue-drift, drift-slow, blink-soft,
  cascade-in, corner-breathe, press-in, slide-up-fade, wiggle, sheen-line,
  float-soft, progress-stripes, pin-note, blob-morph, blob-pump, glow-pump,
  whirl, prism-sweep, band-drift, elastic-in, depth-float, depth-shadow,
  refract-wander, bloom-breathe, strand-run, pendulum-swing, lemnis-trace,
  ping-ring, helix-phase, plate-fall, glass-settle, curtain-open, curtain-glint,
  theme-picker-in, theme-picker-out, theme-picker-row-in, os-aurora-drift-a,
  os-aurora-drift-b, module-vt-out, module-vt-in, bone-breathe, bone-drift,
  bone-blink, bone-tide, bone-cascade, signal-travel, ring-ripple, orbit-moon,
  bars-breathe, stream-caret, sheaf-ripple, bone-aurora, char-flicker-a,
  char-flicker-b, dmx-twinkle, dmx-float, status-slot-2, status-slot-3,
  status-slot-4, morph-dissolve, idle-breathe, idle-halo, bone-glare,
  os-stream-word-in, os-status-pulse, act-neural, act-sweep, act-scan, act-type,
  act-blink, act-diff, act-wave-up, act-load, act-pulse, act-orbit, act-check,
  act-approach, act-pen, act-draw, os-breathe, act-dot, act-ask, act-upload,
  orbit-pulse, work-sweep, plan-sweep, upload-scan, drop-march, shine-text,
  loader-line-in, loader-caret-blink, shine-breathe, bone-calm, si-panel-mount,
  si-geo-spin, si-geo-counter, si-geo-core, si-rail-sheen
- `styles.css` (16): presence-orbit, breathing, caret-veil, rise, surface-in,
  surface-pass-fwd, mode-hinge-fwd, drill-in, run-in, trail-step-in,
  send-haptic, state-fade, access-pill-arrive, rail-label-in, shimmer-pass,
  si-spin-turn
- `styles/motion.css` (9): si-spin, si-pulse, si-shimmer-sweep, si-scan-line,
  si-orbit, si-grid-diag-1, si-grid-diag-2, si-grid-diag-3
- `app/components/os/emotion/emotion.css` (8): os-emotion-sweep,
  os-emotion-pill, os-emotion-pill-exit, os-emotion-dot-pulse, os-voice-breathe,
  os-emotion-sweep-flat, os-emotion-pill-flat, os-emotion-pill-exit-flat
- `app/components/os/modules/agents/agents.css` (5):
  agent-presence-fade-glow, agent-subpage-in, agent-subpage-back,
  agent-subpage-fade, agent-flyout-in
- `app/components/loaders/motion-loaders.css` (5): si-motion-breathe,
  si-motion-spin, si-motion-pulse-dot, si-motion-progress-slide,
  si-motion-fade-in
- `app/components/os/windows/windows.css` (4): os-window-in, os-window-out,
  os-snap-pulse, os-taskbar-in
- `app/components/os/overlays/boot-ceremony/boot-ceremony.css` (4):
  os-ceremony-rise, os-ceremony-fade, os-ceremony-dot-on, os-ceremony-dissolve
- `app/components/os/spatial/materials.css` (3): os-reveal-rise,
  os-reveal-zoom, os-specular-sheen
- `app/components/loaders/fade-glow-text.css` (3): si-fade-glow-in,
  si-glow-pulse, si-live-dot-pulse
- `app/components/os/shell/sidebar-reveal.css` (2): sidebar-reveal-in,
  sidebar-reveal-out
- `app/components/loaders/soft-radar.css` (2): soft-radar-spin,
  soft-radar-essential
- `app/components/loaders/text-shimmer.css` (2): text-shimmer-window,
  text-shimmer-text
- `components/loaders/skeleton.css` (1): si-skel-sweep
- `motion/ComposerAttachments.css` (1): si-thumb-in
- `app/components/loaders/radar-spinner.css` (1): radar-spinner-essential
- `app/components/loaders/ring-loader.css` (1): ring-loader-spin
