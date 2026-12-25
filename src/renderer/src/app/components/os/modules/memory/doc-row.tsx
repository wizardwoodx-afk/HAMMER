"use client";

/* ============================================================================
   MEMORY — Doc rows & pinned cards
   ----------------------------------------------------------------------------
   The list row (a real <button>) and the pinned-strip card (also a button),
   plus the tiny mono kind badge and the plain-text preview helper that strips
   markdown syntax down to a single readable line.
   ========================================================================= */

import { Pin, Trash2 } from '@/components/ui/icons';
import { AgentAvatar, TagChip, timeAgo } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import type { OsMemoryDoc, MemoryKind } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { type ResolvedAuthor } from "./people";

/* ——— kind vocabulary ——— */

export const KIND_LABELS: Record<MemoryKind, string> = {
  doc: "doc",
  note: "note",
  thread_summary: "summary",
  skill_proposal: "proposal",
};

/** Tiny mono badge — the doc's kind, spelled in shorthand. */
export function KindBadge({ kind, className }: { kind: MemoryKind; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border border-border bg-secondary/60 px-1.5 py-px font-mono text-[length:var(--t-11)] font-medium leading-[1.4] text-muted-foreground",
        className,
      )}
    >
      {KIND_LABELS[kind]}
    </span>
  );
}

/* ——— preview: markdown stripped to one plain line ——— */

export function plainPreview(content: string, max = 90): string {
  const plain = content
    .split("\n")
    .map((l) =>
      l
        .replace(/^#{1,4}\s+/, "")
        .replace(/^[-*]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/^\|/g, "")
        .replace(/\*\*/g, "")
        .replace(/`/g, "")
        .trim(),
    )
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith("|") &&
        l !== "---" &&
        /* code-block content (JSON examples etc.) never makes a good preview */
        !/^[{}["]/.test(l),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max).trimEnd()}…` : plain;
}

/* ——— the doc row ——— */

export interface MemoryDocRemoval {
  confirming: boolean;
  busy: boolean;
  unavailable: boolean;
  onRequest: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function MemoryDocRow({
  doc,
  author,
  active,
  onOpen,
  removal,
}: {
  doc: OsMemoryDoc;
  author: ResolvedAuthor;
  active: boolean;
  onOpen: (id: string) => void;
  removal?: MemoryDocRemoval;
}) {
  return (
    <div
      className={cn(
        "group flex w-full items-start gap-2 px-4 py-3 transition-colors duration-150",
        "hover:bg-accent/40",
        active && "bg-accent/40",
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(doc.id)}
        aria-label={`Open doc: ${doc.title}`}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--shape-control)] text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        <AgentAvatar
          glyph={author.glyph}
          name={`${author.name} — ${author.kind === "agent" ? "agent" : author.title}`}
          accentIndex={author.accentIndex}
          size="sm"
          className="mt-0.5"
        />
        <span className="min-w-0 flex-1">
          {/* line 1 — title, kind, tags */}
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[length:var(--t-13)] font-medium text-foreground group-hover:text-foreground">
              {doc.title}
            </span>
            {doc.pinned && (
              <Pin
                aria-label="Pinned"
                className="size-3 shrink-0 fill-foreground/25 text-foreground/45"
                strokeWidth={1.7}
              />
            )}
            <KindBadge kind={doc.kind} />
            <span className="ml-auto hidden shrink-0 items-center gap-2 sm:flex">
              {(doc.tags ?? []).slice(0, 2).map((tag) => (
                <TagChip key={tag}>{tag}</TagChip>
              ))}
            </span>
          </span>
          {/* line 2 — preview */}
          <span className="mt-1 block truncate text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {plainPreview(doc.content)}
          </span>
          {/* line 3 — author, words, updated */}
          <span className="mt-1.5 flex items-center gap-2 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            <span className="truncate">{author.name}</span>
            <span aria-hidden className="text-border">·</span>
            <span>{doc.words} words</span>
            <span aria-hidden className="text-border">·</span>
            <span>{timeAgo(doc.updatedAt)}</span>
          </span>
        </span>
      </button>

      {removal && removal.confirming && (
        <div
          role="group"
          aria-label={`Remove saved memory: ${doc.title}`}
          className="flex shrink-0 flex-col items-end gap-1.5"
        >
          <span className="text-[length:var(--t-11)] font-medium text-destructive">
            Remove this memory?
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={removal.busy}
              onClick={removal.onConfirm}
              className="h-7 px-2 text-[length:var(--t-11)]"
            >
              {removal.busy ? "Removing…" : "Remove"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={removal.busy}
              onClick={removal.onCancel}
              className="h-7 px-2 text-[length:var(--t-11)]"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {removal && !removal.confirming && (
        <button
          type="button"
          aria-label={`Remove saved memory: ${doc.title}`}
          title={removal.unavailable ? "Removing is unavailable in this build" : "Remove saved memory"}
          disabled={removal.busy || removal.unavailable}
          onClick={removal.onRequest}
          className="mt-0.5 shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}

/* ——— the pinned-strip card ——— */

export function PinnedDocCard({
  doc,
  author,
  onOpen,
}: {
  doc: OsMemoryDoc;
  author: ResolvedAuthor;
  onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(doc.id)}
      aria-label={`Open pinned doc: ${doc.title}`}
      className={cn(
        "panel-surface group flex h-full flex-col items-start gap-2 p-3 text-left transition duration-200 ease-out",
        "hover:border-foreground/20 hover:bg-accent/40 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
      )}
    >
      <span className="flex w-full items-center gap-2">
        <Pin className="size-3 shrink-0 fill-ring/40 text-ring" strokeWidth={1.7} aria-label="Pinned" />
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-13)] font-medium text-foreground">
          {doc.title}
        </span>
        <KindBadge kind={doc.kind} />
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        {(doc.tags ?? []).slice(0, 3).map((tag) => (
          <TagChip key={tag}>{tag}</TagChip>
        ))}
      </span>
      <span className="mt-auto flex w-full items-center gap-2 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        <span className="truncate normal-case tracking-normal">{author.name}</span>
        <span aria-hidden className="text-border">·</span>
        <span className="shrink-0">{timeAgo(doc.updatedAt)}</span>
      </span>
    </button>
  );
}
