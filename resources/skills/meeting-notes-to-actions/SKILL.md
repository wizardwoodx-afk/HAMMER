---
name: Meeting Notes To Actions
description: Turn a wall of meeting notes into owners, dates and follow-ups on a tracker sheet. Use when someone points at raw meeting notes and needs the commitments out of them.
---

# Meeting Notes To Actions

Meeting notes hide their commitments in prose. The output is not a summary — it is
a list you can act on, where a missing owner stays visibly missing. An invented
owner is worse than a blank one, because a blank gets noticed and an invention
gets blamed on someone.

## Procedure

1. **Get the notes.** `read_file` for text, `read_document` for a file. If the user
   refers to notes without naming a file, `search_files` for meeting-related names
   and `list_files` the notes folder, then show the candidates and ask which. If
   the notes are pasted into the conversation, use them directly.
2. **Mark every load-bearing line.** Read once and flag each sentence holding a
   commitment (a person plus a verb), a decision, or an open question. Record the
   line number — you will need it as the source for each row.
3. **Normalise each action into four fields.**
   - Owner: a name that appears next to the verb in the text. If none appears, the
     owner is `unassigned`, and that row goes on the exception list.
   - Action: verb first, twelve words or fewer. "Send the revised quote" beats
     "There was discussion about the quote."
   - Due date: as written. A relative phrase such as "by Friday" or "next week"
     stays in the row with the word `inferred` beside it, since the notes gave no
     anchor date.
   - Source: the file and line number.
4. **Deduplicate.** Two lines describing the same task become one row with the
   earliest date and both source lines. Do not merge items whose verbs differ.
5. **Separate the three kinds of output.** Actions need an owner and a date.
   Decisions need neither — they need recording. Open questions need a person who
   owes the answer. Do not mix them into one list.
6. **Write the tracker.** `create_spreadsheet` with three sheets: `Actions`
   (Owner, Action, Due, Status, Source), `Decisions` (Decision, Source), and
   `Needs an answer` (Question, Who, Source). Keep the header row explicit.
7. **Read it back and report the counts.** `read_document` the output, then state
   how many actions, how many decisions, how many unassigned owners, and how many
   rows where you had to infer a date.
8. **Offer the durable facts only.** If a decision will matter in later tasks, say
   you can save it with `remember`. Never save credentials or personal data.

## Rules

- Never invent an owner, a date, or a task that the notes do not contain.
- An action with no owner is reported as unassigned, not assigned to the user by
  default.
- Count the lines that produced nothing and say so. Notes that yield three actions
  from four pages are thin evidence, and the reader should know.
- If the notes are a transcript rather than notes, run the same pass but say that
  verbal "I'll probably try to" language is recorded as an action only when the
  speaker committed plainly.

## Definition of done

A tracker file on disk with actions, decisions, and open questions on separate
sheets, every row traceable to a line, blanks left blank and labelled, and the
counts read back from the file rather than from your draft.
