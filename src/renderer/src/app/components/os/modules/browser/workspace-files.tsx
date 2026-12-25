"use client";

/* ============================================================================
   BROWSER dock · Workspace files
   ----------------------------------------------------------------------------
   The second surface of the browser dock: a real, lazy file tree over the
   session workspace through the existing files bridge (listDirectory /
   readWorkspaceFile / addFolder). Folders expand on demand, the filter walks
   what has actually been loaded, and a file opens into the shared viewer
   (images render as images) or an honest no-preview state. When the session
   task cannot be listed, the same dedicated explorer task the Drive explorer
   keeps is reused, never a fake listing.
   ========================================================================= */

import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type JSX,
} from "react";
import {
  ArrowLeft,
  ChevronRight,
  ChevronUp,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  RefreshCw,
  Search,
  X,
} from "@/components/ui/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState, formatBytes } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import type { ExplorerEntry } from "@shared/types";
import { FileViewer, type ViewerFile } from "../drive/file-viewer";
import { languageForName, languageIcon } from "../drive/lib";
import { imageDataUrl, isPreviewImage } from "../session/file-explorer-helpers";
import {
  childrenVisible,
  visibleEntries,
  type DirSnapshot,
} from "./dock-model";

type Bridge = NonNullable<typeof window.selfimpulse>;

/** The task the explorer falls back to when the session workspace cannot list. */
const EXPLORER_TASK_TITLE = "File explorer";
const EXPLORER_TASK_OBJECTIVE = "Workspace for browsing files on this computer";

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

interface DirState extends DirSnapshot {
  truncated?: boolean;
}

interface PreviewState {
  entry: ExplorerEntry;
  loading: boolean;
  content?: string;
  base64?: string;
  error?: string;
}

const iconBtn =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground";

const rowClass =
  "flex w-full items-center gap-1.5 rounded-lg py-[5px] pr-2 text-left text-[length:var(--t-12)] text-foreground/85 transition-colors duration-150 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

