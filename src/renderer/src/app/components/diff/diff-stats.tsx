"use client";

/* ============================================================================
   DIFF — STATS BAR
   ----------------------------------------------------------------------------
   The one-line summary of a change: "+X −Y" in tabular numerals with a
   segmented hairline bar. Reads a single file or a whole patch — and renders
   a calm muted bar when a change is pure whitespace-free (zero additions and
   zero deletions is a real edge case, not a crash).
   ========================================================================= */

import { cn } from "@/lib/utils";

import type { DiffFile, DiffStats } from "./diff-types";

/* ——— aggregation ——— */

/** Fold one or many files into a single stat line. */
export function summarizeDiff(files: DiffFile[]): DiffStats {
  return files.reduce<DiffStats>(
    (acc, file) => ({
      files: acc.files + 1,
      additions: acc.additions + file.additions,
      deletions: acc.deletions + file.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}

/* ——— the bar ——— */

export interface DiffStatsBarProps {
  file: DiffFile | DiffFile[];
  /** Show the "+X −Y" numbers (the bar alone is often enough in tables). */
  showNumbers?: boolean;
  /** Show the file count when given an array. Defaults to true. */
  showFileCount?: boolean;
  className?: string;
}

export function DiffStatsBar({
  file,
  showNumbers = true,
  showFileCount = true,
  className,
}: DiffStatsBarProps) {
  const files = Array.isArray(file) ? file : [file];
  const { additions, deletions, files: count } = summarizeDiff(files);
  const total = additions + deletions;

  return (
    <div
      className={cn(
        "flex items-center gap-2.5",
        className,
      )}
      aria-label={`${additions} additions, ${deletions} deletions`}
    >
      {showNumbers && (
        <>
          <span className="text-[length:var(--t-11)] font-medium tabular-nums text-success">
            +{additions}
          </span>
          <span className="text-[length:var(--t-11)] font-medium tabular-nums text-destructive">
            −{deletions}
          </span>
        </>
      )}

      {/* ——— segmented bar ——— */}
      <span className="flex h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-secondary">
        {total === 0 ? (
          <span className="h-full w-full bg-secondary" aria-hidden />
        ) : (
          <>
            {additions > 0 && (
              <span
                className="h-full bg-success"
                style={{ width: `${(additions / total) * 100}%` }}
                aria-hidden
              />
            )}
            {deletions > 0 && (
              <span
                className="h-full bg-destructive"
                style={{ width: `${(deletions / total) * 100}%` }}
                aria-hidden
              />
            )}
          </>
        )}
      </span>

      {showFileCount && Array.isArray(file) && files.length > 1 && (
        <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {count} {count === 1 ? "file" : "files"}
        </span>
      )}
    </div>
  );
}
