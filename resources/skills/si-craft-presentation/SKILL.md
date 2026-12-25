---
name: Presentation Craft (PPTX)
description: Premium anti-slop design doctrine for .pptx decks built by create_presentation. Enforces the SelfImpulse cool-neutral colour ledger, one accent per deck, PowerPoint-safe two-font scale, one-idea slides with assertion headlines, real imagery or none, and Tufte data-ink charts. Use when creating or shaping any slide deck, pitch deck, keynote or .pptx deliverable.
metadata:
  validationStatus: authored-not-runtime-validated
---

# Presentation Craft (PPTX)

This contract fires whenever the deck tool (`create_presentation`) is used. The
generator already ships this visual system; the agent's job is to write CONTENT
that fits it. One deck = one argument. Every rule below is a MUST.

## 1. Palette (the app colour ledger)
- Neutral base only: light slides use ground `#FCFCFC` with ink `#0C090A` and
  muted `#575C5F`; cover and section slides invert to ground `#0C090A` with
  `#F2F1EE`. Hairlines are cool grey `#E4E7E8`. Never a warm cream ground,
  never white-on-orange, never the default Office theme (blue `#4472C4`,
  the "Office" colour set, theme accent cascades).
- At most ONE accent per deck, drawn from this set: brand ocean `#14677C`
  (marks, rules, the wordmark only — never a large fill), slate teal `#2F5D62`,
  or deep navy `#1F3A5F`. The same accent runs the whole deck.
- Red is verdict-only: a red-family hue (`#C1121E`) may appear ONLY on a
  verdict, risk or decline signal (the "no-go" row of a decision table), never
  as decoration, never as the deck's accent.

## 2. Typography (two fonts, fixed scale)
PowerPoint-safe pairing — no webfont dependency, no font substitution:
| Role | Font | Size | Weight |
|---|---|---|---|
| Cover title | Georgia | 40pt | bold |
| Slide headline | Georgia | 28pt | bold |
| Section break | Georgia | 32pt | bold |
| Body / bullets | Segoe UI | 16–18pt | regular |
| Metric callout | Georgia | 54–60pt | regular |
| Footer / caption | Segoe UI | 10pt | regular |
Never below 10pt. Never mix more than these two families. No gradient headline
text, no all-caps body, no centered paragraph walls.

## 3. Layout grid and whitespace
- 16:9 with a 0.8in outer margin on all sides; headlines left-aligned on the
  text column; a short accent rule under each headline, not above every one.
- One idea per slide. If a slide's title needs "and", split it.
- Headlines are assertions ("Q3 revenue grew 32%, driven by renewals"), never
  labels ("Q3 Financials"). Max 4 bullets per slide, max ~14 words each.
- At least 35% of every slide is empty. Three-column comparisons beat four
  bullets. Data slides: the chart left, the takeaway right, nothing else.

## 4. Images
- Real photography, real screenshots, real charts — or no image at all. An
  empty slide that makes its point beats a stock-photo header band.
- Banned: AI-generated "concept" headers, handshake/rocket/lightbulb clipart,
  gradient blobs, decorative side-illustrations that carry no data.
- Full-bleed image with text needs a `#0C090A` scrim at ~60% behind the text.
- Duotone for any large graphic: ink `#0C090A` + the deck's one accent at 85/15.

## 5. Charts
- Maximize the data-ink ratio: kill background, border box, most gridlines.
- Single-hue series (accent for the one series that matters, grey `#575C5F`
  for context series). Never a rainbow.
- Direct-label lines and bars at their ends; a legend is a failure signal.
- No 3D, no rounded corners, no donut charts for >4 categories, no drop shadows.
- Every axis number in tabular figures; label the unit once, in the axis title.

## 6. Pre-ship QA (all ten, before the deck leaves your hands)
1. Re-read every headline alone: does the deck's argument read as a sentence chain?
2. Any slide with two ideas? Split it.
3. Any bullet wall of 5+ lines? Chunk into columns, callouts, or a second slide.
4. Accent count: is it still exactly one, plus neutral base?
5. Any red that is not a verdict? Recolor it.
6. Any default Office theme colour, warm cream ground, or gradient? Remove.
7. Any emoji in a title, bullet or label? Remove.
8. Any chart with a legend, gridline soup, or multi-hue series? Redraw.
9. Any stock/AI-slop image that proves nothing? Delete the image, keep the point.
10. Fonts: only Georgia and Segoe UI, only the sizes from the table above?

## 7. Verdict-red rule (echoes the app ledger)
Red appears exactly once per deck at most: on the verdict that says stop,
decline, or broken. A deck without a negative verdict has no red anywhere.
