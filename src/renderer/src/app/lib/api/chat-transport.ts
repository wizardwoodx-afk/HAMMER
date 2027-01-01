"use client";

/* ============================================================================
   SELFIMPULSE — Chat transport over the desktop bridge
   ----------------------------------------------------------------------------
   The refit UI was written for a Next server with an /api/chat SSE route.
   In the Electron app that route does not exist: the real conversation
   backend is the main process (agent runtime + store), reached through
   window.selfimpulse:
     createTask()  → a real task in the workspace
     sendMessage() → runs the agent turn
     onTaskEvent() → delta / thinking / status / task events streamed back
   This module owns that translation and nothing else: it maps TaskEvent onto
   the UI's ChatStreamEvent vocabulary so both chat surfaces (the home/chat
   client and the session module) keep their existing renderers untouched.

   TaskEvent carries more than text: full `task` snapshots (messages with
   their tool calls, steps, plan, artifacts), `artifact` rows and `subagent`
   runs. Those are handed to whoever subscribed through the structured
   handlers below instead of being flattened into the text vocabulary.
   ========================================================================= */

import type { ChatStreamEvent } from "@/lib/types";
import type {
  Artifact,
  AttachmentRef,
  PermissionMode,
  SubagentRun,
  Task,
  TaskEvent,
} from "@shared/types";
import { useSelfImpulse } from "@/lib/stores/os-store";

/** where the ambient chat conversation lives between turns */
const TASK_KEY = "selfimpulse.chat.taskId";

/** per-session link to the backend task it talks to: a reopened transcript
    must continue its own conversation, never whichever one is ambient */
const SESSION_TASK_PREFIX = "selfimpulse.chat.task.";

export function rememberSessionTask(sessionKey: string, taskId: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(`${SESSION_TASK_PREFIX}${sessionKey}`, taskId);
  } catch {
    /* storage unavailable in this profile */
  }
}

export function recallSessionTask(sessionKey: string): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(`${SESSION_TASK_PREFIX}${sessionKey}`);
  } catch {
    return null;
  }
}

/** Drop a session→task link (the backend task no longer exists). */
export function forgetSessionTask(sessionKey: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(`${SESSION_TASK_PREFIX}${sessionKey}`);
  } catch {
    /* storage unavailable in this profile */
  }
}

export interface BridgeChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface BridgeChatRequest {
  /** agent that answers the turn (legacy id when no roster agent matches) */
  agentId: string;
  messages: BridgeChatMessage[];
  /** continue an existing backend task (a session opened from the list) */
  taskId?: string;
  /** files staged by the composer, already written to disk */
  attachments?: AttachmentRef[];
  /** the session's permission law, applied to the task this turn runs on */
  permissionMode?: PermissionMode;
  /** never continue the ambient conversation: this turn starts its own task
      (the session module always knows which conversation it belongs to) */
  fresh?: boolean;
}

/** What to run on an existing task instead of sending a new message. */
export type BridgeTaskAction =
  | { kind: "retry" }
  | { kind: "redo" }
  | { kind: "resume" }
  | { kind: "edit"; messageId: string; content: string };

export interface BridgeTaskRequest {
  taskId: string;
  action: BridgeTaskAction;
  /** reapplied before the run when the operator changed the pill */
  permissionMode?: PermissionMode;
}

export interface BridgeChatHandlers {
  onEvent: (event: ChatStreamEvent) => void;
  /** the authoritative task snapshot: messages, steps, plan, artifacts */
  onTask?: (task: Task) => void;
  /** one sub-agent run update belonging to this task */
  onSubagent?: (run: SubagentRun) => void;
  /** one artifact this task produced */
  onArtifact?: (artifact: Artifact) => void;
  /** the backend task this turn runs on, once resolved or created */
  onTaskId?: (taskId: string) => void;
  /**
   * The run settled paused (stopped, superseded, hands-off budget) instead of
   * done. A note carrying the reason has already been sent through onEvent.
   */
  onPaused?: (reason?: string) => void;
  signal?: AbortSignal;
}

/** Abort reason for "the person left the chat": the window stops listening and
    the run goes on. Any other abort is a stop, and stops the backend too. */
export const LEFT_CHAT = "left-chat";

type Bridge = NonNullable<typeof window.selfimpulse>;

function bridge(): Bridge | undefined {
  return typeof window !== "undefined" ? window.selfimpulse : undefined;
}

/** Clear the persisted ambient chat task so the next message starts fresh. */
export function clearAmbientChatTask(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(TASK_KEY);
  } catch {
    /* ignore storage failures */
  }
}

