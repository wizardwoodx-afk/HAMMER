"use client";

/* ============================================================================
   LIVE PRESENCE (round twenty-seven) — faces that are awake because
   something real is happening, never because a timer says so.
   ----------------------------------------------------------------------------
   The honesty law for every animated state (Zylos ambient-presence
   research, 2026): each expression must trace to a machine-checkable
   signal. Here the signals are the app's own records:
     · a run in `waiting`, or an open ask in the waiting store → waiting
     · a running run with a tool step open                   → working
     · a running run with no tool step open (the model is
       generating, nothing observable is executing)          → thinking
     · a run that finished seconds ago                       → a brief happy
     · a run that just failed                                → concerned
     · you interacting just now                              → listening
     · no message from you for a while AND no engagement     → drowsy, then
       sleeping with Zzz; deeper the longer the quiet lasts
   Nothing here invents a mood. CSS only animates what this file proves.
   ============================================================================ */

import { useEffect } from "react";
import { create } from "zustand";
import type { WorkKind, WorkRun } from "@/lib/work-record";
import { useWork } from "@/lib/work-record";
import { useWaitingStore } from "@/lib/stores/waiting-store";
import type { AvatarExpression } from "./expressions";

/* ——— thresholds (the honest clocks) ———————————————————————————— */

/** A finished run's face: happy for this long, then it settles. */
export const DONE_FLASH_MS = 8_000;
/** A failed run stays legible this long before resting again. */
export const ERROR_HOLD_MS = 90_000;
/** Fresh interaction = the companion is listening. */
export const LISTENING_MS = 25_000;
/** Quiet long enough to grow heavy eyelids (needs the sleep clock too). */
export const DROWSY_QUIET_MS = 45_000;
/** No engagement this long + message-quiet past the sleep setting = asleep. */
export const SLEEP_QUIET_MS = 2 * 60_000;
/** Deep sleep needs this much untouched quiet. */
export const DEEP_QUIET_MS = 5 * 60_000;
/** Default: companions fall asleep after 5 quiet minutes. */
export const DEFAULT_SLEEP_AFTER_MIN = 5;

export type LivePhase =
  | "waiting"
  | "thinking"
  | "working"
  | "done"
  | "concerned"
  | "listening"
  | "idle"
  | "drowsy"
  | "sleeping";

export type SleepDepth = "awake" | "drowsy" | "light" | "deep";

export interface LiveAvatarReading {
  expression: AvatarExpression;
  phase: LivePhase;
  depth: SleepDepth;
  /** True while a run or an ask genuinely needs the screen. */
  busy: boolean;
}

export interface AgentRunSignal {
  status: WorkRun["status"];
  /** Run creation (the person's message that started it). */
  at: number;
  /** Last recorded progress on the run. */
  updated: number;
  /** The currently open tool step, when one is executing. */
  openStepKind: WorkKind | null;
  openTool: string | null;
}

const THINK_TOOL = /think|plan|reason|ponder/i;

/** The signal one run contributes, or null when it says nothing live. */
export function signalOfRun(run: WorkRun): AgentRunSignal {
  const open = [...run.steps].reverse().find((s) => s.end === null && (s.state === "running" || s.state === "waiting"));
  return {
    status: run.status,
    at: run.at,
    updated: run.updated,
    openStepKind: open ? open.kind : null,
    openTool: open ? open.tool : null,
  };
}

/** Expression for one run alone (the island's read-out uses this). */
export function expressionForWorkRun(run: Pick<WorkRun, "status" | "steps">): AvatarExpression {
  if (run.status === "waiting") return "waiting";
  if (run.status === "done") return "happy";
  if (run.status === "error") return "concerned";
  if (run.status !== "running") return "sleeping"; // paused/draft: at rest
  const open = [...run.steps]
    .reverse()
    .find((s) => s.end === null && (s.state === "running" || s.state === "waiting"));
  if (!open) return "thinking";
  if (open.kind === "plan" || THINK_TOOL.test(open.tool)) return "thinking";
  return "working";
}

export interface LiveDeriveInput {
  now: number;
  run?: AgentRunSignal | null;
  /** An open ask (approval/question/handoff) belongs to this companion. */
  waiting: boolean;
  /** When the person last messaged (this companion, else anyone); 0 = never. */
  lastUserAt: number;
  /** When the person last engaged at all (click/key/scroll); 0 = never. */
  lastInteractionAt: number;
  /** App boot: the quiet clocks start here when nothing is recorded yet. */
  bootedAt: number;
  /** Minutes of message-quiet before sleep; Infinity = never sleep. */
  sleepAfterMs: number;
}

/**
 * The one derivation every face reads. Pure: same signals in, same face out.
 * Priority is honesty order — a person-blocked ask outranks motion; motion
 * outranks rest; rest never pretends to be work.
 */