export function WorkspaceFilesView({ taskId }: { taskId: string | null }): JSX.Element {
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [rootPath, setRootPath] = useState<string | null>(null);
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [query, setQuery] = useState("");
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const scopeRef = useRef<string | null>(null);
  const loadedRef = useRef<Set<string>>(new Set());
  const loadingRef = useRef<Set<string>>(new Set());
  const readSeq = useRef(0);

  /* — resolve the scope once: the session task, or the explorer task when the
       session id cannot be listed (a persisted session before its first send) — */
  useEffect(() => {
    let cancelled = false;
    scopeRef.current = null;
    loadedRef.current = new Set();
    loadingRef.current = new Set();
    setScopeId(null);
    setRootPath(null);
    setDirs({});
    setExpanded(new Set());
    setPreview(null);
    setInitError(null);
    setReady(false);

    if (!taskId) {
      setReady(true);
      return;
    }

    void (async () => {
      const api = bridge();
      if (!api?.listDirectory) {
        if (!cancelled) {
          setInitError("Local files need the desktop app's file bridge.");
          setReady(true);
        }
        return;
      }
      try {
        let id: string | undefined = taskId;
        let listing: Awaited<ReturnType<Bridge["listDirectory"]>> | undefined;
        try {
          listing = await api.listDirectory(taskId, "");
        } catch {
          listing = undefined;
        }
        if (cancelled) return;
        if (!listing) {
          /* Reusing the explorer task needs the task list: when it cannot be
             read we do not know whether one exists, and creating one anyway
             would silently duplicate it. Say the list is unreadable instead. */
          if (typeof api.listTasks !== "function") {
            if (!cancelled) {
              setInitError("The task list is unavailable in this window, so the workspace cannot be resolved.");
            }
            return;
          }
          let tasks: Awaited<ReturnType<Bridge["listTasks"]>>;
          try {
            tasks = await api.listTasks();
          } catch (err) {
            if (!cancelled) setInitError(`Could not read the task list: ${messageOf(err)}`);
            return;
          }
          id = tasks.find((task) => task.title === EXPLORER_TASK_TITLE)?.id;
          if (!id) {
            const created = await api.createTask({
              title: EXPLORER_TASK_TITLE,
              objective: EXPLORER_TASK_OBJECTIVE,
              mode: "chat",
              permissionMode: "manual",
            });
            id = created.id;
          }
          if (cancelled) return;
          listing = await api.listDirectory(id, "");
        }
        if (cancelled || !id || !listing) return;
        scopeRef.current = id;
        loadedRef.current.add("");
        setScopeId(id);
        setRootPath(listing.path);
        setDirs({
          "": { entries: listing.entries, truncated: listing.truncated, loading: false, error: null },
        });
      } catch (err) {
        if (!cancelled) setInitError(messageOf(err));
      } finally {
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [taskId]);

  const loadDir = useCallback(async (relPath: string, force = false): Promise<void> => {
    const api = bridge();
    const id = scopeRef.current;
    if (!api?.listDirectory || !id) return;
    if (!force && (loadedRef.current.has(relPath) || loadingRef.current.has(relPath))) return;
    loadingRef.current.add(relPath);
    setDirs((prev) => ({
      ...prev,
      [relPath]: {
        entries: prev[relPath]?.entries ?? null,
        truncated: prev[relPath]?.truncated,
        loading: true,
        error: null,
      },
    }));
    try {
      const listing = await api.listDirectory(id, relPath);
      loadedRef.current.add(relPath);
      setDirs((prev) => ({
        ...prev,
        [relPath]: {
          entries: listing.entries,
          truncated: listing.truncated,
          loading: false,
          error: null,
        },
      }));
    } catch (err) {
      setDirs((prev) => ({
        ...prev,
        [relPath]: {
          entries: prev[relPath]?.entries ?? null,
          truncated: prev[relPath]?.truncated,
          loading: false,
          error: messageOf(err),
        },
      }));
    } finally {
      loadingRef.current.delete(relPath);
    }
  }, []);

  const toggleDir = useCallback(
    (entry: ExplorerEntry): void => {
      const open = expanded.has(entry.relPath);
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(entry.relPath)) next.delete(entry.relPath);
        else next.add(entry.relPath);
        return next;
      });
      if (!open) void loadDir(entry.relPath);
    },
    [expanded, loadDir],
  );

  const refresh = useCallback((): void => {
    for (const relPath of [...loadedRef.current]) void loadDir(relPath, true);
  }, [loadDir]);

  const collapseAll = useCallback((): void => setExpanded(new Set()), []);

  const openFolderDialog = useCallback(async (): Promise<void> => {
    const api = bridge();
    const id = scopeRef.current;
    if (!api?.addFolder || !id || pickerBusy) return;
    setPickerBusy(true);
    try {
      const task = await api.addFolder(id);
      if (!task) return;
      const listing = await api.listDirectory(id, "");
      loadedRef.current = new Set([""]);
      loadingRef.current.clear();
      setExpanded(new Set());
      setDirs({
        "": { entries: listing.entries, truncated: listing.truncated, loading: false, error: null },
      });
      setRootPath(listing.path);
    } catch (err) {
      setDirs((prev) => ({
        ...prev,
        "": {
          entries: prev[""]?.entries ?? null,
          truncated: prev[""]?.truncated,
          loading: false,
          error: messageOf(err),
        },
      }));
    } finally {
      setPickerBusy(false);
    }
  }, [pickerBusy]);

  /* — reading one file through fs:read-file; the viewer decides what it can
       honestly render (text, image, or a no-preview reason) — */
  const openFile = useCallback(async (entry: ExplorerEntry): Promise<void> => {
    const api = bridge();
    const id = scopeRef.current;
    if (!api?.readWorkspaceFile || !id) return;
    const seq = ++readSeq.current;
    setPreview({ entry, loading: true });
    try {
      const result = await api.readWorkspaceFile(id, entry.relPath);
      if (seq !== readSeq.current) return;
      setPreview((prev) =>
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
      setPreview((prev) =>
        prev && prev.entry.relPath === entry.relPath
          ? { ...prev, loading: false, error: messageOf(err) }
          : prev,
      );
    }
  }, []);

  const closePreview = useCallback((): void => {
    readSeq.current += 1;
    setPreview(null);
  }, []);

  const rootEntries = dirs[""]?.entries ?? [];

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onKeyDown={(e) => {
        if (e.key === "Escape" && preview) {
          e.stopPropagation();
          closePreview();
        }
      }}
    >
      {/* header: where this tree lives, and the folder actions */}
      <header className="flex shrink-0 items-center gap-1.5 px-2.5 pb-1 pt-2">
        <FolderOpen className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
        <span
          className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
          title={rootPath ?? undefined}
        >
          {rootPath ?? "Workspace files"}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="Workspace files menu" className={iconBtn}>
              <MoreHorizontal className="size-4" strokeWidth={1.8} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem
              disabled={!scopeId}
              onSelect={refresh}
              className="gap-2 text-[length:var(--t-12)]"
            >
              <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
              Refresh
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!scopeId || pickerBusy}
              onSelect={() => void openFolderDialog()}
              className="gap-2 text-[length:var(--t-12)]"
            >
              <FolderPlus className="size-3.5" strokeWidth={1.8} aria-hidden />
              Open folder…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={expanded.size === 0}
              onSelect={collapseAll}
              className="gap-2 text-[length:var(--t-12)]"
            >
              <ChevronUp className="size-3.5" strokeWidth={1.8} aria-hidden />
              Collapse all
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {/* filter */}
      <div className="shrink-0 px-2.5 pb-1.5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
            strokeWidth={1.7}
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="Filter files..."
            aria-label="Filter workspace files by name"
            className="h-8 w-full rounded-full border border-border bg-secondary/50 pl-8 pr-7 text-[length:var(--t-12)] text-foreground outline-none transition-[border-color,background-color] duration-200 ease-out placeholder:text-muted-foreground focus:border-ring/50 focus:bg-secondary/70"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear filter"
              className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground active:scale-90"
            >
              <X className="size-3" strokeWidth={1.8} aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* body: the tree, or the open file */}
      <div className="min-h-0 flex-1">
        {preview ? (
          <FilePreview preview={preview} onClose={closePreview} />
        ) : (
          <div className="scrollbar-minimal h-full overflow-y-auto px-1.5 pb-2">
            {!ready ? (
              <TreeSkeleton depth={0} />
            ) : initError ? (
              <EmptyState
                size="compact"
                icon={Folder}
                title="Local files unavailable"
                description={initError}
              />
            ) : !taskId ? (
              <EmptyState
                size="compact"
                icon={Folder}
                title="No session yet"
                description="Workspace files follow the open session. Open one and its files appear here."
              />
            ) : rootEntries.length === 0 ? (
              <EmptyState
                size="compact"
                icon={Folder}
                title="This workspace is empty"
                description="Files the agent creates in this session show up here."
              />
            ) : (
              <div role="tree" aria-label="Workspace files" className="pb-6">
                <TreeLevel
                  relPath=""
                  depth={0}
                  dirs={dirs}
                  expanded={expanded}
                  query={query}
                  onToggle={toggleDir}
                  onOpenFile={(entry) => void openFile(entry)}
                  onRetry={(relPath) => void loadDir(relPath, true)}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* — the recursive level: one folder's entries, then their expanded children — */

function TreeLevel({
  relPath,
  depth,
  dirs,
  expanded,
  query,
  onToggle,
  onOpenFile,
  onRetry,
}: {
  relPath: string;
  depth: number;
  dirs: Record<string, DirState>;
  expanded: ReadonlySet<string>;
  query: string;
  onToggle: (entry: ExplorerEntry) => void;
  onOpenFile: (entry: ExplorerEntry) => void;
  onRetry: (relPath: string) => void;
}): JSX.Element | null {
  const state = dirs[relPath];
  if (!state) return null;

  if (state.loading && !state.entries) return <TreeSkeleton depth={depth} />;
  if (state.error && !state.entries) {
    return (
      <div
        className="flex items-center gap-2 py-1 pr-2 text-[length:var(--t-11)] text-muted-foreground"
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        <span className="min-w-0 flex-1 truncate" title={state.error}>
          {state.error}
        </span>
        <button
          type="button"
          onClick={() => onRetry(relPath)}
          className="shrink-0 rounded-full px-2 py-0.5 font-medium text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          Retry
        </button>
      </div>
    );
  }

  const entries = visibleEntries(state.entries ?? [], query, dirs);
  const errorBanner = state.error ? (
    <div
      className="flex items-center gap-2 py-1 pr-2 text-[length:var(--t-11)] text-destructive"
      style={{ paddingLeft: 8 + depth * 14 }}
    >
      <span className="min-w-0 flex-1 truncate" title={state.error}>
        {state.error}
      </span>
      <button
        type="button"
        onClick={() => onRetry(relPath)}
        className="shrink-0 rounded-full px-2 py-0.5 font-medium text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        Retry
      </button>
    </div>
  ) : null;
  if (entries.length === 0) {
    if (query.trim()) return errorBanner;
    return (
      <>
        {errorBanner}
        <p
          className="py-1 pr-2 text-[length:var(--t-11)] text-muted-foreground"
          style={{ paddingLeft: 8 + depth * 14 }}
        >
          Empty folder
        </p>
      </>
    );
  }

  return (
    <>
      {errorBanner}
      {entries.map((entry) => {
        const open = expanded.has(entry.relPath);
        const showChildren = childrenVisible(entry, expanded, query, dirs);
        return (
          <Fragment key={entry.relPath}>
            {entry.kind === "directory" ? (
              <button
                type="button"
                role="treeitem"
                aria-expanded={open || showChildren}
                onClick={() => onToggle(entry)}
                style={{ paddingLeft: 8 + depth * 14 }}
                className={rowClass}
              >
                <ChevronRight
                  className={cn(
                    "size-3 shrink-0 text-muted-foreground/70 transition-transform duration-150",
                    (open || showChildren) && "rotate-90",
                  )}
                  strokeWidth={2}
                  aria-hidden
                />
                {open || showChildren ? (
                  <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                ) : (
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate text-left">
                  {entry.relPath === "." ? "Workspace" : entry.name}
                </span>
              </button>
            ) : (
              <button
                type="button"
                role="treeitem"
                onClick={() => onOpenFile(entry)}
                style={{ paddingLeft: 8 + depth * 14 }}
                className={rowClass}
              >
                <span className="size-3 shrink-0" aria-hidden />
                <FileGlyph name={entry.name} />
                <span className="min-w-0 flex-1 truncate text-left">{entry.name}</span>
                <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {formatBytes(entry.size)}
                </span>
              </button>
            )}
            {showChildren && (
              <div role="group">
                <TreeLevel
                  relPath={entry.relPath}
                  depth={depth + 1}
                  dirs={dirs}
                  expanded={expanded}
                  query={query}
                  onToggle={onToggle}
                  onOpenFile={onOpenFile}
                  onRetry={onRetry}
                />
              </div>
            )}
          </Fragment>
        );
      })}
      {state.truncated && (
        <p
          className="py-1 text-[length:var(--t-11)] text-muted-foreground"
          style={{ paddingLeft: 8 + depth * 14 }}
        >
          More entries than the app lists at once; the rest were cut off by the bridge's cap.
        </p>
      )}
    </>
  );
}

function FileGlyph({ name }: { name: string }): JSX.Element {
  const Icon = languageIcon(languageForName(name));
  return <Icon className="size-3.5 shrink-0 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />;
}

function TreeSkeleton({ depth }: { depth: number }): JSX.Element {
  return (
    <div className="space-y-1.5 py-1.5" style={{ paddingLeft: 8 + depth * 14 }} aria-hidden>
      {[64, 48, 58].map((width) => (
        <div
          key={width}
          className="h-3 animate-pulse rounded-sm bg-secondary"
          style={{ width: `${width}%` }}
        />
      ))}
    </div>
  );
}

/* — one file, rendered only as far as the app can honestly go — */

function FilePreview({ preview, onClose }: { preview: PreviewState; onClose: () => void }): JSX.Element {
  if (preview.loading) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PreviewHeader name={preview.entry.name} onClose={onClose} />
        <div className="space-y-2 px-4 py-4">
          {[40, 72, 56, 64].map((width) => (
            <div
              key={width}
              className="h-3 animate-pulse rounded-sm bg-secondary"
              style={{ width: `${width}%` }}
            />
          ))}
        </div>
      </div>
    );
  }

  const imageUrl = isPreviewImage(preview.entry.name, preview.entry.fileKind)
    ? imageDataUrl(preview.entry.name, preview.content, preview.base64)
    : null;
  if (imageUrl) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PreviewHeader name={preview.entry.name} onClose={onClose} />
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
          <img
            src={imageUrl}
            alt={preview.entry.name}
            className="max-h-full max-w-full rounded-lg border border-border object-contain"
          />
        </div>
      </div>
    );
  }

  const file: ViewerFile = {
    id: preview.entry.relPath,
    name: preview.entry.name,
    path: preview.entry.relPath,
    diskPath: preview.entry.relPath,
    language: languageForName(preview.entry.name),
    sizeBytes: preview.entry.size,
    updatedAt: preview.entry.modifiedAt,
    content: preview.content,
    base64: preview.base64,
    unavailableReason: preview.error,
  };
  return <FileViewer file={file} onClose={onClose} />;
}

function PreviewHeader({ name, onClose }: { name: string; onClose: () => void }): JSX.Element {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 px-2.5">
      <button type="button" onClick={onClose} aria-label="Back to files" className={iconBtn}>
        <ArrowLeft className="size-3.5" strokeWidth={1.8} aria-hidden />
      </button>
      <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
        {name}
      </span>
    </div>
  );
}
