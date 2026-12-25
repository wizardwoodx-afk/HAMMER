---
name: Client Email Draft
description: Draft a client-facing email from a rough brief in the user's own voice and save it as a file. Use when someone has bullet points and needs the actual email.
---

# Client Email Draft

The app has no mail tool: nothing here sends anything. This skill produces an
email the user can read once and paste, in their voice, with every fact in it
either checked or flagged. The gap between a rough brief and a sendable email is
mostly missing specifics, and inventing those is the failure this guards against.

## Procedure

1. **Read the brief back to yourself.** Extract four things: who receives it, what
   you want them to do, by when, and what the user is offering or conceding. Put
   the missing ones on a list. If the ask is missing, that is the one question you
   must ask the user — an email without an ask is a newsletter.
2. **Get the voice.** Look for an existing voice card: `recall_memory` for the
   user's writing preferences, and `search_files` for a saved voice or style note
   in the workspace. If `match-my-writing-style` is listed, read it with
   `read_skill` and follow it. If there is no card, read three to five recent files
   the user wrote themselves — sent emails, notes, docs — with `read_file` and
   match sentence length, greetings, sign-offs, and whether they use contractions.
   If there is nothing to learn from, write neutral and direct and say you had no
   sample.
3. **Check every fact in the brief against the workspace.** Amounts, dates, names,
   deliverables. Use `search_files` then `read_file` on what matches. Anything you
   cannot find, leave in the draft as a bracketed placeholder and list the
   placeholders at the bottom. Never invent a price, a deadline, or a term.
4. **Draft it.** Subject line under eight words saying what happens next. Greeting
   the user actually uses. Two to four short paragraphs: the situation, the
   consequence, the ask. One ask, not three. A sign-off copied from their real
   emails. No throat-clearing opener.
5. **Keep the register on the channel.** An email to a new client is not a message
   to a long-standing one. If the brief does not say which, ask.
6. **Save the draft.** `create_document` when the user wants a file to open, or
   `write_file` for a plain text draft in the workspace, which needs Cowork mode.
   Paste the draft into your reply as well so it can be read without opening
   anything.
7. **State what is unverified.** Hand over with the placeholders listed and the one
   line you could not confirm.

## Rules

- Never send, never claim an email was sent, and never offer to. There is no send
  tool here. The user sends it.
- Do not put credentials, API keys, passwords, or another client's data into the
  draft, and do not pull them out of other files "for context".
- Do not soften a fact the user needs to hear, and do not sharpen one they did not
  say.
- If the brief is angry, draft the version that still works in two years, and tell
  the user what you changed.

## Definition of done

A draft on disk and inline, in the user's register, with a single clear ask, every
number either sourced or bracketed, and an explicit statement that it has not been
sent and cannot be sent from here.
