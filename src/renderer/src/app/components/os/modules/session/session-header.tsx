"use client";

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { useState } from "react";
import {
  ArrowLeft,
  Copy,
  Download,
  Folder,
  GitPullRequest,
  Mail,
  Monitor,
  MoreHorizontal,
  Pin,
  PinOff,
  Trash2,
} from '@/components/ui/icons';
import { SoftRadar } from "@/components/loaders/soft-radar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import type { OsAgent, OsSessionDetail } from "@/lib/types/selfimpulse";
import { engineDisplayName } from "@shared/engines";
import type { EngineId } from "@shared/engines";
import type { TaskMode } from "@shared/types";
import { cn } from "@/lib/utils";
import { AgentFace } from "./agent-face";
import { ExtensionsMenu } from "./extensions-menu";
import { RIGHT_PANE_META } from "./right-pane";
import type { RightPaneId } from "./right-pane-model";

/* ============================================================================
   SESSION MODULE — header
   ----------------------------------------------------------------------------
   Back to the sessions list, who this is, and two controls. The title sits
   over one meta line (agent · status). At the right, one button opens
   anything beside the chat and one menu holds what is done to the chat
   (pin, extensions, transcript, delete). A pinned chat says so with a small
   mark after its title, not with a button that is always on show. Usage
   lives in the context meter and the reply footers, not here.

   The status speaks flat typography: while the reply streams, the word
   itself carries "live" in the shared fade + glow text language; settled,
   the line drops to a static tinted dot and the plain word. No relative
   timestamp repeating what the thread already says.
   ========================================================================= */

/* ——— the settled vocabulary: one static tint per honest word ——— */
const STATUS_META: Record<string, { label: string; dot: string }> = {
  /* a session with nothing in it yet: no live indicator, just the honest word */
  idle: { label: "Idle", dot: "bg-muted-foreground/40" },
  running: { label: "Running", dot: "bg-[var(--accent-signal,var(--ring))]" },
  waiting: { label: "Waiting", dot: "bg-warning" },
  sleeping: { label: "Paused", dot: "bg-muted-foreground/60" },
  done: { label: "Done", dot: "bg-success" },
  error: { label: "Error", dot: "bg-destructive" },
  queued: { label: "Queued", dot: "bg-muted-foreground/60" },
};

/** a quiet tag glyph for the labels action (the icon barrel has no tag set) */
function TagGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <path d="M20.6 13.4 12.4 21.6a2 2 0 0 1-2.8 0L3 15V6h9l8.6 8.6a1.1 1.1 0 0 1 0 1.6Z" />
      <circle cx="7.5" cy="7.5" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** the session status — Soft Radar while live, a static dot once settled */
function SessionStatusLine({
  status,
  isStreaming,
}: {
  status: string;
  isStreaming: boolean;
}) {
  const meta = STATUS_META[status] ?? {
    label: status,
    dot: "bg-muted-foreground/60",
  };
  const live = isStreaming || status === "running" || status === "waiting";
  if (live) {
    const label = isStreaming ? "Working" : meta.label;
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 text-[length:var(--t-11)] font-medium",
          status === "waiting" && !isStreaming ? "text-warning" : "text-foreground",
        )}
      >
        <SoftRadar
          size={13}
          className={
            status === "waiting" && !isStreaming
              ? "text-warning"
              : "text-[var(--accent-signal,var(--ring))]"
          }
        />
        {status === "waiting" ? <span>{label}</span> : <LiveWord text={label} />}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
      <span
        className={cn("size-1.5 shrink-0 rounded-full", meta.dot)}
        aria-hidden
      />
      {meta.label}
    </span>
  );
}

/* — the one way to the side: a list of what can sit beside the chat, with a
     mark on what is already there. The button itself shows how many are open,
     so the header says it without a row of lit icons. */
const BESIDE_ORDER: readonly RightPaneId[] = [
  "files",
  "browser",
  "terminal",
  "review",
  "context",
  "monitor",
  "inspector",
];

const BESIDE_HINT: Record<RightPaneId, string> = {
  files: "What this chat can read and write",
  browser: "Pages, next to the reply",
  terminal: "A shell in the same folder",
  review: "Changes waiting for you",
  context: "What fills the window",
  monitor: "Helpers and their progress",
  inspector: "Tools, runs and outputs",
};

