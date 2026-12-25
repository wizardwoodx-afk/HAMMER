"use client";

import { useEffect, useState } from "react";
import { PRIMARY_AGENT_ID } from "./local-agent";
import { clearAmbientChatTask } from "@/lib/api/chat-transport";
import { taskToSessionDetail } from "@/lib/api/os-bridge";
import {
  useChatHistoryStore,
  type PersistedSession,
} from "@/lib/stores/chat-history-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsSessionDetail } from "@/lib/types/selfimpulse";
import type { AttachmentRef } from "@shared/types";
import { SessionView } from "./session-view";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

/* ============================================================================
   SESSION MODULE — entry
   ----------------------------------------------------------------------------
   The live session contract: if the workspace composer carries a draft (sent
   from Home), open a brand-new live session — the draft agent answers first —
   stream its reply immediately, and consume the draft. Otherwise render the
   seeded session the workspace is focused on (falling back to the morning
   brief). Everything below this line lives in SessionView.
   ========================================================================= */

/** what a draft-launched session looks like before its first reply lands */
interface LiveSessionMeta {
  id: string;
  agentId: string;
  title: string;
  firstMessage: string;
  /** files the home composer staged onto the draft's first send */
  firstAttachments?: AttachmentRef[];
}

/** A draft's first line, trimmed to a title a session list can carry. */
function titleFromDraft(draft: string): string {
  const firstLine =
    draft.split("\n").find((line) => line.trim().length > 0) ?? "New session";
  return firstLine.length > 52
    ? `${firstLine.slice(0, 52).trimEnd()}…`
    : firstLine;
}

/**
 * The refresh law for the focused session: the one already on screen survives
 * a re-read of the SAME id, and a different id clears it. A slow re-read never
 * blanks the transcript, and A's transcript can never render under B's id.
 */
export function keptTaskSession(
  current: OsSessionDetail | null,
  activeSessionId: string,
): OsSessionDetail | null {
  return current?.id === activeSessionId ? current : null;
}

/** Reads the composer draft (mount-time snapshot) into a live session. */
function draftSession(): LiveSessionMeta | null {
  const { composerDraft, draftAgentId, draftAttachments } =
    useSelfImpulse.getState();
  const draft = composerDraft.trim();
  if (!draft) return null;

  return {
    id: `sess-live-${Date.now().toString(36)}`,
    /* the id the draft carries is kept as-is: the session header resolves it
       against the teammate registry, and an id the registry cannot name is
       shown honestly instead of being replaced by another agent's identity.
       Only a draft with no agent at all falls back to the local primary. */
    agentId: draftAgentId ?? PRIMARY_AGENT_ID,
    title: titleFromDraft(draft),
    firstMessage: draft,
    firstAttachments: draftAttachments ?? undefined,
  };
}

/** Synthesizes the session record a live conversation renders inside. */
function buildLiveSession(meta: LiveSessionMeta): OsSessionDetail {
  const nowIso = new Date().toISOString();
  return {
    id: meta.id,
    agentId: meta.agentId,
    title: meta.title,
    /* a session that has not run anything is not running: the view derives
       the live word from real activity (streaming / settled live turns), and
       the task record only speaks once turns exist. A draft's auto-send
       starts the stream on mount, which is what flips this to running. */
    status: "queued",
    source: "web",
    spaceId: null,
    labels: [],
    startedAt: nowIso,
    updatedAt: nowIso,
    turns: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    changeRequestId: null,
    computerId: null,
    starred: false,
    preview: meta.firstMessage,
  };
}

/** Rebuilds the session record a persisted chat reopens inside — the
    operator's own history, read back exactly as it was stored. */
function buildPersistedSession(p: PersistedSession): OsSessionDetail {
  const lastAgent = [...p.turns].reverse().find((t) => t.role === "agent");
  return {
    id: p.id,
    agentId: p.agentId,
    title: p.title,
    status: "done",
    source: "web",
    spaceId: null,
    labels: [],
    startedAt: p.createdAt,
    updatedAt: p.updatedAt,
    turns: p.turns.map((t) => ({
      ...t,
      /* a turn that was mid-flight when the tab closed settles honestly */
      streaming: false,
      ...(t.streaming && !t.stopKind ? { stopKind: "wire" as const } : {}),
    })),
    usage: {
      inputTokens: 0,
      outputTokens: p.turns.reduce((n, t) => n + (t.tokens?.output ?? 0), 0),
      cost: 0,
    },
    changeRequestId: null,
    computerId: null,
    starred: false,
    preview: lastAgent?.content?.slice(0, 140) ?? "",
  };
}

