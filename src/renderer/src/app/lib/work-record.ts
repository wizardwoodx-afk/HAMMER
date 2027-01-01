/* ============================================================================
   The work record - what every agent did, step by step
   ----------------------------------------------------------------------------
   Read from the chats themselves, which are always there, and kept live by the
   app's own task events. The signed ledger is a separate thing: it proves,
   this one shows. Live, Activity, Analytics and the notices all read here, so
   they can never disagree about what is running.
   ========================================================================= */

import { useEffect } from "react";
import { create } from "zustand";
import type { SubagentRun, Task, TaskEvent, TaskStatus } from "@shared/types";
import { shorten, stepWords } from "@/lib/step-words";
import { useSessionListStore } from "@/lib/stores/session-list-store";

export type WorkKind = "read" | "write" | "run" | "web" | "ask" | "plan" | "other";
export type WorkState = "running" | "waiting" | "done" | "error";

export interface WorkStep {
  id: string;
  tool: string;
  title: string;
  kind: WorkKind;
  state: WorkState;
  at: number;
  end: number | null;
  /** What went wrong, when something did. */
  why?: string;
}
export interface WorkHelper {
  id: string;
  role: string;
  job: string;
  state: WorkState;
  at: number;
  end: number | null;
}
export interface WorkRun {
  id: string;
  title: string;
  agentId: string;
  status: TaskStatus;
  at: number;
  updated: number;
  steps: WorkStep[];
  helpers: WorkHelper[];
  tokens: number;
  error?: string;
}

const KINDS: ReadonlyArray<[WorkKind, RegExp]> = [
  ["ask", /ask|clarif|approv|confirm|question/i],
  ["web", /web|browser|fetch|http|url|navigate|search_online|crawl/i],
  ["write", /write|edit|create|patch|save|replace|delete|move|rename|document|sheet|slide/i],
  ["run", /shell|bash|command|exec|terminal|run_|python|test/i],
  ["plan", /plan|todo|think|delegate|spawn|subagent|handoff/i],
  ["read", /read|list|glob|grep|search|find|open|view|memory|recall|get_/i],
];
export function kindOfTool(tool: string): WorkKind {
  return KINDS.find(([, pattern]) => pattern.test(tool))?.[0] ?? "other";
}
export const KIND_LABEL: Record<WorkKind, string> = {
  read: "Reading",
  write: "Writing",
  run: "Commands",
  web: "Web",
  ask: "Asking you",
  plan: "Planning",
  other: "Other tools",
};
export const KIND_COLOR: Record<WorkKind, string> = {
  read: "var(--work-read)",
  write: "var(--work-write)",
  run: "var(--work-run)",
  web: "var(--work-web)",
  ask: "var(--work-ask)",
  plan: "var(--work-plan)",
  other: "var(--work-other)",
};

const time = (iso: string | undefined): number | null => {
  const value = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(value) ? value : null;
};

function runOf(task: Task, before?: WorkRun): WorkRun {
  const at = time(task.createdAt) ?? 0;
  const settled = task.status !== "running" && task.status !== "waiting";
  const updated = time(task.updatedAt) ?? at;
  const usage = task.usage as { total?: number; input?: number; output?: number } | undefined;
  return {
    id: task.id,
    title: task.title,
    agentId: task.agentId ?? "",
    status: task.status,
    at,
    updated,
    steps: task.steps.map((step) => {
      const from = time(step.startedAt) ?? at;
      /* a step cut off with its run never got an end; it is not still going */
      const open = step.status === "running" || step.status === "waiting";
      return {
        id: step.id,
        tool: step.tool,
        title: stepWords(step),
        kind: kindOfTool(step.tool),
        state: open && settled ? "error" : step.status === "ok" ? "done" : (step.status as WorkState),
        at: from,
        end: time(step.endedAt) ?? (open && settled ? updated : null),
        ...(step.status === "error" && step.detail ? { why: step.detail } : {}),
      };
    }),
    helpers: before?.helpers ?? [],
    tokens: usage?.total ?? (usage?.input ?? 0) + (usage?.output ?? 0),
    ...(task.error ? { error: task.error } : {}),
  };
}

function helperOf(run: SubagentRun): WorkHelper {
  return {
    id: run.id,
    role: run.role,
    job: shorten(run.instruction),
    state: run.status === "running" ? "running" : run.status === "completed" ? "done" : "error",
    at: time(run.startedAt) ?? 0,
    end: time(run.endedAt),
  };
}

interface WorkState_ {
  runs: Readonly<Record<string, WorkRun>>;
  ready: boolean;
}
export const useWork = create<WorkState_>(() => ({ runs: {}, ready: false }));

function put(run: WorkRun): void {
  useWork.setState((state) => ({ runs: { ...state.runs, [run.id]: run } }));
}

/** One task event folded into the record. */
export function noteWork(event: TaskEvent): void {
  const { runs } = useWork.getState();
  if (event.type === "task") put(runOf(event.task, runs[event.task.id]));
  else if (event.type === "status") {
    const run = runs[event.taskId];
    if (run && run.status !== event.status) {
      put({ ...run, status: event.status, updated: Date.now(), ...(event.error ? { error: event.error } : {}) });
    }
  } else if (event.type === "subagent") {
    const run = runs[event.run.taskId];
    if (!run) return;
    const helper = helperOf(event.run);
    put({ ...run, updated: Date.now(), helpers: [...run.helpers.filter((entry) => entry.id !== helper.id), helper] });
  }
}

/** How many past chats are read for their steps. */
const DEPTH = 120;
let started: Promise<void> | null = null;

async function read(): Promise<void> {
  const api = window.selfimpulse;
  if (!api?.listTasks) {
    useWork.setState({ ready: true });
    return;
  }
  api.onTaskEvent?.(noteWork);
  const list = [...(await api.listTasks())].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, DEPTH);
  const loaded: Record<string, WorkRun> = {};
  for (let at = 0; at < list.length; at += 8) {
    const tasks = await Promise.all(list.slice(at, at + 8).map((row) => api.getTask(row.id).catch(() => null)));
    for (const task of tasks) if (task) loaded[task.id] = runOf(task);
  }
  const helpers = (await api.subagentsList?.().catch(() => [])) ?? [];
  for (const helper of helpers) loaded[helper.taskId]?.helpers.push(helperOf(helper));
  /* anything an event already told us is newer than what was on disk */
  useWork.setState((state) => ({ runs: { ...loaded, ...state.runs }, ready: true }));
}

export function startWorkRecord(): void {
  started ??= read().catch(() => {
    started = null;
    useWork.setState({ ready: true });
  });
}

/** Every run still on the books, newest first. */
export function useWorkRuns(): { runs: WorkRun[]; ready: boolean } {
  const runs = useWork((state) => state.runs);
  const ready = useWork((state) => state.ready);
  const deleted = useSessionListStore((state) => state.deleted);
  useEffect(startWorkRecord, []);
  return {
    ready,
    runs: Object.values(runs)
      .filter((run) => !deleted[run.id] && run.status !== "draft")
      .sort((a, b) => b.updated - a.updated),
  };
}

export const isLive = (run: Pick<WorkRun, "status">): boolean => run.status === "running" || run.status === "waiting";
