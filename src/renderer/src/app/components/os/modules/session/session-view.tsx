"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "@/lib/orbit-toast";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useSessionAgent, preferredSessionAgentId } from "./local-agent";
import { isLiveSessionId, useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { OS_EVENTS, useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import type { OsSessionDetail } from "@/lib/types/selfimpulse";
import type { AttachmentRef, PermissionMode, SubagentRun, TerminalSessionInfo } from "@shared/types";
import { ApprovalQueue } from "./approval-card";
import { SessionComposer } from "./session-composer";
import { SessionEmptyState } from "./session-empty-state";
import { SessionHeader } from "./session-header";
import { SessionLabelsDialog } from "./session-labels-dialog";
import { SessionFoldersDialog } from "./session-folders-dialog";
import { SessionInspectorRail } from "./inspector-rail";
import { ContextPane } from "./context-pane";
import { SidePanel, useSideHost } from "../../shell/side-panel";
import { FileExplorerDock } from "./file-explorer-dock";
import { GeneratedFilesCard } from "./generated-files-card";
import { HandoffBanner } from "./handoff-banner";
import { RightPane } from "./right-pane";
import {
  EMPTY_RIGHT_PANE,
  closeRightPane,
  collapseRightPane,
  openRightPane,
  type RightPaneId,
  type RightPaneState,
} from "./right-pane-model";
import { ThreadIntro, TurnList } from "./thread";
import { TaskMonitor } from "./task-monitor";
import { formatClock, mergeRuns } from "./task-monitor-data";
import { goalExists, sessionStatusFromActivity, settledPillWord, streamingPillWord } from "./status-pill";
import { useThreadPin } from "./use-thread-pin";
import { deleteSessionEverywhere } from "./session-deletion";
import { LiveStrip } from "./live-strip";
import { useElapsedSeconds } from "./run-ledger";
import { aggregateEdits } from "./turn-outputs";
import { sameLiveCounts, type LiveCounts } from "./live-counts";
import { ReviewPane } from "./inspector/views/review-pane";
import { TerminalView } from "./inspector/views/terminal-view";
import { buildTranscriptMarkdown, copyText, downloadTranscript, transcriptFilename } from "./transcript";
import { useLiveSession, type EditHandoff, type LiveTurn } from "./use-live-session";
import { recallSessionTask } from "@/lib/api/chat-transport";
import { BrowserModule } from "../browser";
import "../../../loaders/fade-glow-text.css";
import { humanizeProviderErrorText } from "@shared/errorText";

/* ============================================================================
   SESSION MODULE — the session view (the three-pane frame)
   ----------------------------------------------------------------------------
   LEFT   the app sidebar's Recents rail (outside this view; the session view
          carries no second session list of its own).
   MIDDLE the session itself: sticky header, scrolling turn log (auto-scroll
          with a jump-to-latest affordance), sticky composer. Seeded turns and
          live turns are one log; the hook owns them all.
   RIGHT  ONE curved surface hosting many panes as TABS (./right-pane): the
          task monitor, the split browser, workspace files, review, the
          terminal and the inspector rail. The strip opens any
          of them (+), the header openers and composer pills open or focus
          their matching tab, the X closes one, and the last close takes the
          pane away so the middle keeps the full width. Each tab keeps its own
          content component; only the terminal stays mounted when it loses the
          front (its PTY dies on unmount), every other pane unmounts and reads
          its state back on the next mount.

   Responsive behavior — CONTAINER-driven, never viewport-driven: a session
   usually lives inside a floating window pane, where the viewport is wide
   but the pane is not. Media queries (xl:/2xl:) docked the rail inside a
   ~700px pane and crushed the thread/composer to ~300px; container queries
   on this root (@container) measure the PANE instead:
     < @5xl (1024px pane)  → middle pane only; the whole tabbed pane rides in
                             its Sheet drawer when opened
     @5xl+                 → the tabbed pane renders inline when opened
   The right pane is on-demand at every width: closed by default and taking
   no layout space.
   ========================================================================= */

/** the one curved surface every right pane shares (radius matches the
    window/pane language; the background shows through the frame's gap) */
const DOCK_SURFACE =
  "h-full overflow-hidden rounded-[16px] border border-border/70 bg-card";

/** the split browser's content inside its tab. The pane's tab strip is the
    dock chrome (title and close), so the browser module fills the tab. */
function BrowserDock({ taskId }: { taskId?: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-card">
      <div className="min-h-0 flex-1">
        <BrowserModule workspaceTaskId={taskId} />
      </div>
    </div>
  );
}

/* ============================================================================
   THE ACTIVITY ISLAND
   ----------------------------------------------------------------------------
   ONE contextual pill above the composer, phone-notification style: a single
   hairline surface that says one thing at a time.
     · Following goal (a REAL goal exists and the run is live): the goal
       alone, with the running clock as quiet secondary text. A goal is an
       objective on the task or a hands-off record on it — nothing else.
     · Otherwise the state word (Working, the settled outcome, Idle) with the
       running counts folded in only when they exist: subagents, shells,
       changed files (+added −removed) and the clock. Never a row of pills.
   The sub-agent count opens the compact roster popover (./sub-agents-popover)
   anchored to the pill; a pill with any other count opens the Task monitor;
   a state with nothing to open stays plain text, so nothing looks clickable
   that is not. The content is keyed by the shown state so a change replays
   one soft fade (opacity only, frozen under reduced motion). Spacing between
   segments stays 8px and no motion leaves transform/opacity.
   ========================================================================= */

export interface SessionViewProps {
  session: OsSessionDetail;
  /** first message to stream on mount (the home composer's draft) */
  autoSend?: string;
  /** files the home composer staged onto that first send */
  autoSendAttachments?: AttachmentRef[];
  /** backend task this session reads and writes (absent → new chat) */
  taskId?: string;
  /** Split-browser presence, kept one level up so it outlives a session
      switch; the pane seeds from it on mount and mirrors every change back. */
  onToggleBrowser?: () => void;
  browserOpen?: boolean;
}

/**
 * Live counts behind the status chip and the background-activity strip:
 * running sub-agents and shell sessions for this task, plus whether a REAL
 * goal exists for it (an objective on the task or a hands-off record). The
 * goal words on the chip are earned by that read only. Polled on the same
 * 1.5s beat as the rest of the live surface; every read is fail-soft — a
 * missing bridge keeps the last known counts instead of flickering.
 * The running rows ride along for the background-activity strip above the
 * composer, and the task's full run roster rides along for the Task monitor
 * and the sub-agent roster popover; the numeric counts gate the status chip.
 */
function useLiveCounts(backendTaskId: string | null) {
  const [counts, setCounts] = useState<LiveCounts>({
    subagents: 0,
    shells: 0,
    goal: false,
    runs: [],
    runningSubagents: [],
    runningShells: [],
  });
  useEffect(() => {
    let active = true;
    const poll = async () => {
      const api = window.selfimpulse;
      let subagents = 0;
      let shells = 0;
      let handsOff: unknown;
      let runs: SubagentRun[] = [];
      let runningSubagents: SubagentRun[] = [];
      let runningShells: TerminalSessionInfo[] = [];
      try {
        /* subagents:list is task-scoped in the main contract; without a
           backend task id there is nothing to ask for (the old no-arg call
           was rejected by the handler every 1.5s) */
        const list = backendTaskId ? await api?.subagentsList?.(backendTaskId) : [];
        /* the running rows are global-safe for the activity strip; the full
           roster is only kept when it belongs to this task, so the Task
           monitor never lists another task's runs */
        runs = backendTaskId ? (list ?? []) : [];
        runningSubagents = (list ?? []).filter((r) => r.status === "running");
        subagents = runningSubagents.length;
      } catch {
        /* counts are a hint, never a correctness input */
      }
      try {
        const terms = backendTaskId ? await api?.terminal?.list?.(backendTaskId) : undefined;
        runningShells = (terms ?? []).filter((t) => t.status === "running");
        shells = runningShells.length;
      } catch {
        /* same as above */
      }
      try {
        /* the real goal state a session carries: the hands-off ledger that
           /goal and /hands-off write. The task objective is NOT a goal
           signal - every task has one - so it is never read here. */
        handsOff = backendTaskId
          ? await api?.handsOffState?.(backendTaskId)
          : undefined;
      } catch {
        /* no readable record: no goal is claimed */
      }
      const goal = goalExists({ handsOff });
      if (!active) return;
      const next: LiveCounts = { subagents, shells, goal, runs, runningSubagents, runningShells };
      /* identical data must not churn React: keep the previous snapshot so
         the interval is a no-op for an idle session */
      setCounts((prev) => (sameLiveCounts(prev, next) ? prev : next));
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [backendTaskId]);
  return counts;
}

export function SessionView({
  session,
  autoSend,
  autoSendAttachments,
  taskId,
  onToggleBrowser,
  browserOpen,
}: SessionViewProps) {
  const live = useLiveSession({
    initialTurns: session.turns,
    initialAgentId: session.agentId,
    initialUsage: session.usage,
    autoSend,
    autoSendAttachments,
    taskId,
    sessionKey: session.id,
    follow: Boolean(taskId) && (session.status === "running" || session.status === "waiting"),
  });

  /* — session-level view state (the pin) — */
  /* the real backend task behind this thread: a live session learns its own
     from the first send, an opened session already carries it */
  const backendTaskId =
    taskId ??
    live.taskId ??
    (isLiveSessionId(session.id) ? null : session.id);
  const activeTask = useSelfImpulse((s) => s.activeTask);
  const composerMode = useSelfImpulse((s) => s.composerMode);
  const showBackgroundActivity = useSelfImpulse(
    (s) => s.showBackgroundActivity,
  );
  const liveCounts = useLiveCounts(backendTaskId);

  /* every real registry run merged with the live pushes: the Task monitor's
     roster and the sub-agents count read this one list */
  const allRuns = useMemo(
    () => mergeRuns(liveCounts.runs, live.subagents),
    [liveCounts.runs, live.subagents],
  );
  const runningRuns = allRuns.filter((run) => run.status === "running").length;

  /* the running turn's real clock and the edits it has landed this run */
  const streamingTurn = live.turns.findLast((turn) => turn.streaming);
  const elapsedSeconds = useElapsedSeconds(streamingTurn?.startedAt, live.isStreaming);
  const lastAgentTurn = live.turns.findLast((turn) => turn.role === "agent");
  const runEdits = useMemo(
    () => aggregateEdits(lastAgentTurn?.toolCalls ?? []),
    [lastAgentTurn],
  );
  const editTotals = runEdits.reduce(
    (sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }),
    { added: 0, removed: 0 },
  );

  /* steers waiting in the running turn's queue: they render as queued,
     cancellable cards in the composer instead of as turns in the thread,
     and rejoin the thread the moment the engine commits them */
  const pendingSteers = live.turns.filter((t) => t.steerPending);
  const threadTurns = pendingSteers.length
    ? live.turns.filter((t) => !t.steerPending)
    : live.turns;
  const handleCancelSteer = useCallback(
    (messageId: string) => {
      if (!backendTaskId) return;
      const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
      if (!api?.cancelSteer) {
        toast.error("Could not withdraw the steer", {
          description: "The desktop bridge is unavailable in this window.",
        });
        return;
      }
      void api
        .cancelSteer({ taskId: backendTaskId, messageId })
        .catch((err: unknown) => {
          /* the queued row stays (the backend never confirmed the cancel):
             say why instead of leaving the click silent */
          toast.error("Could not withdraw the steer", {
            description: err instanceof Error ? err.message : undefined,
          });
        });
    },
    [backendTaskId],
  );
  /* Steer now: withdraw the queued message, then send it as a fresh message —
     the backend stops the running turn and starts this one next. */
  const handleSteerNow = useCallback(
    (messageId: string) => {
      if (!backendTaskId) return;
      const steer = pendingSteers.find((t) => (t.backendId ?? t.id) === messageId);
      if (!steer) return;
      const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
      if (!api?.cancelSteer || !api?.sendMessage) {
        toast.error("Steer didn't reach the agent", {
          description: "The desktop bridge is unavailable in this window.",
        });
        return;
      }
      const files =
        steer.attachments && steer.attachments.length > 0 ? steer.attachments : undefined;
      void (async () => {
        try {
          await api.cancelSteer({ taskId: backendTaskId, messageId });
          await api.sendMessage({
            taskId: backendTaskId,
            text: steer.content,
            ...(files ? { attachments: files } : {}),
          });
        } catch (err) {
          toast.error("Steer didn't reach the agent", {
            description: err instanceof Error ? err.message : undefined,
          });
        }
      })();
    },
    [backendTaskId, pendingSteers],
  );
  const setModule = useSelfImpulse((s) => s.setModule);
  const setActiveChangeRequestId = useSelfImpulse((s) => s.setActiveChangeRequestId);
  /* stable identities for the memoized turn rows: inline arrows here were
     re-created on every streaming frame, so every settled turn re-rendered
     (and re-parsed its markdown) behind the one turn that actually changed */
  const handleReview = useCallback(() => {
    if (session.changeRequestId) setActiveChangeRequestId(session.changeRequestId);
    setModule("review");
  }, [session.changeRequestId, setActiveChangeRequestId, setModule]);
  const sendAction = live.send;
  const handleAnswer = useCallback(
    (choice: string) => sendAction(choice),
    [sendAction],
  );

  /* "Waiting" is a claim about the person: a parked approval, question or
     computer handoff. A settled reply asks nothing, so it reads done. */
  const [approvalsPending, setApprovalsPending] = useState(false);
  const [handoffVisible, setHandoffVisible] = useState(false);
  const needsPerson = approvalsPending || handoffVisible;
  /* an agent holding a question is not working, whatever its stream says */
  const working = live.isStreaming && !needsPerson;

  /* the status chip's word: the goal words only when REAL goal state exists
     (a goal id or the hands-off ledger /goal and /hands-off write), plain
     Working while streaming without one, Waiting while a person's answer is
     pending, the settled outcome after a turn, grey Idle before the next
     send. Seeded history alone (no live activity) never earns the chip. */
  const pillState = (() => {
    let lastAgent: LiveTurn | undefined;
    let userAfterLastAgent = false;
    for (let i = live.turns.length - 1; i >= 0; i--) {
      const t = live.turns[i]!;
      if (!lastAgent) {
        if (t.role === "agent") lastAgent = t;
        else if (t.role === "user") userAfterLastAgent = true;
      }
    }
    const outcome =
      !live.isStreaming && live.hasLiveActivity && lastAgent && !userAfterLastAgent
        ? settledPillWord({
            goal: liveCounts.goal,
            error: lastAgent.error,
            stopKind: lastAgent.stopKind,
          })
        : null;
    const statusText = working
      ? streamingPillWord(liveCounts.goal)
      : needsPerson
        ? "Waiting"
        : (outcome ?? "Idle");
    const visible =
      showBackgroundActivity &&
      (live.isStreaming ||
        needsPerson ||
        outcome !== null ||
        liveCounts.subagents + liveCounts.shells > 0 ||
        (live.hasLiveActivity && Boolean(lastAgent)));
    /* the goal branch is the run following a REAL goal, never a string match
       on the pill's words: no goal state, no goal pill. */
    const goal = liveCounts.goal && live.isStreaming;
    return { statusText, visible, goal };
  })();

  const [starred, setStarred] = useState(session.starred);

  /* — task organisation: labels and folder grants live on the backend task — */
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [sessionLabels, setSessionLabels] = useState<string[]>(() =>
    session.labels.map((label) => label.name),
  );
  const handleLabelsSaved = useCallback(
    (next: string[]) => {
      setSessionLabels(next);
      useOsBoot.setState((s) => ({
        data: {
          ...s.data,
          sessions: s.data.sessions.map((entry) =>
            entry.id === session.id
              ? {
                  ...entry,
                  labels: next.map((name) => ({ name, colorToken: "ring" })),
                }
              : entry,
          ),
        },
      }));
    },
    [session.id],
  );

  /* ——— the right pane: ONE tabbed surface, open on demand. Its state is
       the open tabs, the frontmost one and whether the surface is shown
       (the below-1024 Sheet can be dismissed while its tabs stay). Every
       opener opens or focuses its tab; an opener whose tab is frontmost
       closes it; the tab's X always closes it, and the last close empties
       the pane. The browser's presence also lives one level up (it outlives
       a session switch): this pane seeds from the prop at mount and mirrors
       every change back through onToggleBrowser. — */
  const [pane, setPane] = useState<RightPaneState>(() =>
    browserOpen ? openRightPane(EMPTY_RIGHT_PANE, "browser") : EMPTY_RIGHT_PANE,
  );
  /* a pinned monitor ignores its opener; the close control still dismisses it */
  const [taskMonitorPinned, setTaskMonitorPinned] = useState(false);
  const [explorerPath, setExplorerPath] = useState<string | null>(null);
  const [artifactsExpanded, setArtifactsExpanded] = useState(false);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const [paneWide, setPaneWide] = useState(false);
  const sideHost = useSideHost((state) => state.host);
  /* where focus was when the pane opened: closing the last tab gives it back */
  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    /* the panel beside the page takes its width out of the page: count it back
       in, or opening it would itself make the page too narrow to have one */
    const measure = () => {
      const beside = sideHost?.querySelector<HTMLElement>(".si-panel-side")?.offsetWidth ?? 0;
      setPaneWide(el.clientWidth + beside >= 900);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [sideHost]);

  const openPane = useCallback(
    (id: RightPaneId) => {
      if (!pane.open) {
        const focused = typeof document !== "undefined" ? document.activeElement : null;
        openerRef.current =
          focused instanceof HTMLElement && focused !== document.body ? focused : null;
      }
      setPane((current) => openRightPane(current, id));
    },
    [pane.open],
  );
  const closePane = useCallback(
    (id: RightPaneId) => {
      const next = closeRightPane(pane, id);
      if (next.tabs.length === 0 && pane.tabs.length > 0 && paneWide) {
        /* the X is gone with the pane; the inline layout has no Sheet to
           restore focus, so the opener gets it back */
        openerRef.current?.focus?.();
        openerRef.current = null;
      }
      setPane(next);
    },
    [pane, paneWide],
  );
  /* the meter in the top bar asks for the full map from outside this view */
  useEffect(() => {
    const show = (event: Event) => {
      const id = (event as CustomEvent<RightPaneId>).detail;
      if (id) openPane(id);
    };
    window.addEventListener(OS_EVENTS.openPane, show);
    return () => window.removeEventListener(OS_EVENTS.openPane, show);
  }, [openPane]);

  const togglePane = useCallback(
    (id: RightPaneId) => {
      if (pane.open && pane.active === id) closePane(id);
      else openPane(id);
    },
    [pane.open, pane.active, closePane, openPane],
  );

  /* the tab set is this view's; the split's persisted flag is the parent's.
     Mirror every browser-tab presence change back so the next mount (a
     session switch) seeds the same state. */
  const browserTabOpen = pane.tabs.includes("browser");
  const mirroredBrowser = useRef(browserTabOpen);
  useEffect(() => {
    if (mirroredBrowser.current === browserTabOpen) return;
    mirroredBrowser.current = browserTabOpen;
    onToggleBrowser?.();
  }, [browserTabOpen, onToggleBrowser]);

  const browserTabActive = pane.open && pane.active === "browser";
  const taskMonitorOpen = pane.open && pane.active === "monitor";
  const rightSheetOpen = pane.open && !paneWide && pane.tabs.length > 0;

  const toggleBrowserDock = useCallback(() => togglePane("browser"), [togglePane]);
  const toggleTaskMonitor = useCallback(() => {
    if (taskMonitorOpen) {
      if (!taskMonitorPinned) closePane("monitor");
      return;
    }
    openPane("monitor");
  }, [taskMonitorOpen, taskMonitorPinned, closePane, openPane]);

  /* the run the sub-agent roster last asked to see: the monitor opens on it
     and re-opens its record whenever the same row is chosen again (the
     signal changes per click, the id alone would not) */
  const [monitorFocus, setMonitorFocus] = useState<{
    runId: string;
    signal: number;
  } | null>(null);
  const focusRunInMonitor = useCallback(
    (runId: string) => {
      setMonitorFocus((prev) => ({ runId, signal: (prev?.signal ?? 0) + 1 }));
      openPane("monitor");
    },
    [openPane],
  );

  /* — the thread's scroll pinning: follows the newest turn while pinned,
       releases the moment the reader scrolls up, and re-arms on jump-to-latest
       (the pill, anchored in the live strip above the composer) — */
  const { scrollRef, pinned, handleScroll, scrollToLatest } = useThreadPin(
    live.turns,
  );

  /* — derived identity: the session's real agent, resolved against the
       teammate registry. A specific id always wins; when the session names
       only the local primary, the persisted history and then the operator's
       draft pick stand in, and the primary is marked default only when
       nothing else exists (never a silent substitution) — */
  const draftAgentId = useSelfImpulse((s) => s.draftAgentId);
  const persistedAgentId = useChatHistoryStore(
    (s) => s.sessions.find((entry) => entry.id === session.id)?.agentId ?? null,
  );
  const identity = useSessionAgent(
    preferredSessionAgentId({
      sessionAgentId: live.agentId || session.agentId,
      draftAgentId,
      persistedAgentId,
    }),
  );
  const agent = identity.agent;

  /* real activity decides the status word: a zero-turn session is idle even
     when its task record already says running (a fresh task is created that
     way), a stream is running, and a settled live turn is done unless a
     person's answer is still pending. */
  const status = sessionStatusFromActivity({
    isStreaming: working,
    hasLiveActivity: live.hasLiveActivity,
    turnCount: live.turns.length,
    taskStatus: session.status,
    needsPerson,
    settledStatus:
      lastAgentTurn?.error || lastAgentTurn?.stopKind === "wire"
        ? "error"
        : lastAgentTurn?.stopKind === "user"
          ? "sleeping"
          : "done",
  });

  /* Esc is owned by the composer (one press arms the interrupt, the second
     stops the run); the drawer's open state is handed down so the key stays
     with the drawer while it is open. */

  /* ——— header actions ——— */

  /* — the rename the rail may carry — the header speaks the same title — */
  const renamedTitle = useSessionListStore((s) => s.renames[session.id]);
  const displaySession = useMemo(
    () => ({
      ...session,
      ...(renamedTitle ? { title: renamedTitle } : {}),
      labels: sessionLabels.map((name) => ({ name, colorToken: "ring" })),
    }),
    [session, renamedTitle, sessionLabels],
  );

  /* the star is the task's pin when there is a backend row to pin; a live
     session with no task yet keeps it local (no success claimed for a write
     that never happened) */
  const toggleStar = useCallback(() => {
    const next = !starred;
    setStarred(next);
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (!backendTaskId || !api?.setTaskPinned) return;
    void api.setTaskPinned(backendTaskId, next).catch((err: unknown) => {
      setStarred(!next);
      toast.error("Could not update the pin", {
        description: err instanceof Error ? err.message : undefined,
      });
    });
  }, [starred, backendTaskId]);

  /* Spaces are not a backend concept yet: no API can attach a task to one,
     so the header offers no folder action it could not keep. */

  /* ——— header actions ——— */

  const copyTranscript = useCallback(async () => {
    const ok = await copyText(
      buildTranscriptMarkdown(displaySession.title, live.turns),
    );
    if (ok) {
      toast.success("Transcript copied to clipboard");
    } else {
      toast.error("Copy failed", {
        description: "The clipboard is unavailable in this context.",
      });
    }
  }, [live.turns, displaySession.title]);

  const exportTranscript = useCallback(() => {
    downloadTranscript(
      displaySession.title,
      buildTranscriptMarkdown(displaySession.title, live.turns),
    );
    toast.success("Export started", {
      description: transcriptFilename(displaySession.title),
    });
  }, [live.turns, displaySession.title]);

  /* the header's delete: the same one path the sidebar uses - it stops the
     run, deletes the task through the session-list store, drops the saved
     history and closes this session */
  const deleteSession = useCallback(() => {
    void deleteSessionEverywhere({ id: session.id, taskId: backendTaskId });
  }, [session.id, backendTaskId]);

  /* ——— edit-and-resend — truncate the log at a user turn, hand its text
     to the composer for re-working (the empty handoff clears it) ——— */

  const [pendingEdit, setPendingEdit] = useState<{
    id: number;
    text: string;
  } | null>(null);
  /* The handoff outlives the composer's adoption of the draft: the next send
     is what confirms the edit, so it is held here until then (a new edit
     replaces it). */
  const editHandoffRef = useRef<EditHandoff | null>(null);
  const editNonceRef = useRef(0);
  /* keyed on the two fields it reads, not the whole hook result: `live` is a
     fresh object every render, which re-created this callback (and defeated
     UserTurnRow's memo) on every streaming frame */
  const editTurnAction = live.editTurn;
  const isStreamingNow = live.isStreaming;
  const handleEditTurn = useCallback(
    (turnId: string) => {
      if (isStreamingNow) return;
      const handoff = editTurnAction(turnId);
      if (handoff !== null) {
        editHandoffRef.current = handoff;
        setPendingEdit({ id: ++editNonceRef.current, text: handoff.text });
      }
    },
    [editTurnAction, isStreamingNow],
  );
  const clearPendingEdit = useCallback(() => setPendingEdit(null), []);

  /* ——— composer slash directs: /rename writes the session-list rename,
         /undo loads the last user message for editing (the truncate-at-
         point handoff above), /file summons the files tab on a path ——— */

  const renameSessionInList = useSessionListStore((s) => s.renameSession);
  const handleRenameSession = useCallback(
    (title: string) => {
      renameSessionInList(session.id, title);
      toast.success(`Renamed to “${title}”`);
    },
    [renameSessionInList, session.id],
  );

  const handleUndoLastTurn = useCallback(() => {
    if (live.isStreaming) {
      toast.message("Stop the run first", {
        description: "Undo loads the last message for editing once streaming stops.",
      });
      return;
    }
    const lastUser = [...live.turns].reverse().find((t) => t.role === "user");
    if (!lastUser) {
      toast.message("Nothing to undo", {
        description: "This session has no message yet.",
      });
      return;
    }
    handleEditTurn(lastUser.id);
  }, [live.isStreaming, live.turns, handleEditTurn]);

  const handleOpenFiles = useCallback(
    (path?: string) => {
      setExplorerPath(path ?? null);
      openPane("files");
    },
    [openPane],
  );

  /* the composer's send: an edited turn goes through the task's editMessage
     (the backend cuts the conversation there and answers again) instead of
     appending a second copy of the user message */
  const handleSend = useCallback(
    (text: string, attachments?: AttachmentRef[], permissionMode?: PermissionMode) => {
      /* sending always brings the reader back to the conversation's live edge */
      scrollToLatest();
      const handoff = editHandoffRef.current;
      if (handoff) {
        editHandoffRef.current = null;
        live.sendEdited(handoff, text, attachments, permissionMode);
        return;
      }
      live.send(text, attachments, permissionMode);
    },
    [live, scrollToLatest],
  );

  /* ——— the honest memory: live sessions persist turn by turn ———
     Every change to the turn log of a live-born session lands in the
     chat-history store (throttled a beat so a streaming burst writes
     once, not per token) — so the chat rail lists it and a reload
     reopens exactly this thread. */
  const recordTurns = useChatHistoryStore((s) => s.recordTurns);
  const pendingRecord = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRecord = useRef<{
    title: string;
    agentId: string;
    turns: typeof live.turns;
  } | null>(null);
  useEffect(() => {
    if (!isLiveSessionId(session.id)) return;
    if (live.turns.length === 0) return;
    latestRecord.current = {
      title: session.title,
      agentId: live.agentId,
      turns: live.turns,
    };
    if (pendingRecord.current) clearTimeout(pendingRecord.current);
    pendingRecord.current = setTimeout(() => {
      pendingRecord.current = null;
      /* Persist under the BACKEND task id when the bridge mapped this live
       * session key to one — keying history by the ephemeral sess-live id
       * duplicated every conversation in lists merged by id. */
      recordTurns(recallSessionTask(session.id) ?? session.id, { title: session.title, agentId: live.agentId }, live.turns);
    }, 350);
  }, [live.turns, live.agentId, session.id, session.title, recordTurns]);
  /* Leaving the session mid-debounce used to drop the last turns: flush the
     pending write instead of waiting for a timer that will never fire. */
  useEffect(() => {
    const id = session.id;
    if (!isLiveSessionId(id)) return;
    return () => {
      if (!pendingRecord.current) return;
      clearTimeout(pendingRecord.current);
      pendingRecord.current = null;
      const pending = latestRecord.current;
      if (pending) {
        recordTurns(recallSessionTask(id) ?? id, { title: pending.title, agentId: pending.agentId }, pending.turns);
      }
    };
  }, [session.id, recordTurns]);

  /* ——— the zero-turn thread — a brand-new session shows its starting
      points instead of an empty scroll (a draft launch never lingers
      here: its auto-send begins on mount) ——— */
  const showEmptyState =
    live.turns.length === 0 && !live.isStreaming && !autoSend;

  /* the island's real sources, folded from the same derivations above */
  const islandFiles =
    live.hasLiveActivity && runEdits.length > 0 ? runEdits.length : 0;
  const islandClock =
    live.isStreaming && elapsedSeconds > 0 ? formatClock(elapsedSeconds) : null;

  /* one content component per pane; the tab host mounts only what it must */
  const renderPane = (id: RightPaneId): ReactNode => {
    switch (id) {
      case "monitor":
        return (
          <TaskMonitor
            taskId={backendTaskId}
            runs={allRuns}
            turns={live.turns}
            artifacts={live.artifacts}
            isStreaming={live.isStreaming}
            pinned={taskMonitorPinned}
            onTogglePin={() => setTaskMonitorPinned((value) => !value)}
            onClose={() => closePane("monitor")}
            focusRunId={monitorFocus?.runId ?? null}
            focusSignal={monitorFocus?.signal ?? 0}
          />
        );
      case "context":
        return <ContextPane taskId={backendTaskId} />;
      case "browser":
        return <BrowserDock taskId={backendTaskId ?? undefined} />;
      case "files":
        return (
          <FileExplorerDock
            taskId={backendTaskId}
            initialRelPath={explorerPath}
            widthClass="w-full"
            onClose={() => closePane("files")}
          />
        );
      case "review":
        return (
          <div className="scrollbar-minimal h-full min-h-0 overflow-y-auto overscroll-contain">
            <ReviewPane taskId={backendTaskId ?? undefined} turns={live.turns} />
          </div>
        );
      case "terminal":
        return <TerminalView taskId={session.id} />;
      case "inspector":
        return (
          <SessionInspectorRail
            session={session}
            turns={live.turns}
            isStreaming={live.isStreaming}
            onOpenExplorer={() => handleOpenFiles()}
            onOpenBrowserSplit={toggleBrowserDock}
            browserOpen={browserTabActive}
            onClose={() => closePane("inspector")}
          />
        );
    }
  };

  return (
    /* @container: every dock decision below is a CONTAINER variant, measured
       against this pane — not the viewport. In a floating window the
       viewport lies; the pane never does. */
    <div ref={paneRef} className="@container relative flex h-full min-h-0 min-w-0 gap-2 bg-background">
      {/* — CENTER · the session itself (header / thread / composer) as the
          middle curved pane; the right pane is its own surface with the
          background showing through the gap between them — */}
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* — header — */}
        <SessionHeader
          session={displaySession}
          agent={agent}
          engineId={identity.engineId}
          isDefaultAgent={identity.isDefault}
          unresolvedAgentId={identity.unresolvedId}
          status={status}
          isStreaming={working}
          mode={activeTask?.mode ?? composerMode}
          starred={starred}
          canStar={Boolean(backendTaskId)}
          onToggleStar={toggleStar}
          onCopyTranscript={() => void copyTranscript()}
          onExportTranscript={exportTranscript}
          onDeleteSession={deleteSession}
          onEditLabels={backendTaskId ? () => setLabelsOpen(true) : undefined}
          onManageFolders={backendTaskId ? () => setFoldersOpen(true) : undefined}
          openPanes={pane.tabs}
          frontPane={pane.open ? pane.active : null}
          onOpenPane={openPane}
        />

        {/* — the thread — a column: the banner (when a handoff is active)
            takes its own height, and the scroller is exactly the rest. The
            scroller used to be h-full beside an in-flow banner, so its real
            bottom edge sat UNDER the composer by the banner's height and the
            last line was cut there even pinned to the bottom. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className="shrink-0">
            <HandoffBanner onVisibilityChange={setHandoffVisible} />
          </div>
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            role="log"
            aria-live="polite"
            aria-label="Session thread"
            className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 [mask-image:linear-gradient(to_bottom,transparent,black_20px,black_calc(100%-20px),transparent)] [scrollbar-gutter:stable_both-edges] @md:px-4"
          >
            <div className="mx-auto w-full max-w-3xl space-y-6 px-1 py-7">
              {!showEmptyState && <ThreadIntro session={displaySession} />}
              {showEmptyState ? (
                <SessionEmptyState agent={agent} />
              ) : (
                <TurnList
                  turns={threadTurns}
                  sessionAgentId={agent.id}
                  onRetry={live.retry}
                  onRegenerate={live.regenerate}
                  onEditTurn={handleEditTurn}
                  canInteract={!live.isStreaming}
                  onAnswer={handleAnswer}
                  onReview={handleReview}
                  taskId={backendTaskId ?? undefined}
                />
              )}
              <div className="h-1" aria-hidden />
            </div>
          </div>
        </div>

        {/* — the composer (sticky at the module's bottom edge) — the live
            strip rides directly above it and owns the ONE pill slot (jump to
            latest while reading old turns, the activity island at the edge):
            the workspace openers live in the session header, so no rail,
            column or floating chrome ever sits beside the composer — */}
        <div className="shrink-0 px-3 pb-3 pt-1 @md:px-4">
          {/* the approval gate: a parked turn is answerable from here, and
              while one is pending the header's status honestly says waiting */}
          <div className="mx-auto mb-2 w-full max-w-3xl">
            <ApprovalQueue
              taskId={backendTaskId ?? undefined}
              onPendingChange={setApprovalsPending}
            />
          </div>

          {/* the session's generated files — one card, reference style:
              header + count, file rows with icon tiles, expand footer.
              Click opens, right-click reveals in the file manager. */}
          {live.artifacts.length > 0 && (
            <div className="mx-auto mb-2 w-full max-w-3xl">
              <GeneratedFilesCard
                artifacts={live.artifacts}
                expanded={artifactsExpanded}
                onToggleExpanded={() => setArtifactsExpanded((v) => !v)}
                onOpenAll={() => handleOpenFiles()}
                disabled={!backendTaskId}
                onOpen={(artifact) => handleOpenFiles(artifact.relPath)}
                onReveal={(artifact) => {
                  const api =
                    typeof window !== "undefined" ? window.selfimpulse : undefined;
                  if (!backendTaskId || !api) return;
                  void api.revealArtifact(backendTaskId, artifact.relPath);
                }}
              />
            </div>
          )}

          <div className="mx-auto w-full max-w-3xl">
            {/* the failed reply already says why, with its own retry: this strip
                speaks only when no reply is there to say it */}
            {!live.isStreaming && session.status === "error" && !threadTurns.at(-1)?.error && (
              <div
                role="status"
                className="mb-2 flex items-center justify-between gap-2 rounded-[var(--shape-control)] bg-destructive/10 px-3 py-2 text-[length:var(--t-12)]"
              >
                <span className="min-w-0 text-foreground [overflow-wrap:anywhere]">
                  {session.error
                    ? humanizeProviderErrorText(session.error)
                    : "This reply stopped before it finished."}
                </span>
                {live.turns.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void live.retry()}
                    className="si-key shrink-0 px-2.5 py-1 text-[length:var(--t-11)] font-medium text-foreground"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}
            {/* the one pill slot: it owns the hand-off between the jump
                affordance and the live-status island, so the two can never
                render together. */}
            <LiveStrip
              pinned={pinned}
              /* a finished reply says so itself; only work in progress and a
                 question for you are worth a line here */
              statusVisible={pillState.visible && (working || pillState.goal || pillState.statusText === "Waiting")}
              statusText={
                /* once words are arriving, it is no longer thinking */
                working && live.turns.at(-1)?.role === "agent" && live.turns.at(-1)?.content
                  ? "Writing"
                  : pillState.statusText
              }
              isStreaming={working}
              view={{
                goal: pillState.goal,
                subagents: runningRuns,
                shells: liveCounts.shells,
                files: islandFiles,
                added: editTotals.added,
                removed: editTotals.removed,
                clock: islandClock,
              }}
              background={
                showBackgroundActivity
                  ? { subagents: liveCounts.runningSubagents, shells: liveCounts.runningShells }
                  : undefined
              }
              onOpenShells={() => openPane("inspector")}
              monitorOpen={taskMonitorOpen}
              onPressMonitor={toggleTaskMonitor}
              runs={allRuns}
              onOpenRun={focusRunInMonitor}
              onJumpToLatest={scrollToLatest}
            />
            <SessionComposer
              agentId={live.agentId}
              onSetAgent={live.setAgentId}
              isStreaming={live.isStreaming}
              onSend={handleSend}
              onStop={live.stop}
              editDraft={pendingEdit}
              onEditConsumed={clearPendingEdit}
              onRenameSession={handleRenameSession}
              onUndoLastTurn={handleUndoLastTurn}
              onOpenFiles={handleOpenFiles}
              pendingSteers={pendingSteers.map((steer) => ({
                id: steer.backendId ?? steer.id,
                content: steer.content,
                ...(steer.attachments?.length ? { attachments: steer.attachments } : {}),
              }))}
              onCancelSteer={handleCancelSteer}
              onSteerNow={handleSteerNow}
              escapeBlocked={rightSheetOpen}
            />
          </div>
        </div>
      </div>

      {/* — RIGHT · ONE docked pane hosting every side surface as a tab, and
          only as a dock where the PANE is ≥1024px (@5xl); below that the same
          tab set rides in the right Sheet. Every surface is its own curve,
          separated from the thread by the background gap. Closed → not
          mounted, no layout space. — */}
      {pane.open && paneWide && sideHost && (
        <SidePanel name="session" label="Session side panel" initial={460}>
          <RightPane state={pane} onOpen={openPane} onClose={closePane} renderPane={renderPane} />
        </SidePanel>
      )}
      {pane.open && paneWide && !sideHost && (
        <div className="h-full min-h-0 w-[min(680px,48%)] min-w-[320px] shrink-0">
          <div className={DOCK_SURFACE}>
            <RightPane
              state={pane}
              onOpen={openPane}
              onClose={closePane}
              renderPane={renderPane}
            />
          </div>
        </div>
      )}

      {/* — the below-1024 mount of the same tab set: one Sheet, dismissed
          into a collapsed pane that keeps its tabs (the next opener shows
          them again). Clearing the last tab still closes it for good. — */}
      <Sheet
        open={rightSheetOpen}
        onOpenChange={(open) => {
          if (!open) setPane((current) => collapseRightPane(current));
        }}
      >
        <SheetContent
          side="right"
          className="w-[min(680px,94vw)] max-w-[94vw] gap-0 overflow-hidden p-0 sm:max-w-[94vw]"
        >
          <SheetTitle className="sr-only">Session side panel</SheetTitle>
          <SheetDescription className="sr-only">
            Task monitor, context, browser, workspace files, review, terminal
            and inspector.
          </SheetDescription>
          <RightPane
            state={pane}
            onOpen={openPane}
            onClose={closePane}
            renderPane={renderPane}
            sheetCloseInset
          />
        </SheetContent>
      </Sheet>

      {/* — task organisation dialogs: labels and folder grants — */}
      <SessionLabelsDialog
        open={labelsOpen}
        onOpenChange={setLabelsOpen}
        taskId={backendTaskId ?? undefined}
        labels={sessionLabels}
        onSaved={handleLabelsSaved}
      />
      <SessionFoldersDialog
        open={foldersOpen}
        onOpenChange={setFoldersOpen}
        taskId={backendTaskId ?? undefined}
      />
    </div>
  );
}
