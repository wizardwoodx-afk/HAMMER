---
name: Document Compare
description: Compare two versions of a document and report only the changes that alter meaning. Use when someone has an old and a new file and needs to know what changed.
---

# Document Compare

Two versions of a document differ in hundreds of places and matter in four. The
value here is the separation: which edits change what the text commits the user to,
which are reflows of the same sentence, and what was deleted — because a deletion
leaves no trace on the page and is the easiest thing to miss.

## Procedure

1. **Get both files.** `list_files` to find the candidates; if the user names one
   version, `search_files` or list the folder for its sibling by name pattern.
   Confirm both open with `read_document` before comparing anything. If you cannot
   find two versions, say what you looked for and ask which pair.
2. **Read both completely.** `read_document` with `offset` and `limit` until you
   have every line of each. A comparison from partial reads produces a confident
   wrong answer.
3. **Diff long documents with a tool.** In Cowork mode, `run_command` with a real
   diff against the two paths gives you an exact change list; it always asks the
   user before running. For shorter documents, compare section by section and keep
   the line numbers.
4. **Do the structural pass first.** Headings added, removed, or reordered. A
   section moved to the back is a signal about priority that a line diff hides
   entirely.
5. **Classify every changed line** into one of four kinds:
   - Numbers, dates, and deadlines.
   - Names and roles — who now owes what.
   - Obligations and scope: verbs of commitment, notice periods, territory,
     exclusivity, liability, termination, payment terms.
   - Wording or formatting only, where the sentence says the same thing.
   Report the first three with the exact old text and the exact new text. Sum the
   fourth as a count and do not list it.
6. **List the deletions on their own.** Anything present in the old version and gone
   from the new, even if nothing replaced it. A dropped clause is the change people
   are most often surprised by later.
7. **Check for silent equivalence.** If the same sentence appears in both at a
   different line, that is not a change. Say so rather than padding the report.
8. **Deliver the brief.** `create_document` for a written comparison, with: the two
   filenames and their dates, a three-line summary of what actually moved, the
   substantive changes grouped by kind, then the deletions, then a count of the
   cosmetic edits. For a short diff, answer inline instead of creating a file.

## Rules

- Never edit either file as part of this job. The comparison is read-only.
- Report what the text says, not what it means for the user's position. This is not
  legal or financial judgement, and a document comparison must not read like one.
- If the two files differ so much that they may not be versions of the same
  document, stop and say so — a diff between unrelated files is noise.
- Do not fold scanned or image-only pages into a text comparison. State which pages
  you could not read.

## Definition of done

Both files read in full, substantive changes quoted in both old and new wording,
deletions listed separately, cosmetic edits counted rather than enumerated, and the
two source filenames and dates named in the report.