/** True when this window actually carries the desktop bridge. */
export function hasDesktopBridge(): boolean {
  const api = bridge();
  return (
    typeof api?.createTask === "function" &&
    typeof api?.sendMessage === "function" &&
    typeof api?.onTaskEvent === "function"
  );
}

function titleFrom(text: string): string {
  const line = text.split("\n").find((l) => l.trim().length > 0) ?? "New chat";
  return line.length > 52 ? `${line.slice(0, 52).trimEnd()}…` : line.trim();
}

/** Resolve the task a turn belongs to: explicit, remembered, or a new one. */
async function resolveTaskId(
  api: Bridge,
  first: BridgeChatMessage,
  explicit?: string,
  permissionMode?: PermissionMode,
  fresh?: boolean,
  agentId?: string,
): Promise<string> {
  if (explicit) {
    /* the permission law is a task property: a session opened from the list
       still honors the pill the composer shows */
    if (permissionMode) {
      await api.updateTask({ taskId: explicit, permissionMode }).catch(() => undefined);
    }
    return explicit;
  }

  if (!fresh) {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(TASK_KEY);
    } catch {
      /* storage unavailable in this profile */
    }
    if (stored) {
      let existing: Task | null;
      try {
        existing = await api.getTask(stored);
      } catch (error) {
        /* Unreadable is not missing: creating a task here would silently fork
           the stored conversation into a new one. Fail where the surface can
           show it, with a way forward. */
        const reason =
          error instanceof Error && error.message ? error.message : "the task store did not answer";
        throw new Error(
          `Could not reopen the previous conversation (${reason}). Retry, or start a new chat to begin a separate conversation.`,
          { cause: error },
        );
      }
      if (existing) return stored;
      /* the task really is gone: drop the stale link before starting over */
      clearAmbientChatTask();
    }
  }

  const text = first.content.trim();
  /* The composer's route is what this task runs as: the chosen mode, the
     chosen provider/model (when one was picked) and the permission law. The
     store is read here, at the one place a task is born, so every surface
     that sends through the bridge creates the same honest task. Only a
     `fresh` turn (the OS composers) claims that route — the ambient chat
     client keeps its own defaults instead of inheriting another surface's
     choice. */
  const route = fresh ? useSelfImpulse.getState() : null;
  const routeModel = route?.composerModel ?? null;
  const effectivePermission: PermissionMode =
    permissionMode ??
    (route?.composerPermission === "auto"
      ? "auto"
      : route?.composerPermission === "read"
        ? "plan"
        : route?.composerPermission === "full"
          ? "skip"
          : "manual");
  const task = await api.createTask({
    title: titleFrom(text),
    objective: text,
    mode: route?.composerMode ?? "chat",
    permissionMode: effectivePermission,
    ...(agentId?.trim() ? { agentId: agentId.trim() } : {}),
    ...(routeModel
      ? { providerId: routeModel.providerId, model: routeModel.model }
      : {}),
  });
  /* the task now carries the route: publish it so the composer shows the
     real mode and model instead of the pre-send guess */
  useSelfImpulse.getState().setActiveTask({
    id: task.id,
    mode: task.mode,
    providerId: task.providerId ?? null,
    model: task.model ?? null,
  });
  try {
    localStorage.setItem(TASK_KEY, task.id);
  } catch {
    /* private profile without storage — the task still runs */
  }
  return task.id;
}

/**
 * Subscribe to one task's events and drive it to a settle. `start` is the
 * bridge call that begins the run (a send, a retry, an edit…); the promise
 * resolves when the task finishes or pauses, and rejects with an AbortError
 * when the caller aborts.
 */
