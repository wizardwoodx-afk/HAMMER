"use client";

/* ============================================================================
   ORBIT — Dynamic Island (ANODIZED-04)
   ----------------------------------------------------------------------------
   One machined smoked-titanium capsule anchored top-center of the window
   following Apple's Dynamic Island HIG state machine:
     - idle     : quiet 112×28 resting capsule with real 3×3 impulse mark
     - compact  : 1 live activity split cleanly around the center axis
     - split    : 2+ concurrent activities — primary capsule + detached
                  companion circular bubble (gap: 8px, spring-detached)
     - expanded : critically damped spring morph into interactive control card

   100% driven by real stores:
     useWaitingStore, useWorkRuns, useNotices, useOrgStore, useSelfImpulse,
     useCast, and useOrbitStore (preserving the app-wide toast contract).
   ========================================================================= */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Info,
  MessageSquare,
  ShieldAlert,
  Square,
  X,
} from "@/components/ui/icons";
import type { LucideIcon } from "@/components/ui/icons";
import { useOrbitStore, type OrbitKind, type OrbitNote } from "@/lib/orbit-store";
import { useWaitingStore, type WaitingItem } from "@/lib/stores/waiting-store";
import { useNotices, type Notice } from "@/lib/stores/notice-store";
import { isLive, useWorkRuns, type WorkRun } from "@/lib/work-record";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import {
  AgentAvatar,
  expressionFromPresence,
  type AvatarExpression,
} from "../modules/agents/agent-avatar";
import { useCast, type Person } from "../modules/live/cast";
import { openChat } from "../modules/live/open-chat";
import { useOrgStore, type OrgApproval } from "../modules/organizations/org-store";
import "./orbit.css";

export type IslandState = "idle" | "compact" | "split" | "expanded";

export type IslandActivity =
  | {
      id: string;
      kind: "waiting";
      priority: 1;
      urgent: true;
      since: number;
      item: WaitingItem;
      agentId: string | null;
      handoffState?: string | null;
    }
  | {
      id: string;
      kind: "org-approval";
      priority: 2;
      urgent: true;
      since: number;
      approval: OrgApproval;
    }
  | {
      id: string;
      kind: "notice";
      priority: 3 | 5;
      urgent: boolean;
      since: number;
      notice: Notice;
    }
  | {
      id: string;
      kind: "run";
      priority: 4;
      urgent: false;
      since: number;
      run: WorkRun;
    };

const ISLAND_SPRING = {
  type: "spring" as const,
  stiffness: 420,
  damping: 32,
  mass: 0.78,
};

const BUBBLE_SPRING = {
  type: "spring" as const,
  stiffness: 460,
  damping: 34,
  mass: 0.72,
};

const INSTANT_TRANSITION = { duration: 0 };

const KIND_ICON: Record<Exclude<OrbitKind, "custom">, LucideIcon> = {
  success: CheckCircle2,
  error: AlertTriangle,
  warning: AlertTriangle,
  info: Info,
  message: MessageSquare,
};

const RING_RADIUS = 6.2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function runProgress(run: WorkRun): { ratio: number | null; activeStep: string } {
  const total = run.steps.length;
  const runningStep = [...run.steps].reverse().find((s) => s.state === "running" || s.state === "waiting");
  const lastStep = run.steps[total - 1];
  const activeStep = runningStep?.title ?? lastStep?.title ?? (run.status === "waiting" ? "Waiting" : "Running");
  if (total === 0) return { ratio: null, activeStep };
  const finished = run.steps.filter((s) => s.state === "done" || s.state === "error").length;
  return { ratio: Math.min(1, finished / total), activeStep };
}

function activityTone(activity: IslandActivity): "amber" | "danger" | "ok" | "neutral" {
  switch (activity.kind) {
    case "waiting":
    case "org-approval":
      return "amber";
    case "notice":
      if (activity.notice.kind === "problem") return "danger";
      if (activity.notice.kind === "needs") return "amber";
      return "ok";
    case "run":
      return activity.run.status === "waiting" ? "amber" : "neutral";
  }
}

function activityExpression(activity: IslandActivity): AvatarExpression {
  switch (activity.kind) {
    case "waiting":
    case "org-approval":
      return "waiting";
    case "notice":
      if (activity.notice.kind === "problem") return "concerned";
      if (activity.notice.kind === "needs") return "waiting";
      return "happy";
    case "run":
      return expressionFromPresence(activity.run.status);
  }
}

