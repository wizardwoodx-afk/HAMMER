"use client";

import { useEffect } from "react";
import { create } from "zustand";
import type { ApprovalRequest, ComputerHandoffView, TaskEvent } from "@shared/types";

/* ============================================================================
   SELFIMPULSE — Waiting store (what genuinely needs a person)
   ----------------------------------------------------------------------------
   The header's "N waiting" chip used to count boot sessions whose task status
   was `waiting`/`paused`. That snapshot is loaded once and never refreshed, so
   a run that settled (or was dismissed) kept the chip alive forever while the
   session itself read Done.

   This slice is the honest replacement: an item exists only while a real ask
   is parked on a person -
     · approval  - a permission request from the approval broker,
     · question  - the broker's ask (options or the clarify/ask_user tools),
     · handoff   - the computer-takeover request the handoff banner watches.
   Requests are raised by the bridge's approval push, settled by the decision
   (resolve or dismiss) or by the run settling (done/error), and cleared for a
   task that is deleted. An empty slice renders no chip at all.
   ========================================================================= */

export type WaitingKind = "approval" | "question" | "handoff";

export interface WaitingItem {
  id: string;
  kind: WaitingKind;
  /** The session/task the ask belongs to, when the source names one. */
  taskId: string | null;
  /** When the ask was first seen (a republish keeps the original instant). */
  since: number;
  /** The broker's full request, so a chat opened later can still answer it. */
  request?: ApprovalRequest;
}

export interface WaitingInput {
  id: string;
  kind: WaitingKind;
  taskId?: string | null;
  since?: number;
  request?: ApprovalRequest;
}

interface WaitingState {
  items: Record<string, WaitingItem>;
  /** The last computer-handoff snapshot the shell read (null until read). */
  handoff: ComputerHandoffView | null;
  /** Add or refresh one ask; the same id never counts twice. */
  raise: (item: WaitingInput) => void;
  /** One ask was answered, dismissed, or expired. */
  settle: (id: string) => void;
  /** Every ask of one run is over (the run settled or the task was deleted). */
  settleTask: (taskId: string) => void;
  settleAll: () => void;
  /** Record a handoff snapshot: a parked takeover is one more waiting ask. */
  setHandoff: (status: ComputerHandoffView | null) => void;
  /** Read the handoff state from the bridge (fail-soft: a dead bridge keeps
   *  the last known snapshot rather than inventing an idle one). */
  refreshHandoff: () => Promise<void>;
}

export const useWaitingStore = create<WaitingState>((set) => ({
  items: {},
  handoff: null,

  raise: (input) => {
    const id = input.id?.trim();
    if (!id) return;
    set((state) => {
      const previous = state.items[id];
      const next: WaitingItem = {
        id,
        kind: input.kind,
        taskId: input.taskId ?? previous?.taskId ?? null,
        since: previous?.since ?? input.since ?? Date.now(),
        ...(input.request ?? previous?.request
          ? { request: input.request ?? previous?.request }
          : {}),
      };
      if (
        previous &&
        previous.kind === next.kind &&
        previous.taskId === next.taskId &&
        previous.request === next.request
      ) {
        return state;
      }
      return { items: { ...state.items, [id]: next } };
    });
  },

  settle: (id) => {
    set((state) => {
      if (!state.items[id]) return state;
      const items = { ...state.items };
      delete items[id];
      return { items };
    });
  },

  settleTask: (taskId) => {
    const wanted = taskId?.trim();
    if (!wanted) return;
    set((state) => {
      const entries = Object.entries(state.items).filter(
        ([, item]) => item.taskId === wanted,
      );
      if (entries.length === 0) return state;
      const items = { ...state.items };
      for (const [id] of entries) delete items[id];
      return { items };
    });
  },

  settleAll: () => set({ items: {}, handoff: null }),

  setHandoff: (status) => {
    set((state) => {
      /* identical snapshots keep the previous object: the banner's effect and
         paint stay quiet on an idle bridge */
      if (JSON.stringify(state.handoff) === JSON.stringify(status)) return state;
      const active = status?.active ?? null;
      const parked =
        active !== null &&
        (status?.state === "requested" ||
          status?.state === "taken" ||
          status?.state === "expired");
      const items = { ...state.items };
      if (parked) {
        const id = `handoff:${status?.scope || "desktop"}`;
        items[id] = {
          id,
          kind: "handoff",
          taskId: items[id]?.taskId ?? null,
          since: items[id]?.since ?? Date.now(),
        };
      } else {
        for (const [id, item] of Object.entries(items)) {
          if (item.kind === "handoff") delete items[id];
        }
      }
      return { handoff: status, items };
    });
  },

  refreshHandoff: async () => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    try {
      const status = await api?.agentSystems?.computerHandoff?.status?.();
      if (status !== undefined) useWaitingStore.getState().setHandoff(status ?? null);
    } catch {
      /* the chip is a hint surface: keep the last snapshot, never break */
    }
  },
}));

