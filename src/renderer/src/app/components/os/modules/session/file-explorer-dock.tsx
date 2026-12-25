"use client";

/* ============================================================================
   FILE EXPLORER DOCK — trigger-based, right side of the session pane.
   ----------------------------------------------------------------------------
   Never permanently docked: it mounts only when summoned — the Files
   toggle in the composer dock, or opening a generated file — and unmounts
   on close (X, toggle again, or Escape). Two panes like a classic explorer
   split: the folder listing on the left (roots, filter, breadcrumb,
   entries), the preview on the right. Images (svg/png/jpg/…) render as
   images with a zoom cluster; everything else goes through the shared
   file viewer. Browsing runs on the SESSION task's workspace through the
   same listDirectory/readWorkspaceFile bridge the Drive explorer uses —
   the hook is shared, only the task differs.
   ============================================================================ */

import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Search,
  X,
} from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { useLocalExplorer } from "../drive/local-explorer";
import { FileViewer, type ViewerFile } from "../drive/file-viewer";
import { imageDataUrl, isPreviewImage } from "./file-explorer-helpers";

/* ——— zoom glyphs (drawn inline; the icon barrel has no zoom set) ——— */

function ZoomGlyph({ kind }: { kind: "in" | "out" | "fit" }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      {kind === "fit" ? (
        <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
      ) : (
        <>
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="M15.5 15.5 21 21" />
          <path d={kind === "in" ? "M10.5 8v5M8 10.5h5" : "M8 10.5h5"} />
        </>
      )}
    </svg>
  );
}

function ZoomControls({ zoom, onZoom, onFit }: { zoom: number; onZoom: (z: number) => void; onFit: () => void }) {
  const btn =
    "flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";
  return (
    <div
      className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-lg border border-border/70 bg-card p-1 shadow-lg"
      role="group"
      aria-label="Image zoom"
    >
      <button type="button" className={btn} aria-label="Zoom out" onClick={() => onZoom(zoom - 0.25)}>
        <ZoomGlyph kind="out" />
      </button>
      <span className="min-w-10 text-center text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {Math.round(zoom * 100)}%
      </span>
      <button type="button" className={btn} aria-label="Zoom in" onClick={() => onZoom(zoom + 0.25)}>
        <ZoomGlyph kind="in" />
      </button>
      <button type="button" className={btn} aria-label="Fit to pane" onClick={onFit}>
        <ZoomGlyph kind="fit" />
      </button>
    </div>
  );
}

/* ——— the dock ——— */