function activityEyebrow(activity: IslandActivity): string {
  switch (activity.kind) {
    case "waiting":
      return activity.item.kind === "question"
        ? "Question"
        : activity.item.kind === "handoff"
          ? "Handoff"
          : "Approval";
    case "org-approval":
      return "Board approval";
    case "notice":
      return activity.notice.kind === "problem"
        ? "Error"
        : activity.notice.kind === "needs"
          ? "Needs you"
          : "Finished";
    case "run":
      return activity.run.status === "waiting" ? "Waiting" : "Running";
  }
}

function activityTitle(activity: IslandActivity, who: (id: string) => Person): string {
  switch (activity.kind) {
    case "waiting": {
      if (activity.item.kind === "handoff") {
        const state = activity.handoffState ?? "requested";
        return `Computer handoff · ${state}`;
      }
      return activity.item.request?.title || (activity.item.kind === "question" ? "Agent question" : "Approval requested");
    }
    case "org-approval":
      return activity.approval.kind === "hire" ? "Hire approval" : "Budget override";
    case "notice":
      return activity.notice.title || who(activity.notice.agentId).name;
    case "run":
      return activity.run.title || who(activity.run.agentId).name;
  }
}

function activityAriaSummary(
  activity: IslandActivity,
  who: (id: string) => Person,
  nowMs: number,
): string {
  const title = activityTitle(activity, who);
  if (activity.kind === "run") {
    return `${title}, running ${formatElapsed(nowMs - activity.since)}. Expand controls.`;
  }
  return `${activityEyebrow(activity)}: ${title}. Expand controls.`;
}

function MicroWaveform({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <span className="si-orbit-wave" aria-hidden>
      <span className="si-orbit-wave-bar" />
      <span className="si-orbit-wave-bar" />
      <span className="si-orbit-wave-bar" />
    </span>
  );
}

function ProgressRing({ ratio }: { ratio: number | null }) {
  const indeterminate = ratio === null;
  const filled = indeterminate ? 0.28 : Math.max(0.08, ratio);
  const offset = RING_CIRCUMFERENCE * (1 - filled);
  return (
    <svg
      className="si-orbit-ring"
      viewBox="0 0 16 16"
      data-indeterminate={indeterminate || undefined}
      aria-hidden
    >
      <circle
        className="si-orbit-ring-track"
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="1.7"
      />
      <circle
        className="si-orbit-ring-fill"
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={offset}
      />
    </svg>
  );
}

function ActivityVisual({
  activity,
  who,
  size,
}: {
  activity: IslandActivity;
  who: (id: string) => Person;
  size: 18 | 30;
}) {
  const tone = activityTone(activity);
  const expr = activityExpression(activity);
  const agentId =
    activity.kind === "run"
      ? activity.run.agentId
      : activity.kind === "notice"
        ? activity.notice.agentId
        : activity.kind === "waiting"
          ? activity.agentId
          : null;

  if (agentId) {
    const person = who(agentId);
    return (
      <AgentAvatar
        size={size}
        seed={person.id}
        shape={person.shape}
        colour={person.colour}
        face={person.face}
        expression={expr}
        status={
          activity.kind === "run"
            ? activity.run.status === "waiting"
              ? "attention"
              : "running"
            : tone === "amber"
              ? "attention"
              : undefined
        }
        statusRingClassName="ring-[var(--di-surface,#141311)]"
      />
    );
  }

  const iconSize = size === 18 ? "size-3" : "size-4";
  const Icon =
    activity.kind === "waiting" || activity.kind === "org-approval"
      ? ShieldAlert
      : activity.kind === "notice" && activity.notice.kind === "problem"
        ? AlertTriangle
        : activity.kind === "notice" && activity.notice.kind === "done"
          ? CheckCircle2
          : Info;

  return (
    <span className={size === 18 ? "si-orbit-badge-glyph" : "contents"} data-tone={tone} aria-hidden>
      <Icon className={iconSize} strokeWidth={2} />
    </span>
  );
}

