"use client";

/* ============================================================================
   SESSION MODULE · right pane
   ----------------------------------------------------------------------------
   ONE curved surface on the right of the session, hosting every side surface
   as a TAB instead of a stack of mutually exclusive docks:
     Task monitor · Context · Browser · Workspace files · Review · Terminal
     · Inspector
   The strip is the browser-chrome idiom the dock already speaks: pill tabs
   with an icon and a short label, the active one lifted, a red-hover X on each
   closable tab, and a + menu that opens any pane (a check marks one already
   open). The strip scrolls sideways when crowded and never wraps, so opening
   a pane never shifts the strip's height or the thread's width.

   Mount policy (documented per the tab-system contract):
     · unmount on inactive (default) — every pane that reads its state back
       from stores, the bridge or the turn log: monitor, browser, files,
       review, inspector. The browser especially: its native page
       view attaches to the frame while active and detaches in the effect's
       cleanup, so an inactive browser must unmount, never hide.
     · keep alive — the terminal (KEEP_ALIVE_PANES): its unmount cleanup stops
       the live PTY and drops the xterm scrollback, so it mounts when its tab
       opens and is hidden, never unmounted, while the tab stays open.

   Accessibility: a real tablist/tab/tabpanel set with roving tabindex,
   aria-selected/aria-controls/aria-labelledby, ArrowLeft/ArrowRight (stops at
   the ends), Home/End, Delete to close the focused tab, and focus returned to
   the tab that shows after a close.
   ========================================================================= */

import {
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Bot,
  Check,
  FileDiff,
  FolderOpen,
  Gauge,
  Globe,
  PanelRight,
  Plus,
  SquareTerminal,
  X,
  type LucideIcon,
} from "@/components/ui/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  KEEP_ALIVE_PANES,
  RIGHT_PANE_ORDER,
  closeRightPane,
  walkRightPaneTabs,
  type RightPaneId,
  type RightPaneState,
} from "./right-pane-model";

/* ——— the registry: one record per pane, the strip and the + menu read it — */

export interface RightPaneMeta {
  /** the full name: the + menu, the tooltip and the close label */
  label: string;
  /** the strip's short label (a pill has to stay narrow) */
  short: string;
  icon: LucideIcon;
}

export const RIGHT_PANE_META: Record<RightPaneId, RightPaneMeta> = {
  monitor: { label: "Task monitor", short: "Monitor", icon: Bot },
  context: { label: "Context", short: "Context", icon: Gauge },
  browser: { label: "Browser", short: "Browser", icon: Globe },
  files: { label: "Workspace files", short: "Files", icon: FolderOpen },
  review: { label: "Review", short: "Review", icon: FileDiff },
  terminal: { label: "Terminal", short: "Terminal", icon: SquareTerminal },
  inspector: { label: "Inspector", short: "Inspector", icon: PanelRight },
};

const tabId = (id: RightPaneId): string => `session-pane-tab-${id}`;
const panelId = (id: RightPaneId): string => `session-pane-panel-${id}`;

/* ——— the strip's pill (the active lift, the quiet rest) ——— */

const pillClass = (active: boolean): string =>
  cn(
    "group/pane flex h-7 max-w-[180px] shrink-0 items-center rounded-full border text-[length:var(--t-11)]",
    "transition-[background-color,border-color,color] duration-200 ease-out",
    active
      ? "border-border bg-card text-foreground"
      : "border-transparent bg-secondary/40 text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
  );

export interface RightPaneProps {
  state: RightPaneState;
  /** open or focus a pane (the tab pills and the + menu) */
  onOpen: (id: RightPaneId) => void;
  /** close a tab (the X and Delete) */
  onClose: (id: RightPaneId) => void;
  /** one content component per pane; called only for panes that mount */
  renderPane: (id: RightPaneId) => ReactNode;
  /** the strip keeps clear of the Sheet's own close control */
  sheetCloseInset?: boolean;
  className?: string;
}

