"use client";

/* ============================================================================
   DIFF — SIDE-BY-SIDE VIEWER
   ----------------------------------------------------------------------------
   Two panes, one truth: the old file on the left, the new file on the right,
   with deletion runs and addition runs zipped into adjacent rows so a
   replacement reads like one change instead of two distant scrolls. Context
   lines span both sides; hunk headers span the full width. Narrow screens
   scroll horizontally — code refuses to reflow.
   ========================================================================= */

import * as React from "react";

import { cn } from "@/lib/utils";

import type { DiffFile, DiffLine } from "./diff-types";
import { DiffStatsBar } from "./diff-stats";

/* ——— pairing ——— */

/**
 * One rendered row: a hunk header, or an aligned old/new pair. `old`/`new`
 * are individually optional — a pure insertion has no old side, a pure
 * deletion has no new side, and that blank is the alignment working.
 */
type SideRow =
  | { kind: "hunk"; line: DiffLine }
  | { kind: "row"; old?: DiffLine; new?: DiffLine };

/**
 * Zip del-runs against add-runs so a before/after reads as a replacement.
 * Context lines naturally carry both numbers; leftovers render as one-sided
 * rows with a quiet blank on the other side.
 */
export function pairLines(lines: DiffLine[]): SideRow[] {
  const rows: SideRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.type === "hunk") {
      rows.push({ kind: "hunk", line });
      i++;
      continue;
    }

    if (line.type === "del") {
      const dels: DiffLine[] = [];
      while (i < lines.length && lines[i].type === "del") dels.push(lines[i++]);
      const adds: DiffLine[] = [];
      while (i < lines.length && lines[i].type === "add") adds.push(lines[i++]);
      const pairs = Math.max(dels.length, adds.length);
      for (let p = 0; p < pairs; p++) {
        rows.push({ kind: "row", old: dels[p], new: adds[p] });
      }
      continue;
    }

    if (line.type === "add") {
      while (i < lines.length && lines[i].type === "add") {
        rows.push({ kind: "row", new: lines[i++] });
      }
      continue;
    }

    rows.push({ kind: "row", old: line, new: line });
    i++;
  }

  return rows;
}

/* ——— row coloring (same grammar as the unified viewer) ——— */

const OLD_TONE: Record<DiffLine["type"], string> = {
  del: "bg-destructive/10 border-l-2 border-destructive text-destructive",
  ctx: "border-l-2 border-transparent text-foreground/85",
  add: "border-l-2 border-transparent",
  hunk: "bg-secondary/50 text-muted-foreground",
};

const NEW_TONE: Record<DiffLine["type"], string> = {
  add: "bg-success/10 border-l-2 border-success text-success",
  ctx: "border-l-2 border-transparent text-foreground/85",
  del: "border-l-2 border-transparent",
  hunk: "bg-secondary/50 text-muted-foreground",
};

/* ——— one side of a row ——— */

function Side({
  line,
  side,
}: {
  line?: DiffLine;
  side: "old" | "new";
}) {
  const tone = side === "old" ? OLD_TONE : NEW_TONE;
  const no = side === "old" ? line?.oldNo : line?.newNo;
  const cls = line ? tone[line.type] : "border-l-2 border-transparent";

  return (
    <div className={cn("flex min-w-0 border-r border-border/60 last:border-r-0", cls)}>
      <span className="w-11 shrink-0 select-none px-2 text-right tabular-nums text-muted-foreground">
        {no ?? ""}
      </span>
      <span className="w-3.5 shrink-0 select-none text-center text-[length:var(--t-11)] opacity-60">
        {line?.type === "del" && side === "old"
          ? "−"
          : line?.type === "add" && side === "new"
            ? "+"
            : ""}
      </span>
      <span className="min-w-0 flex-1 whitespace-pre pr-4">
        {line ? line.text : ""}
      </span>
    </div>
  );
}

/* ——— the viewer ——— */

export interface SideBySideDiffProps {
  file: DiffFile;
  className?: string;
}

export function SideBySideDiff({ file, className }: SideBySideDiffProps) {
  const rows = React.useMemo(() => pairLines(file.lines), [file.lines]);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card",
        className,
      )}
    >
      {/* ——— file header ——— */}
      <div className="flex items-center gap-3 border-b border-border bg-secondary/30 px-3.5 py-2">
        <p
          className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-12)] text-foreground"
          title={file.path}
        >
          {file.path}
        </p>
        <DiffStatsBar file={file} showFileCount={false} />
      </div>

      {file.binary ? (
        <p className="px-3.5 py-4 text-[length:var(--t-12)] italic text-muted-foreground">
          Binary file — contents not shown.
        </p>
      ) : rows.length === 0 ? (
        <p className="px-3.5 py-4 text-[length:var(--t-12)] italic text-muted-foreground">
          No line changes.
        </p>
      ) : (
        <div className="scrollbar-minimal overflow-x-auto font-mono text-[length:var(--t-12)] leading-relaxed">
          {/* ——— pane headers ——— */}
          <div className="grid min-w-[44rem] grid-cols-2 bg-secondary/30 select-none">
            <span className="border-r border-border/60 px-3.5 py-1 text-[length:var(--t-11)] font-medium text-muted-foreground">
              Old
            </span>
            <span className="px-3.5 py-1 text-[length:var(--t-11)] font-medium text-muted-foreground">
              New
            </span>
          </div>

          {rows.map((row, i) =>
            row.kind === "hunk" ? (
              <div
                key={i}
                className="w-max min-w-full select-none bg-secondary/50 px-3 py-1 text-muted-foreground"
              >
                {row.line.text}
              </div>
            ) : (
              <div key={i} className="grid min-w-[44rem] grid-cols-2">
                <Side line={row.old} side="old" />
                <Side line={row.new} side="new" />
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
