# SelfImpulse — Design Language Specification (`ANODIZED-04` · **Anodized Vellum**)

Status: **Active design language** (replaces generic dark-gray SaaS defaults).
Direction: **Dieter Rams industrial clarity × Swiss architectural editorialism × Apple Fluid Interface physics.**

---

## 0. Phase 0 — Brutal Defect Ledger (verified live at `1440×900`, `1280×800`, `390×844`)

1. **Generic surface materiality:** Default `graphite` painted flat cool-gray `oklch(0.219 0.0015 200)` with zero warmth, zero micro-grain texture, and zero specular edge craft.
2. **Dead center Home canvas:** 9 faint hollow wireframe dots floated over an empty box while `"Year in activity >"` dangled unaligned off to the left.
3. **Flat single-voice typography:** Live DOM loaded only `Schibsted Grotesk SI` + `Spline Sans Mono`; `Newsreader Variable` editorial contrast was absent from primary headings.
4. **Duplicate header noise:** Top bar printed `Home` (duplicating bottom tab) and `No agents created yet` (duplicating center Home status).
5. **Sidebar lacked architectural physics:** No shared-layout `layoutId` spring active indicator, no coordinate indices, no refined monochrome monogram mark in header, no scroll-edge fade polish on the expanded dock.
6. **Mobile `390×844` chrome flaws:** Composer `"Choose m..."` clipped tightly beside its chevron and the send button; mobile header displayed desktop `"Ctrl K"` badge; caption wrapped an orphan `"risky."` line.
7. **Baseline verified green:** `0` console errors, `0` page errors, `0px` horizontal overflow across `1440×900`, `1280×800`, and `390×844`.

---

## 1. Visual World: **Anodized Vellum** (3 Brief Concepts Evaluated)

- *Concept 1 — Anodized Vellum (**Selected**):* Warm smoked-bronze anodized titanium dark canvas + archival bone ink + precision signal amber (`oklch(0.77 0.145 78)`), paired with `Newsreader Variable` editorial titles, `Schibsted Grotesk SI` UI, and `Spline Sans Mono` telemetry.
- *Concept 2 — Drafting Alabaster:* Light archival vellum paper + deep carbon ink + signal vermilion. Stunning daylight desk, kept available via light themes (`paper` / `dune`).
- *Concept 3 — Marine Chronometer:* Deep slate-indigo steel + ivory markings + copper dial hands. Too close to generic blue-dark SaaS palettes; rejected.

**Why Anodized Vellum wins:** Unmistakably *machined and warm* (zero `#09090B` / `#000000` sterile void, zero purple/cyan neon glow, zero Inter/Roboto clone), honors Braun/Rams clarity, works effortlessly in both dark and light modes, and harmonizes with our brushed-brass **Impulse Mark** app icon.

---

## 2. Perceptual OKLCH Color System

```css
:root {
  /* Dark default — Smoked Bronze Anodized Aluminum */
  --bg-canvas:        oklch(0.168 0.008 72);   /* warm anodized primary room */
  --bg-rail:          oklch(0.138 0.007 72);   /* slightly recessed instrument rail */
  --surface-primary:  oklch(0.196 0.009 72);   /* primary surface / composer well */
  --surface-elevated: oklch(0.228 0.010 72);   /* raised keys, popovers, active tab */
  --ink-primary:      oklch(0.935 0.014 82);   /* archival bone white (>= 13.5:1) */
  --ink-secondary:    oklch(0.735 0.012 78);   /* crisp warm silver (>= 6.8:1) */
  --ink-muted:        oklch(0.605 0.010 76);   /* secondary meta (>= 4.6:1 AA) */
  --hairline:         oklch(1 0 0 / 0.085);    /* 1px precision seam */
  --hairline-strong:  oklch(1 0 0 / 0.165);    /* interactive control rim */
  --accent-signal:    oklch(0.775 0.142 78);   /* Braun signal amber (matches icon) */
  --accent-ink:       oklch(0.16 0.02 72);     /* dark ink on signal amber (>= 9.5:1) */
  --accent-soft:      oklch(0.775 0.142 78 / 0.14);
  --signal-ok:        oklch(0.73 0.13 155);
  --signal-danger:    oklch(0.66 0.19 24);
}

:root[data-mode="light"],
.light {
  /* Light — Warm Architectural Alabaster Paper */
  --bg-canvas:        oklch(0.968 0.008 82);
  --bg-rail:          oklch(0.942 0.010 80);
  --surface-primary:  oklch(0.990 0.004 82);
  --surface-elevated: oklch(1 0 0);
  --ink-primary:      oklch(0.195 0.012 70);   /* deep carbon ink (>= 14:1) */
  --ink-secondary:    oklch(0.415 0.012 72);   /* graphite (>= 7.2:1) */
  --ink-muted:        oklch(0.505 0.010 74);   /* AA muted (>= 4.9:1) */
  --hairline:         oklch(0.18 0.01 70 / 0.10);
  --hairline-strong:  oklch(0.18 0.01 70 / 0.22);
  --accent-signal:    oklch(0.545 0.138 64);   /* burnished brass ink (>= 5.1:1) */
  --accent-ink:       oklch(0.985 0.005 82);
  --accent-soft:      oklch(0.545 0.138 64 / 0.11);
}
```

