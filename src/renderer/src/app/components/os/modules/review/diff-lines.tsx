"use client";

/* ============================================================================
   REVIEW — Diff lines
   ----------------------------------------------------------------------------
   The rendered geometry of one file's diff: hunk sections with mono @@ headers
   on a secondary strip, then the lines — each a full-width row of two gutters
   (old number, new number) and the code, tinted by type. Line numbers come
   from the hunk-header math in diff-utils, walked line by line. Long lines
   never wrap: the whole block scrolls horizontally as one sheet.
   ========================================================================= */

import { useMemo } from "react";
import {
  EmptyState,
} from "@/components/os/primitives";
import { FileX2 } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import type { ChangeRequestFile, DiffHunk } from "@/lib/types/selfimpulse";
import { annotateHunk, type AnnotatedLine } from "./diff-utils";

type AnnotatedType = AnnotatedLine["type"];

/* ————————————————————————————————————————————————————————
   One line — gutters + code, tinted by type
   ———————————————————————————————————————————————————————— */

/** Leading sign the raw diff would carry — kept so the code column reads true. */
function signOf(type: AnnotatedType): string {
  if (type === "add") return "+";
  if (type === "del") return "-";
  if (type === "ctx") return " ";
  return "";
}

const ROW_TONE: Record<AnnotatedType, string> = {
  add: "bg-success/8",
  del: "bg-destructive/8",
  ctx: "",
  meta: "",
};

const TEXT_TONE: Record<AnnotatedType, string> = {
  add: "text-success",
  del: "text-destructive",
  ctx: "text-foreground/90",
  meta: "text-muted-foreground",
};

function DiffLineRow({ line }: { line: AnnotatedLine }) {
  return (
    <div className={cn("flex w-full", ROW_TONE[line.type])}>
      {/* old line gutter */}
      <span
        aria-hidden
        className="w-10 shrink-0 select-none border-r border-border/50 pr-2 text-right font-mono text-[length:var(--t-11)] leading-[22px] tabular-nums text-muted-foreground/80 sm:w-12"
      >
        {line.oldNo ?? ""}
      </span>
      {/* new line gutter */}
      <span
        aria-hidden
        className="w-10 shrink-0 select-none border-r border-border/50 pr-2 text-right font-mono text-[length:var(--t-11)] leading-[22px] tabular-nums text-muted-foreground/80 sm:w-12"
      >
        {line.newNo ?? ""}
      </span>
      {/* code — never wraps; the sheet scrolls horizontally instead */}
      <span
        className={cn(
          "shrink-0 whitespace-pre px-3 font-mono text-[length:var(--t-12)] leading-[22px]",
          TEXT_TONE[line.type],
        )}
      >
        {signOf(line.type)}
        {line.text}
      </span>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   One hunk — @@ header strip, then its lines
   ———————————————————————————————————————————————————————— */

function HunkBlock({ hunk, last }: { hunk: DiffHunk; last: boolean }) {
  const lines = useMemo(() => annotateHunk(hunk), [hunk]);

  return (
    <section
      aria-label={`Hunk ${hunk.header}`}
      className={cn("border-border/60", !last && "border-b")}
    >
      <div className="bg-secondary/60 px-3 py-1 font-mono text-[length:var(--t-11)] whitespace-pre text-muted-foreground">
        {hunk.header}
      </div>
      {lines.map((line, i) => (
        <DiffLineRow key={i} line={line} />
      ))}
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   The sheet — every hunk of one file, one horizontal scroll
   ———————————————————————————————————————————————————————— */

export function DiffLines({ file }: { file: ChangeRequestFile }) {
  const hunks = file.hunks;

  if (hunks.length === 0) {
    return (
      <EmptyState
        icon={FileX2}
        title="No hunks in this file"
        description="The diff for this file carries no hunks — a binary change, a rename with no edits, or an empty stub."
        className="py-10"
      />
    );
  }

  return (
    <div className="scrollbar-minimal overflow-x-auto">
      {/* min-w-max makes the sheet as wide as its widest line, so every row's
          tint runs edge to edge and no line ever wraps */}
      <div className="min-w-max">
        {hunks.map((hunk, i) => (
          <HunkBlock key={hunk.header} hunk={hunk} last={i === hunks.length - 1} />
        ))}
      </div>
    </div>
  );
}
