---
name: Table Extraction
description: Pull tables and figures out of PDFs, spreadsheets, and scanned documents into clean tabular data, with the totals checked against the source. Use when someone hands you a document and wants its numbers somewhere usable.
---

# Table Extraction

Documents lie in three predictable places — merged cells, footnotes, and
rounded totals. This skill exists to catch those, not to move text around.

## Procedure

1. **Read before you parse.** Call `read_document` on the file and look at the
   whole thing first. Note the units, the currency, the period covered, and
   whether figures are in thousands. A column of numbers without its header row
   is worthless.
2. **Locate every table separately.** A document with three tables is three
   extractions. Record which page each came from so a wrong number can be traced.
3. **Extract with structure, not by eye.** For a spreadsheet use
   `create_spreadsheet` / `studio_manipulate_pdf` only after you know the shape.
   For a PDF, prefer the embedded text layer; fall back to `read_document` or an
   OCR path only when the text layer is absent or garbled.
4. **Normalise deliberately, and say what you changed.** One decision per column:
   dates to ISO 8601, numbers to plain values with the unit moved into the header,
   currency to one code, blanks to empty rather than zero. Never silently fill a
   blank with a plausible value — an empty cell is information.
5. **Reconcile against the document's own totals.** Sum your extracted rows and
   compare with the stated total. If they differ, the difference is almost always
   a missed row, a merged cell, or a subtotal you counted twice. Resolve it before
   delivering; if you cannot, print the discrepancy in the output rather than
   quietly dropping a row to make it balance.
6. **Deliver and prove it.** Write the file, then read it back and quote the row
   count and the first two rows so the reader can see what landed.

## Watch for

- Merged header cells that shift every column by one below the merge.
- "Total" rows that are already inside your sum.
- Parenthesised negatives — `(1,200)` means −1200.
- Thousands separators that are decimal markers in another locale; check whether
  the file uses `1.200,00` or `1,200.00` before you parse.
- Footnote markers glued to digits (`1,200³`).
- Percentages expressed on a different base in different tables.

## Definition of done

Row count matches the source, totals reconcile or the gap is stated, every column
has a declared type and unit, and the output file was read back.
