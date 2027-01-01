---
name: Financial Spreadsheet Architect
description: Professional spreadsheet and tabular data design. Eliminates unformatted AI numbers, missing formulas, and messy layouts. Automatically applies frozen header rows, clean currency/percentage number formatting, dynamic auto-sum totals, and clear column widths. Use when creating spreadsheets, budgets, ledgers, financial models, or tabular data (.xlsx).
---

# Financial Spreadsheet Architect

Spreadsheets are computational models and auditable ledgers. When generating spreadsheets
with `create_spreadsheet` and the spreadsheet tools, apply strict financial analyst conventions.

## Core Principles

1. **Explicit Number Formatting**:
   - Currency: `$#,##0` or `$#,##0.00`
   - Percentages: `0.0%`
   - Counts/Units: `#,##0`
   - Dates: `YYYY-MM-DD`
   - Never output raw unformatted floats (e.g. `12450.333333`).

2. **Structural Design & Freezing**:
   - Row 1: Clear workbook title and date range in bold.
   - Row 3: Bold column headers with distinct subtle fill (`#F3F4F6` or dark corporate slate).
   - Freeze header rows so large sheets remain navigable.
   - Column auto-fit with 15% safety padding to prevent `###` overflow truncation.

3. **Dynamic Formulas over Hardcoded Totals**:
   - Always write `=SUM(B4:B15)` rather than calculating numbers in Python/Node and pasting static text.
   - Total rows must have top thin border and bottom double border (standard accounting underline).

4. **Logical Layout**:
   - Primary identifier in column A (Item / Account / Category).
   - Time periods from left to right (Jan -> Dec or Q1 -> Q4).
   - Variance columns clearly labeled (`$ Variance`, `% Change`).