### Physical Surface Craft
- **Micro-grain texture:** Inline data-URI SVG `feTurbulence` grain overlay at **`1.8%` opacity** (`pointer-events: none`) on `.si-floor`, giving anodized warmth without blurring text or hurting performance.
- **Optical specular hairlines:** Raised panels carry `box-shadow: inset 0 1px 0 oklch(1 0 0 / 0.075), 0 0 0 1px var(--hairline)`.
- **Concentric radii:** Outer pane `14px`, inner container `10px`, controls `8px`, composer outer `20px` − `6px` padding = `14px` inner keys.

---

## 3. Editorial × Technical Typography (Banned: Inter, Roboto)

- **Display / Editorial (`--font-display`):** `Newsreader Variable` (`-0.03em` tracking, weight `450–500`) — used sparingly on Home wordmark, primary page mastheads, and architectural index figures.
- **UI Sans (`--font-ui`):** `Schibsted Grotesk SI` (bundled offline variable neo-grotesk, optical sizing, weights `400–600`).
- **Telemetry Mono (`--font-mono-op`):** `Spline Sans Mono` (`font-variant-numeric: tabular-nums` locked on EVERY counter, clock, coordinate, latency, and shortcut cap).

---

## 4. Signature Visual Motif: **The Signal Field**

A calibrated Braun-style **procedural SVG reticle & live 3×3 agent matrix** (`modules/home/live-matrix.tsx`):
- Outer hairline registration circle, subtle crosshair ticks (`01`..`09` coordinate sense), faint diagonal impulse vector echoing our **Impulse Mark** app icon.
- Real backend state only:
  - *Open slot:* faint hairline well
  - *Idle agent:* warm bone pin
  - *Working / streaming:* smooth amber harmonic opacity pulse (`2.4s`, GPU-only)
  - *Waiting approval:* locked amber double-ring
  - *Failed / blocked:* hollow vermilion square
- Clicking any active cell jumps straight to that agent, live run, or approval queue.
- Reduced motion disables all pulsing instantly.

---

## 5. Motion Physics (`src/renderer/src/app/lib/motion/physics.ts`)

- **Tactile Press & Micro-States:** `120–160ms`, active compression `scale(0.985)`, subtle hairline illumination.
- **Spatial / Layout Morphing:** Critically damped spring (`stiffness: 440, damping: 34, mass: 0.75`) for shared `layoutId` active navigation indicators, tabs, and accordions; expo-out curve `cubic-bezier(0.19, 1, 0.22, 1)` at `240–320ms`.
- **Stagger Choreography:** `24ms` step, capped at `200ms` total (`opacity` + `translateY(6px)`).
- **GPU-only & Interruptible:** Animate ONLY `transform`, `opacity`, and `clip-path`. Respect `prefers-reduced-motion: reduce` and `html[data-motion-mode="reduced"]`.
- **Pointer-Responsive Micro-Craft:** Ultra-faint monochrome cursor-tracking radial hairline sheen on `.si-write` (composer) — zero rainbow/neon glow.

---

## 6. Strict Bans

Zero purple/indigo/cyan neon glows · zero gradient text · zero sparkle emojis · zero gratuitous backdrop-blur card soup · zero marketing hero banners inside the workspace · zero fake KPI boxes · zero `hover:scale-105` bounces · zero raw Inter/Roboto defaults · zero `#000000` / `#FFFFFF` sterile flat grounds.