function NoteFace({ note }: { note: OrbitNote }) {
  if (note.kind === "custom") return <div className="si-orbit-custom-slot">{note.node}</div>;
  const Icon = KIND_ICON[note.kind];
  return (
    <>
      <span className="si-orbit-icon" data-kind={note.kind} aria-hidden>
        <Icon className="size-[17px]" strokeWidth={1.9} />
      </span>
      <span className="si-orbit-text">
        <span className="si-orbit-title" role="status" aria-live="polite">
          {note.title}
        </span>
        {note.description && <span className="si-orbit-desc">{note.description}</span>}
        {note.action && (
          <button
            type="button"
            className="si-orbit-action"
            onClick={(event) => {
              event.stopPropagation();
              note.action?.onClick();
            }}
          >
            {note.action.label}
          </button>
        )}
      </span>
    </>
  );
}

export function OrbitHost() {
  const reduced = useAppReducedMotion();
  const transition = reduced ? INSTANT_TRANSITION : ISLAND_SPRING;

  const notes = useOrbitStore((s) => s.notes);
  const dismissNote = useOrbitStore((s) => s.dismiss);

  const waitingItems = useWaitingStore((s) => s.items);
  const handoff = useWaitingStore((s) => s.handoff);
  const notices = useNotices((s) => s.notices);
  const orgApprovals = useOrgStore((s) => s.approvals);
  const { runs } = useWorkRuns();
  const { people, who } = useCast();
  const setModule = useSelfImpulse((s) => s.setModule);

  const hostRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);

  const [hover, setHover] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  /* Track urgent IDs already seen so initial mount shows calm split/compact,
     while a brand-new incoming approval auto-expands once. */
  const seenUrgentRef = useRef<Set<string> | null>(null);

  const activities = useMemo<IslandActivity[]>(() => {
    const waitingList = Object.values(waitingItems).sort((a, b) => a.since - b.since);
    const waitingTaskIds = new Set<string>();
    const waitingAskIds = new Set<string>();
    const runAgentByTask = new Map<string, string>();
    for (const run of runs) {
      if (run.agentId) runAgentByTask.set(run.id, run.agentId);
    }

    const list: IslandActivity[] = [];

    for (const item of waitingList) {
      waitingAskIds.add(item.id);
      if (item.taskId) waitingTaskIds.add(item.taskId);
      list.push({
        id: `waiting:${item.id}`,
        kind: "waiting",
        priority: 1,
        urgent: true,
        since: item.since,
        item,
        agentId: item.taskId ? (runAgentByTask.get(item.taskId) ?? null) : null,
        handoffState: item.kind === "handoff" ? (handoff?.state ?? "requested") : null,
      });
    }

    for (const approval of orgApprovals) {
      if (approval.status !== "pending") continue;
      list.push({
        id: `org:${approval.id}`,
        kind: "org-approval",
        priority: 2,
        urgent: true,
        since: approval.createdAt,
        approval,
      });
    }

    const seenNoticeAgents = new Set<string>();
    const seenNoticeTasks = new Set<string>();
    for (const notice of notices) {
      if (notice.read) continue;
      if (notice.kind === "needs" && notice.id.startsWith("ask:") && waitingAskIds.has(notice.id.slice(4))) {
        continue;
      }
      const isDone = notice.kind === "done";
      if (isDone) {
        // Deduplicate finished notices so one coworker never spawns duplicate
        // "Finished NEW" pill + identical companion bubble in split mode.
        const agentKey = notice.agentId || "";
        const taskKey = notice.taskId || notice.id;
        if (seenNoticeTasks.has(taskKey) || (agentKey && seenNoticeAgents.has(agentKey))) {
          continue;
        }
        seenNoticeTasks.add(taskKey);
        if (agentKey) seenNoticeAgents.add(agentKey);
      }
      list.push({
        id: `notice:${notice.id}`,
        kind: "notice",
        priority: isDone ? 5 : 3,
        urgent: !isDone,
        since: notice.at,
        notice,
      });
    }

    for (const run of runs) {
      if (!isLive(run)) continue;
      if (run.status === "waiting" && waitingTaskIds.has(run.id)) continue;
      list.push({
        id: `run:${run.id}`,
        kind: "run",
        priority: 4,
        urgent: false,
        since: run.at || run.updated,
        run,
      });
    }

    return list.sort((a, b) => a.priority - b.priority || b.since - a.since);
  }, [waitingItems, handoff?.state, orgApprovals, notices, runs]);

  const urgentIdsKey = useMemo(
    () =>
      activities
        .filter((a) => a.kind === "waiting" || a.kind === "org-approval")
        .map((a) => a.id)
        .sort()
        .join("|"),
    [activities],
  );

  useEffect(() => {
    const currentUrgent = urgentIdsKey ? urgentIdsKey.split("|") : [];
    if (seenUrgentRef.current === null) {
      seenUrgentRef.current = new Set(currentUrgent);
      return;
    }
    const fresh = currentUrgent.find((id) => !seenUrgentRef.current!.has(id));
    for (const id of currentUrgent) seenUrgentRef.current.add(id);
    if (fresh) {
      setSelectedId(fresh);
      setActionError(null);
      setExpanded(true);
    }
  }, [urgentIdsKey]);

  /* Keep elapsed timers live strictly while at least one run is active */
  const hasRunning = activities.some((a) => a.kind === "run");
  useEffect(() => {
    if (!hasRunning) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  /* Selected primary activity + companion secondary activity */
  const primaryActivity = useMemo<IslandActivity | null>(() => {
    if (activities.length === 0) return null;
    if (selectedId) {
      const match = activities.find((a) => a.id === selectedId);
      if (match) return match;
    }
    return activities[0] ?? null;
  }, [activities, selectedId]);

  const secondaryActivity = useMemo<IslandActivity | null>(() => {
    if (activities.length < 2 || !primaryActivity) return null;
    return activities.find((a) => a.id !== primaryActivity.id) ?? null;
  }, [activities, primaryActivity]);

  const currentNote = notes[0] as OrbitNote | undefined;
  const queuedNotes = notes.slice(1, 3);

  const unreadNoticeCount = useMemo(
    () => notices.reduce((count, n) => count + (n.read ? 0 : 1), 0),
    [notices],
  );

  /* Explicit Dynamic Island state machine */
  const islandState: IslandState = currentNote || expanded
    ? "expanded"
    : activities.length >= 2
      ? "split"
      : activities.length === 1
        ? "compact"
        : "idle";

  const hostState = currentNote ? "note" : islandState;

  /* Toast auto-dismiss clock; hovering pauses time */
  const currentNoteId = currentNote?.id;
  const currentNoteDuration = currentNote?.duration ?? 0;
  useEffect(() => {
    if (!currentNoteId || currentNoteDuration <= 0 || hover) return;
    const timer = window.setTimeout(() => dismissNote(currentNoteId), currentNoteDuration);
    return () => window.clearTimeout(timer);
  }, [currentNoteId, currentNoteDuration, hover, dismissNote]);

  const collapse = useCallback(() => {
    setExpanded(false);
    setActionError(null);
  }, []);

  /* Alt+T focuses close button (existing toast accessibility contract) */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || (event.key !== "t" && event.key !== "T")) return;
      const close = document.querySelector<HTMLElement>("[data-orbit-close]");
      if (close) {
        event.preventDefault();
        close.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* Outside-click & Escape collapse for expanded interactive card */
  useEffect(() => {
    if (!expanded || currentNote) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && hostRef.current?.contains(target)) return;
      collapse();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      collapse();
      pillRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [expanded, currentNote, collapse]);

  /* ——— Real IPC / store actions ——— */
  const handleApprovalDecision = useCallback(
    async (item: WaitingItem, approved: boolean, answer?: string) => {
      const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
      if (!api?.respondApproval) {
        setActionError("Approval bridge unavailable in this window.");
        return;
      }
      setBusyId(item.id);
      setActionError(null);
      try {
        await api.respondApproval({
          id: item.id,
          approved,
          ...(answer !== undefined ? { answer } : {}),
        });
        useWaitingStore.getState().settle(item.id);
        if (Object.keys(useWaitingStore.getState().items).length === 0) {
          setExpanded(false);
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not send response.");
      } finally {
        setBusyId((current) => (current === item.id ? null : current));
      }
    },
    [],
  );

  const handleOrgDecision = useCallback(async (approval: OrgApproval, approve: boolean) => {
    setBusyId(approval.id);
    setActionError(null);
    try {
      await useOrgStore.getState().decideApproval(approval.id, approve);
      if (activities.length <= 1) setExpanded(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not record decision.");
    } finally {
      setBusyId((current) => (current === approval.id ? null : current));
    }
  }, [activities.length]);

  const handleStopRun = useCallback(async (run: WorkRun) => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (!api?.stopTask) {
      setActionError("Stop control unavailable in this window.");
      return;
    }
    setBusyId(run.id);
    setActionError(null);
    try {
      await api.stopTask(run.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not stop task.");
    } finally {
      setBusyId((current) => (current === run.id ? null : current));
    }
  }, []);

  const handleDismissNotice = useCallback(
    (notice: Notice) => {
      useNotices.getState().read(notice.id);
      setActionError(null);
      if (activities.length <= 1) setExpanded(false);
    },
    [activities.length],
  );

  const handleOpenNotice = useCallback(
    (notice: Notice) => {
      useNotices.getState().read(notice.id);
      setExpanded(false);
      if (notice.taskId) openChat(notice.taskId);
      else setModule("live");
    },
    [setModule],
  );

  if (typeof document === "undefined") return null;

  const canStopRun = typeof window !== "undefined" && typeof window.selfimpulse?.stopTask === "function";
  const hasUrgent = primaryActivity ? primaryActivity.kind === "waiting" || primaryActivity.kind === "org-approval" : false;
  const overflowCount = Math.max(0, activities.length - 2);
  const matrixCells = Array.from({ length: 9 }, (_, i) => i);

  const renderExpandedBody = () => {
    if (!primaryActivity) {
      return (
        <div className="si-orbit-expanded">
          <div className="si-orbit-exp-head">
            <span className="si-orbit-exp-avatar" aria-hidden>
              <span className="si-orbit-matrix">
                {matrixCells.map((idx) => (
                  <span
                    key={idx}
                    className="si-orbit-matrix-dot"
                    data-center={idx === 4 || undefined}
                  />
                ))}
              </span>
            </span>
            <div className="si-orbit-exp-meta">
              <span className="si-orbit-exp-eyebrow si-orbit-mono">Status</span>
              <span className="si-orbit-exp-title">All quiet</span>
            </div>
            <button
              type="button"
              className="si-orbit-close"
              aria-label="Collapse island"
              onClick={collapse}
            >
              <X className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
          </div>
          <div className="si-orbit-status-row">
            <span>Agents ready</span>
            <span className="si-orbit-mono">{people.length}</span>
          </div>
          <div className="si-orbit-status-row">
            <span>Unread notices</span>
            <span className="si-orbit-mono">{unreadNoticeCount}</span>
          </div>
          <div className="si-orbit-actions">
            <button
              type="button"
              className="si-orbit-btn"
              data-variant="primary"
              onClick={() => {
                setExpanded(false);
                setModule("live");
              }}
            >
              Open Live
              <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
            <button type="button" className="si-orbit-btn" onClick={collapse}>
              Close
            </button>
          </div>
        </div>
      );
    }

    const tone = activityTone(primaryActivity);
    const title = activityTitle(primaryActivity, who);
    const eyebrow = activityEyebrow(primaryActivity);

    return (
      <div className="si-orbit-expanded">
        <div className="si-orbit-exp-head">
          <span className="si-orbit-exp-avatar" data-tone={tone}>
            <ActivityVisual activity={primaryActivity} who={who} size={30} />
          </span>
          <div className="si-orbit-exp-meta">
            <span className="si-orbit-exp-eyebrow si-orbit-mono" data-tone={tone}>
              <span>{eyebrow}</span>
              {primaryActivity.kind === "run" && (
                <span>· {formatElapsed(nowMs - primaryActivity.since)}</span>
              )}
            </span>
            <span className="si-orbit-exp-title">{title}</span>
          </div>
          {primaryActivity.kind === "run" && <MicroWaveform active />}
          <button
            type="button"
            className="si-orbit-close"
            aria-label="Collapse island"
            onClick={collapse}
          >
            <X className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
        </div>

        {/* Kind-specific detail & real actions */}
        {primaryActivity.kind === "waiting" && (() => {
          const { item } = primaryActivity;
          const busy = busyId === item.id;
          if (item.kind === "handoff") {
            return (
              <>
                <p className="si-orbit-exp-body">
                  {handoff?.state === "taken"
                    ? "Control is currently handed off to you."
                    : handoff?.state === "expired"
                      ? "The handoff request expired and awaits review."
                      : "An agent paused and requested desktop handoff."}
                </p>
                <div className="si-orbit-actions">
                  <button
                    type="button"
                    className="si-orbit-btn"
                    data-variant="primary"
                    onClick={() => {
                      setExpanded(false);
                      setModule("computer");
                    }}
                  >
                    Open
                    <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
                  </button>
                  <button type="button" className="si-orbit-btn" onClick={collapse}>
                    Dismiss
                  </button>
                </div>
              </>
            );
          }

          const req = item.request;
          return (
            <>
              {req?.summary && <p className="si-orbit-exp-body">{req.summary}</p>}
              {actionError && (
                <p className="si-orbit-exp-error" role="alert">
                  {actionError}
                </p>
              )}
              {req?.options && req.options.length > 0 && (
                <div className="si-orbit-options">
                  {req.options.slice(0, 4).map((option) => (
                    <button
                      key={option}
                      type="button"
                      className="si-orbit-btn"
                      disabled={busy}
                      onClick={() => void handleApprovalDecision(item, true, option)}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              )}
              <div className="si-orbit-actions">
                <button
                  type="button"
                  className="si-orbit-btn"
                  data-variant="primary"
                  disabled={busy || !req}
                  onClick={() => void handleApprovalDecision(item, true)}
                >
                  <Check className="size-3.5" strokeWidth={2.2} aria-hidden />
                  Approve
                </button>
                <button
                  type="button"
                  className="si-orbit-btn"
                  disabled={busy || !req}
                  onClick={() => void handleApprovalDecision(item, false)}
                >
                  Reject
                </button>
                <button
                  type="button"
                  className="si-orbit-btn"
                  data-variant="ghost"
                  onClick={() => {
                    setExpanded(false);
                    if (item.taskId) openChat(item.taskId);
                    else setModule("live");
                  }}
                >
                  Open chat
                </button>
              </div>
            </>
          );
        })()}

        {primaryActivity.kind === "org-approval" && (() => {
          const { approval } = primaryActivity;
          const busy = busyId === approval.id;
          return (
            <>
              <p className="si-orbit-exp-body">{approval.summary}</p>
              {actionError && (
                <p className="si-orbit-exp-error" role="alert">
                  {actionError}
                </p>
              )}
              <div className="si-orbit-actions">
                <button
                  type="button"
                  className="si-orbit-btn"
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void handleOrgDecision(approval, true)}
                >
                  <Check className="size-3.5" strokeWidth={2.2} aria-hidden />
                  Approve
                </button>
                <button
                  type="button"
                  className="si-orbit-btn"
                  disabled={busy}
                  onClick={() => void handleOrgDecision(approval, false)}
                >
                  Reject
                </button>
                <button
                  type="button"
                  className="si-orbit-btn"
                  data-variant="ghost"
                  onClick={() => {
                    setExpanded(false);
                    setModule("organizations");
                  }}
                >
                  Open
                </button>
              </div>
            </>
          );
        })()}

        {primaryActivity.kind === "run" && (() => {
          const { run } = primaryActivity;
          const { ratio, activeStep } = runProgress(run);
          const busy = busyId === run.id;
          return (
            <>
              <p className="si-orbit-exp-body">{activeStep}</p>
              <div className="si-orbit-exp-bar" aria-hidden>
                <span
                  className="si-orbit-exp-bar-fill"
                  data-indeterminate={ratio === null || undefined}
                  style={ratio !== null ? { transform: `scaleX(${Math.max(0.06, ratio)})` } : undefined}
                />
              </div>
              {actionError && (
                <p className="si-orbit-exp-error" role="alert">
                  {actionError}
                </p>
              )}
              <div className="si-orbit-actions">
                <button
                  type="button"
                  className="si-orbit-btn"
                  data-variant="primary"
                  onClick={() => {
                    setExpanded(false);
                    openChat(run.id);
                  }}
                >
                  Open chat
                  <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
                {canStopRun && (
                  <button
                    type="button"
                    className="si-orbit-btn"
                    disabled={busy}
                    onClick={() => void handleStopRun(run)}
                  >
                    <Square className="size-3" strokeWidth={2} aria-hidden />
                    Stop
                  </button>
                )}
              </div>
            </>
          );
        })()}

        {primaryActivity.kind === "notice" && (() => {
          const { notice } = primaryActivity;
          return (
            <>
              {notice.body && <p className="si-orbit-exp-body">{notice.body}</p>}
              <div className="si-orbit-actions">
                <button
                  type="button"
                  className="si-orbit-btn"
                  data-variant={notice.kind === "needs" ? "primary" : undefined}
                  onClick={() => handleOpenNotice(notice)}
                >
                  Open
                  <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
                <button
                  type="button"
                  className="si-orbit-btn"
                  onClick={() => handleDismissNotice(notice)}
                >
                  Dismiss
                </button>
              </div>
            </>
          );
        })()}

        {/* Switcher rail when 2+ concurrent activities are live */}
        {activities.length > 1 && (
          <div className="si-orbit-switcher" role="group" aria-label="Live activities">
            {activities.map((activity) => {
              const selected = activity.id === primaryActivity.id;
              const chipTone = activityTone(activity);
              return (
                <button
                  key={activity.id}
                  type="button"
                  className="si-orbit-switch-chip"
                  data-tone={chipTone}
                  aria-pressed={selected}
                  onClick={() => {
                    setSelectedId(activity.id);
                    setActionError(null);
                  }}
                >
                  <span className="si-orbit-switch-dot" data-tone={chipTone} aria-hidden />
                  <span className="truncate">{activityTitle(activity, who)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return createPortal(
    <div
      ref={hostRef}
      className="si-orbit-host"
      data-orbit-host
      data-state={hostState}
      data-island-state={islandState}
      data-reduced-motion={reduced || undefined}
      data-hover={hover || undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div className="si-orbit-primary-wrap">
        {/* Queued toast cards peek behind the active toast note */}
        <AnimatePresence>
          {currentNote && queuedNotes.length > 0 && (
            <>
              <motion.span
                key="ghost-1"
                className="si-orbit-ghost"
                aria-hidden
                initial={{ opacity: 0, y: 0, scale: 0.96 }}
                animate={{ opacity: 0.92, y: 7, scale: 0.965 }}
                exit={{ opacity: 0, y: 0, scale: 0.96 }}
                transition={transition}
              />
              {queuedNotes.length > 1 && (
                <motion.span
                  key="ghost-2"
                  className="si-orbit-ghost"
                  aria-hidden
                  initial={{ opacity: 0, y: 0, scale: 0.93 }}
                  animate={{ opacity: 0.65, y: 14, scale: 0.93 }}
                  exit={{ opacity: 0, y: 0, scale: 0.93 }}
                  transition={transition}
                />
              )}
            </>
          )}
        </AnimatePresence>

        <motion.div
          ref={pillRef}
          layout={!reduced}
          transition={transition}
          className="si-orbit-pill"
          data-state={hostState}
          data-island-state={islandState}
          data-kind={currentNote?.kind}
          data-urgent={hasUrgent || undefined}
          tabIndex={currentNote || expanded ? 0 : -1}
          role="region"
          aria-label={currentNote ? "Notifications" : "Dynamic Island"}
          whileHover={islandState === "idle" && !reduced ? { scale: 1.035 } : undefined}
          whileTap={islandState !== "expanded" && !currentNote && !reduced ? { scale: 0.97 } : undefined}
          onKeyDown={(event) => {
            if (event.key === "Escape" && currentNote) {
              event.preventDefault();
              dismissNote(currentNote.id);
            }
          }}
        >
          {currentNote ? (
            <motion.div
              key={`note:${currentNote.id}`}
              className="si-orbit-card"
              initial={reduced ? false : { opacity: 0, y: -3, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={reduced ? INSTANT_TRANSITION : { duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="si-orbit-card-main">
                <NoteFace note={currentNote} />
                {currentNote.kind !== "custom" && (
                  <button
                    type="button"
                    className="si-orbit-close"
                    data-orbit-close
                    aria-label="Dismiss notification"
                    title="Dismiss"
                    onClick={() => dismissNote(currentNote.id)}
                  >
                    <X className="size-3.5" strokeWidth={2.1} aria-hidden />
                  </button>
                )}
              </div>
              {hover && queuedNotes.length > 0 && (
                <span className="si-orbit-queue">
                  {queuedNotes.map((note) => (
                    <span key={note.id} className="si-orbit-queue-row">
                      <span className="min-w-0 flex-1 truncate">
                        {note.kind === "custom" ? "Earlier notice" : note.title}
                      </span>
                      <button
                        type="button"
                        aria-label={`Dismiss ${note.kind === "custom" ? "earlier notice" : note.title}`}
                        onClick={() => dismissNote(note.id)}
                      >
                        <X className="size-3" strokeWidth={2.1} aria-hidden />
                      </button>
                    </span>
                  ))}
                </span>
              )}
              {currentNote.duration > 0 && (
                <span className="si-orbit-progress" aria-hidden>
                  <span
                    key={currentNote.id}
                    className="si-orbit-progress-fill"
                    style={{ animationDuration: `${currentNote.duration}ms` }}
                  />
                </span>
              )}
            </motion.div>
          ) : expanded ? (
            <motion.div
              key={`expanded:${primaryActivity?.id ?? "idle"}`}
              initial={reduced ? false : { opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={reduced ? INSTANT_TRANSITION : { duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            >
              {renderExpandedBody()}
            </motion.div>
          ) : primaryActivity ? (
            <motion.div
              key={`compact:${primaryActivity.id}`}
              style={{ height: "100%" }}
              initial={reduced ? false : { opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={reduced ? INSTANT_TRANSITION : { duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            >
              <button
                type="button"
                className="si-orbit-compact-btn"
                aria-expanded={false}
                aria-label={activityAriaSummary(primaryActivity, who, nowMs)}
                onClick={() => {
                  setActionError(null);
                  setExpanded(true);
                }}
              >
                <span className="si-orbit-leading">
                  <ActivityVisual activity={primaryActivity} who={who} size={18} />
                  {primaryActivity.kind === "run" ? (
                    <MicroWaveform active />
                  ) : (
                    <span className="si-orbit-compact-label">{activityEyebrow(primaryActivity)}</span>
                  )}
                </span>
                <span className="si-orbit-axis-gap" aria-hidden />
                <span className="si-orbit-trailing">
                  {primaryActivity.kind === "run" ? (
                    <>
                      <span className="si-orbit-telemetry si-orbit-mono">
                        {formatElapsed(nowMs - primaryActivity.since)}
                      </span>
                      <ProgressRing ratio={runProgress(primaryActivity.run).ratio} />
                    </>
                  ) : primaryActivity.kind === "waiting" || primaryActivity.kind === "org-approval" ? (
                    <span className="si-orbit-count-pill si-orbit-mono">
                      {activities.filter((a) => a.kind === "waiting" || a.kind === "org-approval").length}
                    </span>
                  ) : (
                    <span
                      className="si-orbit-telemetry si-orbit-mono"
                      data-tone={activityTone(primaryActivity)}
                    >
                      {primaryActivity.notice.kind === "problem" ? "ERR" : "NEW"}
                    </span>
                  )}
                </span>
              </button>
            </motion.div>
          ) : (
            <motion.div
              key="idle"
              style={{ height: "100%" }}
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={reduced ? INSTANT_TRANSITION : { duration: 0.14 }}
            >
              <button
                type="button"
                className="si-orbit-rest"
                aria-expanded={false}
                aria-label={
                  people.length > 0
                    ? `Dynamic Island idle. ${people.length} ${people.length === 1 ? "agent" : "agents"} ready. Click for status.`
                    : "Dynamic Island idle. No active tasks. Click for status."
                }
                onClick={() => {
                  setActionError(null);
                  setExpanded(true);
                }}
              >
                <span className="si-orbit-matrix" aria-hidden>
                  {matrixCells.map((idx) => (
                    <span
                      key={idx}
                      className="si-orbit-matrix-dot"
                      data-center={idx === 4 || undefined}
                      data-live={(idx === 4 && people.length > 0) || undefined}
                    />
                  ))}
                </span>
                <span className="si-orbit-sensor" aria-hidden />
              </button>
            </motion.div>
          )}
        </motion.div>
      </div>

      {/* Detached companion circular bubble in SPLIT state (2+ concurrent activities) */}
      <AnimatePresence>
        {islandState === "split" && secondaryActivity && (
          <motion.button
            key={`companion:${secondaryActivity.id}`}
            type="button"
            className="si-orbit-companion"
            data-orbit-companion
            data-tone={activityTone(secondaryActivity)}
            aria-label={`Switch to ${activityEyebrow(secondaryActivity)}: ${activityTitle(secondaryActivity, who)}`}
            initial={reduced ? false : { opacity: 0, x: -12, scale: 0.65 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={reduced ? undefined : { opacity: 0, x: -10, scale: 0.65 }}
            transition={reduced ? INSTANT_TRANSITION : BUBBLE_SPRING}
            whileHover={reduced ? undefined : { scale: 1.08 }}
            whileTap={reduced ? undefined : { scale: 0.94 }}
            onClick={() => {
              setSelectedId(secondaryActivity.id);
              setActionError(null);
              setExpanded(true);
            }}
          >
            <ActivityVisual activity={secondaryActivity} who={who} size={18} />
            {overflowCount > 0 && (
              <span className="si-orbit-companion-overflow si-orbit-mono" aria-hidden>
                +{overflowCount}
              </span>
            )}
          </motion.button>
        )}
      </AnimatePresence>
    </div>,
    document.body,
  );
}

export default OrbitHost;
