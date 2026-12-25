"use client";

/* ============================================================================
   DIFF — TYPE SYSTEM
   ----------------------------------------------------------------------------
   The parsed shape of a unified diff: files, lines with old/new numbering,
   and a summary stat. Line numbers are optional because hunk headers and
   "\ No newline" markers don't own one.
   ========================================================================= */

/* ——— lines ——— */

export interface DiffLine {
  /** add (+) · del (−) · ctx ( ) · hunk (@@) */
  type: "add" | "del" | "ctx" | "hunk";
  /** Content without its sign prefix (hunks keep their full "@@ … @@" text). */
  text: string;
  /** Line number on the old side, when the line has one. */
  oldNo?: number;
  /** Line number on the new side, when the line has one. */
  newNo?: number;
}

/* ——— files ——— */

export interface DiffFile {
  /** Path on the new side (the name the change lands under). */
  path: string;
  /** Count of "+" lines. */
  additions: number;
  /** Count of "−" lines. */
  deletions: number;
  /** Hunk + content lines, in order. */
  lines: DiffLine[];
  /** Binary change — content is not shown, only acknowledged. */
  binary?: boolean;
}

/* ——— stats ——— */

/** Aggregate summary across one or many files. */
export interface DiffStats {
  files: number;
  additions: number;
  deletions: number;
}
