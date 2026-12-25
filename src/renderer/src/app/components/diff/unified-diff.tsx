"use client";

/* ============================================================================
   DIFF — UNIFIED VIEWER
   ----------------------------------------------------------------------------
   The single-pane reader: monospace rows at reading size, a two-column
   gutter of old/new line numbers, and one color grammar — green left border
   for additions, red for deletions, quiet secondary for hunk headers. Long
   files collapse to their first lines with an honest "Show all N" button,
   and the whole raw patch is one click away on the copy button.
   ========================================================================= */

import * as React from "react";
import { Check, Copy, FileWarning, ChevronsDownUp, ChevronsUpDown } from '@/components/ui/icons';

import { cn } from "@/lib/utils";

import type { DiffFile, DiffLine } from "./diff-types";
import { DiffStatsBar } from "./diff-stats";

/* ——— constants ——— */

/** Lines shown while collapsed. */
const COLLAPSED_LINES = 12;

/* ——— clipboard with a graceful fallback ——— */

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the textarea path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** Rebuild the raw "+" / "−" / " " patch for one file. */
function fileToPatch(file: DiffFile): string {
  if (file.binary) return `Binary file ${file.path} differs`;
  return file.lines
    .map((line) => {
      if (line.type === "hunk") return line.text;
      if (line.type === "add") return `+${line.text}`;
      if (line.type === "del") return `-${line.text}`;
      if (line.text.startsWith("\\")) return line.text;
      return ` ${line.text}`;
    })
    .join("\n");
}

/* ——— row coloring ——— */

const ROW_TONE: Record<DiffLine["type"], string> = {
  add: "bg-success/10 border-l-2 border-success text-success",
  del: "bg-destructive/10 border-l-2 border-destructive text-destructive",
  ctx: "border-l-2 border-transparent text-foreground/85",
  hunk: "bg-secondary/50 border-l-2 border-transparent text-muted-foreground",
};

/* ——— the viewer ——— */

export interface UnifiedDiffProps {
  file: DiffFile;
  /** Lines shown while collapsed. Defaults to 12. */
  maxLines?: number;
  className?: string;
}

export function UnifiedDiff({
  file,
  maxLines = COLLAPSED_LINES,
  className,
}: UnifiedDiffProps) {
  const collapsible = file.lines.length > maxLines;
  const [collapsed, setCollapsed] = React.useState(true);
  const [copied, setCopied] = React.useState(false);
  const copyTimer = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyText(fileToPatch(file));
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1_600);
  };

  const visible = collapsed && collapsible
    ? file.lines.slice(0, maxLines)
    : file.lines;
  const hiddenCount = file.lines.length - visible.length;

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
        {collapsible && (
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            className="inline-flex items-center gap-1 rounded-[var(--shape-control)] px-2 py-1 text-[length:var(--t-11)] font-medium text-muted-foreground outline-none transition-colors duration-200 ease-out hover:bg-accent/50 hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            {collapsed ? (
              <ChevronsUpDown className="size-3.5" aria-hidden />
            ) : (
              <ChevronsDownUp className="size-3.5" aria-hidden />
            )}
            {collapsed ? `Show all ${file.lines.length}` : "Show less"}
          </button>
        )}
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied" : `Copy patch for ${file.path}`}
          className="rounded-md p-1.5 text-muted-foreground outline-none transition-colors duration-200 ease-out hover:bg-accent/50 hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          {copied ? (
            <Check className="size-3.5 text-success" aria-hidden />
          ) : (
            <Copy className="size-3.5" aria-hidden />
          )}
        </button>
      </div>

      {/* ——— body ——— */}
      {file.binary ? (
        <p className="flex items-center gap-2 px-3.5 py-4 text-[length:var(--t-12)] italic text-muted-foreground">
          <FileWarning className="size-3.5 shrink-0" aria-hidden />
          Binary file — contents not shown.
        </p>
      ) : file.lines.length === 0 ? (
        <p className="px-3.5 py-4 text-[length:var(--t-12)] italic text-muted-foreground">
          No line changes.
        </p>
      ) : (
        <div className="scrollbar-minimal overflow-x-auto font-mono text-[length:var(--t-12)] leading-relaxed">
          {visible.map((line, i) => {
            if (line.type === "hunk") {
              return (
                <div
                  key={i}
                  className={cn(
                    "w-max min-w-full bg-secondary/50 px-3 py-1 select-none",
                    line.text,
                  )}
                >
                  {line.text}
                </div>
              );
            }
            const sign =
              line.type === "add" ? "+" : line.type === "del" ? "−" : " ";
            return (
              <div
                key={i}
                className={cn("flex w-max min-w-full", ROW_TONE[line.type])}
              >
                <span className="w-10 shrink-0 select-none pr-2 text-right tabular-nums text-muted-foreground">
                  {line.oldNo ?? ""}
                </span>
                <span className="w-10 shrink-0 select-none pr-2 text-right tabular-nums text-muted-foreground">
                  {line.newNo ?? ""}
                </span>
                <span className="w-4 shrink-0 select-none text-center opacity-60">
                  {sign}
                </span>
                <span className="whitespace-pre pr-4">{line.text}</span>
              </div>
            );
          })}

          {hiddenCount > 0 && (
            <div className="bg-secondary/30 px-3 py-1.5 text-[length:var(--t-11)] text-muted-foreground">
              {hiddenCount} more line{hiddenCount === 1 ? "" : "s"} hidden —
              press “Show all {file.lines.length}” above to read them.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
