"use client";

/* ============================================================================
   DRIVE module — the work source's left rail
   ----------------------------------------------------------------------------
   The work account's top-level folders with their icons and node counts,
   plus the storage line: bytes are summed from the sizes the account
   reports. No quota is shown because the backend reports none.
   ========================================================================= */

import { HardDrive, type LucideIcon } from '@/components/ui/icons';
import type { OsDriveFolder } from "@/lib/types/selfimpulse";
import { MeterRow, formatBytes } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { folderIcon } from "./lib";

export function FolderRail({
  folders,
  activeId,
  onSelect,
  usedBytes,
  quotaBytes,
  fileCount,
}: {
  folders: OsDriveFolder[];
  activeId: string | null;
  onSelect: (folder: OsDriveFolder) => void;
  usedBytes: number;
  /** the backend reports no storage quota; null means "used bytes only" */
  quotaBytes: number | null;
  fileCount: number;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ——— folder list ——— */}
      <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <p className="px-2 pb-2 text-[length:var(--t-11)] font-semibold text-muted-foreground">
          Work account
        </p>
        <nav aria-label="Work file folders" className="space-y-0.5">
          {folders.map((folder) => {
            const Icon: LucideIcon = folderIcon(folder.icon);
            const active = folder.id === activeId;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => onSelect(folder)}
                title={folder.description}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  active
                    ? "bg-ring/10 text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    active ? "text-foreground" : "text-muted-foreground/80",
                  )}
                  strokeWidth={1.7}
                  aria-hidden
                />
                <span className={cn("min-w-0 flex-1 truncate text-[length:var(--t-13)]", active && "font-medium")}>
                  {folder.name}
                </span>
                <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {folder.nodeCount}
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* ——— storage meter ——— */}
      <div className="shrink-0 border-t border-border px-4 py-4">
        <div className="mb-3 flex items-center gap-2">
          <HardDrive className="size-3.5 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
          <span className="text-[length:var(--t-11)] font-semibold text-muted-foreground">
            Reported storage
          </span>
        </div>
        {quotaBytes != null ? (
          <MeterRow
            label="Work files"
            value={usedBytes}
            max={quotaBytes}
            right={
              <span className="text-[length:var(--t-11)]">
                <span className="font-medium text-foreground/80">{formatBytes(usedBytes)}</span>
                {" of "}
                {formatBytes(quotaBytes)}
              </span>
            }
          />
        ) : (
          <p className="text-[length:var(--t-11)] text-muted-foreground">
            <span className="font-medium text-foreground/80">{formatBytes(usedBytes)}</span> reported
            · no quota from the backend
          </p>
        )}
        <p className="mt-2.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          {fileCount} files · sizes as reported by the work account.
        </p>
      </div>
    </div>
  );
}
