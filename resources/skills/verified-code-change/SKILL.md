---
name: Verified Code Change
description: Make a code edit that is proven by the project's own checks rather than by reading it back. Use for any bug fix, refactor, or feature that touches source files.
---

# Verified Code Change

The change is not finished when it looks right. It is finished when a command
that already exists in this repository says it is right, and you have read that
command's real output.

## Procedure

1. **Find the truth-teller first, before editing.** Look for the project's own
   entry points — `package.json` scripts, a Makefile, `pyproject.toml`,
   `Cargo.toml`, CI config. Note the exact commands for typecheck, test, and
   lint. Do not invent a command because it is conventional for the framework;
   use the one this repository actually ships.
2. **Run the relevant check on the unmodified tree.** You need to know which
   failures already existed. If a suite is red before you start, say so and
   record the baseline count so your result is comparable.
3. **Reproduce the defect.** For a bug, get the failure to appear on screen or in
   an exit code before you touch anything. A fix applied to an unreproduced bug
   is a guess. If you cannot reproduce it, stop and report what you tried.
4. **Change the smallest thing that addresses the cause.** Read the file before
   editing it. Prefer editing an existing function over adding a parallel one.
   Do not rename, reformat, or "while I am here" adjacent code — those changes
   hide the real diff and break review.
5. **Re-run the checks from step 1.** Then run the build if one exists. Report
   the exit codes you actually saw, not the ones you expected.
6. **Look for what you invalidated.** Grep for every caller of anything you
   changed, and for tests that assert on the old behaviour. A passing unit test
   can still sit on top of a broken integration.

## Reporting

State the split explicitly: what you verified by running, and what you did not
verify and why. "Typecheck and 1208 tests pass; the file explorer was not
exercised because it needs a model key" is a complete report. Silence about
untested paths is not.

## Never

- Never report a fix without the output of the command that proves it.
- Never delete or skip a failing test to get a green run.
- Never claim a UI change works from reading the JSX.
- Never assume a dependency is available because it is commonly used.
