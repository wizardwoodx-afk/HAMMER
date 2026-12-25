"use client";

/* ============================================================================
   DRIVE module — LIST VIEW
   ----------------------------------------------------------------------------
   A flat, dense table of every file under the current selection (recursive),
   with its folder path, language badge, size, age, and last agent. Rows are
   real buttons; the header is uppercase micro-labels.
   ========================================================================= */

import { FileSearch } from '@/components/ui/icons';
import { File } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import type { OsAgent, OsDriveNode } from "@/lib/types/selfimpulse";
import { EmptyState, formatBytes, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import type { DriveEntry } from "./lib";
import { LANGUAGE_ICONS, languageForName } from "./lib";
import type { GetAgent } from "./tree-view";
import { AgentFace } from "@/components/os/modules/session/agent-face";

const GRID =
  "grid grid-cols-[minmax(0,1fr)_64px] items-center gap-x-3 " +
  "sm:grid-cols-[minmax(0,1.5fr)_120px_80px_70px_84px_28px]";

export function ListView({
  entries,
  folderName,
  selectedFileId,
  onOpenFile,
  getAgent,
}: {
  entries: DriveEntry[];
  folderName: string;
  selectedFileId: string | null;
  onOpenFile: (entry: DriveEntry) => void;
  getAgent: GetAgent;
}) {
  if (entries.length === 0) {
    return (
      <EmptyState
        icon={FileSearch}
        title={`No files under ${folderName}`}
        description="This folder holds only subfolders — pick one in the tree, or switch to tree view to walk down."
      />
    );
  }

  return (
    <div className="min-w-0 pb-8">
      {/* ——— header ——— */}
      <div className={cn(GRID, "border-b border-border px-2.5 pb-2 sm:px-3")}>
        <span className="text-[length:var(--t-11)] font-semibold text-muted-foreground">
          File
        </span>
        <span className="hidden text-right text-[length:var(--t-11)] font-semibold text-muted-foreground sm:block">
          Language
        </span>
        <span className="hidden text-right text-[length:var(--t-11)] font-semibold text-muted-foreground sm:block">
          Size
        </span>
        <span className="hidden text-right text-[length:var(--t-11)] font-semibold text-muted-foreground sm:block">
          Updated
        </span>
        <span className="hidden text-right text-[length:var(--t-11)] font-semibold text-muted-foreground sm:block">
          Last agent
        </span>
        <span className="sr-only">Open</span>
      </div>

      <div role="list" className="space-y-px pt-1">
        {entries.map((entry) => (
          <ListRow
            key={entry.node.id}
            entry={entry}
            selected={entry.node.id === selectedFileId}
            onOpenFile={onOpenFile}
            getAgent={getAgent}
          />
        ))}
      </div>
    </div>
  );
}

function ListRow({
  entry,
  selected,
  onOpenFile,
  getAgent,
}: {
  entry: DriveEntry;
  selected: boolean;
  onOpenFile: (entry: DriveEntry) => void;
  getAgent: GetAgent;
}) {
  const node: OsDriveNode = entry.node;
  const Icon: LucideIcon = LANGUAGE_ICONS[node.language ?? ""] ?? File;
  const agent: OsAgent | undefined = getAgent(node.lastAgentId);
  const where = entry.path.slice(0, -1).slice(1).map((n) => n.name).join("/");

  return (
    <div role="listitem">
      <button
        type="button"
        onClick={() => onOpenFile(entry)}
        className={cn(
          GRID,
          "w-full rounded-xl px-2.5 py-2 text-left transition-colors duration-150 sm:px-3",
          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
          selected ? "bg-ring/10" : "hover:bg-accent/40",
        )}
      >
      {/* name + folder path */}
      <span className="flex min-w-0 items-center gap-2.5">
        <Icon className="size-4 shrink-0 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
        <span className="min-w-0 flex-col gap-0">
          <span className="block truncate text-[length:var(--t-13)] text-foreground">{node.name}</span>
          {where && (
            <span className="block truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
              {where}
            </span>
          )}
        </span>
      </span>

      {/* language — mono badge */}
      <span className="hidden justify-end sm:flex">
        <span className="rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
          {node.language ?? languageForName(node.name)}
        </span>
      </span>

      {/* size — mobile keeps it in the name cell's place */}
      <span className="hidden text-right text-[length:var(--t-12)] tabular-nums text-muted-foreground sm:block">
        {node.sizeBytes != null ? formatBytes(node.sizeBytes) : "—"}
      </span>

      {/* updated */}
      <span className="hidden text-right text-[length:var(--t-12)] tabular-nums text-muted-foreground sm:block">
        {node.updatedAt ? timeAgo(node.updatedAt) : "—"}
      </span>

      {/* last agent */}
      <span className="hidden justify-end sm:flex">
        {agent ? (
          <AgentFace agent={agent} size={18} />
        ) : (
          <span className="text-[length:var(--t-11)] text-muted-foreground">—</span>
        )}
      </span>

      {/* chevron affordance on mobile */}
      <span className="flex justify-end text-muted-foreground/80 sm:hidden" aria-hidden />
      </button>
    </div>
  );
}