function BesideMenu({
  openPanes,
  frontPane,
  onOpenPane,
}: {
  openPanes: readonly RightPaneId[];
  frontPane: RightPaneId | null;
  onOpenPane: (id: RightPaneId) => void;
}) {
  const shown = frontPane !== null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Open beside the chat"
          title="Open beside the chat"
          data-shown={shown || undefined}
          className="si-beside si-header-tool relative flex size-8 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-transparent text-muted-foreground outline-none transition-[background-color,color,border-color] duration-150 ease-out hover:bg-accent/70 hover:text-foreground data-[shown]:border-[var(--hairline)] data-[shown]:bg-[var(--surface-primary,var(--card))] data-[shown]:text-foreground data-[state=open]:border-[var(--hairline-strong)] data-[state=open]:bg-[var(--surface-elevated,var(--popover))] data-[state=open]:text-foreground"
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
            <rect x="2.25" y="3.25" width="13.5" height="11.5" rx="3" stroke="currentColor" strokeWidth="1.45" />
            <rect className="si-beside-leaf" x="10.5" y="5.5" width="3" height="7" rx="1.2" fill="currentColor" />
          </svg>
          {shown && (
            <span
              aria-hidden
              className="pointer-events-none absolute right-1 top-1 size-[5px] rounded-full bg-[var(--accent-signal,var(--primary))]"
            />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={6}
        className="si-menu si-beside-menu w-[296px] p-1.5"
        style={{ backgroundColor: "var(--surface-elevated, var(--popover))" }}
      >
        <div className="mb-1 flex items-center justify-between border-b border-[var(--hairline,var(--border))] px-2.5 pb-1.5 pt-1">
          <span className="text-[length:var(--t-11)] font-medium text-[var(--ink-secondary,var(--muted-foreground))]">
            Side panel
          </span>
          <span className="si-telemetry text-[10px] text-[var(--ink-muted,var(--muted-foreground))]">
            {openPanes.length > 0 ? `${openPanes.length} open` : "Closed"}
          </span>
        </div>
        {BESIDE_ORDER.map((id) => {
          const meta = RIGHT_PANE_META[id];
          const Icon = meta.icon;
          const open = openPanes.includes(id);
          const isFront = id === frontPane;
          return (
            <DropdownMenuItem
              key={id}
              onSelect={() => onOpenPane(id)}
              data-open={open ? "true" : undefined}
              data-front={isFront ? "true" : undefined}
              className="si-menu-row relative items-center gap-3 rounded-[9px] px-2.5 py-2"
            >
              <span className="si-menu-icon-well flex size-7 shrink-0 items-center justify-center rounded-[7px]">
                <Icon className="size-[14px] shrink-0" strokeWidth={1.6} aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[length:var(--t-13)] font-medium leading-tight text-foreground">
                  {meta.label}
                </span>
                <span className="mt-0.5 block text-[length:var(--t-11)] leading-snug text-[var(--ink-muted,var(--muted-foreground))]">
                  {BESIDE_HINT[id]}
                </span>
              </span>
              {open && (
                <span
                  className={cn(
                    "si-telemetry mt-0.5 inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border px-1.5 py-0.5 text-[10px] leading-none",
                    isFront
                      ? "border-[color-mix(in_oklab,var(--accent-signal,var(--primary))_35%,transparent)] bg-[var(--accent-soft,transparent)] text-[var(--accent-signal,var(--foreground))]"
                      : "border-[var(--hairline,var(--border))] bg-[var(--surface-primary,var(--card))] text-[var(--ink-secondary,var(--muted-foreground))]",
                  )}
                >
                  {isFront && (
                    <span
                      aria-hidden
                      className="size-1 rounded-full bg-[var(--accent-signal,var(--primary))]"
                    />
                  )}
                  {isFront ? "Showing" : "Open"}
                </span>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface SessionHeaderProps {
  session: OsSessionDetail;
  /** the session's ACTUAL agent, resolved against the teammate registry */
  agent: OsAgent;
  /** the engine that agent runs on, when a real source reports one */
  engineId?: EngineId | null;
  /** the session names no specific agent: this identity is the primary default */
  isDefaultAgent?: boolean;
  /** the requested agent id no roster could resolve (shown, never swapped) */
  unresolvedAgentId?: string;
  /** live status: streaming → running, idle after live turns → waiting */
  status: string;
  isStreaming: boolean;
  /** Reserved: the engine now belongs to the agent, so the header renders
      no mode chip. Kept in the contract for existing callers. */
  mode?: TaskMode;
  starred: boolean;
  /** the pin writes to a backend task — without one it is not offered */
  canStar: boolean;
  onToggleStar: () => void;
  onCopyTranscript: () => void;
  onExportTranscript: () => void;
  /** delete this session through the one shared delete path */
  onDeleteSession: () => void;
  /** backend task only: open the labels editor and the folder manager */
  onEditLabels?: () => void;
  onManageFolders?: () => void;
  /** what sits beside the chat: every open tab, and the one in front (null
      while the side is closed). The session view owns both. */
  openPanes: readonly RightPaneId[];
  frontPane: RightPaneId | null;
  onOpenPane: (id: RightPaneId) => void;
}

export function SessionHeader({
  session,
  agent,
  engineId,
  isDefaultAgent,
  unresolvedAgentId,
  status,
  isStreaming,
  starred,
  canStar,
  onToggleStar,
  onCopyTranscript,
  onExportTranscript,
  onDeleteSession,
  onEditLabels,
  onManageFolders,
  openPanes,
  frontPane,
  onOpenPane,
}: SessionHeaderProps) {
  const closeSession = useSelfImpulse((s) => s.closeSession);
  const setModule = useSelfImpulse((s) => s.setModule);
  const setActiveChangeRequestId = useSelfImpulse(
    (s) => s.setActiveChangeRequestId,
  );
  const setActiveComputerId = useSelfImpulse(
    (s) => s.setActiveComputerId,
  );
  /* ——— pin / unread from the session-list store: the operator's explicit
      pin wins over the boot starred flag; unread is local-only ——— */
  const pinnedFlag = useSessionListStore((s) => s.pinned[session.id]);
  const unreadFlag = useSessionListStore((s) => s.unread[session.id]);
  const togglePin = useSessionListStore((s) => s.togglePin);
  const toggleUnread = useSessionListStore((s) => s.toggleUnread);
  /* one pin, whichever side keeps it: the saved chat when there is one, this
     device's list otherwise. The menu writes both so they cannot disagree. */
  const isPinned = canStar ? starred : (pinnedFlag ?? session.starred);
  const changePin = () => {
    togglePin(session.id, !isPinned);
    if (canStar) onToggleStar();
  };
  const isUnread = unreadFlag ?? false;
  /* the overflow menu's delete is a two-step confirmation, like the rail's:
     no bare one-click delete; closing the menu forgets the pending step */
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const hasDestinations = Boolean(session.computerId || session.changeRequestId);
  /* an empty title or agent name must never leave a blank header line: the
     session title speaks first, then the agent, then the honest generic */
  const agentName = agent.name?.trim() || agent.title?.trim() || "Agent";
  const sessionTitle = session.title?.trim() || agentName || "New session";

  return (
    <header className="shrink-0 border-b border-border/50">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center gap-1.5 px-3 @md:gap-2 @md:px-5">
        {/* — back to the sessions list — */}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={closeSession}
          aria-label="Back to sessions"
          className="si-header-tool size-8 shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" strokeWidth={1.7} />
        </Button>

        {/* — identity: the agent's face, then title over one meta line — */}
        <AgentFace agent={agent} size={30} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[length:var(--t-14)] font-semibold tracking-[-0.01em] text-foreground">
            {sessionTitle}
            {isPinned && (
              <Pin
                className="ml-1.5 inline size-3 -translate-y-px fill-current text-[var(--accent-signal,var(--muted-foreground))]"
                strokeWidth={1.65}
                aria-label="Pinned"
              />
            )}
          </h1>

          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
            <span
              className="min-w-0 truncate font-medium text-foreground/80"
              title={unresolvedAgentId ? `Unresolved agent id: ${unresolvedAgentId}` : agent.title}
            >
              {agentName}
            </span>
            {engineId && (
              <>
                <span aria-hidden className="text-muted-foreground/40">·</span>
                <span className="shrink-0" title={`Engine: ${engineDisplayName(engineId)}`}>
                  {engineDisplayName(engineId)}
                </span>
              </>
            )}
            {isDefaultAgent && (
              <span
                title="The primary agent, used when a session names no specific agent"
                className="inline-flex shrink-0 items-center rounded-full border border-border/70 px-1.5 py-px text-[length:var(--t-11)] font-medium text-muted-foreground"
              >
                Default
              </span>
            )}
            <span aria-hidden className="text-muted-foreground/30">
              ·
            </span>
            <SessionStatusLine status={status} isStreaming={isStreaming} />
          </div>
        </div>

        {/* — two controls, not a display of them: everything that opens at the
            side sits behind one button, everything else behind the other — */}
        <div role="group" aria-label="Session tools" className="flex shrink-0 items-center gap-1">
          <BesideMenu openPanes={openPanes} frontPane={frontPane} onOpenPane={onOpenPane} />

          <DropdownMenu
            open={menuOpen}
            onOpenChange={(next) => {
              setMenuOpen(next);
              if (!next) setConfirmingDelete(false);
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Session actions"
                className="si-header-tool size-8 text-muted-foreground hover:text-foreground data-[state=open]:bg-[var(--surface-elevated,var(--popover))] data-[state=open]:text-foreground"
              >
                <MoreHorizontal className="size-4" strokeWidth={1.65} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={6}
              className="si-menu w-56 p-1.5"
              style={{ backgroundColor: "var(--surface-elevated, var(--popover))" }}
            >
              {session.computerId && (
                <DropdownMenuItem
                  onClick={() => {
                    setActiveComputerId(session.computerId);
                    setModule("computer");
                  }}
                  className="si-menu-row gap-2.5"
                >
                  <Monitor className="size-3.5 shrink-0" strokeWidth={1.6} />
                  Open computer
                </DropdownMenuItem>
              )}
              {session.changeRequestId && (
                <DropdownMenuItem
                  onClick={() => {
                    setActiveChangeRequestId(session.changeRequestId);
                    setModule("review");
                  }}
                  className="si-menu-row gap-2.5"
                >
                  <GitPullRequest className="size-3.5 shrink-0" strokeWidth={1.6} />
                  Open change request
                </DropdownMenuItem>
              )}
              {hasDestinations && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={changePin} className="si-menu-row gap-2.5">
                {isPinned ? (
                  <PinOff className="size-3.5 shrink-0" strokeWidth={1.6} />
                ) : (
                  <Pin className="size-3.5 shrink-0" strokeWidth={1.6} />
                )}
                {isPinned ? "Unpin" : "Pin"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => toggleUnread(session.id)}
                className="si-menu-row gap-2.5"
              >
                <Mail className="size-3.5 shrink-0" strokeWidth={1.6} />
                {isUnread ? "Mark as read" : "Mark as unread"}
              </DropdownMenuItem>
              {onEditLabels && (
                <DropdownMenuItem onClick={onEditLabels} className="si-menu-row gap-2.5">
                  <TagGlyph className="size-3.5 shrink-0" />
                  Edit labels…
                </DropdownMenuItem>
              )}
              {onManageFolders && (
                <DropdownMenuItem onClick={onManageFolders} className="si-menu-row gap-2.5">
                  <Folder className="size-3.5 shrink-0" strokeWidth={1.6} />
                  Manage folders…
                </DropdownMenuItem>
              )}
              <ExtensionsMenu nested />
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onCopyTranscript} className="si-menu-row gap-2.5">
                <Copy className="size-3.5 shrink-0" strokeWidth={1.6} />
                Copy transcript
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onExportTranscript} className="si-menu-row gap-2.5">
                <Download className="size-3.5 shrink-0" strokeWidth={1.6} />
                Export as Markdown
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {/* every session can be deleted here - not only ones with a
                  backend row (the pin above is the item that needs one) */}
              {confirmingDelete ? (
                <>
                  <div className="px-2.5 py-1.5">
                    <p className="text-[length:var(--t-13)] font-medium text-foreground">
                      Delete this session?
                    </p>
                    <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
                      This can&rsquo;t be undone.
                    </p>
                  </div>
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={(event) => {
                      event.preventDefault();
                      setConfirmingDelete(false);
                      setMenuOpen(false);
                      onDeleteSession();
                    }}
                    className="si-menu-row gap-2.5 text-destructive focus:text-destructive"
                  >
                    <Trash2 className="size-3.5 shrink-0" strokeWidth={1.6} />
                    Delete session
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={(event) => {
                      event.preventDefault();
                      setConfirmingDelete(false);
                    }}
                    className="si-menu-row gap-2.5"
                  >
                    Cancel
                  </DropdownMenuItem>
                </>
              ) : (
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={(event) => {
                    event.preventDefault();
                    setConfirmingDelete(true);
                  }}
                  className="si-menu-row gap-2.5 text-destructive focus:text-destructive"
                >
                  <Trash2 className="size-3.5 shrink-0" strokeWidth={1.6} />
                  Delete…
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