export function SessionModule() {
  /* Split browser: the in-built browser docked in the session view's right
     pane (header Globe toggle), sharing the session's browser scope. */
  const [browserSplit, setBrowserSplit] = useState(false);
  const toggleBrowserSplit = () => setBrowserSplit((v) => !v);

  const activeSessionId = useSelfImpulse((s) => s.activeSessionId);
  const setComposerDraft = useSelfImpulse((s) => s.setComposerDraft);
  const setDraftAgentId = useSelfImpulse((s) => s.setDraftAgentId);
  const setDraftAttachments = useSelfImpulse((s) => s.setDraftAttachments);

  /* the live session launched from the home composer's draft — decided once,
     at mount, from the workspace store's mount-time snapshot */
  const [live, setLive] = useState<LiveSessionMeta | null>(draftSession);

  /* the blank session a “New chat” opens (⌘⇧O, the rail's button, the
     palette's action). The request is adopted during render — the one
     sanctioned way to sync store-driven state — so a request that crossed
     this module's mount still lands exactly once; the effect below clears
     the store once the blank session is in local hands. */
  const newSessionRequest = useSelfImpulse((s) => s.newSessionRequest);
  const [blank, setBlank] = useState<LiveSessionMeta | null>(null);
  const [seenRequest, setSeenRequest] = useState(0);

  if (newSessionRequest > 0 && newSessionRequest !== seenRequest) {
    setSeenRequest(newSessionRequest);
    const draftAgentId = useSelfImpulse.getState().draftAgentId;
    setBlank({
      id: `sess-live-${newSessionRequest.toString(36)}`,
      /* same rule as a draft: keep the picked id, never swap in another
         agent because the boot roster has not heard of it */
      agentId: draftAgentId ?? PRIMARY_AGENT_ID,
      title: "New session",
      firstMessage: "",
    });
  }

  /* a chat chosen in the sidebar while a new one is on screen: the new one
     gives way (it is saved, and in the list like any other) */
  if (activeSessionId && (live || blank)) {
    setLive(null);
    setBlank(null);
  }

  useEffect(() => {
    if (newSessionRequest === 0) return;
    /* a new session is a new backend conversation: forgetting the ambient
       task here is what stops it from continuing the previous one */
    clearAmbientChatTask();
    useSelfImpulse.getState().clearNewSessionRequest();
  }, [newSessionRequest]);

  /* the draft has been consumed — Home's composer starts its next one empty */
  useEffect(() => {
    if (!live) return;
    setComposerDraft("");
    setDraftAgentId(null);
    setDraftAttachments(null);
  }, [live, setComposerDraft, setDraftAgentId, setDraftAttachments]);

  /* the focused session, when one exists in a real store. A persisted chat
     the rail routed here (one of the operator's own, from a previous run)
     reopens from the history store. There is no seeded fallback session —
     with nothing focused and no draft, the empty state below is the truth. */
  const persisted = useChatHistoryStore((s) =>
    s.sessions.find((x) => x.id === activeSessionId),
  );
  const setActiveTask = useSelfImpulse((s) => s.setActiveTask);
  /* a session id is a real backend task: read it back (messages included)
     before rendering the thread, and publish its real mode/model route so the
     composer shows what the task actually runs as */
  const [taskSession, setTaskSession] = useState<OsSessionDetail | null>(null);
  /* a session id that exists but whose read failed: the module says the open
     failed (with a retry) instead of pretending no session is open */
  const [taskError, setTaskError] = useState<string | null>(null);
  const [taskAttempt, setTaskAttempt] = useState(0);
  /* a focused session id is a backend read in flight until getTask settles —
     that window must show the app's quiet loader, never the shell's
     "no session open" empty state flashing under a session that exists.
     Storing the settled id (not a boolean) means the pending state is known
     on the very first render after a switch, with no effect-delayed frame. */
  const [taskSettledId, setTaskSettledId] = useState<string | null>(null);
  useEffect(() => {
    /* a live draft or a blank request is its own new conversation: the
       focused session id it replaced must not leak its task route in */
    if (!activeSessionId || live || blank) {
      setTaskSession(null);
      setTaskError(null);
      setActiveTask(null);
      setTaskSettledId(null);
      return;
    }
    let cancelled = false;
    /* a REFRESH of the session already on screen keeps it: only a different
       session id clears the stage, so a slow re-read never blanks A's
       transcript (and never renders A under B's id). */
    setTaskSession((current) => keptTaskSession(current, activeSessionId));
    setTaskError(null);
    setTaskSettledId((settled) => (settled === activeSessionId ? settled : null));
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (!api?.getTask) {
      setActiveTask(null);
      setTaskError("The desktop bridge is unavailable in this window.");
      setTaskSettledId(activeSessionId);
      return;
    }
    void api
      .getTask(activeSessionId)
      .then((task) => {
        if (cancelled) return;
        setTaskSession(task ? taskToSessionDetail(task) : null);
        setActiveTask(
          task
            ? {
                id: task.id,
                mode: task.mode,
                providerId: task.providerId ?? null,
                model: task.model ?? null,
              }
            : null,
        );
        setTaskSettledId(activeSessionId);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setTaskSession(null);
        setActiveTask(null);
        setTaskError(
          err instanceof Error && err.message
            ? err.message
            : "The session could not be read from the backend.",
        );
        setTaskSettledId(activeSessionId);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, live, blank, setActiveTask, taskAttempt]);

  /* a session that exists but has not answered yet: the quiet status, not
     "nothing" */
  const taskPending =
    !!activeSessionId && !live && !blank && taskSettledId !== activeSessionId;

  const seeded = activeSessionId ? (taskSession ?? undefined) : undefined;

  /* a blank request outranks a spent draft; a spent draft outranks the
     history; the history outranks the seed */
  const active = blank ?? live;
  if (active) {
    return (
      <SessionView
        key={active.id}
        session={buildLiveSession(active)}
        autoSend={active.firstMessage.length > 0 ? active.firstMessage : undefined}
        autoSendAttachments={active.firstAttachments}
        onToggleBrowser={toggleBrowserSplit}
        browserOpen={browserSplit}
      />
    );
  }

  /* the task is the truth and may have moved on since this copy was saved: the
     copy only speaks for a chat whose task cannot be read */
  if (persisted && persisted.turns.length > 0 && !taskPending && !seeded) {
    return (
      <SessionView
        key={persisted.id}
        session={buildPersistedSession(persisted)}
        onToggleBrowser={toggleBrowserSplit}
        browserOpen={browserSplit}
      />
    );
  }

  /* the session was focused but its task has not answered yet — the quiet
     labelled status, not the empty state of a shell with nothing */
  if (taskPending) {
    return (
      <PageSkeleton kind="thread" label="Loading session" />
    );
  }

  /* the focused session exists but could not be read: say so and offer the
     retry, never the "nothing is open" empty state. A failed refresh of a
     session already on screen keeps that content instead of blanking it. */
  if (taskError && !seeded) {
    return (
      <div
        role="alert"
        className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <p className="text-[length:var(--t-15)] font-medium text-foreground">
          Could not open this session
        </p>
        <p className="max-w-sm text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
          {taskError}
        </p>
        <button
          type="button"
          onClick={() => {
            /* a retry has nothing stale to keep: let the quiet status own
               the wait instead of the "no session open" empty state */
            setTaskSettledId(null);
            setTaskAttempt((attempt) => attempt + 1);
          }}
          className="mt-1 inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border bg-card px-4 text-[length:var(--t-13)] font-medium text-foreground transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          Retry
        </button>
      </div>
    );
  }

  if (seeded) {
    return (
      <SessionView
        key={seeded.id}
        session={seeded}
        taskId={taskSession?.id === seeded.id ? seeded.id : undefined}
        onToggleBrowser={toggleBrowserSplit}
        browserOpen={browserSplit}
      />
    );
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-[length:var(--t-15)] font-medium text-foreground">No session open</p>
      <p className="max-w-sm text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
        Nothing is open right now. Start a new session and it will appear here.
      </p>
      <button
        type="button"
        onClick={() => useSelfImpulse.getState().requestNewSession()}
        className="mt-1 inline-flex h-8 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97]"
      >
        New session
      </button>
    </div>
  );
}

export default SessionModule;
