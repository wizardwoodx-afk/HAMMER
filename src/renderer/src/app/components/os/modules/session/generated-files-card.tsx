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
import {
  ChevronDown,
  FileArchive,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  MoreHorizontal,
  Package,
  Presentation,
  type LucideIcon,
} from "../../../ui/icons";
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

interface FileVisual {
  Icon: LucideIcon;
  label: string;
  tileClass: string;
}

function visualForFile(ext?: string, kind?: string): FileVisual {
  const e = (ext ?? "").toLowerCase();
  if (e === "pdf") {
    return {
      Icon: FileText,
      label: "PDF",
      tileClass: "border-rose-500/25 bg-rose-500/12 text-rose-400",
    };
  }
  if (e === "ppt" || e === "pptx" || e === "key" || kind === "presentation") {
    return {
      Icon: Presentation,
      label: "Presentation",
      tileClass: "border-amber-500/25 bg-amber-500/12 text-amber-400",
    };
  }
  if (e === "xls" || e === "xlsx" || e === "csv" || e === "tsv" || kind === "spreadsheet") {
    return {
      Icon: FileSpreadsheet,
      label: "Spreadsheet",
      tileClass: "border-emerald-500/25 bg-emerald-500/12 text-emerald-400",
    };
  }
  if (e === "doc" || e === "docx" || e === "rtf") {
    return {
      Icon: FileText,
      label: "Document",
      tileClass: "border-blue-500/25 bg-blue-500/12 text-blue-400",
    };
  }
  if (e === "md" || e === "markdown" || e === "txt") {
    return {
      Icon: FileText,
      label: "Document",
      tileClass: "border-sky-500/25 bg-sky-500/12 text-sky-400",
    };
  }
  if (
    ["png", "jpg", "jpeg", "webp", "svg", "gif", "bmp"].includes(e) ||
    kind === "image"
  ) {
    return {
      Icon: FileImage,
      label: "Image",
      tileClass: "border-violet-500/25 bg-violet-500/12 text-violet-400",
    };
  }
  if (
    ["ts", "tsx", "js", "jsx", "py", "json", "html", "css", "sql", "sh", "yml", "yaml", "rs", "go"].includes(e) ||
    kind === "code"
  ) {
    return {
      Icon: FileCode2,
      label: "Code",
      tileClass: "border-cyan-500/25 bg-cyan-500/12 text-cyan-400",
    };
  }
  if (["zip", "tar", "gz", "rar", "7z"].includes(e) || kind === "archive") {
    return {
      Icon: FileArchive,
      label: "Archive",
      tileClass: "border-border bg-secondary/80 text-muted-foreground",
    };
  }
  return {
    Icon: FileText,
    label: KIND_LABELS[kind ?? ""] ?? "File",
    tileClass: "border-border/60 bg-secondary/70 text-muted-foreground",
  };
}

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
          const visual = visualForFile(ext, artifact.kind);
          const FileIcon = visual.Icon;
          const kindLabel = visual.label;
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
                className="flex w-full items-center gap-3 rounded-xl border border-border/60 bg-card/70 px-2.5 py-2 text-left transition-[background-color,border-color] duration-150 hover:border-border hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:pointer-events-none disabled:opacity-50"
              >
                <span
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-lg border transition-transform duration-150 ease-out group-hover/file:-translate-y-0.5",
                    visual.tileClass,
                  )}
                >
                  <FileIcon className="size-4" strokeWidth={1.75} aria-hidden />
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
