"use client";

import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";
import type {
  OsSessionSummary,
  OsTurn,
} from "@/lib/types/selfimpulse";
import type { AttachmentRef } from "@shared/types";

/* ============================================================================
   SELFIMPULSE — chat history store
   ----------------------------------------------------------------------------
   The honest memory of every live conversation. Sessions born in the composer
   (the "sess-live-*" ids) land here turn by turn — user turns, agent turns,
   their tools, thinking and uploads — and survive reloads in localStorage.
   The chat rail merges these with the backend session list; the session
   module reopens them straight from this store. There is no seeded catalog:
   this store only ever holds the operator's own work.
   ========================================================================= */

/** A turn as persisted — an OsTurn with the live-only fields frozen. The
    stream flags (streaming, stopKind) are normalized on write; a turn
    interrupted mid-flight persists honestly as a partial. */
export interface PersistedTurn extends OsTurn {
  /** short progress notes the agent streamed while working */
  notes?: string[];
  /** stream fault message, kept for honest history */
  error?: string;
  /** how an unfinished turn ended — "wire": the connection dropped */
  stopKind?: "user" | "wire";
  /** files the operator attached to a user turn (real on-disk refs) */
  attachments?: AttachmentRef[];
  /** true while the turn is still streaming — normalized out on write;
      present in the interface so live turns pass through structurally */
  streaming?: boolean;
}

export interface PersistedSession {
  id: string;
  title: string;
  agentId: string;
  createdAt: string;
  updatedAt: string;
  turns: PersistedTurn[];
}

interface ChatHistoryState {
  sessions: PersistedSession[];
  /** upsert a session's whole turn log (idempotent, throttled by callers) */
  recordTurns: (
    id: string,
    meta: { title: string; agentId: string },
    turns: PersistedTurn[],
  ) => void;
  renameSession: (id: string, title: string) => void;
  deleteSession: (id: string) => void;
  /** clears everything (the operator's panic button, if ever needed) */
  clearAll: () => void;
}

/** live sessions carry this id prefix — the persisted-memory membership test */
export function isLiveSessionId(id: string): boolean {
  return id.startsWith("sess-live-");
}

/** A persisted session reads in the rail as an ordinary session row. */
export function persistedToSummary(s: PersistedSession): OsSessionSummary {
  const lastUser = [...s.turns].reverse().find((t) => t.role === "user");
  const lastAgent = [...s.turns].reverse().find((t) => t.role === "agent");
  const preview = (lastAgent ?? lastUser)?.content ?? "";
  return {
    id: s.id,
    agentId: s.agentId,
    title: s.title,
    status: "done",
    source: "web",
    spaceId: null,
    labels: [],
    startedAt: s.createdAt,
    updatedAt: s.updatedAt,
    turns: s.turns.length,
    usage: {
      inputTokens: 0,
      outputTokens: s.turns.reduce(
        (n, t) => n + (t.tokens?.output ?? 0),
        0,
      ),
      cost: 0,
    },
    changeRequestId: null,
    computerId: null,
    starred: false,
    preview:
      preview.length > 140 ? `${preview.slice(0, 140).trimEnd()}…` : preview,
  };
}

const STORAGE_KEY = "selfimpulse.chat-history.v1";

/* Persistence: the persist middleware serializes the WHOLE history (every
   session, every turn) on each state change, and a streaming session writes
   its turn log many times a second while the blob only grows. That stringify
   plus the synchronous localStorage write is the most expensive part of a
   token burst, so:
     · writes coalesce on a trailing edge (same key, same JSON format);
     · while a stream is in flight only its FIRST write lands (the user's
       message and the opening of the answer survive a crash) and the rest
       park in memory until the stream settles;
     · the settled write, and pagehide, flush whatever is latest.
   The stored shape never changes: { state: { sessions }, version: 1 }. */
const WRITE_DELAY_MS = 500;

interface PendingHistoryWrite {
  name: string;
  value: unknown;
}

let pendingHistoryWrite: PendingHistoryWrite | null = null;
let historyWriteTimer: ReturnType<typeof setTimeout> | null = null;
/** a stream is in flight: its intermediate text stays in memory */
let streamInFlight = false;
/** the one write at a stream's start already went out */
let wroteStreamStart = false;

