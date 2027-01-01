"use client";

/* ============================================================================
   AGENTS module - one agent row in the rail
   ----------------------------------------------------------------------------
   The core list row: a 38px ceramic avatar with its status dot, the name and
   one subtitle line, and a right column carrying the last-active time and an
   unread badge. The whole row is one button; right-click (or long press)
   opens the same actions as a menu. Unread counts come from real sessions the
   operator marked unread, never from invented numbers.
   ========================================================================= */

import { ArrowUpRight, Copy, Pause, Settings, Trash2 } from "@/components/ui/icons";
import type { AgentStatus, OsAgent, OsSessionSummary } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { AgentAvatar, type AgentPresence } from "./agent-avatar";
import { faceForName, writeFace } from "./faces/spec";
import {
  colourAtIndex,
  colourForRegistryHue,
  shapeForGlyph,
  shapeForSeed,
} from "./agent-avatar-data";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./context-menu";
import type { TeammateView } from "./teammates";

/* ————————————————————————————————————————————————————————
   The row view model
   ———————————————————————————————————————————————————————— */

export interface AgentRowModel {
  id: string;
  name: string;
  subtitle: string;
  /** One of AVATAR_COLOURS' ids. */
  colour: string;
  /** One of AVATAR_SHAPES' ids. */
  shape: string;
  /** Stored procedural face spec (so every surface shows the exact same face). */
  face?: string;
  presence: AgentPresence;
  /** Compact right-column time, e.g. "8h". */
  time?: string;
  unread?: number;
  urgent?: boolean;
  source: "manifest" | "registry";
}

/** The row's status word from the manifest's own status vocabulary. */
export function presenceFromAgentStatus(status: AgentStatus): AgentPresence {
  switch (status) {
    case "working":
      return "running";
    case "error":
      return "attention";
    case "sleeping":
    case "draft":
      return "offline";
    default:
      return "idle";
  }
}

/** The row's status word from a live coworker's lifecycle status. */
export function presenceFromTeammateStatus(status: string | undefined): AgentPresence {
  if (status === "working") return "running";
  if (status === "paused" || status === "terminated") return "offline";
  if (status === "error" || status === "blocked") return "attention";
  return "idle";
}

/**
 * Compact elapsed time for the row's right column: now, 8m, 8h, 2d, 3mo, 1y.
 * An unparsable stamp is omitted (undefined), never guessed.
 */
