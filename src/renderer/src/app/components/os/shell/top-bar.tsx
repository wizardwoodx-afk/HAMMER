"use client";

import { usePageSaysItsName } from "@/components/os/primitives/page-title";
import { useEffect, useState } from "react";
import { keyLabel } from "@/lib/platform-keys";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Minus, PanelRight, RestoreSquare, Search, Square, X } from '@/components/ui/icons';
import { NAV_BY_MODULE } from "@/lib/nav";
import { emitOsEvent, OS_EVENTS, useSelfImpulse } from "@/lib/stores/os-store";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useWaitingBridge, useWaitingStore } from "@/lib/stores/waiting-store";
import { Equalizer } from "@/components/animations";
import { ContextMeter } from "@/components/agent-ui";
import type { ContextBreakdownView } from "@shared/types";
import { useNoticeFeed } from "./notices";
import { SessionStatusDot } from "./app-sidebar";
import { useWorkRuns } from "@/lib/work-record";
import { ThemePicker } from "./theme-picker";
import { OverviewMenu } from "./overview-menu";
import { useInspectorPanel } from "./inspector-panel";
import { LiveMatrix } from "@/components/os/modules/home/live-matrix";

/* ============================================================================
   SELFIMPULSE — Top bar
   The main area's header: where you are (module breadcrumb / session title),
   what's live, and the person-in-the-loop controls. Search lives in the
   sidebar (⌘K opens the same palette), so only the touch affordance remains
   here; the notification center folds the activity ledger into one bell;
   the surface palette pill is for screens without the rail's dial.
   ========================================================================= */

