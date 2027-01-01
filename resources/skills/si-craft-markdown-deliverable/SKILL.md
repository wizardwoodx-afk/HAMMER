---
name: Markdown Deliverable Craft
description: Editorial doctrine for Markdown deliverables written with write_file (.md briefs, READMEs, handoffs, reports-as-markdown). Enforces a single-h1 heading hierarchy, one-idea lists, aligned tabular tables, reference hygiene, a human document voice with banned AI vocabulary, and conclusion-first structure. Use when writing or shaping any Markdown document, README, handoff note or brief.
metadata:
  validationStatus: authored-not-runtime-validated
---

# Markdown Deliverable Craft

This contract fires whenever the agent writes a `.md` deliverable with
`write_file`. Markdown has no colour and no fonts, so the craft is structure
and voice — which is exactly where generated slop shows. MUST rules.

## 1. Structure
- Exactly one H1: the document title. No skipped levels; ATX headings (`##`)
  only; heading text in sentence case, never all-caps shouts.
- Conclusion first: a TL;DR or verdict line under the title, then context,
  then detail. The reader decides in the first ten lines or leaves.
- One idea per bullet, ≤2 list levels; a 5-item wall of sub-bullets becomes a
  table or gets split under headings.
- Soft-wrap prose near 80 columns; a blank line around every block; no
  single-newline paragraph hacks.

## 2. Tables and code
- Table headers short and sentence-case; numeric columns aligned right with
  the `---:` separator so digits stack like tabular figures; one alignment per
  column, no ragged pipes.
- Fenced code blocks always carry the language tag; command blocks stay
  copy-paste clean (no `$` prompt noise unless showing literal output).
- No ASCII-art box drawings where a table works; no emoji column markers.

## 3. Link and reference hygiene
- Inline links with real anchor text ([the pricing page](url)) — never bare
  URLs in prose, never "click here".
- Citations next to the claim they support, footnote-style (`[^1]`) when a
  source list would bloat the paragraph.
- File references as paths in backticks, never as decorative text.

## 4. Voice (kills the AI tell faster than any style rule)
- Banned vocabulary: delve, leverage (as verb), seamless, unlock, elevate,
  robust, holistic, "in today's fast-paced world", "it's important to note".
- No emoji bullets, no emoji headings, no decorative `---` art between every
  section, no "Conclusion" section that restates the TL;DR verbatim.
- Headings say what the section proves ("Costs fell 18% after the switch"),
  not that a section exists ("Cost Analysis") — except in reference docs.
- Numbers with units and dates in full form (`3 Mar 2026`), never left vague.

## 5. Verdict marking (the red rule, translated)
- Markdown has no red, so a verdict gets the same reserve: one plain
  `VERDICT: PASS` / `VERDICT: FAIL` (or a single `> [!WARNING]` callout)
  per decision — never sprinkled `⚠️`/`❌` emoji, never warning-callout soup.

## 6. Pre-ship QA (all ten)
1. One H1, no skipped heading levels, sentence-case headings?
2. TL;DR or verdict in the first ten lines?
3. Any bullet list with 5+ items or 3 levels? Restructure.
4. Tables: right-aligned numerals, short headers, no ragged pipes?
5. Every code block language-tagged and actually runnable as written?
6. Links real, anchor text meaningful, zero bare URLs in prose?
7. Zero banned vocabulary words anywhere?
8. Zero emoji? (One reaction-level exception exists in chat, not in docs.)
9. Dates and units exact; no "recently" / "significantly" without a number?
10. Read the headings alone: do they tell the whole story in order?
