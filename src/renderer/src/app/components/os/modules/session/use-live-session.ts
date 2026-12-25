"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatStreamEvent } from "@/lib/types";
import type { OsTurn, SessionToolCall, UsageSpan } from "@/lib/types/selfimpulse";
import {
  LEFT_CHAT,
  followTaskViaBridge,
  forgetSessionTask,
  recallSessionTask,
  rememberSessionTask,
  runTaskViaBridge,
  streamChatViaBridge,
  type BridgeChatHandlers,
  type BridgeTaskAction,
} from "@/lib/api/chat-transport";
import type {
  Artifact,
  AttachmentRef,
  ChatMessage,
  PermissionMode,
  StepRecord,
  SubagentRun,
  Task,
} from "@shared/types";
import { editStatsFromCall, type FileEditStat } from "./edit-stats";
import {
  durationFromStamps,
  summarizeToolArgs,
  toolCallInput,
} from "@/lib/tool-call-facts";

/* ============================================================================
   SESSION MODULE — the live session runtime
   ----------------------------------------------------------------------------
   One hook owns the turn log for an open session: seeded turns plus everything
   streamed live. The desktop bridge feeds it two ways:
     ChatStreamEvents   note → thinking (start/delta/end) → tool_start/tool_end
                        → delta → done
     structured events  task snapshots (messages with tool calls, steps, plan,
                        artifacts), artifact rows, sub-agent runs
   Streamed deltas grow the open turn; snapshots reconcile the same turns
   against the backend's record (never duplicating what already streamed) and
   fill in everything the text vocabulary cannot carry. Retry, regenerate and
   edit go back through the task's real run APIs, not another sendMessage.
   ========================================================================= */

/* ——— live turn model (OsTurn + streamed-only fields) ——— */

/** A tool call as it moves across the wire: running → done | error. */
export interface LiveToolCall extends SessionToolCall {
  /** route sends a human title with tool_start (kept for tooltips/export) */
  title?: string;
  /**
   * Real registry runs behind a `subagents.dispatch` crew call, as pushed by
   * the backend (`onSubagent` events). Present only on the crew card's call —
   * the card renders these records verbatim and never derives worker states
   * from the call's text output or timing.
   */
  subagentRuns?: SubagentRun[];
  /** honest per-file line counts for a file-changing tool (write_file,
      edit_file, apply_changes), derived from the call's own args + output */
  edits?: FileEditStat[];
  /** epoch ms when the call started, when the record carries a stamp */
  startedAtMs?: number;
  /** plan card only: whether the task record says every step is done */
  planFinished?: boolean;
}

/** One turn in the log. Seeded turns arrive fully-formed; live turns grow. */
export interface LiveTurn extends OsTurn {
  /** streamed tool invocations (SessionToolCall + the route's title) */
  toolCalls?: LiveToolCall[];
  /** short progress notes the route streams before the answer */
  notes?: string[];
  /** measured thinking span (thinking_start → thinking_end) */
  thinkingMs?: number;
  /** true while this turn is still receiving stream events */
  streaming?: boolean;
  /** stream fault message — rendered as an honest error row */
  error?: string;
  /** how an unfinished turn ended — "user": you pressed stop; "wire": the
      stream closed without a done event (connection dropped mid-flight) */
  stopKind?: "user" | "wire";
  /** files the operator attached to this (user) turn */
  attachments?: AttachmentMeta[];
  /** the backend message this turn mirrors, once one has identified it */
  backendId?: string;
  /** a steer still waiting in the running turn's queue (rendered as a
      queued card above the composer, not as a turn in the thread) */
  steerPending?: boolean;
}

/** one attached file as it travels: the composer stages it (through the
    bridge, as a real AttachmentRef), the thread renders it, the route reads it */
export type AttachmentMeta = AttachmentRef;

/** What editTurn hands back so the composer's re-send can edit in place. */
export interface EditHandoff {
  /** the local user turn that was truncated out of the log */
  turnId: string;
  text: string;
  /** the backend message it mirrors (absent on an unlinked history turn) */
  backendId?: string;
  attachments?: AttachmentMeta[];
}

/* ——— constants ——— */

/** monotonic sequence — guarantees unique turn ids inside one tab session */
let seq = 0;
const nextTurnId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/* ——— history building (the route accepts the last 10 user/assistant turns) ——— */

interface HistoryItem {
  role: "user" | "assistant";
  content: string;
}

function historyFrom(turns: LiveTurn[]): HistoryItem[] {
  return turns
    .filter(
      (t) =>
        (t.role === "user" || t.role === "agent") &&
        t.content.trim().length > 0,
    )
    .slice(-10)
    .map((t) => ({
      role: t.role === "user" ? ("user" as const) : ("assistant" as const),
      content: t.content,
    }));
}

/* ——— snapshot reconciliation (backend task → live turns) ——— */

/** arguments as the one-line input a tool row shows (never a bare "{}") */
function argsText(tool: string, args: unknown): string {
  try {
    return summarizeToolArgs(tool, args);
  } catch {
    return "";
  }
}

