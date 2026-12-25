"use client";

/* ============================================================================
   DRIVE module — the recursive tree + search results
   ----------------------------------------------------------------------------
   TREE VIEW: the full drive forest with expand/collapse chevrons (whole
   folder rows are buttons — Enter and Space toggle them through the browser),
   folder icons by depth (rail icon for roots, folder glyphs beneath), and
   file rows carrying language icon, size, age, and the last agent's avatar.
   SEARCH: a flat results list across names and content, freshest first.
   ========================================================================= */

import { ChevronRight, File, Folder, FolderOpen, SearchX } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import type { OsAgent, OsDriveFolder, OsDriveNode } from "@/lib/types/selfimpulse";
import { EmptyState, formatBytes, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import {
  type DriveEntry,
  type SearchHit,
  FOLDER_ICONS,
  LANGUAGE_ICONS,
  countFiles,
  formatPath,
  snippetAround,
} from "./lib";
import { AgentFace } from "@/components/os/modules/session/agent-face";

export type GetAgent = (id?: string) => OsAgent | undefined;

/* ————————————————————————————————————————————————————————
   File row — shared by tree, list, and search results
   ———————————————————————————————————————————————————————— */

function fileColumns(node: OsDriveNode, selected: boolean) {
  return (
    <>
      <span
        className={cn(
          "hidden w-14 shrink-0 text-right text-[length:var(--t-11)] tabular-nums sm:block",
          selected ? "text-muted-foreground" : "text-muted-foreground",
        )}
      >
        {node.sizeBytes != null ? formatBytes(node.sizeBytes) : "—"}
      </span>
      <span className="hidden w-16 shrink-0 text-right text-[length:var(--t-11)] tabular-nums text-muted-foreground md:block">
        {node.updatedAt ? timeAgo(node.updatedAt) : "—"}
      </span>
    </>
  );
}

function lastAgentDot(getAgent: GetAgent, node: OsDriveNode, right = true) {
  const agent = getAgent(node.lastAgentId);
  if (!agent) return <span className="w-5 shrink-0" aria-hidden />;
  return (
    <span className={cn("flex shrink-0 items-center", right && "justify-end")}>
      <AgentFace agent={agent} size={18} />
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   TREE VIEW
   ———————————————————————————————————————————————————————— */

export function TreeView({
  roots,
  folders,
  expanded,
  selectedNodeId,
  onToggleFolder,
  onSelectNode,
  getAgent,
}: {
  roots: OsDriveNode[];
  folders: OsDriveFolder[];
  expanded: Set<string>;
  selectedNodeId: string | null;
  onToggleFolder: (id: string) => void;
  onSelectNode: (entry: DriveEntry) => void;
  getAgent: GetAgent;
}) {
  return (
    <div role="tree" aria-label="Work account files" className="pb-8">
      {roots.map((root) => (
        <TreeBranch
          key={root.id}
          entry={{ node: root, path: [root] }}
          folders={folders}
          expanded={expanded}
          selectedNodeId={selectedNodeId}
          onToggleFolder={onToggleFolder}
          onSelectNode={onSelectNode}
          getAgent={getAgent}
          depth={0}
        />
      ))}
    </div>
  );
}

function TreeBranch({
  entry,
  folders,
  expanded,
  selectedNodeId,
  onToggleFolder,
  onSelectNode,
  getAgent,
  depth,
}: {
  entry: DriveEntry;
  folders: OsDriveFolder[];
  expanded: Set<string>;
  selectedNodeId: string | null;
  onToggleFolder: (id: string) => void;
  onSelectNode: (entry: DriveEntry) => void;
  getAgent: GetAgent;
  depth: number;
}) {
  const { node } = entry;
  const isOpen = expanded.has(node.id);
  const selected = selectedNodeId === node.id;
  const railIcon = folders.find((f) => f.id === node.id);
  const Icon: LucideIcon =
    depth === 0 && railIcon
      ? (FOLDER_ICONS[railIcon.icon] ?? Folder)
      : isOpen
        ? FolderOpen
        : Folder;

  return (
    <div role="group">
      <button
        type="button"
        role="treeitem"
        aria-expanded={isOpen}
        aria-selected={selected}
        onClick={() => {
          onToggleFolder(node.id);
          onSelectNode(entry);
        }}
        style={{ paddingLeft: 8 + depth * 15 }}
        className={cn(
          "group flex w-full items-center gap-1.5 rounded-xl py-[5px] pr-2.5 text-left transition-colors duration-150",
          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
          selected
            ? "bg-ring/10 text-foreground"
            : "text-foreground/90 hover:bg-accent/60",
        )}
      >
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-150",
            isOpen && "rotate-90",
          )}
          aria-hidden
        />
        <Icon
          className={cn(
            "size-4 shrink-0",
            selected ? "text-foreground/80" : "text-muted-foreground/80",
          )}
          strokeWidth={1.7}
          aria-hidden
        />
        <span className={cn("min-w-0 flex-1 truncate text-[length:var(--t-13)]", selected && "font-medium")}>
          {node.name}
        </span>
        <span className="hidden shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground sm:block">
          {countFiles(node)}
        </span>
      </button>

      {isOpen && (
        <div>
          {(node.children ?? []).map((child) =>
            child.kind === "folder" ? (
              <TreeBranch
                key={child.id}
                entry={{ node: child, path: [...entry.path, child] }}
                folders={folders}
                expanded={expanded}
                selectedNodeId={selectedNodeId}
                onToggleFolder={onToggleFolder}
                onSelectNode={onSelectNode}
                getAgent={getAgent}
                depth={depth + 1}
              />
            ) : (
              <TreeFileRow
                key={child.id}
                entry={{ node: child, path: [...entry.path, child] }}
                selectedNodeId={selectedNodeId}
                onSelectNode={onSelectNode}
                getAgent={getAgent}
                depth={depth + 1}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

function TreeFileRow({
  entry,
  selectedNodeId,
  onSelectNode,
  getAgent,
  depth,
}: {
  entry: DriveEntry;
  selectedNodeId: string | null;
  onSelectNode: (entry: DriveEntry) => void;
  getAgent: GetAgent;
  depth: number;
}) {
  const { node } = entry;
  const selected = selectedNodeId === node.id;
  const Icon: LucideIcon = LANGUAGE_ICONS[node.language ?? ""] ?? File;

  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={selected}
      onClick={() => onSelectNode(entry)}
      style={{ paddingLeft: 8 + depth * 15 }}
      className={cn(
        "flex w-full items-center gap-1.5 rounded-xl py-[5px] pr-2.5 text-left transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        selected ? "bg-ring/10 text-foreground" : "text-foreground/85 hover:bg-accent/60",
      )}
    >
      <span className="size-3.5 shrink-0" aria-hidden />
      <Icon
        className="size-4 shrink-0 text-muted-foreground/80"
        strokeWidth={1.7}
        aria-hidden
      />
      <span className={cn("min-w-0 flex-1 truncate text-[length:var(--t-13)]", selected && "font-medium")}>
        {node.name}
      </span>
      {fileColumns(node, selected)}
      {lastAgentDot(getAgent, node)}
    </button>
  );
}

/* ————————————————————————————————————————————————————————
   SEARCH RESULTS — flat, freshest first, content snippets
   ———————————————————————————————————————————————————————— */

export function SearchResults({
  hits,
  query,
  onSelectNode,
  getAgent,
}: {
  hits: SearchHit[];
  query: string;
  onSelectNode: (entry: DriveEntry) => void;
  getAgent: GetAgent;
}) {
  if (hits.length === 0) {
    return (
      <EmptyState
        icon={SearchX}
        title={`No files match “${query}”`}
        description="Search covers file names and any file content the work account provides — try a shorter fragment."
      />
    );
  }

  return (
    <div className="pb-8">
      <p className="px-1 pb-2 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {hits.length} match{hits.length === 1 ? "" : "es"} · names and provided content
      </p>
      <div role="list" className="space-y-0.5">
        {hits.map((hit) => (
          <SearchHitRow key={hit.entry.node.id} hit={hit} query={query} onSelectNode={onSelectNode} getAgent={getAgent} />
        ))}
      </div>
    </div>
  );
}

function SearchHitRow({
  hit,
  query,
  onSelectNode,
  getAgent,
}: {
  hit: SearchHit;
  query: string;
  onSelectNode: (entry: DriveEntry) => void;
  getAgent: GetAgent;
}) {
  const { entry, node } = { entry: hit.entry, node: hit.entry.node };
  const Icon: LucideIcon = LANGUAGE_ICONS[node.language ?? ""] ?? File;
  const snippet =
    hit.field === "content" && node.content
      ? snippetAround(node.content, hit.index, query)
      : null;

  return (
    <button
      type="button"
      role="listitem"
      onClick={() => onSelectNode(entry)}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        "hover:bg-accent/40",
      )}
    >
      <span className="flex w-full items-center gap-1.5">
        <Icon className="size-4 shrink-0 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-13)] text-foreground">{node.name}</span>
        {fileColumns(node, false)}
        {lastAgentDot(getAgent, node)}
      </span>
      <span className="flex min-w-0 items-baseline gap-2 pl-[22px]">
        <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
          {formatPath({ ...entry, path: entry.path.slice(0, -1) })}
        </span>
        {snippet ? (
          <span className="min-w-0 truncate text-[length:var(--t-12)] text-muted-foreground">
            <HighlightedSnippet snippet={snippet} query={query} />
          </span>
        ) : (
          <span className="text-[length:var(--t-12)] text-muted-foreground">name match</span>
        )}
      </span>
    </button>
  );
}

function HighlightedSnippet({ snippet, query }: { snippet: string; query: string }) {
  const at = snippet.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return <>{snippet}</>;
  return (
    <>
      {snippet.slice(0, at)}
      <mark className="rounded-[3px] bg-ring/15 px-0.5 font-mono text-[length:var(--t-11)] text-foreground">
        {snippet.slice(at, at + query.length)}
      </mark>
      {snippet.slice(at + query.length)}
    </>
  );
}