async function driveTask(
  api: Bridge,
  taskId: string,
  handlers: BridgeChatHandlers,
  start: () => Promise<unknown>,
  /** joining a run already under way: nothing is started, and the running
      token total says nothing about this turn alone */
  joining = false,
): Promise<void> {
  const { onEvent, onTask, onSubagent, onArtifact, onPaused, signal } = handlers;
  const startedAt = Date.now();

  /* The task's usage is cumulative across every turn it ever ran. Capture the
     total before this turn so the done event can report the turn's own tokens
     as the difference instead of pretending the running total was output. */
  const baseline = await api.getTask(taskId).catch(() => null);
  /* the task is the truth for the composer's route: publish what it really
     holds (a session reopened from history may have no other link to it) */
  if (baseline) {
    useSelfImpulse.getState().setActiveTask({
      id: baseline.id,
      mode: baseline.mode,
      providerId: baseline.providerId ?? null,
      model: baseline.model ?? null,
    });
  }
  /* a task that never ran has no usage yet: zero is its honest baseline.
     Only a task we could not read at all leaves the delta unknown. */
  const baselineTotal = baseline && !joining ? (baseline.usage?.total ?? 0) : null;
  /* The provenance receipt names the model that answered. When the task never
     stored one there is no model to name: the empty label is omitted by the
     receipt. The product id is never a stand-in - it is the app, not a model. */
  const fallbackModel = baseline?.model ?? "";

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let thinking = false;
    let off: (() => void) | undefined;
    /* the bridge call may stop a previous run before starting this one (its
       paused snapshot arrives first): settle decisions wait until the call
       that owns this turn has actually returned */
    let armed = false;
    let pendingSettle: "done" | "paused" | "error" | null = null;

    const detach = () => {
      off?.();
      off = undefined;
      signal?.removeEventListener("abort", onAbort);
    };

    const settle = (fn: () => void) => {
      if (finished) return;
      finished = true;
      detach();
      fn();
    };

    /** thinking is a span, not a flag: every path out of it says so */
    const endThinking = () => {
      if (!thinking) return;
      thinking = false;
      onEvent({ type: "thinking_end" });
    };

    const fail = (message: string) => {
      settle(() => {
        endThinking();
        onEvent({ type: "error", message });
        resolve();
      });
    };

    const settlePaused = (reason?: string) => {
      settle(() => {
        endThinking();
        onEvent({
          type: "note",
          text: reason ? `Run paused: ${reason}` : "Run paused.",
        });
        onPaused?.(reason);
        resolve();
      });
    };

    /**
     * A task event says where the run *was*; the store says where it *is*.
     * Reading it again filters out the stale `paused` snapshot the runtime
     * publishes when a new message stops the previous run in the same call.
     */
    const settleFromTask = async (hint: "done" | "paused" | "error") => {
      if (finished) return;
      const task = await api.getTask(taskId).catch(() => null);
      if (finished) return;
      const status = task?.status ?? hint;
      if (status === "running" || status === "waiting" || status === "draft") return;
      endThinking();
      if (status === "paused") {
        settlePaused(task?.stop?.reason ?? task?.error);
        return;
      }
      if (status === "error") {
        fail(task?.error ?? "The agent run failed.");
        return;
      }
      const total = task?.usage?.total;
      /* no baseline (or no usage yet) → report nothing rather than a wrong
         number; the renderer treats 0 tokens as unavailable */
      const tokens =
        baselineTotal !== null && typeof total === "number"
          ? Math.max(0, total - baselineTotal)
          : 0;
      settle(() => {
        onEvent({
          type: "done",
          usage: {
            tokens,
            latencyMs: Date.now() - startedAt,
            model: task?.model ?? fallbackModel,
          },
        });
        resolve();
      });
    };

    const requestSettle = (hint: "done" | "paused" | "error") => {
      if (!armed) {
        pendingSettle = hint;
        return;
      }
      void settleFromTask(hint);
    };

    const onAbort = () => {
      if (finished) return;
      finished = true;
      endThinking();
      detach();
      if (signal?.reason !== LEFT_CHAT) {
        void api.stopTask(taskId).catch(() => undefined);
      }
      reject(new DOMException("Aborted", "AbortError"));
    };

    const handle = (event: TaskEvent) => {
      if (finished) return;
      switch (event.type) {
        case "delta":
          if (event.taskId !== taskId) return;
          /* the visible answer begins where the reasoning ends */
          endThinking();
          onEvent({ type: "delta", text: event.delta });
          break;
        case "thinking":
          if (event.taskId !== taskId) return;
          if (!thinking) {
            thinking = true;
            onEvent({ type: "thinking_start" });
          }
          onEvent({ type: "thinking_delta", text: event.delta });
          break;
        case "status":
          if (event.taskId !== taskId) return;
          /* waiting is not an ending: the run parks on an approval and the
             stream must stay open to carry its continuation */
          if (
            event.status === "done" ||
            event.status === "paused" ||
            event.status === "error"
          ) {
            requestSettle(event.status);
          }
          break;
        case "task":
          if (event.task.id !== taskId) return;
          onTask?.(event.task);
          if (
            event.task.status === "done" ||
            event.task.status === "paused" ||
            event.task.status === "error"
          ) {
            requestSettle(event.task.status);
          }
          break;
        case "artifact":
          if (event.taskId !== taskId) return;
          onArtifact?.(event.artifact);
          break;
        case "subagent":
          if (event.run.taskId !== taskId) return;
          onSubagent?.(event.run);
          break;
        case "toast":
          if (!event.taskId || event.taskId !== taskId) return;
          onEvent({ type: "note", text: event.message });
          break;
        default:
          break;
      }
    };

    if (signal?.aborted) {
      /* left before the message was handed over: it was sent, so it goes */
      if (signal.reason === LEFT_CHAT) {
        void Promise.resolve().then(start).catch(() => undefined);
      }
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort);
    off = api.onTaskEvent(handle);

    /* Defer start() into the promise chain: a SYNCHRONOUS throw from start
     * (e.g. a missing bridge method on a skewed preload) must go through
     * the same fail() path that detaches the listeners — calling it
     * directly leaked the task-event + abort subscriptions on every
     * failed retry/edit. */
    void Promise.resolve()
      .then(start)
      .then(() => {
        armed = true;
        if (joining) {
          /* it may have ended between the read and the subscription */
          void settleFromTask(pendingSettle ?? "done");
        } else if (pendingSettle) {
          const hint = pendingSettle;
          pendingSettle = null;
          void settleFromTask(hint);
        }
      })
      .catch((err: unknown) => {
        fail(err instanceof Error ? err.message : "The agent link failed.");
      });
  });
}