export function compactTimeAgo(iso: string | undefined, now = Date.now()): string | undefined {
  if (!iso) return undefined;
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return undefined;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.round(months / 12)}y`;
}

/** The subtitle: the agent's title, or the live status while it runs. */
export function rowSubtitle(presence: AgentPresence, title: string): string {
  if (presence === "running") return "Running";
  if (presence === "attention") return title ? `Needs attention · ${title}` : "Needs attention";
  return title;
}

/** One manifest agent as a rail row (unread supplied from real sessions). */
export function agentToRow(
  agent: OsAgent,
  extras: { unread?: number; urgent?: boolean } = {},
): AgentRowModel {
  const presence = presenceFromAgentStatus(agent.status);
  return {
    id: agent.id,
    name: agent.name,
    subtitle: rowSubtitle(presence, agent.title || agent.role),
    colour: colourAtIndex(agent.accentIndex).id,
    shape: shapeForSeed(agent.id),
    face: writeFace(faceForName(agent.name), true),
    presence,
    time: compactTimeAgo(agent.stats.lastActiveAt),
    unread: extras.unread,
    urgent: extras.urgent,
    source: "manifest",
  };
}

/** One live coworker as a rail row. */
export function teammateToRow(
  view: TeammateView,
  extras: { unread?: number; urgent?: boolean } = {},
): AgentRowModel {
  const presence = presenceFromTeammateStatus(view.status);
  return {
    id: view.id,
    name: view.name,
    subtitle: rowSubtitle(presence, view.job),
    colour: colourForRegistryHue(view.avatarHue).id,
    shape: shapeForGlyph(view.avatarGlyph),
    face: view.avatarFace || writeFace(faceForName(view.name), true),
    presence,
    time: compactTimeAgo(view.createdAt),
    unread: extras.unread,
    urgent: extras.urgent,
    source: "registry",
  };
}

/** Manifest rows carry the roster's order, but live registry rows carry
 *  authoritative saved avatar, name, and job fields — merge registry values
 *  onto manifest slots so real teammate edits are never shadowed. */
export function mergeAgentRows(
  manifest: readonly AgentRowModel[],
  registry: readonly AgentRowModel[],
): AgentRowModel[] {
  const registryById = new Map<string, AgentRowModel>(registry.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const out: AgentRowModel[] = [];
  for (const row of manifest) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(registryById.get(row.id) ?? row);
  }
  for (const row of registry) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}

export interface AgentUnreadSummary {
  count: number;
  urgent: boolean;
}

/**
 * Unread sessions per agent from the operator's own unread marks. A mark is
 * urgent while the session still waits on a person (or failed).
 */
export function unreadByAgent(
  sessions: readonly OsSessionSummary[],
  unread: Readonly<Record<string, boolean>>,
): Map<string, AgentUnreadSummary> {
  const by = new Map<string, AgentUnreadSummary>();
  for (const session of sessions) {
    if (!unread[session.id]) continue;
    const current = by.get(session.agentId) ?? { count: 0, urgent: false };
    by.set(session.agentId, {
      count: current.count + 1,
      urgent:
        current.urgent || session.status === "waiting" || session.status === "error",
    });
  }
  return by;
}

/* ————————————————————————————————————————————————————————
   The row
   ———————————————————————————————————————————————————————— */

export interface AgentSidebarRowProps {
  row: AgentRowModel;
  selected?: boolean;
  onOpen: () => void;
  /** Open the agent file on its settings tab. */
  onOpenSettings: () => void;
  /** Real actions only: an absent callback renders a disabled item. */
  onDuplicate?: () => void;
  onPause?: () => void;
  onDelete?: () => void;
  tabIndex?: number;
  onKeyNavigate?: (direction: 1 | -1) => void;
  onFocusRow?: () => void;
  /** "row" is the full chat-style line; "tile" is the compact blob card. */
  variant?: "row" | "tile";
}

export function AgentSidebarRow({
  row,
  selected = false,
  onOpen,
  onOpenSettings,
  onDuplicate,
  onPause,
  onDelete,
  tabIndex = 0,
  onKeyNavigate,
  onFocusRow,
  variant = "row",
}: AgentSidebarRowProps) {
  const running = row.presence === "running";
  const title = `${row.name}${row.subtitle ? ` - ${row.subtitle}` : ""}`;
  const tile = variant === "tile";

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          data-agent-row={row.id}
          data-source={row.source}
          data-variant={variant}
          aria-current={selected ? "true" : undefined}
          tabIndex={tabIndex}
          title={title}
          onClick={onOpen}
          onFocus={onFocusRow}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              onKeyNavigate?.(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              onKeyNavigate?.(-1);
            }
          }}
          className={cn(
            "w-full rounded-[var(--shape-control)]",
            "transition-[background-color,box-shadow,color] duration-150 ease-out motion-reduce:transition-none",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            tile
              ? "relative flex h-full min-h-[68px] flex-col items-center justify-center gap-1 px-1 py-1.5 text-center"
              : "group/row flex min-h-[58px] items-center gap-3 px-2.5 py-2 text-left",
            selected
              ? "bg-[image:var(--gradient-active-neutral)] text-foreground ring-1 ring-ring/35"
              : "text-foreground hover:bg-accent/60",
          )}
        >
          <AgentAvatar
            size={tile ? 24 : 30}
            shape={row.shape}
            colour={row.colour}
            status={row.presence}
            seed={row.id}
          />

          {tile ? (
            <>
              <span
                className={cn(
                  "block w-full truncate text-[length:var(--t-11)] font-medium leading-tight",
                  running && "text-ring",
                )}
                title={row.name}
              >
                {row.name}
              </span>
              {row.unread != null && row.unread > 0 && (
                <span
                  aria-label={`${row.unread} unread`}
                  className={cn(
                    "absolute right-1 top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[length:var(--t-11)] font-semibold tabular-nums",
                    row.urgent
                      ? "bg-destructive text-destructive-foreground"
                      : "bg-foreground text-background",
                  )}
                >
                  {row.unread > 99 ? "99+" : row.unread}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate text-[length:var(--t-15)] font-semibold leading-tight"
                  title={row.name}
                >
                  {row.name}
                </span>
                <span
                  className={cn(
                    "mt-0.5 block truncate text-[length:var(--t-12)] leading-snug",
                    running ? "text-ring" : "text-muted-foreground",
                  )}
                  title={row.subtitle}
                >
                  {row.subtitle}
                </span>
              </span>

              <span className="flex shrink-0 flex-col items-end gap-1">
                {row.time && (
                  <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {row.time}
                  </span>
                )}
                {row.unread != null && row.unread > 0 && (
                  <span
                    aria-label={`${row.unread} unread`}
                    className={cn(
                      "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[length:var(--t-11)] font-semibold tabular-nums",
                      row.urgent
                        ? "bg-destructive text-destructive-foreground"
                        : "bg-foreground text-background",
                    )}
                  >
                    {row.unread > 99 ? "99+" : row.unread}
                  </span>
                )}
              </span>
            </>
          )}
        </button>
      </ContextMenuTrigger>

      <ContextMenuContent aria-label={`Actions for ${row.name}`}>
        <ContextMenuItem onSelect={onOpen}>
          <ArrowUpRight aria-hidden />
          Open
        </ContextMenuItem>
        <ContextMenuItem onSelect={onOpenSettings}>
          <Settings aria-hidden />
          Agent settings
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!onDuplicate}
          title={
            onDuplicate ? undefined : "Duplicating agents is not exposed in this build."
          }
          onSelect={() => onDuplicate?.()}
        >
          <Copy aria-hidden />
          Duplicate
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!onPause}
          title={onPause ? undefined : "Pausing agents is not exposed in this build."}
          onSelect={() => onPause?.()}
        >
          <Pause aria-hidden />
          Pause
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          disabled={!onDelete}
          title={onDelete ? undefined : "Deleting agents is not exposed in this build."}
          onSelect={() => onDelete?.()}
        >
          <Trash2 aria-hidden />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
