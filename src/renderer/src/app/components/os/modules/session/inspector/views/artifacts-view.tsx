"use client";

import { useState } from "react";
import { ChevronDown, FileCode2, FileSpreadsheet, FileText, Package } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { ArtifactPreview, type ArtifactLike } from "./artifact-previews";

/* ============================================================================
   SESSION INSPECTOR — artifacts view
   ----------------------------------------------------------------------------
   What the session produced: code, docs, data — each artifact a row with its
   kind icon, name, mono path, size chip and when it landed. A row expands
   into an inline preview (markdown paragraphs, a micro-caps table, a chart,
   code with line numbers) — one preview open at a time, so the shelf reads
   as a shelf, never as a wall. Rows breathe in on a 60ms stagger; hovering
   still lifts the eye affordance (a preview promise, not a navigation).
   ========================================================================= */

export interface ArtifactItem {
  id: string;
  name: string;
  kind: "code" | "doc" | "data";
  path: string;
  size: string;
  at: number;
  /** the file's real text, when the drive has it */
  content?: string;
}

/* ——— kind metadata: icon + tone (house tokens, never blue) ——— */

const KIND_META: Record<ArtifactItem["kind"], { Icon: LucideIcon; tone: string }> = {
  code: { Icon: FileCode2, tone: "text-ring" },
  doc: { Icon: FileText, tone: "text-muted-foreground" },
  data: { Icon: FileSpreadsheet, tone: "text-warning" },
};

/* ————————————————————————————————————————————————————————
   Preview adaptation — ArtifactItem rows become ArtifactLike
   previews. Only the file's real text is adapted: docs become
   lines, data becomes columns + rows, code stays code. A file
   with no content renders the preview's honest empty note.
   ———————————————————————————————————————————————————————— */

/** Adapts a shelf row into the preview shape the renderer understands. */
function toPreview(artifact: ArtifactItem): ArtifactLike {
  const base = { id: artifact.id, name: artifact.name, kind: artifact.kind };
  const content = artifact.content ?? "";
  if (artifact.kind === "doc") {
    return { ...base, lines: content.length > 0 ? content.split("\n") : [] };
  }
  if (artifact.kind === "data") {
    const rows = content
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => line.split(","));
    const [columns = [], ...rest] = rows;
    return { ...base, columns, rows: rest };
  }
  return { ...base, code: content };
}

/* ————————————————————————————————————————————————————————
   One artifact row — kind icon tile, name + mono path on the
   left; size chip, relative time and the expand chevron on the
   right. The whole row is the toggle: click (or Enter/Space) to
   fold a preview out under it.
   ———————————————————————————————————————————————————————— */

function ArtifactRow({
  artifact,
  index,
  expanded,
  onToggle,
}: {
  artifact: ArtifactItem;
  index: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const meta = KIND_META[artifact.kind];
  const Icon = meta.Icon;
  return (
    <div
      className="animate-fade-in rounded-lg"
      style={{ animationDelay: `${index * 60}ms` }}
    >
      {/* the row — a real disclosure button: click, Enter and Space all fold
          the preview out under it */}
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={`artifact-preview-${artifact.id}`}
        onClick={onToggle}
        className={cn(
          "group flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left",
          "transition-colors duration-150 hover:bg-accent/40",
          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
        )}
      >
        {/* kind icon tile */}
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/60",
            meta.tone,
          )}
        >
          <Icon className="size-3.5" strokeWidth={1.7} aria-hidden />
        </span>
        {/* name + path */}
        <span className="block min-w-0 flex-1">
          <span className="block truncate text-[length:var(--t-13)] font-medium leading-tight text-foreground">
            {artifact.name}
          </span>
          <span className="block truncate font-mono text-[length:var(--t-11)] leading-tight text-muted-foreground">
            {artifact.path}
          </span>
        </span>
        {/* size chip + time + the preview chevron */}
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {artifact.size}
          </span>
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {timeAgo(new Date(artifact.at).toISOString())}
          </span>
          <ChevronDown
            className={cn(
              "size-3 text-muted-foreground transition-transform duration-200 ease-out",
              expanded && "rotate-180",
            )}
            strokeWidth={1.8}
            aria-hidden
          />
        </span>
      </button>

      {/* the folded-out preview — one at a time across the shelf */}
      {expanded && (
        <div
          id={`artifact-preview-${artifact.id}`}
          className="animate-fade-in pl-[38px] pr-2 pt-1 pb-2"
        >
          <ArtifactPreview artifact={toPreview(artifact)} />
        </div>
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The empty shelf — a Package glyph, a sentence, a promise.
   ———————————————————————————————————————————————————————— */

function EmptyArtifacts() {
  return (
    <div className="animate-fade-in flex flex-col items-center justify-center gap-2.5 px-6 py-6 text-center">
      <span className="flex size-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
        <Package className="size-3.5" strokeWidth={1.5} aria-hidden />
      </span>
      <div className="space-y-0.5">
        <p className="text-[length:var(--t-12)] font-medium text-foreground">No artifacts yet</p>
        <p className="text-[length:var(--t-11)] text-muted-foreground">
          Code, docs and data the session writes land here
        </p>
      </div>
    </div>
  );
}

export function ArtifactsView({ artifacts }: { artifacts: ArtifactItem[] }) {
  /* one preview open at a time — the shelf stays a shelf */
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (artifacts.length === 0) return <EmptyArtifacts />;

  return (
    <div className="flex flex-col gap-1.5 p-3">
      {artifacts.map((artifact, i) => (
        <ArtifactRow
          key={artifact.id}
          artifact={artifact}
          index={i}
          expanded={selectedId === artifact.id}
          onToggle={() =>
            setSelectedId((current) => (current === artifact.id ? null : artifact.id))
          }
        />
      ))}
    </div>
  );
}