/**
 * Stream one agent turn through the bridge, reporting ChatStreamEvents.
 * Resolves when the turn settles (done or paused); rejects with an
 * AbortError when the caller aborts.
 */
export async function streamChatViaBridge(
  req: BridgeChatRequest,
  handlers: BridgeChatHandlers,
): Promise<void> {
  const api = bridge();
  if (!api?.createTask || !api?.sendMessage || !api?.onTaskEvent) {
    throw new Error("The desktop bridge is unavailable in this window.");
  }

  const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
  if (!lastUser || !lastUser.content.trim()) {
    throw new Error("Nothing to send.");
  }

  const taskId = await resolveTaskId(
    api,
    lastUser,
    req.taskId,
    req.permissionMode,
    req.fresh,
    req.agentId,
  );
  handlers.onTaskId?.(taskId);

  await driveTask(api, taskId, handlers, () =>
    api.sendMessage({
      taskId,
      text: lastUser.content,
      ...(req.agentId?.trim() ? { agentId: req.agentId.trim() } : {}),
      ...(req.attachments && req.attachments.length > 0
        ? { attachments: req.attachments }
        : {}),
    }),
  );
}

/** Listen to a run that is already under way. Starts and changes nothing. */
export async function followTaskViaBridge(
  taskId: string,
  handlers: BridgeChatHandlers,
): Promise<void> {
  const api = bridge();
  if (!api?.onTaskEvent) {
    throw new Error("The desktop bridge is unavailable in this window.");
  }
  await driveTask(
    api,
    taskId,
    handlers,
    async () => {
      const task = await api.getTask(taskId);
      if (task) handlers.onTask?.(task);
    },
    true,
  );
}

/**
 * Continue an existing task through a real run action (retry the last
 * answer, edit one message, redo a cut turn, resume) instead of appending a
 * duplicate user message with sendMessage.
 */
export async function runTaskViaBridge(
  req: BridgeTaskRequest,
  handlers: BridgeChatHandlers,
): Promise<void> {
  const api = bridge();
  if (!api?.onTaskEvent) {
    throw new Error("The desktop bridge is unavailable in this window.");
  }
  const { taskId, action, permissionMode } = req;

  /* Guard the action method BEFORE driveTask subscribes anything: on a
   * skewed/older preload these may be missing, and discovering that after
   * subscribing leaked the listeners (driveTask now also survives a
   * synchronous throw, but refusing up front is cleaner). */
  const requiredMethod =
    action.kind === "retry"
      ? "retryTask"
      : action.kind === "redo"
        ? "redoTurn"
        : action.kind === "resume"
          ? "resumeTask"
          : "editMessage";
  if (typeof api[requiredMethod] !== "function") {
    throw new Error(`This build does not expose ${requiredMethod}; update the app to use task actions.`);
  }

  if (permissionMode) {
    await api.updateTask({ taskId, permissionMode }).catch(() => undefined);
  }

  await driveTask(api, taskId, handlers, () => {
    switch (action.kind) {
      case "retry":
        return api.retryTask(taskId);
      case "redo":
        return api.redoTurn(taskId);
      case "resume":
        return api.resumeTask(taskId);
      case "edit":
        return api.editMessage({
          taskId,
          messageId: action.messageId,
          content: action.content,
        });
    }
  });
}