/** Requests still waiting for an answer, oldest first. */
export function openRequests(items: Record<string, WaitingItem>): ApprovalRequest[] {
  return Object.values(items)
    .filter((item) => item.request)
    .sort((a, b) => a.since - b.since)
    .map((item) => item.request!);
}

/** Hear which asks have just been settled, wherever they were answered. */
export function onSettled(drop: (gone: ReadonlySet<string>) => void): () => void {
  return useWaitingStore.subscribe((state, before) => {
    if (state.items === before.items) return;
    const gone = Object.keys(before.items).filter((id) => !state.items[id]);
    if (gone.length > 0) drop(new Set(gone));
  });
}

/* ——— derivation (pure) ——— */

/** A question wants words; everything else is a yes/no permission. */
export function waitingKindOf(
  request: Pick<ApprovalRequest, "tool" | "options">,
): WaitingKind {
  const tool = request.tool;
  return (request.options?.length ?? 0) > 0 ||
    tool === "clarify" ||
    tool === "ask_user"
    ? "question"
    : "approval";
}

/**
 * The task a task event proves is waiting for nobody. A finished run retires
 * its asks, and so does a stopped one: the broker cancels every open request
 * when a run pauses, so an answer given then would reach no one. A `running` /
 * `waiting` flip is the run still working.
 */
const OVER: ReadonlySet<string> = new Set(["done", "error", "paused"]);

export function settledTaskId(event: TaskEvent): string | null {
  if (event.type === "status") return OVER.has(event.status) ? event.taskId : null;
  if (event.type === "task") return OVER.has(event.task.status) ? event.task.id : null;
  return null;
}

/* ——— the bridge-fed actions (callable without React, so tests can) ——— */

export function noteApproval(request: ApprovalRequest): void {
  useWaitingStore.getState().raise({
    id: request.id,
    kind: waitingKindOf(request),
    taskId: request.taskId ?? null,
    request,
  });
}

export function noteTaskEvent(event: TaskEvent): void {
  const taskId = settledTaskId(event);
  if (taskId) useWaitingStore.getState().settleTask(taskId);
}

/* ——— the one subscription the shell mounts (top bar) ——— */

/** How often the shell re-reads the computer-handoff state. It is a tiny
 *  in-memory IPC read; the banner used to poll it every 1.5s on its own. */
const HANDOFF_POLL_MS = 2000;

/**
 * Subscribe the shell to the bridge's approval push and task events. Every
 * window mounts this once: a request raised anywhere is counted until it is
 * answered/dismissed, and a settled run drops the rest. The same mount keeps
 * the computer-handoff snapshot fresh for both the chip and the banner.
 */
export function useWaitingBridge(): void {
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const offApproval = api?.onApprovalRequest?.((request) => noteApproval(request));
    const offTask = api?.onTaskEvent?.((event) => noteTaskEvent(event));
    void useWaitingStore.getState().refreshHandoff();
    const timer = window.setInterval(() => {
      void useWaitingStore.getState().refreshHandoff();
    }, HANDOFF_POLL_MS);
    return () => {
      offApproval?.();
      offTask?.();
      window.clearInterval(timer);
    };
  }, []);
}