/** recordTurns reports whether the turns it is storing are still streaming.
    Returns true when this call settles a stream that was in flight. */
function noteHistoryStream(streaming: boolean): boolean {
  if (streaming) {
    if (!streamInFlight) wroteStreamStart = false;
    streamInFlight = true;
    return false;
  }
  const settled = streamInFlight;
  streamInFlight = false;
  return settled;
}

function flushHistoryWrite(): void {
  if (historyWriteTimer) {
    clearTimeout(historyWriteTimer);
    historyWriteTimer = null;
  }
  const pending = pendingHistoryWrite;
  pendingHistoryWrite = null;
  if (!pending) return;
  try {
    localStorage.setItem(pending.name, JSON.stringify(pending.value));
  } catch {
    /* storage unavailable — the memory lives for the session only */
  }
}

const historyStorage: PersistStorage<ChatHistoryState> = {
  getItem: (name) => {
    try {
      const raw = localStorage.getItem(name);
      return raw ? (JSON.parse(raw) as StorageValue<ChatHistoryState>) : null;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    pendingHistoryWrite = { name, value };
    /* mid-stream: keep the latest in memory, write nothing more until the
       stream settles (or the window goes away) */
    if (streamInFlight && wroteStreamStart) return;
    if (streamInFlight) wroteStreamStart = true;
    if (historyWriteTimer) return;
    historyWriteTimer = setTimeout(flushHistoryWrite, WRITE_DELAY_MS);
  },
  removeItem: (name) => {
    pendingHistoryWrite = null;
    if (historyWriteTimer) {
      clearTimeout(historyWriteTimer);
      historyWriteTimer = null;
    }
    try {
      localStorage.removeItem(name);
    } catch {
      /* storage unavailable */
    }
  },
};

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushHistoryWrite);
}

export const useChatHistoryStore = create<ChatHistoryState>()(
  persist(
    (set, get) => ({
      sessions: [],

      recordTurns: (id, meta, turns) => {
        const now = new Date().toISOString();
        /* whether the source is still streaming decides how the durable copy
           is written (see historyStorage above) */
        const streaming = turns.some((t) => t.streaming === true);
        const settledStream = noteHistoryStream(streaming);
        const incoming = turns
          .filter((t) => t.role === "user" || t.role === "agent")
          .map((t) => ({
            ...t,
            streaming: false,
            stopKind: t.streaming && !t.stopKind ? "wire" : t.stopKind,
          }));
        if (incoming.length === 0) return;

        /* the blank-session rule: "New session" earns its title from the
           first thing the operator actually said */
        const firstUser = incoming.find((t) => t.role === "user");
        let title = meta.title;
        if (meta.title === "New session" && firstUser) {
          const firstLine =
            firstUser.content.split("\n").find((l) => l.trim().length > 0) ??
            "New session";
          title =
            firstLine.length > 52
              ? `${firstLine.slice(0, 52).trimEnd()}…`
              : firstLine;
        }

        const existing = get().sessions.find((s) => s.id === id);
        const next: PersistedSession = {
          id,
          title: existing?.title && existing.title !== "New session" ? existing.title : title,
          agentId: meta.agentId,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          turns: incoming,
        };

        set((state) => ({
          sessions: existing
            ? state.sessions.map((s) => (s.id === id ? next : s))
            : [next, ...state.sessions],
        }));
        /* the stream is over: its final text is durable now, not 500ms from
           now (mid-stream writes stayed in memory by design) */
        if (settledStream) flushHistoryWrite();
      },

      renameSession: (id, title) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id ? { ...s, title } : s,
          ),
        })),

      deleteSession: (id) =>
        set((state) => ({
          sessions: state.sessions.filter((s) => s.id !== id),
        })),

      clearAll: () => set({ sessions: [] }),
    }),
    {
      name: STORAGE_KEY,
      version: 1,
      storage: historyStorage,
    },
  ),
);

/** Reads a persisted session back as plain turns (LiveTurn-compatible once
    re-hydrated by the session module). Mid-flight turns settle honestly. */
export function readPersistedTurns(id: string): PersistedTurn[] {
  const s = useChatHistoryStore.getState().sessions.find((x) => x.id === id);
  return s ? s.turns : [];
}
