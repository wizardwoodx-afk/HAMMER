"use client";

/* ============================================================================
   GENERATED FILES — the session's produced files as one card: tile
   header with count, one-line file rows (name left, Kind · EXT right)
   with a hover preview card beside each row, expand footer beyond the
   first three. Click opens the file; right-click reveals it. Purely
   presentational — the session view owns the open/reveal handlers and
   the expanded state.
   ========================================================================= */

import { motion } from "framer-motion";
import { useAppReducedMotion } from "../../../../lib/use-app-reduced-motion";
import { ChevronDown, FileText, MoreHorizontal, Package } from "../../../ui/icons";
import { cn } from "../../../../lib/utils";

export interface GeneratedFileEntry {
  id: string;
  name: string;
  relPath: string;
  kind?: string;
}

const KIND_LABELS: Record<string, string> = {
  document: "Document",
  spreadsheet: "Spreadsheet",
  presentation: "Presentation",
  image: "Image",
  code: "Code",
  data: "Data",
  archive: "Archive",
};

/** Split a file name so the extension survives truncation (middle truncate). */
function splitFileName(name: string): { base: string; ext?: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return { base: name };
  return { base: name.slice(0, dot), ext: name.slice(dot + 1) };
}

export function GeneratedFilesCard({
  artifacts,
  expanded,
  onToggleExpanded,
  onOpenAll,
  onOpen,
  onReveal,
  disabled,
}: {
  artifacts: GeneratedFileEntry[];
  expanded: boolean;
  onToggleExpanded: () => void;
  onOpenAll?: () => void;
  onOpen: (artifact: GeneratedFileEntry) => void;
  onReveal: (artifact: GeneratedFileEntry) => void;
  disabled?: boolean;
}) {
  const reduceMotion = useAppReducedMotion();
  if (artifacts.length === 0) return null;
  const visible = expanded ? artifacts : artifacts.slice(-3);
  return (
    <div className="rounded-2xl border border-border bg-card/45 p-2.5 shadow-sm">
      {/* header — icon tile, title + count line, Open action */}
      <div className="flex items-center gap-2.5 px-1.5 pb-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-secondary/70 text-muted-foreground">
          <Package className="size-4" strokeWidth={1.7} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
            Generated {artifacts.length} file{artifacts.length === 1 ? "" : "s"}
          </span>
          <span className="block text-[length:var(--t-11)] text-muted-foreground">
            {visible.length} of {artifacts.length} shown
          </span>
        </span>
        {onOpenAll && (
          <button
            type="button"
            onClick={onOpenAll}
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-secondary/50 px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            Open all
          </button>
        )}
      </div>
      <div className="space-y-0.5">
        {visible.map((artifact, i) => {
          const { base, ext } = splitFileName(artifact.name);
          const kindLabel = KIND_LABELS[artifact.kind ?? ""] ?? "File";
          return (
            <span key={artifact.id} className="group/file relative block">
              <motion.button
                type="button"
                initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: "spring", duration: 0.25, bounce: 0, delay: Math.min(i, 6) * 0.04 }}
                disabled={disabled}
                title={`${artifact.relPath} · click to open, right-click to reveal`}
                onClick={() => onOpen(artifact)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onReveal(artifact);
                }}
                className="flex w-full items-center gap-2.5 rounded-xl border border-border/50 bg-foreground/[0.02] py-1 pe-2.5 ps-1 text-left transition-[background-color,border-color] duration-150 hover:border-border hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:pointer-events-none disabled:opacity-50"
              >
                {/* the tile lifts toward the name on hover (the row's icon
                    leads the eye before the click) */}
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-secondary/70 text-muted-foreground transition-transform duration-150 ease-out group-hover/file:-translate-y-0.5 group-hover/file:translate-x-0.5">
                  <FileText className="size-4" strokeWidth={1.7} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 max-w-56 items-baseline text-[length:var(--t-13)] font-medium text-foreground">
                    <span className="min-w-0 truncate">{base}</span>
                    {ext && <span className="shrink-0 text-muted-foreground">.{ext}</span>}
                  </span>
                  <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                    {kindLabel}
                    {ext ? ` · ${ext.toUpperCase()}` : ""}
                  </span>
                </span>
              </motion.button>
              <button
                type="button"
                onClick={() => onReveal(artifact)}
                aria-label={`Reveal ${artifact.name}`}
                className="absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,background-color,color] duration-150 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 group-hover/file:opacity-100"
              >
                <MoreHorizontal className="size-3.5" strokeWidth={2} aria-hidden />
              </button>
              {/* hover preview — file identity at a glance, beside the row */}
              <span
                aria-hidden
                style={{ backgroundColor: "var(--background)" }}
                className="pointer-events-none absolute left-full top-0 z-30 ml-2 hidden w-72 rounded-xl border border-border p-3 opacity-0 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.45)] transition-opacity duration-150 group-hover/file:block group-hover/file:opacity-100"
              >
                <span className="flex items-center gap-2">
                  <FileText className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} />
                  <span className="min-w-0 flex-1 truncate text-[length:var(--t-13)] font-medium text-foreground">
                    {artifact.name}
                  </span>
                </span>
                <span className="mt-1.5 block break-all font-mono text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {artifact.relPath}
                </span>
                <span className="mt-2 flex items-center gap-1.5">
                  <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-foreground">
                    {kindLabel}
                  </span>
                  {ext && (
                    <span className="rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-medium text-foreground">
                      {ext.toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="mt-2 block text-[length:var(--t-11)] text-muted-foreground">
                  Click to open · Right-click to reveal
                </span>
              </span>
            </span>
          );
        })}
      </div>
      {artifacts.length > 3 && (
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          className="mt-1 flex h-7 w-full items-center justify-center gap-1 rounded-md text-[length:var(--t-12)] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          {expanded ? "Show less" : `Show ${artifacts.length - 3} more files`}
          <ChevronDown
            className={cn("size-3.5 transition-transform duration-200", expanded && "rotate-180")}
            strokeWidth={2}
            aria-hidden
          />
        </button>
      )}
    </div>
  );
}