export function RightPane({
  state,
  onOpen,
  onClose,
  renderPane,
  sheetCloseInset = false,
  className,
}: RightPaneProps) {
  /* keyed by pane id, never by index: a close shifts the indexes while the
     DOM still holds the old order, and focus must follow the tab, not a slot */
  const tabRefs = useRef<Map<RightPaneId, HTMLButtonElement>>(new Map());

  /* the active pill must stay reachable when the strip overflows */
  useEffect(() => {
    if (!state.active) return;
    tabRefs.current
      .get(state.active)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [state.active, state.tabs]);

  const handleClose = useCallback(
    (id: RightPaneId) => {
      /* the same pure transition the parent applies, read here only to know
         where focus belongs once the X is gone */
      const next = closeRightPane(state, id);
      onClose(id);
      if (next.active) tabRefs.current.get(next.active)?.focus();
    },
    [state, onClose],
  );

  const handleTablistKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const current = state.active;
      if (!current) return;
      const target = walkRightPaneTabs(state.tabs, current, event.key);
      if (!target) return;
      /* the arrows belong to the strip, not to the session behind it */
      event.preventDefault();
      /* automatic activation: moving focus shows the pane, as the browser
         dock's strip already does */
      onOpen(target);
      tabRefs.current.get(target)?.focus();
    },
    [state.active, state.tabs, onOpen],
  );

  return (
    <div className={cn("flex h-full min-h-0 flex-col overflow-hidden", className)}>
      {/* ── the strip: pane pills left, the + right ── */}
      <div
        className={cn(
          "flex h-10 shrink-0 items-center gap-1 border-b border-border/50 px-2",
          sheetCloseInset && "pr-11",
        )}
      >
        <div
          role="tablist"
          aria-label="Session panes"
          aria-orientation="horizontal"
          onKeyDown={handleTablistKeyDown}
          className="scrollbar-minimal flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {state.tabs.map((id) => {
            const meta = RIGHT_PANE_META[id];
            const active = id === state.active;
            const Icon = meta.icon;
            return (
              <div key={id} className={pillClass(active)}>
                <button
                  ref={(el) => {
                    if (el) tabRefs.current.set(id, el);
                    else tabRefs.current.delete(id);
                  }}
                  type="button"
                  role="tab"
                  id={tabId(id)}
                  aria-selected={active}
                  aria-controls={panelId(id)}
                  /* roving tabindex: the active tab owns the Tab key, the
                     arrows own the walk between tabs */
                  tabIndex={active ? 0 : -1}
                  title={meta.label}
                  onClick={() => onOpen(id)}
                  onKeyDown={(event) => {
                    /* Delete is the keyboard path to this tab's X */
                    if (event.key !== "Delete") return;
                    event.preventDefault();
                    handleClose(id);
                  }}
                  className="flex h-full min-w-0 items-center gap-1.5 rounded-full pl-2.5 pr-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  <Icon className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                  <span className="truncate">{meta.short}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Close ${meta.label}`}
                  title="Close"
                  tabIndex={active ? 0 : -1}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleClose(id);
                  }}
                  className="mr-1 flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/80 transition-[background-color,color] duration-150 hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  <X className="size-3" strokeWidth={2} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>

        {/* the +: every real surface, open ones marked so a pick focuses */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Open a pane"
              title="Open a pane"
              className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-200 ease-out hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <Plus className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {RIGHT_PANE_ORDER.map((id) => {
              const meta = RIGHT_PANE_META[id];
              const Icon = meta.icon;
              const open = state.tabs.includes(id);
              return (
                <DropdownMenuItem
                  key={id}
                  onSelect={() => onOpen(id)}
                  className="gap-2 text-[length:var(--t-12)]"
                >
                  <Icon className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{meta.label}</span>
                  {open && (
                    <Check
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.8}
                      aria-hidden
                    />
                  )}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* ── the panes: only the front mounts, except the keep-alive set ── */}
      <div className="relative min-h-0 flex-1">
        {state.tabs.map((id) => {
          const active = id === state.active;
          if (!active && !KEEP_ALIVE_PANES.has(id)) return null;
          return (
            <div
              key={id}
              role="tabpanel"
              id={panelId(id)}
              aria-labelledby={tabId(id)}
              hidden={!active}
              tabIndex={-1}
              className="relative h-full min-h-0 overflow-hidden outline-none"
            >
              {renderPane(id)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
