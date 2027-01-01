---
name: Claim Fact Check
description: Check one stated claim against independent sources and report exactly what could not be verified. Use when the user asks whether a specific fact is true.
---

# Claim Fact Check

Research answers a question; this one judges a sentence the user already has. The
deliverable is a verdict per part of the claim plus an honest list of what stayed
unverified. A claim that survives on one source is not verified — it is repeated.

## Procedure

1. **Restate the claim verbatim,** then split it into the parts that can each be
   checked on their own. Name the load-bearing part — the one that, if wrong, makes
   the claim wrong. If the claim is too vague to split, ask for the version the user
   actually heard before searching.
2. **Check the user's own material first.** `search_files` across the workspace,
   then `context_spine_search` for local files, notes, and history. This is usually
   fast, and it tells you whether the claim came from one of their documents. But
   their own file is provenance, not corroboration — say which you have found.
3. **Search each part separately.** `web_search` per part, or
   `browser_stealth_search` where results are being blocked. Write down the query
   you used so it can be repeated.
4. **Read the actual pages.** `web_fetch` for a plain page. When a page needs
   rendered content, `browser_open` then `browser_extract`. For documentation,
   specifications, and knowledge-base pages prefer `firecrawl_scrape_docs`. Never
   rule on a page you only saw as a search snippet.
5. **Grade each part** with one of exactly these four:
   - Supported — two or more publishers that are genuinely independent, on the same
     fact, with dates.
   - Single source — one publisher only. Say so; do not upgrade it.
   - Contradicted — name both positions and which is better evidenced.
   - Not found — searched, nothing reliable. Keep the queries you tried.
   Two sites quoting one original are one source. Check whether the publisher is
   the party making the claim; self-reporting is not corroboration.
6. **Check freshness.** Note the publish date beside each source. For prices,
   versions, and headcounts, prefer the newest page even when an older citation
   looks tidier, and print the date.
7. **Verify local citations.** For anything backed by a Context Spine citation,
   run `context_spine_verify_citation` on the citation id and report whether it
   verified. Do not present a citation you did not check.
8. **Write the report.** `create_document`: the one-line verdict at the top, then
   one section per part with the grade and its URLs, then a final section listing
   what could not be verified and what would settle it. Only local evidence you
   actually read may be cited as such.
9. **Confirm the file exists** with `list_files` before telling the user it is done.

## Rules

- Do not average a contradiction into a hedge. Say the sources disagree.
- Mark inference explicitly — "the sources imply", never "the sources show".
- If the claim's premise is wrong, lead with the correction.
- A search result count, a ranking, or a sponsored page is not evidence.
- If the user's claim is about a person's health, legal position, or finances,
  report what the sources say and stop; do not extend it into advice.

## Definition of done

Every part graded with a real URL you opened, independence judged rather than
assumed, local citations verified, and a visible list of what is still unknown.