/** epoch ms of a stamp, when it parses */
function stampMs(stamp: string | undefined): number | undefined {
  if (!stamp) return undefined;
  const ms = Date.parse(stamp);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * The snapshot's text is authoritative but may be older than the stream:
 * keep whichever version is the longer prefix, and never concatenate two
 * copies of the same answer.
 */
function mergeText(snapshot: string, streamed: string): string {
  if (!snapshot) return streamed;
  if (!streamed) return snapshot;
  if (snapshot === streamed) return streamed;
  if (snapshot.startsWith(streamed)) return snapshot;
  if (streamed.startsWith(snapshot)) return streamed;
  return streamed;
}

/** can this local turn be the backend message? (optimistic turns pair by text) */
function contentCompatible(turn: LiveTurn, message: ChatMessage): boolean {
  const a = message.content.trim();
  const b = turn.content.trim();
  if (turn.role === "user") return a === b;
  /* an empty placeholder may still be filling: only the streaming one is
     allowed to claim a message it has no text for yet */
  if (!b) return a.length === 0 || !!turn.streaming;
  return a.startsWith(b) || b.startsWith(a);
}

/** steps that belong to one assistant message, as live tool rows */
export function toolCallsFromMessage(
  message: ChatMessage,
  steps: StepRecord[],
  settled: boolean,
): LiveToolCall[] {
  const calls: LiveToolCall[] = [];
  /* newest step wins per call id; reverse once, not once per tool call */
  const stepsNewestFirst = [...steps].reverse();
  for (const call of message.toolCalls ?? []) {
    const step = stepsNewestFirst.find((s) => s.callId === call.id);
    const edits = editStatsFromCall(call.name, call.arguments, step?.output ?? "");
    const duration = durationFromStamps(step?.startedAt, step?.endedAt);
    const startedAtMs = stampMs(step?.startedAt);
    calls.push({
      id: call.id,
      tool: call.name,
      ...(step?.title ? { title: step.title } : {}),
      input: toolCallInput(
        step?.detail,
        argsText(call.name, call.arguments),
        argsText(call.name, step?.args),
      ),
      output: step?.output ?? "",
      status: step
        ? step.status === "error"
          ? "error"
          : step.status === "ok"
            ? "done"
            : "running"
        : settled
          ? "done"
          : "running",
      ...(duration !== undefined ? { durationMs: duration } : {}),
      ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      ...(edits && edits.length > 0 ? { edits } : {}),
    });
  }
  /* steps the message record does not carry (a blocked call still ran through
     the gate): keep them as their own honest lines */
  for (const step of steps) {
    if (step.messageId !== message.id) continue;
    if (step.callId && calls.some((c) => c.id === step.callId)) continue;
    const edits = editStatsFromCall(step.tool, step.args, step.output ?? "");
    const duration = durationFromStamps(step.startedAt, step.endedAt);
    const startedAtMs = stampMs(step.startedAt);
    calls.push({
      id: step.callId ?? step.id,
      tool: step.tool,
      title: step.title,
      input: toolCallInput(step.detail, argsText(step.tool, step.args)),
      output: step.output ?? step.error ?? "",
      status:
        step.status === "error" ? "error" : step.status === "ok" ? "done" : "running",
      ...(duration !== undefined ? { durationMs: duration } : {}),
      ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      ...(edits && edits.length > 0 ? { edits } : {}),
    });
  }
  return calls;
}

/** incoming rows win on identity; streamed/synthetic rows they don't know stay */
export function mergeToolCalls(
  existing: LiveToolCall[] | undefined,
  incoming: LiveToolCall[],
): LiveToolCall[] {
  const byId = new Map((existing ?? []).map((call) => [call.id, call]));
  const out: LiveToolCall[] = [];
  for (const call of incoming) {
    const old = byId.get(call.id);
    byId.delete(call.id);
    out.push(
      old
        ? {
            ...old,
            ...call,
            ...(call.title ?? old.title ? { title: call.title ?? old.title } : {}),
            /* a snapshot's "{}" must never hide a real summary the stream
               already showed */
            input: toolCallInput(call.input, old.input),
            output: call.output || old.output,
            status:
              call.status === "running" && old.status !== "running"
                ? old.status
                : call.status,
            durationMs:
              call.durationMs !== undefined && call.durationMs > 0
                ? call.durationMs
                : old.durationMs,
            startedAtMs: call.startedAtMs ?? old.startedAtMs,
          }
        : call,
    );
  }
  for (const leftover of byId.values()) out.push(leftover);
  return out;
}

/** Local optimistic ids carry these prefixes; anything else is a backend id. */
function isLocalTurnId(id: string): boolean {
  return id.startsWith("lu-") || id.startsWith("la-");
}

/** The backend message a turn mirrors, if it has one. Seeded turns use the
    backend id as their own id, so it is recovered even before a snapshot. */
function backendMessageId(turn: LiveTurn): string | undefined {
  if (turn.backendId) return turn.backendId;
  return isLocalTurnId(turn.id) ? undefined : turn.id;
}

/** one backend message as a fresh live turn */
function turnFromMessage(
  message: ChatMessage,
  steps: StepRecord[],
  settled: boolean,
  agentId: string,
): LiveTurn {
  const role = message.role === "user" ? ("user" as const) : ("agent" as const);
  return {
    id: message.id,
    backendId: message.id,
    role,
    ...(role === "agent" ? { agentId } : {}),
    content: message.content,
    ...(message.thinking ? { thinking: message.thinking } : {}),
    toolCalls: toolCallsFromMessage(message, steps, settled),
    startedAt: message.createdAt,
    durationMs: 0,
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    ...(message.steerPending ? { steerPending: true } : {}),
    ...(message.error && message.content.trim()
      ? { error: message.content.trim() }
      : {}),
  };
}

/**
 * Fold one task snapshot into the turn log.
 *
 * The log is the stream's own record, so the snapshot never replaces it:
 * turns are paired with their backend messages (by id when known, by role
 * and text otherwise), refreshed only where the snapshot is ahead of the
 * stream, and appended only past the newest known message so a rewind never
 * resurrects what it cut.
 */
function reconcileTurns(
  prev: LiveTurn[],
  task: Task,
  agentId: string,
): LiveTurn[] {
  const messages = task.messages.filter(
    (m) => !m.hidden && (m.role === "user" || m.role === "assistant"),
  );
  const byId = new Map(messages.map((m) => [m.id, m]));

  /* one deletion the log must honour: a pending steer whose backend
     message is gone was cancelled, and its queued card with it */
  const kept = prev.filter(
    (turn) => !(turn.steerPending && turn.backendId && !byId.has(turn.backendId)),
  );
  if (messages.length === 0) return kept.length === prev.length ? prev : kept;

  const next = kept.map((turn) => ({ ...turn }));
  const claimed = new Set<string>();

  /* 1. turns already identified (seeded turns carry the backend id itself) */
  for (const turn of next) {
    if (turn.backendId && byId.has(turn.backendId)) {
      claimed.add(turn.backendId);
    } else if (byId.has(turn.id)) {
      turn.backendId = turn.id;
      claimed.add(turn.id);
    }
  }

  /* 2. pair the rest in order: an optimistic turn claims the message it
        became, never one from an older exchange */
  let cursor = 0;
  for (const message of messages) {
    if (claimed.has(message.id)) continue;
    const wantRole = message.role === "user" ? "user" : "agent";
    let found = -1;
    for (let i = cursor; i < next.length; i++) {
      const turn = next[i]!;
      if (turn.backendId) continue;
      if (turn.role !== wantRole) continue;
      if (!contentCompatible(turn, message)) continue;
      found = i;
      break;
    }
    /* the answer can be rewritten at the end of a run (tripwire guard), so
       text alone may stop matching: the one streaming placeholder is still
       this message's home */
    if (found === -1 && wantRole === "agent") {
      for (let i = cursor; i < next.length; i++) {
        const turn = next[i]!;
        if (!turn.backendId && turn.role === "agent" && turn.streaming) {
          found = i;
          break;
        }
      }
    }
    if (found === -1) continue;
    next[found]!.backendId = message.id;
    claimed.add(message.id);
    cursor = found + 1;
  }

  /* 3. messages the log has never seen: append only those newer than the
        newest local turn, in backend order */
  const newestLocal = next.reduce((latest, turn) => {
    const at = Date.parse(turn.startedAt);
    return Number.isFinite(at) ? Math.max(latest, at) : latest;
  }, 0);
  const settled =
    task.status === "done" || task.status === "paused" || task.status === "error";
  for (const message of messages) {
    if (claimed.has(message.id)) continue;
    const at = Date.parse(message.createdAt);
    if (next.length > 0 && Number.isFinite(at) && at < newestLocal) continue;
    next.push(turnFromMessage(message, task.steps, settled, agentId));
    claimed.add(message.id);
  }

  /* 4. refresh every identified turn from the message it mirrors */
  for (const turn of next) {
    if (!turn.backendId) continue;
    const message = byId.get(turn.backendId);
    if (!message) continue;
    /* once the run is over the stored message is the final word (the output
       guard can rewrite it); mid-run keep whichever text is ahead */
    const final = settled && message.role === "assistant";
    turn.content =
      final && message.content
        ? message.content
        : mergeText(message.content, turn.content);
    if (message.thinking) {
      turn.thinking = final
        ? message.thinking
        : mergeText(message.thinking, turn.thinking ?? "");
    }
    turn.toolCalls = mergeToolCalls(
      turn.toolCalls,
      toolCallsFromMessage(message, task.steps, settled),
    );
    /* the steer queue is run state the snapshot owns: once delivered (or
       cancelled) the flag is gone and the turn rejoins the thread */
    if (message.steerPending) turn.steerPending = true;
    else delete turn.steerPending;
  }

  /* 5. the plan: one live checklist on the newest agent turn, unless the
        model emitted its own plan tool in that turn */
  const plan = task.plan ?? [];
  let lastAgent = -1;
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i]!.role === "agent") {
      lastAgent = i;
      break;
    }
  }
  if (lastAgent >= 0) {
    const turn = next[lastAgent]!;
    if (task.proof) turn.proof = task.proof;
    else delete turn.proof;
    const planId = `plan:${task.id}`;
    const calls = (turn.toolCalls ?? []).filter((c) => c.id !== planId);
    /* a todo.write call already renders as the plan card: never show two */
    const hasOwnPlan = calls.some((c) => c.tool === "todo.write");
    if (plan.length > 0 && !hasOwnPlan) {
      const planCall: LiveToolCall = {
        id: planId,
        tool: "todo.write",
        title: "Working plan",
        input: `${plan.filter((p) => p.status === "done").length}/${plan.length} steps`,
        output: `plan: Working plan\n${plan
          .map(
            (item, i) =>
              `step ${i + 1}: ${item.text.replace(/\s+/g, " ").trim()}`,
          )
          .join("\n")}`,
        status: settled ? "done" : "running",
        planFinished: plan.every((p) => p.status === "done"),
      };
      turn.toolCalls = [planCall, ...calls];
    } else {
      turn.toolCalls = calls;
    }
  }

  return next;
}

