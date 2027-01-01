---
name: Answer From My Files
description: Answer a question from the user's own files, citing the file and line behind every fact. Use when the answer should come from their workspace rather than the web.
---

# Answer From My Files

The user's own documents are the fastest authority on their own business, and the
most likely to be cited wrongly. The rule here is simple: a fact enters the answer
only after you opened the file that contains it, and the reader can get back to
that line without asking you where it came from.

## Procedure

1. **Search in more than one phrasing.** `search_files` for the exact term, then
   for a synonym, then for the past-tense or plural form. People write "onboarding"
   in one file and "first week" in another. One query is not a search.
2. **When the search comes up empty, look at what is there.** `list_files` with
   `depth` up to 5, then read the files whose names make them plausible. Report
   which folders you inspected. A null result is only useful when it is a searched
   result.
3. **Read the whole match, not the snippet.** `search_files` returns a few lines of
   context and that is not enough to quote. `read_file` for text, `read_document`
   for a document file, and keep going with `offset` when the header shows lines
   remaining. Note the file's date from its name or contents.
4. **Follow the trail once.** If a matching file names another file, a sheet, or a
   prior version, go and read that too. A note that says "see the pricing doc" is
   not evidence of the price.
5. **Cross-check before answering.** If two files state different values, report
   both with their dates and say which looks current. Do not silently prefer the
   one that fits your answer.
6. **Structure the reply.** The direct answer in the first sentence. Then the
   supporting points, each ending with `path:line` from the tool output. Then a
   short line on what these files do not cover.
7. **Escalate only out loud.** If the question needs current outside facts, say the
   workspace does not have it and then use `web_search` and `web_fetch` — and keep
   the web answer separate from the file-backed one, with sources of each kind
   clearly apart.

## Rules

- Cite only files you opened in this task. A path you remember from an earlier
  conversation is not a citation.
- Never present a snippet you did not read in context as a quote.
- Distinguish "the file says" from "I infer". Those are different claims.
- If the files genuinely do not answer it, the correct answer is "not in these
  files", followed by where you looked. That is a complete answer, not a failure.
- Do not copy personal data, credentials, or keys out of the workspace into the
  reply when a summary would do.

## Definition of done

Every factual sentence carries a file and line you actually opened, disagreements
between files surfaced rather than resolved quietly, gaps named, and the folders
searched listed when the answer was negative.
