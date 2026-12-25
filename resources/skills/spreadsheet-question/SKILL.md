---
name: Spreadsheet Question
description: Read a spreadsheet, answer one specific question from its rows, and write the answer to a new sheet. Use when someone asks a number-question about a workbook.
---

# Spreadsheet Question

A question about a sheet fails in three ways: the column the question needs does
not exist, blanks and text get read as zeros, and the answer is written over the
data. This skill answers the question asked and leaves the source untouched.

## Procedure

1. **Find the workbook.** `list_files`, then `search_files` if the name is unclear.
   If several match, list them and ask which — a wrong file gives a confident
   wrong number.
2. **Learn the shape before computing.** `read_document` on the file. Note the
   sheet names, the real header row (it is often row 2 or 3, not row 1), the units,
   the currency, and the total line count in the header the tool returns. Pull
   further slices with `offset` and `limit` if the sheet is long.
3. **Restate the question as arithmetic.** Which column, filtered by what, reduced
   how. Write that one line before you compute. If the question implies a metric
   the sheet does not define — "margin" without saying which — say what is missing
   and state the definition you are using rather than choosing silently.
4. **Compute with a tool, not by eye.** For totals, counts, and per-column
   summaries use `studio_spreadsheet_op` with `action` set to `read_summary`. For
   anything it cannot do on a large sheet, use `run_command` against the file in
   Cowork mode — it always asks the user first. Never estimate a total from
   sampled rows and present it as exact.
5. **Count the exclusions.** Tally blank cells, text in numeric columns, and rows
   that fail your filter. Report that count. Dropping eight rows quietly is how a
   wrong number reaches a decision.
6. **Sanity-check the answer.** Compare its magnitude against the row count and
   the period covered. An average of 40 hours per day is arithmetic you got wrong,
   not a fact about the business.
7. **Write the answer to a new sheet.** `create_spreadsheet` for a separate
   answer workbook, or `studio_spreadsheet_op` with `add_rows` onto a new
   `sheetName` such as `Answer Q3 spend`. Include the question, the answer, the
   calculation, the exclusions, and the source file. Never write into a sheet that
   already holds data.
8. **Prove it.** `read_document` the output file and quote the answer cell and the
   row count back to the user.

## Rules

- The source workbook is read-only for this job. A change to it needs the user to
  ask for that change specifically.
- Report a blank as a blank. Never convert an empty cell to zero to make a
  calculation run.
- If the sheet has no rows matching the filter, say so plainly — zero is an answer
  only when you verified the filter, not when it simply found nothing.
- Keep the period and unit in the answer text, not only in the column header.

## Definition of done

The question restated in arithmetic, the number produced by a tool, exclusions
counted, the answer written to a new sheet in a new file or a clearly named new
sheet, and the output read back.
