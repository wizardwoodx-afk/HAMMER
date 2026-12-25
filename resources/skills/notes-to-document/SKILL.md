---
name: Notes To Document
description: Merge a folder of scattered notes into one structured document with the source files named under each section. Use when loose notes must become one readable deliverable.
---

# Notes To Document

Scattered notes are not a draft. They are evidence. This skill turns a pile of
files into one document without losing the thread of where each statement came
from, so a reader can check any line against its origin.

## Procedure

1. **Map the pile before reading it.** `list_files` on the folder with `depth` up
   to 5. Report the file count, the formats present, and the date range you can
   infer from names. If the listing is empty or the path does not exist, say so
   and list the parent folder — do not guess at a different location.
2. **Read everything that is text.** `read_file` for `.md`, `.txt`, `.csv`;
   `read_document` for `.docx`, `.pdf`, `.xlsx`. Read each file completely —
   repeat with `offset` until you have the last line. Skip binaries and images,
   and name the files you skipped rather than silently dropping them.
3. **Cluster into themes.** Group the material by what it is about, not by which
   file it came from or when it was written. Four to eight clusters is usually
   right; if you have fifteen, you are sorting files, not ideas. Keep a one-line
   note of which source files feed each cluster.
4. **Choose the structure.** Let the clusters suggest the outline. Only if the
   shape is genuinely ambiguous, ask one question: what the document is for and
   who reads it. Do not ask permission for an outline that is obvious.
5. **Draft section by section.** One section per cluster. Merge duplicate
   statements and keep the most specific version — the one with a number, a date,
   or a name. Where two notes contradict each other, keep both and say they
   conflict; do not pick a winner silently.
6. **Name the sources under each section.** End every section with the files it
   came from. This is the part that makes the document trustworthy.
7. **Build the file.** `create_document` with the assembled Markdown. Use
   `write_file` instead only when the user wants a Markdown file in the workspace,
   which needs Cowork mode.
8. **Verify the artifact landed.** `read_document` the output and confirm the
   section headings match your outline, then tell the user the path.
9. **Close the gaps explicitly.** If a cluster has an obvious hole, add a short
   "Open questions" section listing it. Do not fill the hole with plausible prose.

## Rules

- Never move or delete the source notes as part of this job. If the pile should
  be tidied afterwards, propose it and wait — `move_path` and `delete_path` need
  the user's approval.
- Date-order anything the document sequences. Prefer a dated statement over an
  undated one even when the undated one reads better.
- Never invent a figure to make a section feel complete; quote the file or leave
  the line out.
- Carry dates as written in the notes. If a note says "next week", keep that
  wording and flag it.

## Definition of done

One document on disk, every section traceable to named source files, contradictions
flagged rather than resolved by guesswork, skipped files listed, and you have read
the output back.