/* ——— the hook ——— */

export interface UseLiveSessionOptions {
  /** seeded turns from the session record (empty for a brand-new session) */
  initialTurns: LiveTurn[];
  /** the agent that owns the session (and answers first) */
  initialAgentId: string;
  /** seeded session usage — live turns accumulate on top */
  initialUsage: UsageSpan;
  /** a message to stream immediately on mount (the home composer draft) */
  autoSend?: string;
  /** files staged onto that first send (the home composer's attachments) */
  autoSendAttachments?: AttachmentMeta[];
  /** the backend task this session reads and writes (absent → new chat) */
  taskId?: string;
  /** stable key of this conversation in the local history, so a reopened
      transcript can find the backend task it belongs to */
  sessionKey?: string;
  /** the task is running right now: join it and show it live */
  follow?: boolean;
}

export interface UseLiveSession {
  /** the full turn log: seeded + live */
  turns: LiveTurn[];
  /** true while an agent reply is streaming in */
  isStreaming: boolean;
  /** agent that will answer the next send (switchable mid-thread) */
  agentId: string;
  setAgentId: (id: string) => void;
  /** true once any live turn has been appended to the log */
  hasLiveActivity: boolean;
  /** session usage: seeded span + live turns metered as they land */
  usage: UsageSpan;
  /** the backend task this conversation talks to, once known */
  taskId: string | null;
  /** artifacts the task produced (snapshots + artifact events), newest last */
  artifacts: Artifact[];
  /**
   * Sub-agent runs pushed by the backend for this session's task, oldest
   * first. Fed exclusively by `onSubagent` events — every record is a real
   * registry `SubagentRun`, never a client-derived worker state.
   */
  subagents: SubagentRun[];
  /** append a user turn + stream the agent reply */
  send: (text: string, attachments?: AttachmentMeta[], permissionMode?: PermissionMode) => void;
  /** re-send an edited user turn through editMessage (falls back to send) */
  sendEdited: (
    handoff: EditHandoff,
    text: string,
    attachments?: AttachmentMeta[],
    permissionMode?: PermissionMode,
  ) => void;
  /** abort the in-flight stream, keeping whatever arrived */
  stop: () => void;
  /** re-stream the last agent turn after a stream fault */
  retry: () => void;
  /** re-stream the last agent turn on demand (the Regenerate action) */
  regenerate: () => void;
  /** truncate the log at a user turn and hand it back for editing;
      returns null when the turn is gone or a stream is in flight */
  editTurn: (turnId: string) => EditHandoff | null;
}

