---
name: Document To Deck Outline
description: Turn an existing document into a slide outline with one assertion per slide, then build the deck. Use when the user has a written document and must present it.
---

# Document To Deck Outline

A document explains; a deck decides. This skill converts prose into a small number
of claims in the order that carries an argument, and it shows the outline before
any file is built — changing eight lines of text is cheap, rebuilding a deck is
not.

## Procedure

1. **Read the source completely.** `read_document` on the file, then continue with
   `offset` until the header says you have reached the last line. If there is no
   document to read, `list_files` and ask which file — do not work from the
   conversation's memory of it.
2. **Establish the decision.** One sentence: what you want the room to conclude or
   approve. If that cannot be named, ask once. Everything downstream is judged
   against it.
3. **Harvest assertions, not topics.** Pull sentences from the document that state
   a conclusion. A topic label — "Market Overview", "Q3 Results" — is not an
   assertion; rewrite it into the claim it hides, or discard it. Keep only
   assertions that serve the decision in step 2.
4. **Sequence for the argument.** Usually: the situation, what is wrong or open, the
   answer, the proof, the cost, the ask. Target one cover plus eight to ten content
   slides. If an assertion needs an "and", split the slide.
5. **Write the outline as plain text first.** Per slide: the assertion as a
   headline of twelve words or fewer, up to four supporting lines each traceable to
   a named section of the document, and the source section beside it. Flag any slide
   whose proof is not in the document — that is a data gap, not a writing problem.
6. **Show the outline and wait.** Send the outline to the user before building. In
   Cowork mode, keep a copy with `write_file` as a Markdown draft in the workspace.
7. **Check the craft rules.** `read_skill` on `executive-presentation-designer`
   before building, so headlines stay assertions and slides avoid stacked bullets.
8. **Build it.** `create_presentation` with `filename`, `title`, `subtitle`, and one
   entry per slide holding the assertion as `title` and the proof as `bullets`. The
   tool caps a deck at 30 slides; if the outline is longer, cut it rather than split
   it across two files.
9. **Verify what landed.** `read_document` the `.pptx` and confirm the slide count
   and the headlines, then report the file path.

## Rules

- Every bullet must trace to the source document. Numbers keep their unit and their
  period — "32%" with no basis is an invention.
- Do not paste paragraphs onto slides. If it reads like a document, it is the wrong
  shape.
- When the document is thin, say what is missing instead of filling the deck with
  restatements.
- Do not overwrite the source document. The deck is a new file.

## Definition of done

An outline approved or delivered before building, every slide a single assertion,
every supporting line sourced, the deck built with the presentation tool, and the
finished file read back to confirm it landed.
