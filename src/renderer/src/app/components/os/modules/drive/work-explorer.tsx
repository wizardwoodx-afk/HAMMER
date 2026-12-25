"use client";

/* ============================================================================
   DRIVE module — the work-account source
   ----------------------------------------------------------------------------
   The files the signed-in work account reports, shown as a second, clearly
   labelled source next to local files. The backend lists files (not folders)
   and never sends their bodies: the tree is metadata only and the viewer says
   so instead of composing a preview. Folder rail, tree/list toggle, name
   search, recent strip, and the file viewer all operate on that forest.
   ========================================================================= */

import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { ChevronRight, File, FolderTree, List, Search, X } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import type { OsAgent, OsDriveFolder, OsDriveNode } from "@/lib/types/selfimpulse";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import {
  LANGUAGE_ICONS,
  ancestorIds,
  collectFiles,
  driveBytes,
  findEntry,
  filesUnder,
  formatPath,
  languageForName,
  searchDrive,
  type DriveEntry,
} from "./lib";
import { FolderRail } from "./folder-rail";
import { SearchResults, TreeView, type GetAgent } from "./tree-view";
import { ListView } from "./list-view";
import { FileViewer } from "./file-viewer";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

type ViewMode = "tree" | "list";

export function WorkExplorer({
  roots,
  folders,
  agents,
  ready,
}: {
  roots: OsDriveNode[];
  folders: OsDriveFolder[];
  agents: OsAgent[];
  ready: boolean;
}) {
  /* ——— module-local view state ——— */
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("tree");
  const [query, setQuery] = useState("");
  /* null = untouched — the tree starts with the first root expanded, then
     keeps whatever the user opens or closes from there */
  const [expandedTouched, setExpandedTouched] = useState<Set<string> | null>(null);

  const getAgent: GetAgent = useCallback(
    (id?: string) => agents.find((a) => a.id === id),
    [agents],
  );

  /* before the first click, the first root is the working selection */
  const selectedId = selectedNodeId ?? roots[0]?.id ?? null;
  const expanded = useMemo(
    () => expandedTouched ?? new Set(roots.slice(0, 1).map((r) => r.id)),
    [expandedTouched, roots],
  );

  const selectedEntry = useMemo(
    () => (selectedId ? findEntry(roots, selectedId) : null),
    [roots, selectedId],
  );
  const fileEntry =
    selectedEntry && selectedEntry.node.kind === "file" ? selectedEntry : null;

  const allFiles = useMemo(() => collectFiles(roots), [roots]);
  const recentFiles = useMemo(
    () =>
      [...allFiles]
        .sort(
          (a, b) =>
            new Date(b.node.updatedAt ?? 0).getTime() -
            new Date(a.node.updatedAt ?? 0).getTime(),
        )
        .slice(0, 6),
    [allFiles],
  );
  const hits = useMemo(() => searchDrive(roots, query), [roots, query]);
  const usedBytes = useMemo(() => driveBytes(roots), [roots]);

  /* the list view lists files under the selected folder (root by default) */
  const listFolderId =
    selectedEntry && selectedEntry.node.kind === "folder"
      ? selectedEntry.node.id
      : (roots[0]?.id ?? null);
  const listEntries = useMemo(
    () => (listFolderId ? filesUnder(roots, listFolderId) : []),
    [roots, listFolderId],
  );
  const listFolderName =
    (selectedEntry && formatPath(selectedEntry)) ?? folders[0]?.name ?? "Work files";

  /* ——— interactions ——— */

  const toggleFolder = useCallback(
    (id: string) => {
      setExpandedTouched((prev) => {
        const base = prev ?? new Set(roots.slice(0, 1).map((r) => r.id));
        const next = new Set(base);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [roots],
  );

  const selectNode = useCallback((entry: DriveEntry) => {
    setSelectedNodeId(entry.node.id);
  }, []);

  const openFile = useCallback(
    (entry: DriveEntry) => {
      setSelectedNodeId(entry.node.id);
      /* opening a file always wins the pane — drop any live search */
      setQuery("");
      /* make sure the tree can see where it landed */
      setExpandedTouched((prev) => {
        const base = prev ?? new Set(roots.slice(0, 1).map((r) => r.id));
        const next = new Set(base);
        for (const id of ancestorIds(entry)) next.add(id);
        return next;
      });
    },
    [roots],
  );

  const pickRailFolder = useCallback((folder: OsDriveFolder) => {
    setSelectedNodeId(folder.id);
    setExpandedTouched(new Set([folder.id]));
    setQuery("");
  }, []);

  /* ——— boot guard for this source only ——— */
  if (!ready) {
    return (
      <PageSkeleton kind="page" label="Loading files" />
    );
  }

  if (roots.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon={FolderTree}
          title="No work files"
          description="The signed-in work account has not provided any files. Local files are still available under This computer."
        />
      </div>
    );
  }

  const activeRootId = selectedEntry ? selectedEntry.path[0].id : null;
  const searching = query.trim().length > 0;

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      {/* ——— left: folder rail ——— */}
      <aside className="hidden w-64 shrink-0 border-r border-border bg-card/40 md:block">
        <FolderRail
          folders={folders}
          activeId={activeRootId}
          onSelect={pickRailFolder}
          usedBytes={usedBytes}
          quotaBytes={null}
          fileCount={allFiles.length}
        />
      </aside>

      {/* ——— right: working surface ——— */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* toolbar: breadcrumb + search + view toggle */}
        <div className="shrink-0 space-y-2 border-b border-border px-3 py-2.5 sm:px-4">
          <div className="flex items-center gap-2">
            <Breadcrumb entry={selectedEntry} onSegment={(id) => setSelectedNodeId(id)} />
            <div className="ml-auto flex shrink-0 items-center gap-2">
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
                  placeholder="Search file names"
                  aria-label="Search work files by name"
                  className={cn(
                    "h-8 w-40 rounded-[var(--shape-control)] border border-border bg-secondary/50 pl-8 pr-7 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground",
                    "transition-[width,background-color,border-color,box-shadow] duration-200 ease-out focus:border-ring/40 focus:outline-none focus:ring-[3px] focus:ring-ring/20 sm:w-56",
                  )}
                />
                {searching && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Clear search"
                    className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90"
                  >
                    <X className="size-3" strokeWidth={1.8} aria-hidden />
                  </button>
                )}
              </div>

              {!fileEntry && !searching && (
                <div
                  role="group"
                  aria-label="Work files view"
                  className="flex items-center gap-0.5 rounded-[var(--shape-control)] border border-border bg-secondary/60 p-0.5"
                >
                  <ViewToggle
                    active={viewMode === "tree"}
                    onClick={() => setViewMode("tree")}
                    icon={<FolderTree className="size-3.5" strokeWidth={1.7} aria-hidden />}
                    label="Tree"
                  />
                  <ViewToggle
                    active={viewMode === "list"}
                    onClick={() => setViewMode("list")}
                    icon={<List className="size-3.5" strokeWidth={1.7} aria-hidden />}
                    label="List"
                  />
                </div>
              )}
            </div>
          </div>

          {/* mobile root chips (rail is hidden below md) */}
          <div className="scrollbar-minimal -mx-1 flex gap-1.5 overflow-x-auto px-1 md:hidden">
            {folders.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => pickRailFolder(f)}
                aria-pressed={f.id === activeRootId}
                className={cn(
                  "shrink-0 rounded-[var(--shape-control)] border px-2.5 py-1 text-[length:var(--t-12)] transition duration-200 ease-out active:scale-[0.97]",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  f.id === activeRootId
                    ? "border-ring/25 bg-ring/10 text-foreground"
                    : "border-border bg-secondary/50 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                {f.name}
                <span className="ml-1.5 tabular-nums text-muted-foreground">{f.nodeCount}</span>
              </button>
            ))}
          </div>
        </div>

        {/* ——— content — search results win the pane while a query is live ——— */}
        {searching ? (
          <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-2 py-3 sm:px-3">
            <SearchResults
              hits={hits}
              query={query.trim()}
              onSelectNode={openFile}
              getAgent={getAgent}
            />
          </div>
        ) : fileEntry ? (
          <FileViewer
            file={{
              id: fileEntry.node.id,
              name: fileEntry.node.name,
              path: formatPath(fileEntry),
              language: fileEntry.node.language ?? languageForName(fileEntry.node.name),
              sizeBytes: fileEntry.node.sizeBytes,
              updatedAt: fileEntry.node.updatedAt,
              content: fileEntry.node.content,
              unavailableReason:
                fileEntry.node.content == null
                  ? "The work account provides this file's metadata but not its content, so there is nothing to render."
                  : undefined,
              agent: getAgent(fileEntry.node.lastAgentId),
            }}
            onClose={() =>
              setSelectedNodeId(fileEntry.path[fileEntry.path.length - 2]?.id ?? null)
            }
          />
        ) : (
          <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-2 py-3 sm:px-3">
            <RecentStrip files={recentFiles} onOpen={openFile} getAgent={getAgent} />

            {viewMode === "tree" ? (
              <TreeView
                roots={roots}
                folders={folders}
                expanded={expanded}
                selectedNodeId={selectedId}
                onToggleFolder={toggleFolder}
                onSelectNode={selectNode}
                getAgent={getAgent}
              />
            ) : (
              <ListView
                entries={listEntries}
                folderName={listFolderName}
                selectedFileId={selectedId}
                onOpenFile={openFile}
                getAgent={getAgent}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Breadcrumb — root / subfolder / file, each segment clickable
   ———————————————————————————————————————————————————————— */

function Breadcrumb({
  entry,
  onSegment,
}: {
  entry: DriveEntry | null;
  onSegment: (id: string) => void;
}) {
  return (
    <nav aria-label="File path" className="flex min-w-0 flex-1 items-center gap-0.5">
      <span className="shrink-0 px-1 text-[length:var(--t-11)] font-semibold text-muted-foreground">
        Work files
      </span>
      {entry?.path.map((node, i) => {
        const last = i === (entry?.path.length ?? 0) - 1;
        return (
          <span key={node.id} className="flex min-w-0 items-center gap-0.5">
            <ChevronRight
              className="size-3 shrink-0 text-muted-foreground/80"
              strokeWidth={1.8}
              aria-hidden
            />
            <button
              type="button"
              onClick={() => onSegment(node.id)}
              aria-current={last ? "page" : undefined}
              className={cn(
                "inline-flex min-h-6 min-w-0 items-center truncate rounded-[var(--shape-control)] px-1.5 py-0.5 text-[length:var(--t-12)] transition-colors duration-150",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                "hover:bg-accent/60",
                last ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {node.name}
            </button>
          </span>
        );
      })}
    </nav>
  );
}

/* ————————————————————————————————————————————————————————
   Recent files — the 6 freshest files across the work roots
   ———————————————————————————————————————————————————————— */

function RecentStrip({
  files,
  onOpen,
  getAgent,
}: {
  files: DriveEntry[];
  onOpen: (entry: DriveEntry) => void;
  getAgent: GetAgent;
}) {
  if (files.length === 0) return null;
  return (
    <section aria-label="Recent work files" className="pb-3">
      <p className="px-1 pb-1.5 text-[length:var(--t-11)] font-semibold text-muted-foreground">
        Recent
      </p>
      <div className="scrollbar-minimal flex gap-2 overflow-x-auto pb-1">
        {files.map((entry) => {
          const Icon: LucideIcon = LANGUAGE_ICONS[entry.node.language ?? ""] ?? File;
          const root = entry.path[0]?.name;
          const agent = getAgent(entry.node.lastAgentId);
          return (
            <button
              key={entry.node.id}
              type="button"
              onClick={() => onOpen(entry)}
              className={cn(
                "flex shrink-0 items-center gap-2 rounded-xl border border-border bg-card px-2.5 py-1.5 text-left transition duration-200 ease-out",
                "hover:border-foreground/20 hover:bg-accent/60",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
              )}
            >
              <Icon className="size-3.5 shrink-0 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-col">
                <span className="block max-w-40 truncate text-[length:var(--t-12)] font-medium text-foreground">
                  {entry.node.name}
                </span>
                <span className="block text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {root} · {entry.node.updatedAt ? timeAgo(entry.node.updatedAt) : "—"}
                </span>
              </span>
              {agent ? (
                <span className="text-[length:var(--t-11)] text-muted-foreground">{agent.name}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ——— tree / list toggle ——— */

function ViewToggle({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] px-2.5 py-1 text-[length:var(--t-12)] font-medium transition duration-200 ease-out active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        active
          ? "border border-ring/25 bg-card text-foreground shadow-sm"
          : "border border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );
}