export function deriveLiveAvatar(input: LiveDeriveInput): LiveAvatarReading {
  const { now, run, waiting } = input;

  if (waiting || run?.status === "waiting") {
    return { expression: "waiting", phase: "waiting", depth: "awake", busy: true };
  }
  if (run?.status === "running") {
    const thinking = !run.openStepKind || run.openStepKind === "plan" || (run.openTool !== null && THINK_TOOL.test(run.openTool));
    return {
      expression: thinking ? "thinking" : "working",
      phase: thinking ? "thinking" : "working",
      depth: "awake",
      busy: true,
    };
  }
  if (run?.status === "done" && now - run.updated <= DONE_FLASH_MS) {
    return { expression: "happy", phase: "done", depth: "awake", busy: false };
  }
  if (run?.status === "error" && now - run.updated <= ERROR_HOLD_MS) {
    return { expression: "concerned", phase: "concerned", depth: "awake", busy: false };
  }
  /* paused / draft runs say nothing busy, so ambient truth rules below.
     A fresh finish/failure above already won; fresh hands win next. */
  if (input.lastInteractionAt > 0 && now - input.lastInteractionAt <= LISTENING_MS) {
    return { expression: "listening", phase: "listening", depth: "awake", busy: false };
  }

  /* ——— the quiet clocks ——— */
  if (Number.isFinite(input.sleepAfterMs)) {
    const msgAt = input.lastUserAt > 0 ? input.lastUserAt : input.bootedAt;
    const msgQuiet = now - msgAt;
    const intQuiet = input.lastInteractionAt > 0 ? now - input.lastInteractionAt : msgQuiet;
    if (msgQuiet >= input.sleepAfterMs + DEEP_QUIET_MS && intQuiet >= DEEP_QUIET_MS) {
      return { expression: "sleeping", phase: "sleeping", depth: "deep", busy: false };
    }
    if (msgQuiet >= input.sleepAfterMs && intQuiet >= SLEEP_QUIET_MS) {
      return { expression: "sleeping", phase: "sleeping", depth: "light", busy: false };
    }
    if (msgQuiet >= input.sleepAfterMs && intQuiet >= DROWSY_QUIET_MS) {
      return { expression: "sleeping", phase: "drowsy", depth: "drowsy", busy: false };
    }
  }
  return { expression: "idle", phase: "idle", depth: "awake", busy: false };
}

/* ——— the store: signals in, readings out ——————————————————————— */

const SLEEP_KEY = "si.avatar.sleepAfterMin";

function readSleepSetting(): number {
  try {
    const raw = window.localStorage.getItem(SLEEP_KEY);
    if (raw === null) return DEFAULT_SLEEP_AFTER_MIN;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SLEEP_AFTER_MIN;
  } catch {
    return DEFAULT_SLEEP_AFTER_MIN;
  }
}

interface LivePresenceState {
  now: number;
  bootedAt: number;
  lastInteractionAt: number;
  lastUserAt: number;
  lastUserByAgent: Readonly<Record<string, number>>;
  /** 0 = never sleep. */
  sleepAfterMin: number;
  signals: Readonly<Record<string, AgentRunSignal>>;
  waitingAgents: Readonly<Record<string, boolean>>;
  anyWaiting: boolean;
  setSleepAfterMin: (min: number) => void;
  noteInteraction: () => void;
  noteUserMessage: (agentId?: string) => void;
}

export const useLivePresence = create<LivePresenceState>((set, get) => ({
  now: Date.now(),
  bootedAt: Date.now(),
  lastInteractionAt: 0,
  lastUserAt: 0,
  lastUserByAgent: {},
  sleepAfterMin: typeof window === "undefined" ? DEFAULT_SLEEP_AFTER_MIN : readSleepSetting(),
  signals: {},
  waitingAgents: {},
  anyWaiting: false,
  setSleepAfterMin: (min) => {
    const clean = Number.isFinite(min) && min >= 0 ? min : DEFAULT_SLEEP_AFTER_MIN;
    try {
      window.localStorage.setItem(SLEEP_KEY, String(clean));
    } catch {
      /* private mode: the setting lives for this session only */
    }
    set({ sleepAfterMin: clean, now: Date.now() });
  },
  noteInteraction: () => {
    const t = Date.now();
    if (t - get().lastInteractionAt < 2000) return;
    set({ lastInteractionAt: t, now: t });
  },
  noteUserMessage: (agentId) => {
    const t = Date.now();
    set((state) => ({
      now: t,
      lastUserAt: t,
      lastInteractionAt: t,
      lastUserByAgent: agentId ? { ...state.lastUserByAgent, [agentId]: t } : state.lastUserByAgent,
    }));
  },
}));

/** Record that the person just messaged someone (call at every send site). */
export function noteUserMessage(agentId?: string): void {
  useLivePresence.getState().noteUserMessage(agentId);
}

/* ——— feeding the store from the app's own records ————————————————— */

let installed = false;

