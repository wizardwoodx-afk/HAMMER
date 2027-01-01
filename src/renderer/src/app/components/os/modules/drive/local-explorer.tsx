"use client";

/* ============================================================================
   DRIVE module — the local file explorer
   ----------------------------------------------------------------------------
   Real files from this computer, through the existing preload bridge only:
   listDirectory / readWorkspaceFile (the fs:list-directory and fs:read-file
   doors) and addFolder's native picker. Both doors are scoped to one task, so
   the explorer resolves a dedicated "File explorer" task once and reuses it;
   folders opened from the picker are granted to that task.

   The hook owns all state; LocalRail and LocalSurface only render it.
   ========================================================================= */

import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  ChevronLeft,
  ChevronUp,
  FileSearch,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Search,
  SearchX,
  X,
} from '@/components/ui/icons';
import { EmptyState, formatBytes, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { FileViewer, type ViewerFile } from "./file-viewer";
import { languageForName, languageIcon } from "./lib";

/** The app's own folders are named by an id; say what they are instead. */
const shownName = (name: string) => (/^task_[\w-]{8,}$/.test(name) ? "SelfImpulse files" : name);

type Bridge = NonNullable<typeof window.selfimpulse>;
type ExplorerListing = Awaited<ReturnType<Bridge["listDirectory"]>>;
type ExplorerEntry = ExplorerListing["entries"][number];

/** The task whose workspace the explorer browses. Created once, then reused. */
const EXPLORER_TASK_TITLE = "File explorer";

function bridge(): Bridge | undefined {
  return typeof window !== "undefined" ? window.selfimpulse : undefined;
}

/** Electron prefixes IPC failures; show the human sentence, not the plumbing. */
function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return (
    raw
      .replace(/^Error invoking remote method '[^']*':\s*/i, "")
      .replace(/^Error:\s*/i, "")
      .trim() || "Something went wrong."
  );
}

/** Whether a path sits under a root (case-folded; both come from the same host). */
function isInside(path: string, root: string): boolean {
  const fold = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const p = fold(path);
  const r = fold(root);
  return p === r || p.startsWith(`${r}/`);
}

interface LocalFrame {
  /** path handed to listDirectory ("" is the multi-root top) */
  relPath: string;
  label: string;
  listing: ExplorerListing;
}

interface LocalSelection {
  entry: ExplorerEntry;
  language: string;
  loading: boolean;
  content?: string;
  base64?: string;
  error?: string;
}

export interface LocalExplorerState {
  taskId: string | null;
  ready: boolean;
  initError: string | null;
  /** the top-level roots: the task workspace (".") plus granted folders */
  roots: ExplorerEntry[];
  workspacePath: string | null;
  frames: LocalFrame[];
  current: LocalFrame | null;
  entries: ExplorerEntry[];
  loading: boolean;
  error: string | null;
  query: string;
  selection: LocalSelection | null;
  pickerBusy: boolean;
  setQuery: (query: string) => void;
  openRoot: (entry: ExplorerEntry) => void;
  openDir: (entry: ExplorerEntry) => void;
  openFile: (entry: ExplorerEntry) => void;
  /** Navigate to a workspace-relative file path and open it (dock trigger). */
  openPath: (relPath: string) => void;
  jumpTo: (index: number) => void;
  up: () => void;
  refresh: () => void;
  openFolderDialog: () => void;
  closeFile: () => void;
}

/**
 * @param options Task override for embedded mounts (the session's file
 *  explorer dock passes its own session task so the dock browses the
 *  session workspace, not the dedicated explorer task). Omitting options
 *  keeps the Drive module behavior (find-or-create the explorer task).
 */
