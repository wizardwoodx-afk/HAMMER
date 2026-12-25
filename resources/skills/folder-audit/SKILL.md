---
name: Folder Audit
description: Inventory a directory, find duplicates and clutter, and propose an organisation the user approves before anything moves. Use for "tidy this folder", "what's in here", "find the duplicates", "clean up my downloads".
---

# Folder Audit

Reorganising someone's files without asking is the fastest way to lose their
trust and their data. This skill proposes; it never moves anything first.

## Procedure

1. **Inventory without modifying.** `list_files` recursively, then summarise:
   total count, size by extension, size by subdirectory, and the date range.
   Look for the shapes that cause trouble — deep single-child chains, directories
   with more than a few hundred entries, and files over a gigabyte.
2. **Find real duplicates, not same-named files.** Compare by size first, then
   by content hash for anything sharing a size. Two files called `report.pdf`
   with different hashes are different documents; say so rather than treating
   them as duplicates.
3. **Classify by what the file is, not by its name.** Read the header of anything
   ambiguous — `read_document`, `read_file`, or `extract_archive` with a listing
   rather than an unpack. A `.jpg` that is actually a PDF is a broken export, not
   an image.
4. **Draft the target structure.** Propose the smallest scheme that solves the
   stated problem. Prefer the organising axis the user already reveals — if they
   name files by date, sort by date; if by project, sort by project. Do not impose
   a taxonomy they will not maintain.
5. **Show the plan as a diff.** List every intended move as
   `old path → new path`, plus every intended deletion separately from every
   intended move. Deletions always need explicit approval; moves need approval
   once the plan is shown.
6. **Execute in a recoverable order.** Create the destination directories before
   moving into them. Move rather than copy when the source and destination are on
   the same volume. Do the deletions last, after the moves are confirmed.
7. **Verify the end state.** Re-list and confirm the counts match what you
   predicted. Report any file that did not land.

## Rules

- Never `delete_path` a file you have not opened or hashed.
- Never touch dotfiles, `node_modules`, virtual environments, or anything inside
  an application's own data directory unless asked specifically.
- If the folder is a git repository or a build tree, stop and say so — the
  layout is load-bearing and a tidying pass breaks it.
- One undo-able step at a time. If a move fails halfway, report exactly which
  files are where.