function refreshSignals(): void {
  const runs = Object.values(useWork.getState().runs);
  const byAgent: Record<string, AgentRunSignal> = {};
  let latest: AgentRunSignal | undefined;
  let latestUpdated = -1;
  const agentOfTask = new Map<string, string>();
  for (const run of runs) {
    agentOfTask.set(run.id, run.agentId);
    if (run.updated > latestUpdated) {
      latestUpdated = run.updated;
      latest = signalOfRun(run);
    }
    const current = byAgent[run.agentId];
    if (!current || run.updated > current.updated) byAgent[run.agentId] = signalOfRun(run);
  }
  if (latest) byAgent[""] = latest; // seedless faces read the freshest run

  const waitingAgents: Record<string, boolean> = {};
  let anyWaiting = false;
  for (const item of Object.values(useWaitingStore.getState().items)) {
    anyWaiting = true;
    const agentId = item.taskId ? agentOfTask.get(item.taskId) : undefined;
    if (agentId) waitingAgents[agentId] = true;
  }

  const state = useLivePresence.getState();
  const same = (a: Readonly<Record<string, AgentRunSignal>>, b: Record<string, AgentRunSignal>) => {
    const ak = Object.keys(a);
    const bk = Object.keys(b);
    if (ak.length !== bk.length) return false;
    return bk.every((k) => {
      const x = a[k]!;
      const y = b[k]!;
      return (
        x.status === y.status && x.updated === y.updated && x.at === y.at &&
        x.openStepKind === y.openStepKind && x.openTool === y.openTool
      );
    });
  };
  if (same(state.signals, byAgent) && state.anyWaiting === anyWaiting) return;
  useLivePresence.setState({ signals: byAgent, waitingAgents, anyWaiting });
}

/**
 * Start the clocks and subscriptions once. Rendering any avatar is enough —
 * the first mount installs engagement listeners (clicks, keys, scrolls —
 * never mere cursor drift), a 1s tick for the honest clocks, and feeds from
 * the work record + waiting store.
 */
export function ensureLivePresence(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  refreshSignals();
  useWork.subscribe(refreshSignals);
  useWaitingStore.subscribe(refreshSignals);
  window.setInterval(() => {
    const t = Date.now();
    if (useLivePresence.getState().now !== t) useLivePresence.setState({ now: t });
  }, 1000);
  const engage = () => useLivePresence.getState().noteInteraction();
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"] as const) {
    window.addEventListener(type, engage, { passive: true, capture: true });
  }
  window.addEventListener("scroll", engage, { passive: true, capture: true });
  document.addEventListener("visibilitychange", () => {
    /* returning to the window is a gentle wake: listening, not sleeping */
    if (!document.hidden) useLivePresence.getState().noteInteraction();
  });
}

/** Mount the live engine from any avatar (idempotent). */
export function useLivePresenceEngine(): void {
  useEffect(ensureLivePresence, []);
}

/* ——— selectors (primitive strings, so faces re-render only on change) ——— */

function readingFor(state: LivePresenceState, keys: readonly string[]): LiveAvatarReading {
  let run: AgentRunSignal | null = null;
  let waiting = false;
  for (const key of keys) {
    if (!key) continue;
    const signal = state.signals[key];
    if (signal && (!run || signal.updated > run.updated)) run = signal;
    if (state.waitingAgents[key]) waiting = true;
  }
  if (!run) run = state.signals[""] ?? null;
  if (keys.length === 0 || keys.every((k) => !k)) waiting = state.anyWaiting;
  const agentKey = keys.find((k) => k && state.lastUserByAgent[k] !== undefined);
  return deriveLiveAvatar({
    now: state.now,
    run,
    waiting,
    lastUserAt: agentKey ? state.lastUserByAgent[agentKey]! : state.lastUserAt,
    lastInteractionAt: state.lastInteractionAt,
    bootedAt: state.bootedAt,
    sleepAfterMs: state.sleepAfterMin === 0 ? Infinity : state.sleepAfterMin * 60_000,
  });
}

export interface LiveAvatarSelection {
  expression: AvatarExpression;
  phase: LivePhase;
  depth: SleepDepth;
  busy: boolean;
}

/** Selector form: a stable `expression|phase|depth` string per face. */
export function liveAvatarKey(state: LivePresenceState, keys: readonly string[]): string {
  const r = readingFor(state, keys);
  return `${r.expression}|${r.phase}|${r.depth}`;
}

export function parseLiveAvatarKey(key: string): LiveAvatarSelection {
  const [expression, phase, depth] = key.split("|");
  return {
    expression: (expression ?? "idle") as AvatarExpression,
    phase: (phase ?? "idle") as LivePhase,
    depth: (depth ?? "awake") as SleepDepth,
    busy: phase === "thinking" || phase === "working" || phase === "waiting",
  };
}

/** The row's live word: thinking/sleeping/drowsy/waiting, else "" (keep title). */
export function livePhaseWord(state: LivePresenceState, keys: readonly string[]): string {
  const r = readingFor(state, keys);
  switch (r.phase) {
    case "thinking":
      return "Thinking";
    case "working":
      return "Working";
    case "waiting":
      return "Waiting on you";
    case "drowsy":
      return "Falling asleep";
    case "sleeping":
      return "Sleeping";
    default:
      return "";
  }
}
