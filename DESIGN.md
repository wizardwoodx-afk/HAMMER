# SelfImpulse Design System

Premium, non-generic, **AI-slop-free**. Implemented in `src/renderer/src/app/`.
Tokens resolve through one spine; nothing adds a second palette.

## Non-negotiables (anti-slop floor)

- **One signal.** `--c-brand` is the only accent; in Moon it is warm gold `#e0b84c`. Never invent a hue.
- **Token-only.** Colors, fonts, radii, spacing, duration resolve through tokens declared once. No raw hex / px spacing / `font-family` past the token block.
- **No `transition: all`.** Only `transform`/`opacity` (+ color/border/shadow); never animate `width`/`height`/`top`/`left`.
- **Reduced motion via `html[data-motion-mode='reduced']` only.** No raw `@media (prefers-reduced-motion)`. (The project brief forbids it; library-internal exceptions live in `@si/ui`.)
- **No purple-to-blue gradient.** Scrim/edge gradients are neutral canvas only.
- **No card inside card.** One containing surface per group.
- **No emoji as icons.** Real SVG from one family (GateIcons + Phosphor); icon-only buttons carry `aria-label`.
- **No invented metric / testimonial / logo wall / capability claim.**
- **`overflow-x: clip`** on `html`/`body`; never `hidden`, never `100vw`.
- **`minmax(0, 1fr)`** image-bearing tracks; `min-width:0`; `overflow-wrap`/`text-overflow` for truncation; full value remains keyboard-operable.
- **Visible `:focus-visible`** instantly (`2px solid var(--c-focus)`); shell-carried ring inside the composer.
- **Sentence case.** Tracked caps only for fixed product labels (Personal Space / Work Space).
- **Hero headline + one sentence + primary action visible** at 1280x800.
- 90% neutral; one accent, 3-5 placements per viewport.

## Direction

**Product:** local-first desktop agent workspace; request + live activity + approval + delivered work are the loudest.
**Character:** exact, restrained, tactile. **World:** instrument panel in a dim workroom on Moon black.
**Signature:** flat **GateMark** + monospaced tabular meta; one premium composer instrument.

## Color

21 shipped themes, ids unchanged; verified token-for-token across `app/lib/themes.ts`, `app/globals.css` and `src/main/backend/themes.ts` by `themes.test.ts`, incl. contrast floors (ink/muted vs canvas ≥4.5; faint vs sidebar ≥4.5; on-accent vs accent ≥4.5).

| id | label | kind | canvas | accent |
|----|-------|------|--------|--------|
| `true-black` | **Moon** | dark | `#000000` | `#e0b84c` |
| `graphite` | Carbon Mint | dark | `#111516` | `#00d4a1` |
| `midnight` | Acid Forest | dark | `#0e1210` | `#c8ee2b` |
| `ember` | Cyber Velvet | dark | `#0f0e17` | `#ef5777` |
| `porcelain` | Sandstone | light | `#fbf9f7` | `#b83b1d` |

Elevation planes in Moon: `#000000` / `#020203` / `#050507` / `#0A0B0E`. Bridge in `lib/themes.ts` maps `@si/ui` `--*` onto `--c-*`.

**Conflict resolved (2026-12-01):** shipped **gold accent + 5 themes** (owner-approved builds) **supersede** older "achromatic / crimson-only / true-black" wording in `.ui-craft/brief.md`. Brief kept; read code + this file first.

## Type

Golos Text Variable (UI) · Pulsidian Serif Display (headings) · Pulsidian Serif (reading) · JetBrains Mono (data/tabular). Fixed `--t-*` scale. Sentence case. 45–75ch.

## Geometry

Apple continuous corners `corner-shape: squircle` (`superellipse`), `@supports` guard, circles restored. Stepped `--r-*`. 4px spacing `--space-1..8`. `--dur-micro/short/long/theme`, `--ease-out`. Rail 228px; titlebar 40px; task composer max 820px.

## Motion / Loaders / Skeletons

Springs (`stiffness 460 / damping 38 / mass .75`); view crossfade + `blur(3px)`; `si-rise`. transform/opacity only. **DotMatrixOrb**, ActivitySignal states, `CardSkeleton`/`ReceiptSkeleton`, shimmer skeletons geometry-matched; `data-motion-mode='reduced'` disables. `prefers-reduced-motion` fallback; content readable without JS. High-frequency keyboard/toggles don't animate.

## Premium layer

`premium.css` (appended, token-only): re-anchored composer (bottom dock + safe-area + neutral scrim), inner specular hairline, calm active pill, `si-rise`, premium shimmer, reduced-motion. Adds no feature and removes no route/CTA.

## Where things live

themes `app/lib/themes.ts` + `app/globals.css` + `styles/token-sets/brand/*` · components `app/components/*` · shell `app/components/os/shell/*` · modules `app/components/os/modules/*`.