export function FileExplorerDock({
  taskId,
  initialRelPath,
  widthClass = "w-[min(860px,94vw)]",
  onClose,
}: {
  /** session backend task whose workspace is browsed (null = no workspace yet) */
  taskId: string | null;
  /** workspace-relative file to open on mount (generated-file trigger) */
  initialRelPath?: string | null;
  widthClass?: string;
  onClose: () => void;
}) {
  const local = useLocalExplorer({ taskId });
  const [zoom, setZoom] = useState(1);
  const openedRef = useRef<string | null>(null);

  /* Trigger-open: navigate to the requested file once the listing is ready. */
  const openPath = local.openPath;
  useEffect(() => {
    if (!initialRelPath || !local.ready || !taskId) return;
    if (openedRef.current === initialRelPath) return;
    openedRef.current = initialRelPath;
    openPath(initialRelPath);
  }, [initialRelPath, local.ready, taskId, openPath]);

  /* Zoom resets whenever a different file becomes the selection. */
  const selectionPath = local.selection?.entry.relPath ?? null;
  useEffect(() => {
    setZoom(1);
  }, [selectionPath]);

  /* Escape closes the dock (capture, so the stop-stream shortcut behind
     it does not also fire). */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const selection = local.selection;
  const imageUrl =
    selection && isPreviewImage(selection.entry.name, selection.entry.fileKind)
      ? imageDataUrl(selection.entry.name, selection.content, selection.base64)
      : null;

  const viewerFile: ViewerFile | null =
    selection && !imageUrl
      ? {
          id: selection.entry.relPath,
          name: selection.entry.name,
          path: selection.entry.relPath,
          diskPath: selection.entry.relPath,
          language: selection.language,
          sizeBytes: selection.entry.size,
          updatedAt: selection.entry.modifiedAt,
          content: selection.content,
          base64: selection.base64,
          unavailableReason: selection.error,
        }
      : null;

  const iconBtn =
    "flex size-8 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-40";

  return (
    <aside
      aria-label="File explorer"
      className={cn("flex h-full min-h-0 flex-col bg-card", widthClass)}
    >
      {/* header: open-file tab (when previewing) + dock actions */}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        {selection ? (
          <span className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-lg bg-accent/70 py-1 pl-2.5 pr-1 text-[length:var(--t-12)] font-medium text-foreground">
            <FileIcon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            <span className="max-w-44 truncate">{selection.entry.name}</span>
            <button
              type="button"
              onClick={local.closeFile}
              aria-label="Close preview"
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground"
            >
              <X className="size-3" strokeWidth={2} aria-hidden />
            </button>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-[length:var(--t-13)] font-semibold text-foreground">
            <FolderOpen className="size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            Files
          </span>
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={local.refresh}
          disabled={local.loading || !taskId}
          aria-label="Refresh this folder"
          title="Refresh folder"
          className={iconBtn}
        >
          <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
        </button>
        <button
          type="button"
          onClick={local.openFolderDialog}
          disabled={!local.taskId || local.pickerBusy}
          aria-label="Open a folder from this computer"
          title="Open folder…"
          className={iconBtn}
        >
          <FolderPlus className="size-3.5" strokeWidth={1.8} aria-hidden />
        </button>
        <button type="button" onClick={onClose} aria-label="Close file explorer" title="Close" className={iconBtn}>
          <X className="size-4" strokeWidth={1.8} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* left: roots + filter + breadcrumb + entries */}
        <div className="flex w-[238px] shrink-0 flex-col border-r border-border/60">
          {local.roots.length > 0 && (
            <div className="flex flex-wrap gap-1 px-2.5 pb-1 pt-2.5">
              {local.roots.map((root) => (
                <button
                  key={root.relPath}
                  type="button"
                  onClick={() => local.openRoot(root)}
                  title={root.relPath === "." ? (local.workspacePath ?? root.name) : root.relPath}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[length:var(--t-11)] transition-colors",
                    local.current?.relPath === root.relPath || (root.relPath === "." && local.current?.relPath === ".")
                      ? "border-ring/40 bg-ring/15 text-ring"
                      : "border-border/70 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <HardDrive className="size-3" strokeWidth={1.8} aria-hidden />
                  {root.name}
                </button>
              ))}
            </div>
          )}

          <div className="px-2.5 pb-1.5 pt-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
              <input
                type="search"
                value={local.query}
                onChange={(e) => local.setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") local.setQuery("");
                }}
                placeholder="Filter files"
                aria-label="Filter files in this folder by name"
                className="h-8 w-full rounded-[var(--shape-control)] border border-border bg-secondary/50 pl-8 pr-2 text-[length:var(--t-12)] text-foreground placeholder:text-muted-foreground outline-none focus:border-ring/40 focus:ring-[3px] focus:ring-ring/20"
              />
            </div>
          </div>

          {local.frames.length > 1 && (
            <nav aria-label="Folder path" className="flex flex-wrap items-center gap-0.5 px-2.5 pb-1.5 text-[length:var(--t-11)] text-muted-foreground">
              {local.frames.map((frame, i) => (
                <span key={`${frame.relPath}-${i}`} className="inline-flex items-center gap-0.5">
                  {i > 0 && <ChevronRight className="size-3 opacity-60" strokeWidth={1.8} aria-hidden />}
                  <button
                    type="button"
                    onClick={() => local.jumpTo(i)}
                    className={cn(
                      "min-h-5 rounded px-1 py-0.5 transition-colors hover:bg-accent/60 hover:text-foreground",
                      i === local.frames.length - 1 && "font-medium text-foreground",
                    )}
                  >
                    {frame.label}
                  </button>
                </span>
              ))}
            </nav>
          )}

          <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {!local.ready ? (
              <p className="px-2 py-3 text-[length:var(--t-12)] text-muted-foreground" aria-live="polite">
                Opening folder…
              </p>
            ) : local.initError ? (
              <p className="px-2 py-3 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{local.initError}</p>
            ) : !taskId ? (
              <p className="px-2 py-3 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                This session has no workspace yet. Send a message first, then files can be browsed here.
              </p>
            ) : local.error ? (
              <div className="px-2 py-3">
                <p className="text-[length:var(--t-12)] font-medium text-foreground">Could not open this folder</p>
                <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-destructive">{local.error}</p>
                <button
                  type="button"
                  onClick={local.refresh}
                  className="mt-2 h-7 rounded-[var(--shape-control)] border border-border px-2.5 text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:bg-accent/60"
                >
                  Retry
                </button>
              </div>
            ) : local.entries.length === 0 ? (
              <div className="px-2 py-3">
                <p className="text-[length:var(--t-12)] text-muted-foreground">
                  {local.query ? "No files match the filter." : "This folder is empty."}
                </p>
                {local.query && (
                  <button
                    type="button"
                    onClick={() => local.setQuery("")}
                    className="mt-1.5 text-[length:var(--t-11)] font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
                  >
                    Clear filter
                  </button>
                )}
              </div>
            ) : (
              local.entries.map((entry) => {
                const isDir = entry.kind === "directory";
                const active = selection?.entry.relPath === entry.relPath;
                return (
                  <button
                    key={entry.relPath}
                    type="button"
                    onClick={() => (isDir ? void local.openDir(entry) : void local.openFile(entry))}
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[length:var(--t-12)] transition-colors",
                      active
                        ? "bg-accent/70 text-foreground"
                        : "text-muted-foreground hover:bg-accent/40 hover:text-foreground",
                    )}
                  >
                    {isDir ? (
                      <Folder className="size-3.5 shrink-0 text-warning/80" strokeWidth={1.7} aria-hidden />
                    ) : (
                      <FileIcon className="size-3.5 shrink-0 opacity-70" strokeWidth={1.7} aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                    {!isDir && entry.size > 0 && (
                      <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                        {entry.size >= 1024 * 1024
                          ? `${(entry.size / (1024 * 1024)).toFixed(1)} MB`
                          : entry.size >= 1024
                            ? `${Math.max(1, Math.round(entry.size / 1024))} KB`
                            : `${entry.size} B`}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* right: preview */}
        <div className="relative flex min-w-0 flex-1 flex-col">
          {selection?.loading ? (
            <div className="flex-1 p-5">
              <PageSkeleton kind="lines" label="Opening the file" />
            </div>
          ) : imageUrl && selection ? (
            <>
              <div className="min-h-0 flex-1 overflow-auto">
                <div className="flex min-h-full items-center justify-center p-6">
                  <img
                    src={imageUrl}
                    alt={selection.entry.name}
                    draggable={false}
                    style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: zoom > 1 ? "none" : "100%" }}
                    className="h-auto rounded-lg"
                  />
                </div>
              </div>
              <ZoomControls zoom={zoom} onZoom={(z) => setZoom(Math.min(4, Math.max(0.25, z)))} onFit={() => setZoom(1)} />
            </>
          ) : viewerFile ? (
            <FileViewer file={viewerFile} onClose={local.closeFile} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <span
                aria-hidden
                className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground"
              >
                <FolderOpen className="size-5" strokeWidth={1.5} />
              </span>
              <p className="mt-3 text-[length:var(--t-13)] font-medium text-foreground">Select a file to preview</p>
              <p className="mt-1 max-w-xs text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {local.workspacePath ? `Browsing ${local.workspacePath}` : "Images, code and documents open here."}
              </p>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