/** where the next run goes: a fresh send, or an action on the existing task */
type StreamJob =
  | {
      kind: "send";
      history: HistoryItem[];
      attachments?: AttachmentMeta[];
      permissionMode?: PermissionMode;
    }
  | {
      kind: "task";
      action: BridgeTaskAction;
      permissionMode?: PermissionMode;
    }
  /* a run that was already going when this chat was opened */
  | { kind: "follow" };

export function useLiveSession(options: UseLiveSessionOptions): UseLiveSession {
  const { initialTurns, initialAgentId, initialUsage, autoSend, autoSendAttachments } =
    options;
  /* explicit task first, then the one this transcript was last linked to */
  const initialTaskId =
    options.taskId ??
    (options.sessionKey ? recallSessionTask(options.sessionKey) : null);
  const [taskId, setTaskId] = useState<string | null>(initialTaskId);
  const taskIdRef = useRef<string | null>(taskId);
  /* A recalled link can outlive its backend task (deleted/pruned while the
     app was closed): every send then dies with "Task not found" forever.
     Validate a recalled id once on mount; if the backend no longer has
     it, forget the link so the next send creates and rebinds a fresh
     task. Explicit prop ids are the caller's own wiring — left alone. */
  const recalledTaskId =
    !options.taskId && options.sessionKey && initialTaskId ? initialTaskId : null;
  useEffect(() => {
    if (!recalledTaskId || !options.sessionKey) return;
    let cancelled = false;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const forget = () => {
      if (cancelled) return;
      forgetSessionTask(options.sessionKey as string);
      if (taskIdRef.current === recalledTaskId) {
        taskIdRef.current = null;
        setTaskId(null);
      }
    };
    void api?.getTask?.(recalledTaskId).then(
      (task) => {
        if (!task) forget();
      },
      (error: unknown) => {
        if (error instanceof Error && /task not found/i.test(error.message)) forget();
      },
    );
    return () => {
      cancelled = true;
    };
    // once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [turns, setTurns] = useState<LiveTurn[]>(initialTurns);
  const [isStreaming, setIsStreaming] = useState(false);
  const [agentId, setAgentId] = useState(initialAgentId);
  const [hasLiveActivity, setHasLiveActivity] = useState(false);
  const [usage, setUsage] = useState<UsageSpan>(initialUsage);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [subagents, setSubagents] = useState<SubagentRun[]>([]);

  /* — refs: the stream loop reads fresh state without closure staleness — */

  const turnsRef = useRef<LiveTurn[]>(initialTurns);
  const usageRef = useRef<UsageSpan>(initialUsage);
  const agentRef = useRef(initialAgentId);
  const streamingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const artifactsRef = useRef(new Map<string, Artifact>());
  const subagentsRef = useRef(new Map<string, SubagentRun>());

  /* The single writer for the turn log. Computes from the ref (always
     current, even for many events inside one tick), then publishes. */
  const commit = useCallback(
    (updater: (prev: LiveTurn[]) => LiveTurn[]) => {
      const next = updater(turnsRef.current);
      turnsRef.current = next;
      setTurns(next);
    },
    [],
  );

  const patchTurn = useCallback(
    (id: string, patch: (turn: LiveTurn) => LiveTurn) => {
      commit((prev) => prev.map((t) => (t.id === id ? patch(t) : t)));
    },
    [commit],
  );

  /* Streamed text arrives in many small chunks; applying each one re-rendered
     the thread and re-parsed the growing answer's markdown. Text deltas are
     buffered per turn and applied once per animation frame (a 50ms timer when
     rAF is unavailable), and always flushed before anything that reads or
     ends the turn: task snapshots, done/error events, stop and settle. */
  const pendingStream = useRef<{
    turnId: string;
    content: string;
    thinking: string;
  } | null>(null);
  const streamFlush = useRef<{ handle: number; frame: boolean } | null>(null);

  const flushStream = useCallback(() => {
    const scheduled = streamFlush.current;
    if (scheduled) {
      streamFlush.current = null;
      if (scheduled.frame) cancelAnimationFrame(scheduled.handle);
      else clearTimeout(scheduled.handle);
    }
    const pending = pendingStream.current;
    pendingStream.current = null;
    if (!pending) return;
    const { turnId, content, thinking } = pending;
    if (!content && !thinking) return;
    patchTurn(turnId, (t) => ({
      ...t,
      ...(content ? { content: t.content + content } : {}),
      ...(thinking ? { thinking: (t.thinking ?? "") + thinking } : {}),
    }));
  }, [patchTurn]);

  const queueStream = useCallback(
    (turnId: string, text: { content?: string; thinking?: string }) => {
      if (pendingStream.current && pendingStream.current.turnId !== turnId) {
        flushStream();
      }
      const pending = (pendingStream.current ??= {
        turnId,
        content: "",
        thinking: "",
      });
      pending.content += text.content ?? "";
      pending.thinking += text.thinking ?? "";
      if (streamFlush.current) return;
      if (typeof requestAnimationFrame === "function") {
        streamFlush.current = {
          frame: true,
          handle: requestAnimationFrame(() => {
            streamFlush.current = null;
            flushStream();
          }),
        };
      } else {
        streamFlush.current = {
          frame: false,
          handle: setTimeout(() => {
            streamFlush.current = null;
            flushStream();
          }, 50) as unknown as number,
        };
      }
    },
    [flushStream],
  );

  const settleStreaming = useCallback(() => {
    flushStream();
    streamingRef.current = false;
    abortRef.current = null;
    setIsStreaming(false);
  }, [flushStream]);

  const adoptTaskId = useCallback(
    (id: string) => {
      taskIdRef.current = id;
      setTaskId(id);
      if (options.sessionKey) rememberSessionTask(options.sessionKey, id);
    },
    [options.sessionKey],
  );

  /** artifacts are append-only per task: newest row for an id wins */
  const mergeArtifacts = useCallback((list: Artifact[]) => {
    if (list.length === 0) return;
    const map = artifactsRef.current;
    let changed = false;
    for (const artifact of list) {
      const prev = map.get(artifact.id);
      if (
        !prev ||
        prev.relPath !== artifact.relPath ||
        prev.previewRelPath !== artifact.previewRelPath ||
        prev.name !== artifact.name
      ) {
        map.set(artifact.id, artifact);
        changed = true;
      }
    }
    if (changed) setArtifacts([...map.values()]);
  }, []);

  /** sub-agent runs become one live crew card on the newest agent turn */
  const applySubagent = useCallback(
    (run: SubagentRun) => {
      subagentsRef.current.set(run.id, run);
      const runs = [...subagentsRef.current.values()].sort(
        (a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id),
      );
      setSubagents(runs);
      const running = runs.some((r) => r.status === "running");
      const roles = new Map<string, number>();
      const lines = runs.map((r) => {
        const n = (roles.get(r.role) ?? 0) + 1;
        roles.set(r.role, n);
        const name = n === 1 ? r.role : `${r.role}-${n}`;
        const state =
          r.status === "completed"
            ? " (returned)"
            : r.status === "failed"
              ? " (failed)"
              : r.status === "cancelled"
                ? " (cancelled)"
                : "";
        const task = r.instruction.replace(/\s+/g, " ").trim();
        return `${name} → ${task}${state}`;
      });
      const starts = runs
        .map((r) => stampMs(r.startedAt))
        .filter((ms): ms is number => ms !== undefined);
      const ends = runs
        .map((r) => stampMs(r.endedAt))
        .filter((ms): ms is number => ms !== undefined);
      const startedAtMs = starts.length > 0 ? Math.min(...starts) : undefined;
      const durationMs =
        !running && starts.length > 0 && ends.length > 0
          ? Math.max(0, Math.max(...ends) - Math.min(...starts))
          : undefined;
      const call: LiveToolCall = {
        id: `subagents:${run.taskId}`,
        tool: "subagents.dispatch",
        title: "Sub-agent crew",
        /* the real registry records — the card renders these, not the
           text lines below (kept only as the call's human-readable output) */
        subagentRuns: runs,
        input: `${runs.length} sub-agent${runs.length === 1 ? "" : "s"} dispatched`,
        output: [
          ...lines,
          `${runs.filter((r) => r.status !== "running").length} of ${runs.length} sub-agents returned`,
        ].join("\n"),
        status: running ? "running" : "done",
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      };
      commit((prev) => {
        let idx = -1;
        for (let i = prev.length - 1; i >= 0; i--) {
          if (prev[i]!.role === "agent") {
            idx = i;
            break;
          }
        }
        if (idx === -1) return prev;
        return prev.map((turn, i) =>
          i === idx
            ? {
                ...turn,
                toolCalls: [
                  call,
                  ...(turn.toolCalls ?? []).filter((c) => c.id !== call.id),
                ],
              }
            : turn,
        );
      });
    },
    [commit],
  );

  const applyTask = useCallback(
    (task: Task) => {
      /* a snapshot may be ahead of the buffered text: flush first so the
         merge below sees (and never duplicates) what already streamed */
      flushStream();
      mergeArtifacts(task.artifacts);
      commit((prev) => reconcileTurns(prev, task, agentRef.current));
    },
    [commit, flushStream, mergeArtifacts],
  );

  /* Keep the open session in sync with its backend task even when this view
     is not driving the stream: a run continuing in the background after the
     session was left, and the proof of work attached once a finished turn is
     verified, both arrive as task snapshots. */
  useEffect(() => {
    if (!taskId) return;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (typeof api?.onTaskEvent !== "function") return;
    return api.onTaskEvent((event) => {
      if (event.type === "task" && event.task?.id === taskId) {
        applyTask(event.task);
        if (event.task.status === "running" || event.task.status === "waiting") {
          setHasLiveActivity(true);
        }
      }
    });
  }, [taskId, applyTask]);

  /* ——— the stream runner (one turn, from launch to settle) ——— */

  const runStream = useCallback(
    async (agentTurnId: string, job: StreamJob, startedAt: number) => {
      const controller = new AbortController();
      abortRef.current = controller;
      streamingRef.current = true;
      setIsStreaming(true);

      /* per-stream scratch: thinking clock + completion flags */
      let thinkingStartedAt = 0;
      let finished = false;
      let failed = false;

      /** maps one stream event onto the streaming agent turn */
      const handle = (event: ChatStreamEvent) => {
        switch (event.type) {
          case "note":
            patchTurn(agentTurnId, (t) => ({
              ...t,
              notes: [...(t.notes ?? []), event.text],
            }));
            break;

          case "thinking_start":
            if (!thinkingStartedAt) thinkingStartedAt = Date.now();
            break;

          case "thinking_delta":
            queueStream(agentTurnId, { thinking: event.text });
            break;

          case "thinking_end":
            if (thinkingStartedAt) {
              const span = Date.now() - thinkingStartedAt;
              thinkingStartedAt = 0;
              patchTurn(agentTurnId, (t) => ({
                ...t,
                thinkingMs: (t.thinkingMs ?? 0) + span,
              }));
            }
            break;

          case "tool_start":
            patchTurn(agentTurnId, (t) => ({
              ...t,
              toolCalls: [
                ...(t.toolCalls ?? []),
                {
                  id: event.id,
                  tool: event.tool,
                  title: event.title,
                  input: toolCallInput(event.input),
                  output: "",
                  status: "running",
                  startedAtMs: Date.now(),
                },
              ],
            }));
            break;

          case "tool_end":
            patchTurn(agentTurnId, (t) => ({
              ...t,
              toolCalls: (t.toolCalls ?? []).map((c) => {
                if (c.id !== event.id) return c;
                /* the event's own span when it has one; otherwise the real
                   wall clock since the start row arrived. A 0 is "unknown",
                   never "took no time" for a call that ran for seconds. */
                const measured =
                  event.durationMs > 0
                    ? event.durationMs
                    : c.startedAtMs !== undefined
                      ? Math.max(0, Date.now() - c.startedAtMs)
                      : undefined;
                return {
                  ...c,
                  status: event.status,
                  output: event.output,
                  ...(measured !== undefined && measured > 0
                    ? { durationMs: measured }
                    : {}),
                };
              }),
            }));
            break;

          case "delta":
            queueStream(agentTurnId, { content: event.text });
            break;

          case "done":
            /* the turn settles now: land the buffered text first so the
               answer is complete before it stops counting as streaming */
            flushStream();
            finished = true;
            patchTurn(agentTurnId, (t) => ({
              ...t,
              streaming: false,
              /* 0 tokens means the turn's own usage was unavailable: show
                 nothing rather than a wrong number */
              ...(event.usage.tokens > 0
                ? { tokens: { input: 0, output: event.usage.tokens } }
                : {}),
              model: event.usage.model,
              /* joined halfway: the wire only timed our part of it */
              durationMs:
                job.kind === "follow"
                  ? Math.max(0, Date.now() - startedAt)
                  : event.usage.latencyMs,
            }));
            if (event.usage.tokens > 0) {
              const next = {
                ...usageRef.current,
                outputTokens:
                  usageRef.current.outputTokens + event.usage.tokens,
              };
              usageRef.current = next;
              setUsage(next);
            }
            break;

          case "error":
            flushStream();
            failed = true;
            patchTurn(agentTurnId, (t) => ({
              ...t,
              streaming: false,
              error: event.message,
            }));
            break;
        }
      };

      const handlers: BridgeChatHandlers = {
        onEvent: handle,
        onTaskId: adoptTaskId,
        onTask: applyTask,
        onSubagent: applySubagent,
        onArtifact: (artifact) => mergeArtifacts([artifact]),
        onPaused: () => {
          finished = true;
          flushStream();
          patchTurn(agentTurnId, (t) =>
            t.streaming ? { ...t, streaming: false } : t,
          );
        },
        signal: controller.signal,
      };

      try {
        if (job.kind === "send") {
          await streamChatViaBridge(
            {
              agentId: agentRef.current,
              messages: job.history,
              /* this module always knows which conversation it is in: never
                 continue whichever task happens to be ambient */
              fresh: true,
              ...(taskIdRef.current ? { taskId: taskIdRef.current } : {}),
              ...(job.attachments && job.attachments.length > 0
                ? { attachments: job.attachments }
                : {}),
              ...(job.permissionMode ? { permissionMode: job.permissionMode } : {}),
            },
            handlers,
          );
        } else {
          if (!taskIdRef.current) {
            if (job.kind === "follow") return;
            finished = true;
            patchTurn(agentTurnId, (t) => ({
              ...t,
              streaming: false,
              error: "This conversation is not linked to a backend task.",
            }));
            return;
          }
          if (job.kind === "follow") {
            await followTaskViaBridge(taskIdRef.current, handlers);
          } else await runTaskViaBridge(
            {
              taskId: taskIdRef.current,
              action: job.action,
              ...(job.permissionMode ? { permissionMode: job.permissionMode } : {}),
            },
            handlers,
          );
        }

        /* the stream closed without a done event — finalize gracefully,
           and say so: the wire dropped, the partial stays honest */
        if (!finished && !failed) {
          const target = turnsRef.current.find((t) => t.id === agentTurnId);
          if (target?.streaming) {
            patchTurn(agentTurnId, (t) => ({
              ...t,
              streaming: false,
              stopKind: "wire",
              durationMs: Date.now() - startedAt,
            }));
          }
        }
      } catch (err) {
        /* the person walked away and the run goes on: nothing ended here */
        if (controller.signal.reason === LEFT_CHAT) return;
        /* whatever text was buffered still belongs to the partial turn */
        flushStream();
        if (
          err instanceof DOMException &&
          err.name === "AbortError"
        ) {
          /* the operator stopped the stream — keep the partial turn, and
             mark it stopped-by-you so the footer can say so */
          patchTurn(agentTurnId, (t) =>
            t.streaming
              ? {
                  ...t,
                  streaming: false,
                  stopKind: "user",
                  durationMs: Date.now() - startedAt,
                }
              : t,
          );
        } else {
          const message =
            err instanceof Error
              ? err.message
              : "the agent stream dropped unexpectedly";
          patchTurn(agentTurnId, (t) => ({
            ...t,
            streaming: false,
            error: message,
          }));
        }
      } finally {
        /* a newer stream may own the log by now */
        if (abortRef.current === controller) settleStreaming();
      }
    },
    [adoptTaskId, applySubagent, applyTask, flushStream, mergeArtifacts, patchTurn, queueStream, settleStreaming],
  );

  /* ——— send ——— */

  const send = useCallback(
    (text: string, attachments?: AttachmentMeta[], permissionMode?: PermissionMode) => {
      const trimmed = text.trim();
      if (!trimmed || streamingRef.current) return;

      const nowIso = new Date().toISOString();
      const userTurn: LiveTurn = {
        id: nextTurnId("lu"),
        role: "user",
        content: trimmed,
        startedAt: nowIso,
        durationMs: 0,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      };
      const agentTurn: LiveTurn = {
        id: nextTurnId("la"),
        role: "agent",
        agentId: agentRef.current,
        content: "",
        notes: [],
        toolCalls: [],
        startedAt: nowIso,
        durationMs: 0,
        streaming: true,
      };

      /* the route sees the whole visible log, newest user turn included */
      const history = historyFrom([...turnsRef.current, userTurn]);

      commit((prev) => [...prev, userTurn, agentTurn]);
      setHasLiveActivity(true);
      void runStream(
        agentTurn.id,
        {
          kind: "send",
          history,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          ...(permissionMode ? { permissionMode } : {}),
        },
        Date.now(),
      );
    },
    [commit, runStream],
  );

  /* ——— edit-and-resend, through the task's own editMessage ———
     editTurn truncates the log at the chosen user turn and hands everything
     the re-send needs back to the composer. sendEdited puts that turn back
     (with its new words) and runs the edit on the backend task, which cuts
     the conversation after it and answers again. On an unlinked history turn
     (no backend id) it falls back to an ordinary send. */

  const sendEdited = useCallback(
    (
      handoff: EditHandoff,
      text: string,
      attachments?: AttachmentMeta[],
      permissionMode?: PermissionMode,
    ) => {
      const trimmed = text.trim();
      if (!trimmed || streamingRef.current) return;

      const files =
        attachments && attachments.length > 0 ? attachments : handoff.attachments;
      const nowIso = new Date().toISOString();
      const userTurn: LiveTurn = {
        id: handoff.turnId,
        role: "user",
        content: trimmed,
        startedAt: nowIso,
        durationMs: 0,
        ...(handoff.backendId ? { backendId: handoff.backendId } : {}),
        ...(files && files.length > 0 ? { attachments: files } : {}),
      };
      const agentTurn: LiveTurn = {
        id: nextTurnId("la"),
        role: "agent",
        agentId: agentRef.current,
        content: "",
        notes: [],
        toolCalls: [],
        startedAt: nowIso,
        durationMs: 0,
        streaming: true,
      };
      const canEdit = !!taskIdRef.current && !!handoff.backendId;
      const history = historyFrom([...turnsRef.current, userTurn]);

      commit((prev) => [...prev, userTurn, agentTurn]);
      setHasLiveActivity(true);

      if (canEdit) {
        void runStream(
          agentTurn.id,
          {
            kind: "task",
            action: {
              kind: "edit",
              messageId: handoff.backendId!,
              content: trimmed,
            },
            ...(permissionMode ? { permissionMode } : {}),
          },
          Date.now(),
        );
      } else if (taskIdRef.current) {
        /* the task exists but this turn has no backend message to edit:
           sending would append a second copy of the user message, so say
           what is missing instead */
        patchTurn(agentTurn.id, (t) => ({
          ...t,
          streaming: false,
          error:
            "This turn isn't linked to a backend message, so it can't be edited in place.",
        }));
      } else {
        void runStream(
          agentTurn.id,
          {
            kind: "send",
            history,
            ...(files && files.length > 0 ? { attachments: files } : {}),
            ...(permissionMode ? { permissionMode } : {}),
          },
          Date.now(),
        );
      }
    },
    [commit, patchTurn, runStream],
  );

  /* ——— retry (after a stream fault) and regenerate (on demand) ———
     Both drop the last agent turn and run the task's real retry: the backend
     cuts the old answer and answers the same question again, so no second
     user message is appended. One fresh agent turn replaces the old — the
     thread stays linear. */

  const rerunLastAgentTurn = useCallback(
    (requireFault: boolean) => {
      if (streamingRef.current) return;

      const list = turnsRef.current;
      let lastAgentIdx = -1;
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i]!.role === "agent") {
          lastAgentIdx = i;
          break;
        }
      }
      if (lastAgentIdx === -1) return;
      const target = list[lastAgentIdx]!;
      if (requireFault && !target.error) return;

      /* no backend task (a reopened local transcript): say so instead of
         replaying the user message into an unrelated ambient task */
      if (!taskIdRef.current) {
        patchTurn(target.id, (t) => ({
          ...t,
          error:
            "This conversation is not linked to a backend task, so it cannot be retried.",
        }));
        return;
      }

      /* drop the old turn and everything after it, then re-run */
      const kept = list.slice(0, lastAgentIdx);
      const agentTurn: LiveTurn = {
        id: nextTurnId("la"),
        role: "agent",
        agentId: agentRef.current,
        content: "",
        notes: [],
        toolCalls: [],
        startedAt: new Date().toISOString(),
        durationMs: 0,
        streaming: true,
      };

      commit(() => [...kept, agentTurn]);
      void runStream(
        agentTurn.id,
        { kind: "task", action: { kind: "retry" } },
        Date.now(),
      );
    },
    [commit, patchTurn, runStream],
  );

  const retry = useCallback(
    () => rerunLastAgentTurn(true),
    [rerunLastAgentTurn],
  );

  const regenerate = useCallback(
    () => rerunLastAgentTurn(false),
    [rerunLastAgentTurn],
  );

  /* ——— edit-and-resend handoff — the truncation half (see sendEdited) ——— */

  const editTurn = useCallback(
    (turnId: string): EditHandoff | null => {
      if (streamingRef.current) return null;

      const list = turnsRef.current;
      const idx = list.findIndex(
        (t) => t.id === turnId && t.role === "user",
      );
      if (idx === -1) return null;

      const turn = list[idx]!;
      const messageId = backendMessageId(turn);
      commit(() => list.slice(0, idx));
      setHasLiveActivity(true);
      return {
        turnId,
        text: turn.content,
        ...(messageId ? { backendId: messageId } : {}),
        ...(turn.attachments ? { attachments: turn.attachments } : {}),
      };
    },
    [commit],
  );

  /* ——— stop ——— */

  const stop = useCallback(() => {
    const id = taskIdRef.current;
    if (id) {
      const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
      void api?.stopTask?.(id).catch(() => undefined);
    }
    abortRef.current?.abort();
  }, []);

  /* leaving mid-run only stops listening. The agent keeps working, Live and
     the sidebar keep showing it, and opening the chat again joins it. Only
     Stop stops it. */
  useEffect(() => {
    return () => {
      flushStream();
      abortRef.current?.abort(LEFT_CHAT);
    };
  }, [flushStream]);

  /* ——— joining a run that was already going ——— */

  const follow = options.follow ?? false;
  useEffect(() => {
    if (!follow || streamingRef.current) return;
    const log = turnsRef.current;
    const asked = log.findLastIndex((t) => t.role === "user" && !t.steerPending);
    const answering = log.findLast((t, i) => i > asked && t.role === "agent");
    const since = Date.parse(log[asked]?.startedAt ?? "") || Date.now();
    const id = answering?.id ?? nextTurnId("la");
    if (answering) {
      patchTurn(id, (t) => ({ ...t, streaming: true }));
    } else {
      commit((prev) => [
        ...prev,
        {
          id,
          role: "agent",
          agentId: agentRef.current,
          content: "",
          notes: [],
          toolCalls: [],
          startedAt: new Date(since).toISOString(),
          durationMs: 0,
          streaming: true,
        },
      ]);
    }
    setHasLiveActivity(true);
    void runStream(id, { kind: "follow" }, since);
  }, [follow, commit, patchTurn, runStream]);

  /* ——— agent switching (the composer's agent chip) ——— */

  const switchAgent = useCallback((id: string) => {
    agentRef.current = id;
    setAgentId(id);
  }, []);

  /* ——— auto-send: the home composer's draft, streamed on mount ——— */

  const autoSentRef = useRef(false);
  useEffect(() => {
    if (!autoSend || autoSentRef.current) return;
    autoSentRef.current = true;
    send(autoSend, autoSendAttachments);
  }, [autoSend, autoSendAttachments, send]);

  return {
    turns,
    isStreaming,
    agentId,
    setAgentId: switchAgent,
    hasLiveActivity,
    usage,
    taskId,
    artifacts,
    subagents,
    send,
    sendEdited,
    stop,
    retry,
    regenerate,
    editTurn,
  };
}
