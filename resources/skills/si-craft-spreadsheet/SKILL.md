---
name: Spreadsheet Craft (XLSX)
description: Premium analyst-grade doctrine for .xlsx workbooks built by create_spreadsheet. Enforces the cool-neutral ledger with header restraint (no candy fills), alignment and number-format rules (tabular numerals, accounting formats, right-aligned numbers), frozen headers and one-table-per-sheet layout. Use when creating or shaping any spreadsheet, workbook, budget, tracker or financial table as .xlsx.
metadata:
  validationStatus: authored-not-runtime-validated
---

# Spreadsheet Craft (XLSX)

This contract fires whenever `create_spreadsheet` (or a spreadsheet studio op)
is used. A premium workbook looks like a bank's, not like a rainbow. MUST rules.

## 1. Palette (the app colour ledger)
- Data cells stay unfilled white. Ink `#101112` text, hairline `#E4E7E8` bottom
  rules, a single stronger rule under the header row.
- Header restraint: bold ink text on the paper colour — no white-on-black bars,
  no blue/green/orange "Excel table style" fills, no theme accents.
- One accent for emphasis bands or KPI labels at most, from `#6B5210`,
  `#2F5D62` or `#1F3A5F`. Never more than one per workbook.
- Red is verdict-only: `#C1121E` marks negatives, breaches, failed checks and
  overdue cells — conditional formatting included. It is not a column colour.

## 2. Typography
| Role | Font | Size |
|---|---|---|
| Workbook title (row 1, first sheet) | Segoe UI | 14pt semibold |
| Column headers | Segoe UI | 11pt bold |
| Body data | Segoe UI | 11pt regular |
| Totals / summary rows | Segoe UI | 11pt bold |
| Notes / sources under the table | Segoe UI | 9pt `#5A5F63` |
Numerals must render in tabular figures so columns of digits align on the
decimal point; Consolas for any formula-display sheet.

## 3. Alignment and number formats (the real craft)
- Text left, numbers right, booleans centered, dates one consistent format
  (`DD MMM YYYY`) across the whole workbook. Never a number stored as text.
- Money `$#,##0.00` (or accounting `_($* #,##0.00_)`), percentages `0.0%`,
  counts `#,##0`, big metrics rounded with the unit in the header ("Revenue, $M").
- Totals row: top border + bold, computed with `=SUM()` formulas, never a
  hardcoded number.
- Wrap text only in note cells; row heights stay uniform.

## 4. Layout
- One table per sheet; sheet name is the table name, ≤31 chars, no "Sheet1".
- Freeze the header row; column widths fitted to content plus two.
- No merged cells anywhere inside a data region.
- Leave rows 2–3 blank after the title; sources and assumptions go below the
  table in 9pt notes, not in floating text boxes.

## 5. Charts in the workbook
- Single-hue series (the one accent; grey `#5A5F63` for context). No defaults'
  blue/orange/grey rainbow.
- Direct labels or a data table for ≤4 categories; no legend for one series.
- Strip gridline clutter, no 3D, no chart-area fills; titles state the takeaway.

## 6. Pre-ship QA (all ten)
1. Every sheet named for its table? Any leftover "Sheet1"?
2. Header row frozen, first row is genuinely the header?
3. Numbers right-aligned, text left, all numerals tabular?
4. Every monetary/percent column has a real number format, not a typed string?
5. Totals are formulas, and they actually sum?
6. Any rainbow fill, table style, or white-on-black header? Stripped?
7. Any red that is not a verdict/negative/breach? Recolor.
8. Any merged cell inside data? Unmerge.
9. Dates all one format; no text-that-looks-like-a-number?
10. Print-ready: column widths fitted, nothing truncating or spilling?

## 7. Verdict-red rule (echoes the app ledger)
Red is the workbook's alarm, nothing else. Zero negatives means zero red —
conditional-formatting rules included.