export function useLocalExplorer(options?: { taskId?: string | null }): LocalExplorerState {
  const overrideTaskId = options?.taskId ?? null;
  const dockMode = options !== undefined;
  const [taskId, setTaskId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [frames, setFrames] = useState<LocalFrame[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<LocalSelection | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const navSeq = useRef(0);
  const readSeq = useRef(0);

  /* ——— resolve the explorer's task and its first listing once ——— */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const api = bridge();
      if (!api?.listDirectory || !api.listTasks || !api.createTask) {
        if (!cancelled) {
          setInitError("Local files need the desktop app's file bridge.");
          setReady(true);
        }
        return;
      }
      try {
        let id: string | undefined;
        let listing: Awaited<ReturnType<Bridge["listDirectory"]>> | undefined;
        if (dockMode && overrideTaskId) {
          /* Embedded dock: browse the host session's task as-is. A
             persisted session reopened after restart may carry only its
             renderer id until its first send rebinds a backend task —
             that id fails here and falls through to the dedicated
             explorer task below, so the dock stays usable meanwhile. */
          try {
            listing = await api.listDirectory(overrideTaskId, "");
            id = overrideTaskId;
          } catch {
            listing = undefined;
          }
          if (cancelled) return;
        } else if (dockMode && !overrideTaskId) {
          /* No session task yet (a brand-new chat): nothing to list —
             stay honestly empty instead of creating a stray task. */
          if (!cancelled) setReady(true);
          return;
        }
        if (!listing) {
          let tasks: Awaited<ReturnType<Bridge["listTasks"]>> = [];
          try {
            tasks = await api.listTasks();
          } catch {
            /* an unreadable task list still lets the explorer create its task */
          }
          id = tasks.find((task) => task.title === EXPLORER_TASK_TITLE)?.id;
          if (!id) {
            const created = await api.createTask({
              title: EXPLORER_TASK_TITLE,
              objective: "Workspace for browsing files on this computer",
              mode: "chat",
              permissionMode: "manual",
            });
            id = created.id;
          }
          if (cancelled) return;
          listing = await api.listDirectory(id, "");
        }
        if (cancelled || !id || !listing) return;
        setTaskId(id);
        setFrames([{ relPath: "", label: "This computer", listing }]);
      } catch (err) {
        if (!cancelled) setInitError(messageOf(err));
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dockMode, overrideTaskId]);

  const current = frames.length > 0 ? frames[frames.length - 1] : null;
  const roots = frames[0]?.listing.entries ?? [];
  const workspacePath = frames[0]?.listing.path ?? null;

  const entries = useMemo(() => {
    const all = current?.listing.entries ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((entry) => entry.name.toLowerCase().includes(q));
  }, [current, query]);

  /* ——— navigation: the trail is the history, so Back and Up are the same
         move (one level toward the top) and a breadcrumb click truncates it — */
  const openDir = useCallback(
    async (entry: ExplorerEntry) => {
      if (!taskId) return;
      const api = bridge();
      if (!api?.listDirectory) return;
      const seq = ++navSeq.current;
      setLoading(true);
      setError(null);
      try {
        const listing = await api.listDirectory(taskId, entry.relPath);
        if (seq !== navSeq.current) return;
        setFrames((prev) => [...prev, { relPath: entry.relPath, label: entry.name, listing }]);
        setSelection(null);
        setQuery("");
      } catch (err) {
        if (seq === navSeq.current) setError(messageOf(err));
      } finally {
        if (seq === navSeq.current) setLoading(false);
      }
    },
    [taskId],
  );

  const openRoot = useCallback(
    (entry: ExplorerEntry) => {
      void openDir(entry);
    },
    [openDir],
  );

  const jumpTo = useCallback((index: number) => {
    navSeq.current += 1;
    setLoading(false);
    setFrames((prev) => (index >= 0 && index < prev.length - 1 ? prev.slice(0, index + 1) : prev));
    setSelection(null);
    setError(null);
    setQuery("");
  }, []);

  const up = useCallback(() => {
    navSeq.current += 1;
    setLoading(false);
    setFrames((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
    setSelection(null);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    if (!taskId || !current) return;
    const api = bridge();
    if (!api?.listDirectory) return;
    const seq = ++navSeq.current;
    setLoading(true);
    setError(null);
    try {
      const listing = await api.listDirectory(taskId, current.relPath);
      if (seq !== navSeq.current) return;
      setFrames((prev) =>
        prev.map((frame, i) => (i === prev.length - 1 ? { ...frame, listing } : frame)),
      );
    } catch (err) {
      if (seq === navSeq.current) setError(messageOf(err));
    } finally {
      if (seq === navSeq.current) setLoading(false);
    }
  }, [taskId, current]);

  /* ——— the picker: addFolder is the preload door that both opens the native
         folder dialog and grants the result to the explorer's task ——— */
  const openFolderDialog = useCallback(async () => {
    if (!taskId || pickerBusy) return;
    const api = bridge();
    if (!api?.addFolder) return;
    navSeq.current += 1;
    setLoading(false);
    setPickerBusy(true);
    setError(null);
    try {
      const task = await api.addFolder(taskId);
      if (!task) return; // the user backed out
      const listing = await api.listDirectory(taskId, "");
      setFrames((prev) =>
        prev.length > 0
          ? [{ ...prev[0], listing }]
          : [{ relPath: "", label: "This computer", listing }],
      );
      setSelection(null);
      setQuery("");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setPickerBusy(false);
    }
  }, [taskId, pickerBusy]);

  /* ——— reading one file through fs:read-file ——— */
  const openFile = useCallback(
    async (entry: ExplorerEntry) => {
      if (!taskId) return;
      const api = bridge();
      if (!api?.readWorkspaceFile) return;
      const seq = ++readSeq.current;
      const language = languageForName(entry.name);
      setSelection({ entry, language, loading: true });
      try {
        const result = await api.readWorkspaceFile(taskId, entry.relPath);
        if (seq !== readSeq.current) return;
        setSelection((prev) =>
          prev && prev.entry.relPath === entry.relPath
            ? {
                ...prev,
                loading: false,
                ...(result.encoding === "utf8"
                  ? { content: result.content }
                  : { base64: result.content }),
              }
            : prev,
        );
      } catch (err) {
        if (seq !== readSeq.current) return;
        const message = messageOf(err);
        const hint =
          workspacePath && !isInside(entry.relPath, workspacePath)
            ? " This file is in a granted folder; the in-app reader currently reads only the session workspace."
            : "";
        setSelection((prev) =>
          prev && prev.entry.relPath === entry.relPath
            ? { ...prev, loading: false, error: message + hint }
            : prev,
        );
      }
    },
    [taskId, workspacePath],
  );

  const closeFile = useCallback(() => {
    readSeq.current += 1;
    setSelection(null);
  }, []);

  /* Navigate to a workspace-relative file and open it in the viewer.
     Used by trigger mounts (session dock opening a generated artifact):
     walk from the workspace root segment by segment, then open the file. */
  const openPath = useCallback(
    async (relPath: string) => {
      if (!taskId) return;
      const api = bridge();
      if (!api?.listDirectory) return;
      const clean = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\//, "");
      const parts = clean.split("/").filter(Boolean);
      if (parts.length === 0) return;
      const seq = ++navSeq.current;
      setLoading(true);
      setError(null);
      try {
        const rootsListing = await api.listDirectory(taskId, "");
        if (seq !== navSeq.current) return;
        const nextFrames: LocalFrame[] = [
          { relPath: "", label: "This computer", listing: rootsListing },
        ];
        let listing = await api.listDirectory(taskId, ".");
        if (seq !== navSeq.current) return;
        nextFrames.push({
          relPath: ".",
          label: rootsListing.entries.find((e) => e.relPath === ".")?.name ?? "Workspace",
          listing,
        });
        for (let i = 0; i < parts.length - 1; i++) {
          const entry = listing.entries.find(
            (e) => e.name === parts[i] && e.kind === "directory",
          );
          if (!entry) {
            setFrames(nextFrames);
            setLoading(false);
            return;
          }
          listing = await api.listDirectory(taskId, entry.relPath);
          if (seq !== navSeq.current) return;
          nextFrames.push({ relPath: entry.relPath, label: entry.name, listing });
        }
        setFrames(nextFrames);
        setLoading(false);
        const fileEntry = listing.entries.find(
          (e) => e.name === parts[parts.length - 1] && e.kind === "file",
        );
        if (fileEntry) void openFile(fileEntry);
      } catch (err) {
        if (seq !== navSeq.current) return;
        setError(messageOf(err));
        setLoading(false);
      }
    },
    [taskId, openFile],
  );

  return {
    taskId,
    ready,
    initError,
    roots,
    workspacePath,
    frames,
    current,
    entries,
    loading,
    error,
    query,
    selection,
    pickerBusy,
    setQuery,
    openRoot,
    openDir,
    openFile,
    openPath: (relPath: string) => void openPath(relPath),
    jumpTo,
    up,
    refresh: () => void refresh(),
    openFolderDialog: () => void openFolderDialog(),
    closeFile,
  };
}

/* ————————————————————————————————————————————————————————
   Rail — the roots of this computer (workspace + granted folders)
   ———————————————————————————————————————————————————————— */

export function LocalRail({ local }: { local: LocalExplorerState }) {
  const activeRoot = local.frames[1]?.relPath ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <p className="px-2 pb-2 text-[length:var(--t-11)] font-semibold text-muted-foreground">
          This computer
        </p>

        {!local.ready ? (
          <div className="px-2 py-2">
            <PageSkeleton kind="lines" label="Opening this computer" />
          </div>
        ) : local.initError ? (
          <p className="px-2 py-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {local.initError}
          </p>
        ) : (
          <nav aria-label="Local file roots" className="space-y-0.5">
            {local.roots.map((entry) => {
              const isWorkspace = entry.relPath === ".";
              const active = isWorkspace ? activeRoot === "." : activeRoot === entry.relPath;
              return (
                <button
                  key={entry.relPath}
                  type="button"
                  onClick={() => local.openRoot(entry)}
                  aria-current={active ? "true" : undefined}
                  title={isWorkspace ? local.workspacePath ?? entry.name : entry.relPath}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                    active
                      ? "bg-ring/10 text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {isWorkspace ? (
                    <HardDrive className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
                  ) : (
                    <Folder className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-[length:var(--t-13)]", active && "font-medium")}>
                      {shownName(entry.name)}
                    </span>
                    <span className="block text-[length:var(--t-11)] text-muted-foreground">
                      {isWorkspace ? "What your agents make here" : "Opened by you"}
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>
        )}

        <button
          type="button"
          onClick={local.openFolderDialog}
          disabled={!local.taskId || local.pickerBusy}
          className={cn(
            "mt-2 flex w-full items-center gap-2.5 rounded-xl border border-dashed border-border px-2.5 py-2 text-left text-[length:var(--t-12)] text-muted-foreground transition-colors duration-150",
            "hover:border-foreground/25 hover:bg-accent/60 hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
          )}
        >
          <FolderPlus className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
          {local.pickerBusy ? "Opening picker…" : "Open folder…"}
        </button>
      </div>

      <div className="shrink-0 border-t border-border px-4 py-4">
        <p className="text-[length:var(--t-11)] font-semibold text-muted-foreground">
          Location
        </p>
        <p
          className="mt-1 truncate font-mono text-[length:var(--t-11)] text-foreground/70"
          title={local.workspacePath ?? undefined}
        >
          {local.workspacePath ?? "Not found yet"}
        </p>
        <p className="mt-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          {local.current
            ? `${local.current.listing.entries.length} ${local.current.listing.entries.length === 1 ? "item" : "items"} here. `
            : ""}
          Opening a folder lets you look inside it. Your agents see it only when you give it to them.
        </p>
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The local source's two-pane layout
   ———————————————————————————————————————————————————————— */

export function LocalExplorer({ local }: { local: LocalExplorerState }) {
  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="hidden w-64 shrink-0 border-r border-border bg-card/40 md:block">
        <LocalRail local={local} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <LocalSurface local={local} />
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Surface — breadcrumb, search, listing, viewer
   ———————————————————————————————————————————————————————— */

export function LocalSurface({ local }: { local: LocalExplorerState }) {
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = local.entries.length - 1;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? last
            : event.key === "ArrowDown"
              ? Math.min(index + 1, last)
              : Math.max(index - 1, 0);
      rowRefs.current[next]?.focus();
    } else if (event.key === "Backspace") {
      event.preventDefault();
      local.up();
    }
  };

  /* ——— file open: the viewer owns the pane, Back returns to the listing ——— */
  if (local.selection) {
    const { selection } = local;
    if (selection.loading) {
      return (
        <div className="h-full p-5">
          <PageSkeleton kind="lines" label="Opening the file" />
        </div>
      );
    }
    const viewerFile: ViewerFile = {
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
    };
    return <FileViewer file={viewerFile} onClose={local.closeFile} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* toolbar */}
      <div className="shrink-0 space-y-2 border-b border-border px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={local.up}
            disabled={local.frames.length <= 1}
            aria-label="Go up one folder"
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-card text-muted-foreground transition duration-200 ease-out",
              "hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90",
              "disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-card",
            )}
          >
            <ChevronUp className="size-3.5" strokeWidth={1.8} aria-hidden />
          </button>

          <nav aria-label="Folder path" className="flex min-w-0 flex-1 items-center gap-0.5">
            {local.frames.map((frame, index) => {
              const last = index === local.frames.length - 1;
              return (
                <span key={`${frame.relPath}-${index}`} className="flex min-w-0 items-center gap-0.5">
                  {index > 0 && (
                    <ChevronLeft
                      className="size-3 shrink-0 text-muted-foreground/80"
                      strokeWidth={1.8}
                      aria-hidden
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => local.jumpTo(index)}
                    aria-current={last ? "page" : undefined}
                    title={frame.relPath || frame.label}
                    className={cn(
                      "inline-flex min-h-6 min-w-0 items-center truncate rounded-[var(--shape-control)] px-1.5 py-0.5 text-[length:var(--t-12)] transition-colors duration-150",
                      "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                      "hover:bg-accent/60",
                      last ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {shownName(frame.label)}
                  </button>
                </span>
              );
            })}
          </nav>

          <div className="relative hidden lg:block">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
              strokeWidth={1.7}
              aria-hidden
            />
            <input
              type="search"
              value={local.query}
              onChange={(event) => local.setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") local.setQuery("");
              }}
              placeholder="Filter this folder"
              aria-label="Filter files in this folder by name"
              className="h-8 w-40 rounded-[var(--shape-control)] border border-border bg-secondary/50 pl-8 pr-7 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground transition-[background-color,border-color,box-shadow] duration-200 ease-out focus:border-ring/40 focus:outline-none focus:ring-[3px] focus:ring-ring/20 lg:w-44 2xl:w-52"
            />
            {local.query && (
              <button
                type="button"
                onClick={() => local.setQuery("")}
                aria-label="Clear filter"
                className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90"
              >
                <X className="size-3" strokeWidth={1.8} aria-hidden />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={local.refresh}
            disabled={local.loading}
            aria-label="Refresh this folder"
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-card text-muted-foreground transition duration-200 ease-out",
              "hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90",
              "disabled:cursor-not-allowed disabled:opacity-40",
            )}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
          </button>

          <button
            type="button"
            onClick={local.openFolderDialog}
            disabled={!local.taskId || local.pickerBusy}
            aria-label="Open a folder from this computer"
            className={cn(
              "flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition duration-200 ease-out",
              "hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
              "disabled:cursor-not-allowed disabled:opacity-40",
            )}
          >
            <FolderPlus className="size-3.5" strokeWidth={1.8} aria-hidden />
            <span className="hidden lg:inline">Open folder</span>
          </button>
        </div>

        <div className="relative lg:hidden">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
            strokeWidth={1.7}
            aria-hidden
          />
          <input
            type="search"
            value={local.query}
            onChange={(event) => local.setQuery(event.target.value)}
            placeholder="Filter this folder"
            aria-label="Filter files in this folder by name"
            className="h-8 w-full rounded-[var(--shape-control)] border border-border bg-secondary/50 pl-8 pr-7 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none focus:ring-[3px] focus:ring-ring/20"
          />
          {local.query && (
            <button
              type="button"
              onClick={() => local.setQuery("")}
              aria-label="Clear filter"
              className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            >
              <X className="size-3" strokeWidth={1.8} aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* error banner */}
      {local.error && (
        <div
          role="alert"
          className="mx-3 mt-2 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-foreground sm:mx-4"
        >
          <span className="min-w-0 flex-1">{local.error}</span>
          <button
            type="button"
            onClick={local.refresh}
            className="inline-flex min-h-6 shrink-0 items-center rounded-[var(--shape-control)] px-1.5 py-0.5 font-medium text-muted-foreground hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            Retry
          </button>
        </div>
      )}

      {/* body */}
      <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-2 py-3 sm:px-3">
        {!local.ready ? (
          <div className="h-full p-2">
            <PageSkeleton kind="list" label="Opening this computer" />
          </div>
        ) : local.initError ? (
          <EmptyState
            icon={HardDrive}
            title="Local files unavailable"
            description={local.initError}
          />
        ) : !local.current ? (
          <EmptyState
            icon={FolderOpen}
            title="No folder open"
            description="Open a folder from this computer to start browsing."
          />
        ) : local.entries.length === 0 ? (
          local.query.trim() ? (
            <EmptyState
              icon={SearchX}
              title={`No files match “${local.query.trim()}”`}
              description="Filtering covers file and folder names in this folder."
            />
          ) : (
            <EmptyState
              icon={FileSearch}
              title="This folder is empty"
              description="There are no files or subfolders here."
            />
          )
        ) : (
          <div aria-label={`Contents of ${local.current.label}`} className="pb-8">
            {/* column header */}
            <div className="grid grid-cols-[minmax(0,1fr)_72px_84px] items-center gap-x-3 border-b border-border px-2.5 pb-2 lg:grid-cols-[minmax(0,1fr)_110px_96px] lg:px-3">
              <span className="text-[length:var(--t-11)] font-semibold text-muted-foreground">
                Name
              </span>
              <span className="text-right text-[length:var(--t-11)] font-semibold text-muted-foreground">
                Size
              </span>
              <span className="text-right text-[length:var(--t-11)] font-semibold text-muted-foreground">
                Modified
              </span>
            </div>
            <div className="space-y-px pt-1">
              {local.entries.map((entry, index) => {
                const Icon =
                  entry.kind === "directory" ? Folder : languageIcon(languageForName(entry.name));
                return (
                  <button
                    key={entry.relPath}
                    ref={(element) => {
                      rowRefs.current[index] = element;
                    }}
                    type="button"
                    onClick={() =>
                      entry.kind === "directory" ? local.openDir(entry) : local.openFile(entry)
                    }
                    onKeyDown={(event) => onRowKeyDown(event, index)}
                    aria-label={`${entry.kind === "directory" ? "Open folder" : "Preview file"} ${
                      entry.name
                    }${entry.kind === "file" ? `, ${formatBytes(entry.size)}` : ""}`}
                    className={cn(
                      "grid w-full grid-cols-[minmax(0,1fr)_72px_84px] items-center gap-x-3 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 lg:grid-cols-[minmax(0,1fr)_110px_96px] lg:px-3",
                      "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                      "hover:bg-accent/40",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={cn(
                          "size-4 shrink-0",
                          entry.kind === "directory"
                            ? "text-muted-foreground"
                            : "text-muted-foreground/80",
                        )}
                        strokeWidth={1.7}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate text-[length:var(--t-13)] text-foreground">
                        {shownName(entry.name)}
                      </span>
                    </span>
                    <span className="text-right text-[length:var(--t-12)] tabular-nums text-muted-foreground">
                      {entry.kind === "directory" ? "—" : formatBytes(entry.size)}
                    </span>
                    <span className="text-right text-[length:var(--t-12)] tabular-nums text-muted-foreground">
                      {entry.modifiedAt ? timeAgo(entry.modifiedAt) : "—"}
                    </span>
                  </button>
                );
              })}
            </div>
            {local.current.listing.truncated && (
              <p className="px-3 pt-2 text-[length:var(--t-11)] text-muted-foreground">
                This folder has more items than the app lists at once; the rest were cut
                off by the bridge's entry cap.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
