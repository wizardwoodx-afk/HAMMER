---
name: Word Document Craft (DOCX)
description: Premium editorial typography doctrine for .docx deliverables built by create_document. Enforces the cool-neutral colour ledger, a two-font heading/body pairing with an exact point scale, a ~65-75 character measure, heading spacing rhythm, restrained tables and real-imagery-or-none rules. Use when creating or shaping any Word document, report, brief, letter or memo as .docx.
metadata:
  validationStatus: authored-not-runtime-validated
---

# Word Document Craft (DOCX)

This contract fires whenever `create_document` is used. A Word deliverable is
read, not spoken to — it earns its length with structure. Every rule is a MUST.

## 1. Palette (the app colour ledger)
- Paper is white or `#FCFCFC`; ink is `#101112`; secondary text is `#5A5F63`.
  Never a beige or warm-cream page wash.
- One accent only: `#14677C` (the ledger's light-ground ocean), used for quote
  rules, inline-code tint and link tint at most. Banned: the Office theme blues
  (`#2E74B5`, `#4472C4`), theme accent cascades, multicolour heading sets.
- Red is verdict-only: `#C1121E` may mark a single fail/risk/stop verdict line.
  Never decoration, never a section colour.

## 2. Typography (exact names and sizes, half-point aware)
| Role | Font | Size | Style |
|---|---|---|---|
| Document title | Georgia | 20pt | bold |
| Heading 1 | Georgia | 15pt | bold |
| Heading 2 | Georgia | 13pt | bold |
| Heading 3 | Georgia | 12pt | bold |
| Body | Segoe UI | 11pt | regular, 1.15–1.3 leading |
| Quote | Segoe UI | 11pt | italic, left rule |
| Code / mono | Consolas | 9.5pt | regular |
Never Calibri or Aptos defaults left to run the document. No bold-and-italic
together for emphasis — pick one. Numbered lists max two levels.

## 3. Layout: margins, measure, rhythm
- Margins 1in top/bottom, 1.25in left/right; that keeps the measure near the
  65–75 characters per line a column needs to be readable.
- 8pt after each body paragraph, no first-line indents in business documents.
- 12pt before / 4pt after every heading; a heading is never the last line of a
  page (keep-with-next).
- Leave the opening page uncluttered: title, one-line date/author line, then
  straight into content. No cover-graphic bands, no page borders.

## 4. Images
- Real photographs, real diagrams, real screenshots — or none at all. A report
  with zero images and a clean table beats a generated banner.
- Max column width per image, caption BELOW in 9pt `#5A5F63`, figure numbers
  sequential ("Figure 2 — …").
- Banned: AI "concept" headers, stock handshake art, decorative rules, clipart.

## 5. Tables
- Hairline horizontal rules only (`#E4E7E8`), a stronger rule under the header
  row; no vertical gridlines, no full-cell colour fills except one header tint.
- Numbers right-aligned in tabular figures; text left; one alignment per column.
- Column headers in short word labels, sentence case, no all-caps rainbow rows.

## 6. Pre-ship QA (all ten)
1. One H1 (the title); the outline reads as a hierarchy with no skipped levels?
2. Every heading a real signpost, not a bolded sentence pretending to be one?
3. Measure still ~65–75 chars — no full-width page walls?
4. Body font Segoe UI at 11pt, headings Georgia — no Calibri/Aptos drift?
5. Accent count: only `#14677C` marks, or none? Any Office blue crept in?
6. Any red that is not a verdict? Recolor.
7. Any emoji anywhere in a business document? Remove.
8. Tables: right-aligned numerals, hairlines, no gridbox walls?
9. Every image carries data or evidence, with caption and figure number?
10. Read the first paragraph aloud: does it sound like a person, not boilerplate?

## 7. Verdict-red rule (echoes the app ledger)
Red appears only to state a negative verdict. If the document has nothing to
fail, it has no red in it anywhere.
