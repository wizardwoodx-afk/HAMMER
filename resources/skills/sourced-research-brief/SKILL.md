---
name: Sourced Research Brief
description: Research a question on the open web and deliver a short brief where every claim carries a link to the page that supports it. Use when the user asks to research, compare, check, or find out something current.
---

# Sourced Research Brief

Produce a brief the reader can verify without re-doing the work. An unsourced
claim is a failure of this skill even when it is correct.

## When to use

"Research X", "what's the current state of Y", "compare A and B", "is it true
that Z". Do not use it for questions the local files already answer — search
the workspace with `search_files` first.

## Procedure

1. **Split the question.** Write down the 3–6 sub-questions that together answer
   it. Say which one the user actually cares about; that one gets the most sources.
2. **Search broadly, then read narrowly.** Use `browser_stealth_search` for each
   sub-question. Take the three most promising results per sub-question and pull
   their real text with `browser_extract` or `firecrawl_scrape_docs`. Never cite
   a page you only saw in a search snippet — snippets are headlines, not evidence.
3. **Triangulate before you write.** A claim goes in the brief only when two
   independent pages support it. "Independent" means different publishers, not
   one site quoting another. Where the sources disagree, keep both positions and
   say which is better supported; do not average them.
4. **Date everything.** Record the publication date beside each source. For
   prices, versions, funding rounds and headcounts, prefer the newest source even
   when an older one makes a better-looking citation, and say the date in the brief.
5. **Write the brief.** Structure: a two-sentence answer at the top, then one
   section per sub-question, then a short "what I could not establish" section.
   Put the citation inline at the end of the sentence it supports.
6. **Deliver a real file.** Use `create_document` for a `.docx` or `create_pdf`
   when the user wants something to forward. Keep the source list at the end with
   full URLs. Confirm the file exists with `read_file` or `list_files` before you
   tell the user it is finished.

## Honesty rules

- Say "I could not find this" rather than filling the gap with a plausible guess.
- Mark inference explicitly: "the sources imply", never "the sources show".
- If the user's premise is wrong, lead with that correction, not with the answer
  to the question as asked.
- Never present a search result count, a ranking, or an ad as evidence.

## Definition of done

Every factual sentence has a link beside it; the brief states what is unknown;
the deliverable file is on disk and you have read it back.
