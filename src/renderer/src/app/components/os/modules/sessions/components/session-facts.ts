"use client";

/* ============================================================================
   SESSIONS — what a session row really knows
   ----------------------------------------------------------------------------
   A session summary from the task list carries a status and a title, but the
   task-list shape has no turn count, no usage and no error text: the bridge
   mapping filled those with zeros, so every row claimed "0 turns · 0 tok ·
   $0.00" while a "Done" row proved a run had happened (a fresh task is
   `draft`; only a run moves it to done). The zeros were not measurements.

   The full task record does carry them, and the desktop bridge exposes it
   (`getTask`). This module reads that record once per row mount and derives
   the only three things a row may claim:
     · the real turn count (user + assistant messages, never tool steps),
     · the real token total (absent when the record has none),
     · the stored failure reason (task.error, then the stop reason),
   plus whether the last visible message is a finished assistant reply - the
   one fact that lets "Done" mean "answered" instead of "the record says so".

   No cost is shown from a task record: it stores none, and $0.00 was a
   placeholder, not a price.
   ========================================================================= */

import { useEffect, useState } from "react";
import type { Task } from "@shared/types";
import type { OsSessionSummary, SessionStatus } from "@/lib/types/selfimpulse";

export interface SessionFacts {
  /** user + assistant messages the record holds (tool/system rows are steps) */
  turns: number;
  /** input + output tokens the task recorded; null when it recorded none */
  tokens: number | null;
  /** the stored failure reason (task.error, then the stop reason) */
  error: string | null;
  /** the last visible message is an assistant reply that did not fail */
  finishedReply: boolean;
}

export function factsFromTask(task: Task): SessionFacts {
  const visible = task.messages.filter((message) => !message.hidden);
  const conversation = visible.filter(
    (message) => message.role === "user" || message.role === "assistant",
  );
  const last = visible[visible.length - 1];
  const usage = task.usage;
  return {
    turns: conversation.length,
    tokens: usage ? usage.input + usage.output : null,
    error: task.error?.trim() || task.stop?.reason?.trim() || null,
    finishedReply: Boolean(last) && last!.role === "assistant" && !last!.error,
  };
}

/* ——— the status a row may speak
   ----------------------------------------------------------------------------
   "Empty" is a chat nobody used; "Unfinished" is a run that ended without an
   assistant reply. Both replace words that overclaimed ("Done", "Queued").
   Live and blocking states keep their own word: a run in flight is running,
   a parked ask is waiting, a failure is an error. */

export type SessionDisplayStatus = SessionStatus | "empty" | "unfinished";

export const SESSION_DISPLAY_LABELS: Record<string, string> = {
  empty: "Empty",
  unfinished: "Unfinished",
};

export function displayStatus(
  status: SessionStatus,
  facts: SessionFacts | null,
): SessionDisplayStatus {
  if (!facts) return status;
  if (status === "running" || status === "waiting") return status;
  if (status === "error" || facts.error) return "error";
  if (facts.turns === 0) return "empty";
  if (status === "done" && !facts.finishedReply) return "unfinished";
  return status;
}

/* ——— the numeric column
   ----------------------------------------------------------------------------
   A number is shown only when it was measured: a turn/token total above zero,
   or a cost the summary really reported. Zeros and placeholders render
   nothing instead of a confident "0 turns · $0.00". */

export interface SessionMeta {
  turns: number | null;
  tokens: number | null;
  cost: number | null;
}

export function sessionMeta(
  session: OsSessionSummary,
  facts: SessionFacts | null,
): SessionMeta {
  const turns = facts ? facts.turns : session.turns;
  const tokens = facts
    ? facts.tokens
    : session.usage.inputTokens + session.usage.outputTokens;
  const cost = session.usage.cost > 0 ? session.usage.cost : null;
  return {
    turns: turns > 0 ? turns : null,
    tokens: tokens !== null && tokens > 0 ? tokens : null,
    cost,
  };
}

/* ——— one read per row mount
   ----------------------------------------------------------------------------
   Deliberately uncached: the task record is the freshest truth the window
   has, and a module-level cache keyed by the boot summary would keep serving
   an old count after a run. The effect depends on id + updatedAt, so a row
   re-reads only when the summary itself says the task changed. */

export function readTaskFacts(id: string): Promise<SessionFacts | null> {
  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  if (!api?.getTask) return Promise.resolve(null);
  return Promise.resolve()
    .then(() => api.getTask(id))
    .then((task) => (task ? factsFromTask(task) : null))
    .catch(() => null);
}

/**
 * The facts for one row, or null while the record is being read (or when
 * this build exposes no task bridge). The row keeps its summary in the
 * meantime and never invents a number.
 */
export function useSessionFacts(session: OsSessionSummary): SessionFacts | null {
  const key = `${session.id}@${session.updatedAt}`;
  const [entry, setEntry] = useState<{ key: string; facts: SessionFacts | null } | null>(
    null,
  );

  useEffect(() => {
    let live = true;
    void readTaskFacts(session.id).then((facts) => {
      if (!live) return;
      setEntry({ key, facts });
    });
    return () => {
      live = false;
    };
  }, [session.id, session.updatedAt, key]);

  return entry && entry.key === key ? entry.facts : null;
}
