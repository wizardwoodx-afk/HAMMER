/* ============================================================================
   Notices - what happened while you were looking elsewhere
   ----------------------------------------------------------------------------
   Built from what the app really reports: a run that finished, a run that
   stopped on a problem, an agent that needs an answer. Nothing is written in
   ahead of time. A notice about the chat you are already reading is not news,
   so it arrives read and never pops up.
   ========================================================================= */

import { create } from "zustand";
import type { ApprovalRequest, TaskEvent } from "@shared/types";

export type NoticeKind = "done" | "problem" | "needs";

export interface Notice {
  id: string;
  kind: NoticeKind;
  taskId: string;
  agentId: string;
  title: string;
  body: string;
  at: number;
  read: boolean;
}

const KEY = "selfimpulse.notices.v1";
const KEEP = 60;

function restore(): Notice[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((entry): entry is Notice => typeof entry?.id === "string" && typeof entry?.at === "number")
      /* a question from an earlier launch can no longer be answered */
      .filter((entry) => entry.kind !== "needs")
      .slice(0, KEEP);
  } catch {
    return [];
  }
}

interface NoticeState {
  notices: readonly Notice[];
  /** Raise one. A second notice about the same thing replaces the first. */
  add: (notice: Omit<Notice, "read" | "at"> & { at?: number; read?: boolean }) => void;
  read: (id: string) => void;
  /** Mark one notice read or unread, explicitly (the panel never guesses). */
  setRead: (id: string, read: boolean) => void;
  readAll: () => void;
  drop: (id: string) => void;
  clear: () => void;
  /** An answered question is over; it leaves instead of turning grey. */
  settle: (taskId: string) => void;
}

export const useNotices = create<NoticeState>((set) => ({
  notices: restore(),
  add: (input) =>
    set((state) => ({
      notices: [
        { ...input, at: input.at ?? Date.now(), read: input.read ?? false },
        ...state.notices.filter((entry) => entry.id !== input.id),
      ].slice(0, KEEP),
    })),
  read: (id) => set((state) => ({ notices: state.notices.map((entry) => (entry.id === id ? { ...entry, read: true } : entry)) })),
  setRead: (id, read) =>
    set((state) => ({
      notices: state.notices.map((entry) => (entry.id === id && entry.read !== read ? { ...entry, read } : entry)),
    })),
  readAll: () => set((state) => ({ notices: state.notices.map((entry) => ({ ...entry, read: true })) })),
  drop: (id) => set((state) => ({ notices: state.notices.filter((entry) => entry.id !== id) })),
  clear: () => set((state) => ({ notices: state.notices.filter((entry) => entry.kind === "needs") })),
  settle: (taskId) =>
    set((state) =>
      state.notices.some((entry) => entry.kind === "needs" && entry.taskId === taskId)
        ? { notices: state.notices.filter((entry) => entry.kind !== "needs" || entry.taskId !== taskId) }
        : state,
    ),
}));

useNotices.subscribe((state) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state.notices));
  } catch {
    /* they last for this session */
  }
});

export const isNewsworthy = (notice: Notice): boolean => !notice.read;

/* ——— from the app's own events ——— */

interface Known {
  status: string;
  title: string;
  agentId: string;
}
const known = new Map<string, Known>();

/** What a person would call the end of this run. */
function lastWords(text: string | undefined): string {
  const line = (text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*_>`|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > 150 ? `${line.slice(0, 147).trimEnd()}...` : line;
}

/** Turn a task event into a notice when it is one. `reading` is the open chat. */
export function noticeFrom(event: TaskEvent, reading: string | null): Notice | null {
  const note = (id: string, status: string, title: string, agentId: string, body: string, error?: string): Notice | null => {
    const before = known.get(id)?.status;
    known.set(id, { status, title, agentId });
    const ended = status === "done" || status === "error";
    /* only a run we saw going can have just ended */
    if (!ended || (before !== "running" && before !== "waiting")) return null;
    return {
      id: `run:${id}`,
      kind: status === "done" ? "done" : "problem",
      taskId: id,
      agentId,
      title,
      body: status === "done" ? body || "Finished" : lastWords(error) || "Stopped before it was finished",
      at: Date.now(),
      read: reading === id,
    };
  };
  if (event.type === "task") {
    const { task } = event;
    const reply = [...(task.messages ?? [])].reverse().find((message) => message.role === "assistant" && message.content);
    return note(task.id, task.status, task.title, task.agentId || "agent-local", lastWords(reply?.content), task.error);
  }
  if (event.type === "status") {
    const entry = known.get(event.taskId);
    /* the full record follows a "done" and brings the reply with it */
    if (!entry || event.status === "done") return null;
    return note(event.taskId, event.status, entry.title, entry.agentId, "", event.error);
  }
  return null;
}

export function noticeFromAsk(request: ApprovalRequest, reading: string | null): Notice | null {
  if (!request.taskId) return null;
  const entry = known.get(request.taskId);
  return {
    id: `ask:${request.id}`,
    kind: "needs",
    taskId: request.taskId,
    agentId: entry?.agentId ?? "agent-local",
    title: entry?.title ?? "Waiting for you",
    body: lastWords(request.title || request.summary) || "Needs your answer to go on",
    at: Date.now(),
    read: reading === request.taskId,
  };
}
