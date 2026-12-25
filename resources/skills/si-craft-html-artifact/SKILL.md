---
name: HTML Artifact Craft
description: Premium frontend doctrine for HTML deliverables written with write_file (.html artifacts, one-page reports, interactive docs). Enforces token-driven cool-neutral colour from the app ledger, a Georgia/system-ui type scale, 65-75ch measure, hairline-over-shadow layout, real-imagery-or-none and single-hue chart rules with no AI-slop gradients. Use when writing or shaping any standalone HTML artifact or web page deliverable.
metadata:
  validationStatus: authored-not-runtime-validated
---

# HTML Artifact Craft

This contract fires whenever the agent writes a `.html` deliverable with
`write_file` (one-page reports, interactive docs, dashboards, artifacts). The
test is simple: would a design-led studio ship this, or does it read as every
other generated page? MUST rules.

## 1. Colour tokens first (the app ledger)
Declare tokens once in `:root`, use nothing else:
```css
--ground: #FCFCFC;  --ink: #0C090A;  --muted: #575C5F;  --hairline: #E4E7E8;
--accent: <one of: #14677C marks-only | #2F5D62 | #1F3A5F>;
--verdict-red: #C1121E;
```
- Dark variant is allowed: ground `#0C090A`, ink `#F2F1EE` — same discipline.
- Banned: the purple/indigo default (`#6366F1`, Tailwind violet, gradient
  `from-indigo-500 to-purple-600`), teal-to-blue marketing gradients, neon
  glows, glassmorphism backdrops, warm cream grounds.
- Red is verdict-only: pass/fail, risk, decline badges. Never a hero gradient.

## 2. Typography
| Role | Font stack | Size / line-height |
|---|---|---|
| Display / page title | Georgia, "Times New Roman", serif | 40px / 1.1, letter-spacing -0.01em |
| Section headings | Georgia, serif | 28px / 1.15, then 20px |
| Body | "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif | 16–17px / 1.6 |
| Small / caption | same sans stack | 13–14px / 1.5 |
| Numerals in tables | same, `font-variant-numeric: tabular-nums` | — |
- Measure: `max-width: 68ch` on prose columns. No full-viewport text walls.
- Gradient-painted headline text is banned. Italic body copy is banned.
- No Inter-everywhere default; the serif/sans split above carries the identity.

## 3. Layout grid and whitespace
- One focus column, content max ~880px, generous 32–48px vertical rhythm from
  an 8px scale. Whitespace ≥30% of the page.
- Hairline borders (`--hairline`) do the separation; shadows only if soft and
  diffuse (e.g. `0 1px 2px rgb(12 9 10 / 0.05)`) — never floating card soup.
- Align to a visible baseline grid; no scattered section paddings.
- Responsive: single-column collapse under 720px, never horizontal scroll.

## 4. Images and icons
- Real imagery with real provenance, or none. AI-slop hero illustrations and
  stock-handshake headers are banned outright.
- Every `<img>` has width/height or `aspect-ratio` (no layout shift), `alt`
  text, and a 1px hairline frame — no drop-shadow postcards.
- Icons: inline SVG on a 1.5px stroke from the ink colour. No emoji as icons.

## 5. Charts
- One series = one hue (`--accent` or `--ink`); context series in `--muted`.
  Never the rainbow categorical set unless categories genuinely need it, max
  4 categories.
- Direct labels at line/edge ends; legend only when it prevents misreading.
- No gridline haze (one baseline suffices), no donut-with-total, no 3D.
- Numerals tabular; numbers right-aligned in any accompanying table.

## 6. Pre-ship QA (all ten)
1. Tokens only: does every colour trace back to `:root`?
2. Zero purple/indigo/teal-gradient defaults anywhere?
3. Prose columns ≤68–75ch; body 16px+ at 1.55+ leading?
4. One accent max; red appears only on a verdict?
5. Any emoji bullet, emoji icon, or emoji bullet-list? Replaced with SVG/none?
6. No gradient text, no glass, no neon glow, no shadow soup?
7. Images: real or absent, aspect-locked, alt'd?
8. Charts: single-hue, direct labels, tabular numerals, no legend mess?
9. Contrast: ink-on-ground and muted text pass 4.5:1 at 16px?
10. Open in a 720px window: does it still read as designed, not broken?

## 7. Verdict-red rule (echoes the app ledger)
The red token exists for one job: stating a negative verdict. If nothing fails,
`--verdict-red` is never referenced.
