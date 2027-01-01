"use client";

/* ============================================================================
   REVIEW — Diff viewer
   ----------------------------------------------------------------------------
   The centerpiece of a change request: a file rail on the left (status letter,
   middle-truncated mono path, +/− counts; the selected file wears the ring
   accent) and the diff panel on the right (file header with status, counts,
   "View raw" toggle and one-tap patch copy, then the hunks). On narrow screens
   the rail becomes a horizontal file strip above the panel; on lg+ it is a
   sticky w-56 rail that rides along the scroll.
   ========================================================================= */

import { useState } from "react";
import { Copy, FileCode, FileDiff } from '@/components/ui/icons';
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/lib/orbit-toast";
import type {
  ChangeRequestFile,
  DiffFileStatus,
  OsChangeRequest,
} from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { DiffLines } from "./diff-lines";
import {
  FILE_STATUS_LABEL,
  FILE_STATUS_LETTER,
  buildRawPatch,
  copyToClipboard,
  truncateMiddle,
} from "./diff-utils";

/* ————————————————————————————————————————————————————————
   File status tones — semantic tokens, one accent
   ———————————————————————————————————————————————————————— */

const FILE_STATUS_TONE: Record<DiffFileStatus, string> = {
  added: "text-success",
  modified: "text-ring",
  deleted: "text-destructive",
  renamed: "text-warning",
};

const FILE_STATUS_BADGE: Record<DiffFileStatus, string> = {
  added: "border-success/25 bg-success/10 text-success",
  modified: "border-ring/25 bg-ring/10 text-ring",
  deleted: "border-destructive/25 bg-destructive/10 text-destructive",
  renamed: "border-warning/25 bg-warning/10 text-warning",
};

function FileStatusBadge({ status }: { status: DiffFileStatus }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border px-2 py-0.5 text-[length:var(--t-11)] font-medium",
        FILE_STATUS_BADGE[status],
      )}
    >
      <span aria-hidden className="font-mono font-semibold">
        {FILE_STATUS_LETTER[status]}
      </span>
      {FILE_STATUS_LABEL[status]}
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   File rail — one row per file, selected wears the accent
   ———————————————————————————————————————————————————————— */

function FileRailItem({
  path,
  status,
  additions,
  deletions,
  active,
  onSelect,
}: {
  path: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <li className="shrink-0 lg:w-full">
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        title={path}
        className={cn(
          "flex w-full items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left transition-[background-color,color,border-color] duration-200 ease-out",
          active
            ? "border-ring/25 bg-ring/10 text-foreground"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/50 font-mono text-[length:var(--t-11)] font-bold",
            FILE_STATUS_TONE[status],
          )}
        >
          {FILE_STATUS_LETTER[status]}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-11)]">
          {truncateMiddle(path)}
        </span>
        <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums">
          <span className="text-success">+{additions}</span>{" "}
          <span className="text-destructive">−{deletions}</span>
        </span>
      </button>
    </li>
  );
}

/* ————————————————————————————————————————————————————————
   File panel — header + hunks (or raw patch)
   ———————————————————————————————————————————————————————— */

function FilePanel({
  file,
  raw,
  onToggleRaw,
}: {
  file: ChangeRequestFile;
  raw: boolean;
  onToggleRaw: () => void;
}) {
  const rawPatch = raw ? buildRawPatch(file) : "";

  const copyPatch = async () => {
    const ok = await copyToClipboard(buildRawPatch(file));
    if (ok) toast("Patch copied to clipboard", { description: file.path });
    else toast.error("Copy failed — clipboard unavailable", { description: file.path });
  };

  return (
    <div className="panel-surface overflow-hidden rounded-xl">
      {/* ——— file header ——— */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2.5">
        <FileStatusBadge status={file.status} />
        <span
          className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-12)] text-foreground"
          title={file.path}
        >
          {file.path}
        </span>
        <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums" title={`${file.additions} additions, ${file.deletions} deletions`}>
          <span className="text-success">+{file.additions}</span>
          <span className="text-destructive"> −{file.deletions}</span>
        </span>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void copyPatch()}
              aria-label="Copy raw patch"
              className="size-7 text-muted-foreground hover:text-foreground"
            >
              <Copy className="size-3.5" strokeWidth={1.7} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">Copy raw patch</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onToggleRaw}
              aria-pressed={raw}
              className="h-7 gap-1.5 px-2 text-[length:var(--t-12)] font-medium"
            >
              {raw ? (
                <FileDiff className="size-3.5" strokeWidth={1.7} />
              ) : (
                <FileCode className="size-3.5" strokeWidth={1.7} />
              )}
              {raw ? "View diff" : "View raw"}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">
            {raw ? "Back to the tinted diff" : "Show the raw unified patch"}
          </TooltipContent>
        </Tooltip>
      </div>

      {/* ——— body: hunks, or the raw patch ——— */}
      {raw ? (
        <pre className="scrollbar-minimal overflow-x-auto px-3 py-3 font-mono text-[length:var(--t-12)] leading-[22px] whitespace-pre text-foreground/90">
          {rawPatch}
        </pre>
      ) : (
        <DiffLines file={file} />
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The viewer — rail + panel
   ———————————————————————————————————————————————————————— */

export function DiffViewer({ cr }: { cr: OsChangeRequest }) {
  const files = cr.files ?? [];

  /* selected file — falls back to the first file whenever the stored
     selection no longer exists (CR switched, file list changed) */
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);

  const selected =
    files.find((f) => f.path === selectedPath) ?? files[0] ?? null;

  if (files.length === 0) {
    return (
      <div className="panel-surface rounded-xl">
        <p className="px-4 py-8 text-center text-[length:var(--t-13)] text-muted-foreground">
          No files in this change request — an empty diff.
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[14rem_minmax(0,1fr)]">
      {/* ——— file rail: horizontal strip on mobile, sticky rail on lg+ ——— */}
      <aside className="lg:sticky lg:top-4 lg:max-h-[calc(100dvh-9rem)] lg:self-start lg:overflow-y-auto">
        <p className="mb-1.5 hidden px-2 text-[length:var(--t-11)] font-medium text-muted-foreground lg:block">
          Files changed
        </p>
        <ul className="scrollbar-minimal flex gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:pb-0">
          {files.map((file) => (
            <FileRailItem
              key={file.path}
              path={file.path}
              status={file.status}
              additions={file.additions}
              deletions={file.deletions}
              active={selected?.path === file.path}
              onSelect={() => {
                setSelectedPath(file.path);
                setRaw(false);
              }}
            />
          ))}
        </ul>
      </aside>

      {/* ——— diff panel ——— */}
      <div className="min-w-0">
        {selected && (
          <FilePanel
            key={selected.path}
            file={selected}
            raw={raw}
            onToggleRaw={() => setRaw((r) => !r)}
          />
        )}
      </div>
    </div>
  );
}
