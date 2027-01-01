---
name: PDF Report Craft
description: Print-grade editorial doctrine for PDF deliverables built by create_pdf and convert_document. Enforces the cool-neutral ledger, Georgia/Segoe UI pairing, page margins and measure, page furniture (running footers, page numbers, widow/orphan control), footnote rhythm and restrained print tables. Use when creating, converting or shaping any PDF report, brief, whitepaper or print-ready deliverable.
metadata:
  validationStatus: authored-not-runtime-validated
---

# PDF Report Craft

This contract fires whenever `create_pdf`, `convert_document`, or a PDF studio
op runs. A PDF is the artifact that gets printed and forwarded — it must hold
up on paper. MUST rules.

## 1. Palette (the app colour ledger)
- Page is white/`#FCFCFC`; ink `#0C090A`; secondary `#575C5F`; hairlines
  `#E4E7E8`. Print-safe CMYK drift check: no neon, no warm cream wash.
- One accent: `#14677C` on light pages (rules, links, the report's title mark).
  The Office/Word default blues (`#2E74B5`) are banned as heading colours.
- Red is verdict-only: `#C1121E` for a single fail/risk verdict line. Never a
  heading colour, never a border.

## 2. Typography (exact pairing and scale)
| Role | Font | Size |
|---|---|---|
| Report title | Georgia | 22–24pt |
| H1 | Georgia | 15pt |
| H2 | Georgia | 12.5pt |
| H3 | Georgia | 11pt italic |
| Body | Segoe UI | 10.5–11pt, leading 1.45 |
| Footnotes / captions | Segoe UI | 8.5–9pt `#575C5F` |
| Running footer | Segoe UI | 8.5pt, letterspaced small caps for the title |
One measure: the text column sits at 65–75 characters per line — that is
roughly a 12–13cm column on A4 with 2cm inner margins.

## 3. Page layout and furniture
- A4, margins 18mm top/bottom, 20mm outer edges; gutter bias if bound.
- Running footer: short title left, page number right (or centered single
  folio); the title page carries no folio.
- Widow/orphan control: at least two lines of a paragraph carry over; a
  heading never ends a page; a table row never splits mid-cell.
- Footnote rhythm: a 0.6pt hairline rule above the footnote block, one line of
  space, footnotes numbered sequentially per page or per document — pick one.

## 4. Cover, images, tables
- Cover: title, subtitle, date, author. Typographic only — no generated banner,
  no full-bleed concept art. If an image is essential, it is documentary.
- Figures: real charts/screenshots, caption below (9pt), numbered, data in the
  chart not the prose. Duotone limit: ink + the one accent.
- Tables: three rules only (top, under header, bottom — the classic book-table
  set), right-aligned tabular numerals, no zebra stripes heavier than `#F4F5F5`.

## 5. Chart rules (same discipline as the deck)
- Maximize data-ink: no chart junk, box borders, or gridline haze.
- Single hue per series; direct labels; legends only when unavoidable.
- Axis units stated once; numbers in tabular figures.

## 6. Pre-ship QA (all ten)
1. Does every page open with content, not a stray heading at the bottom edge?
2. Measure 65–75 chars everywhere — no full-bleed text walls?
3. Fonts only Georgia + Segoe UI at the sizes in the table?
4. One accent max; zero Office blues; zero warm cream grounds?
5. Any red that is not a verdict? Recolor.
6. Page numbers present, title page clean of them?
7. Every figure/table numbered, captioned, and referenced from the text?
8. Footnotes sit in their own block behind a hairline?
9. Print test: does anything fall below 8.5pt or lose contrast in greyscale?
10. Links (if any) tinted with the accent, not underlined rainbow soup?

## 7. Verdict-red rule (echoes the app ledger)
Red is printed exactly once at most, on the verdict that says stop. No
negatives, no red.