export function TopBar() {
  const activeModule = useSelfImpulse((s) => s.activeModule);
  const goBack = useSelfImpulse((s) => s.goBack);
  const setSearchOpen = useSelfImpulse((s) => s.setSearchOpen);
  const setMobileNavOpen = useSelfImpulse((s) => s.setMobileNavOpen);

  const item = NAV_BY_MODULE[activeModule];
  /* an open chat names itself and carries its own way back; Home carries
     the Signal Field centerpiece, so the top bar stays silent there. */
  const inSession = activeModule === "session";
  const onHome = activeModule === "home";
  const title = item?.label ?? "SelfImpulse";

  const saidBelow = usePageSaysItsName();
  const isDetail =
    activeModule === "apps" ||
    activeModule === "settings";

  return (
    <header
      className="relative z-10 mb-1 flex h-9 shrink-0 select-none items-center gap-2 px-4 [-webkit-app-region:drag]"
      onDoubleClick={(e) => {
        /* double-click anywhere on the drag strip toggles maximize, like a
           native title bar. The header's own children cover almost all of it,
           so requiring the exact target made the gesture work only on the
           gaps; a control keeps its own double-click instead. */
        if ((e.target as HTMLElement).closest("button, a, input, [role='button']")) return;
        void window.selfimpulse?.windowControl?.("maximize")?.catch(() => undefined);
      }}
    >
      {/* ——— app menu (File/Edit/View/Go/Window/Help) — always visible,
          like the reference layout's titlebar hamburger ——— */}
{/* One menu entry point only: the sidebar launcher grid (top-left).
          The duplicate hamburger that lived here is retired. */}

      {/* ——— mobile: hamburger ——— */}
      <Button
        variant="ghost"
        size="sm"
        aria-label="Open navigation"
        className="h-8 w-8 p-0 text-muted-foreground active:scale-[0.97] [-webkit-app-region:no-drag] md:hidden"
        onClick={() => setMobileNavOpen(true)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M2 4h12M2 8h12M2 12h12" />
        </svg>
      </Button>

      {/* ——— back + title ——— */}
      <div className="flex min-w-0 items-center gap-2">
        {isDetail && (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Back"
            className="h-7 w-7 shrink-0 p-0 text-muted-foreground active:scale-[0.97] [-webkit-app-region:no-drag]"
            onClick={goBack}
          >
            <ArrowLeft className="size-4" strokeWidth={1.8} />
          </Button>
        )}
        {/* where you are, said quietly: the page below owns the heading */}
        {!inSession && !onHome && (
          <p
            aria-hidden={saidBelow || undefined}
            className={`truncate text-[length:var(--t-12)] font-medium text-muted-foreground transition-opacity duration-150 ease-out ${saidBelow ? "opacity-0" : ""}`}
          >
            {title}
          </p>
        )}
      </div>

      <div className="flex-1" />

      {/* ——— every control from here right is a click target, never drag ——— */}
      <div className="flex items-center gap-1.5 [-webkit-app-region:no-drag]">
      {!onHome && <LiveMatrix compact className="hidden sm:inline-flex" />}
      <OverviewMenu onOpenInspectorTab={(tab) => useInspectorPanel.getState().openTab(tab)} className="hidden sm:inline-flex" />
      <button
        type="button"
        onClick={() => useInspectorPanel.getState().toggle()}
        aria-label="Toggle workspace inspector"
        title="Toggle inspector panel"
        className="hidden h-7 w-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:inline-flex"
      >
        <PanelRight className="size-3.5" strokeWidth={1.8} aria-hidden />
      </button>
      {/* ——— live status — only when something is actually live ——— */}
      <LiveChips />
      {/* ——— context meter — real usage for the open session's task ——— */}
      <TopBarContextMeter />
      {/* ——— model + mode live in the composer (single home); the top bar
          stays empty here by owner vision (image-5 cleanup) ——— */}

      {/* ——— search lives in the sidebar (and ⌘K everywhere) — the top
          bar keeps only the touch affordance the small screen needs ——— */}
      <button
        type="button"
        onClick={() => setSearchOpen(true)}
        aria-label={`Search (${keyLabel("⌘K")})`}
        className="flex h-8 w-8 items-center justify-center rounded-[var(--shape-control)] border border-transparent bg-secondary/60 text-muted-foreground transition-[background-color,border-color,color,transform] duration-150 ease-out hover:border-border hover:bg-secondary active:scale-[0.97] sm:hidden"
      >
        <Search className="size-3.5" strokeWidth={2} aria-hidden />
      </button>


      {/* ——— theme: the shared surface palette. The rail already carries
          the dial on desktop; the pill is for the screens without a rail. ——— */}
      <span className="md:hidden">
        <ThemePicker variant="topbar" />
      </span>

      </div>

      {/* ——— window commands (frameless window: these ARE the title bar) ——— */}
      <WindowControls />
    </header>
  );
}

/* ============================================================================
   Window controls — minimize / maximize-restore / close.
   The BrowserWindow is frameless (titleBarStyle "hidden"), so without these
   buttons the app window cannot be moved, minimized or closed from the UI.
   Backed by the existing window:control IPC; state follows windowState +
   the event:window push (maximize/unmaximize/minimize/restore).
   ========================================================================= */

type WindowAction = "minimize" | "maximize" | "close";

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [available] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.selfimpulse?.windowControl === "function" &&
      typeof window.selfimpulse?.windowState === "function",
  );

  useEffect(() => {
    const api = window.selfimpulse;
    if (!api?.windowControl || !api?.windowState || !api?.onWindowState) return;
    let cancelled = false;
    void api
      .windowState()
      .then((s) => {
        if (!cancelled) setMaximized(s.maximized);
      })
      .catch(() => undefined);
    const off = api.onWindowState((s) => setMaximized(s.maximized));
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  if (!available) return null;

  const act = (action: WindowAction) => {
    void window.selfimpulse?.windowControl?.(action)?.catch(() => undefined);
  };

  const btn =
    "grid h-8 w-[46px] shrink-0 place-items-center rounded-none text-muted-foreground transition-[background-color,color] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  const btnHover = "hover:bg-foreground/[0.08] hover:text-foreground active:bg-foreground/[0.12]";
  const btnClose = "hover:bg-destructive hover:text-destructive-foreground active:bg-destructive active:text-destructive-foreground";

  return (
    <div
      className="-mr-4 ml-1 flex items-stretch [-webkit-app-region:no-drag]"
      role="group"
      aria-label="Window controls"
    >
      <button type="button" className={`${btn} ${btnHover}`} aria-label="Minimize" title="Minimize" onClick={() => act("minimize")}>
        <Minus className="size-4" strokeWidth={1.6} aria-hidden />
      </button>
      <button
        type="button"
        className={`${btn} ${btnHover}`}
        aria-label={maximized ? "Restore" : "Maximize"}
        title={maximized ? "Restore" : "Maximize"}
        onClick={() => act("maximize")}
      >
        {maximized ? (
          <RestoreSquare size={14} strokeWidth={1.6} />
        ) : (
          <Square className="size-3.5" strokeWidth={1.6} aria-hidden />
        )}
      </button>
      <button
        type="button"
        className={`${btn} ${btnClose}`}
        aria-label="Close"
        title="Close"
        onClick={() => act("close")}
      >
        <X className="size-4" strokeWidth={1.6} aria-hidden />
      </button>
    </div>
  );
}

const LIVE_CHIP_CLASS =
  "flex items-center gap-1.5 rounded-full border py-0.5 pl-1.5 pr-2.5 text-[length:var(--t-11)] font-medium transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40";

/**
 * The "N waiting" chip, fed by the waiting store (real parked asks only:
 * approvals, questions, computer handoffs). It renders nothing when no ask
 * is pending - a settled or dismissed run can never leave a stale count.
 * Exported so its three states (zero, one, settled) are testable on their
 * own, without the shell.
 */
export function WaitingChip({
  onOpen,
}: {
  /** Jump to the first pending ask's session, or the inbox when none is known. */
  onOpen: (taskId: string | null) => void;
}) {
  const waiting = useWaitingStore((s) => Object.keys(s.items).length);
  if (waiting === 0) return null;
  return (
    <button
      type="button"
      onClick={() => {
        const first = Object.values(useWaitingStore.getState().items).find(
          (item) => item.taskId,
        );
        onOpen(first?.taskId ?? null);
      }}
      aria-label={`Open the session${waiting === 1 ? "" : "s"} waiting for you`}
      className={`${LIVE_CHIP_CLASS} border-warning/30 bg-warning/10 text-warning hover:border-warning/50 hover:bg-warning/15`}
    >
      <SessionStatusDot status="waiting" />
      {waiting} waiting
    </button>
  );
}

function LiveChips() {
  const data = useBootData();
  const openSession = useSelfImpulse((s) => s.openSession);
  const setModule = useSelfImpulse((s) => s.setModule);
  /* the one shell subscription: raises every parked ask, drops a task's
     asks when its run settles (done/error) */
  useWaitingBridge();
  useNoticeFeed();
  const { runs } = useWorkRuns();
  const working = runs.filter((run) => run.status === "running");
  const running = working.length;
  const waiting = useWaitingStore((s) => Object.keys(s.items).length);
  if (running === 0 && waiting === 0) return null;

  const openWaiting = (taskId: string | null) => {
    if (taskId && data.sessions.some((s) => s.id === taskId)) openSession(taskId);
    else setModule("inbox");
  };

  return (
    <div className="hidden items-center gap-1.5 md:flex">
      {running > 0 && (
        <button
          type="button"
          onClick={() => {
            if (working.length === 1) openSession(working[0]!.id);
            else setModule("live");
          }}
          aria-label={`Open the running session${running === 1 ? "" : "s"}`}
          className={`${LIVE_CHIP_CLASS} border-ring/30 bg-ring/10 text-ring hover:border-ring/50 hover:bg-ring/15`}
        >
          <Equalizer className="text-ring" height={10} label={`${running} sessions running`} />
          {running} running
        </button>
      )}
      <WaitingChip onOpen={openWaiting} />
    </div>
  );
}

/* ============================================================================
   Context meter — how full the open session's context window is.
   The reading is real: the session module publishes the backend task
   (`activeTask`), and `context:breakdown` (the same bridge read the Context
   pane uses) returns the estimated total, the engine's compaction budget,
   the honest percent and a provider cache share only when one exists.
   With no task - or no bridge answer - the meter says "Context unknown"
   instead of drawing a number nobody measured. Outside a session it renders
   nothing: absence is not the same claim as unknown.
   ========================================================================= */

const CONTEXT_REFRESH_MS = 5000;

export function TopBarContextMeter() {
  const activeModule = useSelfImpulse((s) => s.activeModule);
  const taskId = useSelfImpulse((s) => s.activeTask?.id ?? null);
  const [view, setView] = useState<ContextBreakdownView | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    setView(null);
    setUnavailable(false);
    if (!taskId) return;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const read = api?.contextBreakdown;
    if (!read) {
      setUnavailable(true);
      return;
    }
    let alive = true;
    const load = () => {
      void read(taskId)
        .then((next) => {
          if (!alive) return;
          if (next && next.taskId === taskId) {
            setView(next);
            setUnavailable(false);
          }
        })
        .catch(() => {
          if (alive) setUnavailable(true);
        });
    };
    load();
    const id = window.setInterval(load, CONTEXT_REFRESH_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [taskId]);

  /* no open chat means there is nothing to measure */
  if (activeModule !== "session" || !taskId) return null;

  /* the limit applies to the conversation; tool descriptions are sent beside
     it and never fill it, so counting them made a new chat look full */
  const fixed = view?.categories.find((category) => category.id === "tools")?.tokens ?? 0;

  return (
    <ContextMeter
      className="hidden md:flex"
      onOpenDetails={() => emitOsEvent(OS_EVENTS.openPane, "context")}
      used={view ? view.total - fixed : null}
      capacity={view?.budget ?? null}
      cacheHitPercent={view?.cacheHitPercent}
      categories={(view?.categories ?? [])
        .filter((category) => category.tokens > 0 && category.id !== "tools")
        .map((category) => ({
          id: category.id,
          label: category.label,
          tokens: category.tokens,
          percent: category.percent,
        }))}
      unknownReason={
        !taskId
          ? "No task is running in this session yet."
          : unavailable
            ? "The context breakdown bridge did not answer."
            : "Reading the context window…"
      }
    />
  );
}
