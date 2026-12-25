"use client";

/* ============================================================================
   INBOX — Module root
   ----------------------------------------------------------------------------
   Two surfaces share one module. The front door is My Attention: Now holds
   everything still waiting on a person (watcher findings, approval queues,
   open budget incidents, pending handoffs, computer-takeover states) read
   from the same bridges the rest of the app uses; History holds what has
   already settled. Behind the Messages tab, the original human+agent mail
   reader keeps working exactly as it did — two panes (thread list left,
   reader right) over boot data, purely local view state.

   Attention reads are isolated per source: one failing bridge empties only
   its own slice and raises the "may be incomplete" note, never a fake
   all-clear. Actions act through the real bridges (act/dismiss a finding,
   resolve an incident, take/release the computer) or navigate to the real
   surface (Mission Control for the approval queues, the task's session).
   ========================================================================= */

import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Bell, History as HistoryIcon, ListChecks, Mail, RefreshCw, Sparkles } from '@/components/ui/icons';
import { useMediaQuery } from "@/hooks/use-foundry";
import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { InboxChannel, InboxReply, OsMessage } from "@/lib/types/selfimpulse";
import type {
  AgentSystemsStatus,
  ComputerHandoffView,
  ProactiveInsight,
  TeammateHandoffView,
} from "@shared/types";
import { cn } from "@/lib/utils";
import { InboxListPane } from "./list-pane";
import { ReaderPane } from "./reader-pane";
import { resolvePerson, type ResolvedPerson } from "./people";
import {
  buildHistoryItems,
  buildNowItems,
  filterAttentionItems,
  readAttentionPrefs,
  subscribeAttentionPrefs,
  type AttentionData,
  type AttentionPrefs,
} from "./attention";
import { AttentionPane, type AttentionPaneActions } from "./attention-pane";
import { ProactiveLoopHub } from "./proactive";
import { WorkQueues } from "./queues";

/* ————————————————————————————————————————————————————————
   Module-scope memory — view state that survives remounts
   while the workspace stays open, and resets on hard reload
   ———————————————————————————————————————————————————————— */

interface InboxViewState {
  query: string;
  channel: InboxChannel | "all";
  unreadOnly: boolean;
  /** id → unread? local overrides on top of the backend mail rows (open, mark-unread…) */
  readOverrides: Record<string, boolean>;
  /** id → starred? local overrides on top of the backend mail rows */
  starToggles: Record<string, boolean>;
  /** id → locally appended replies (author "you") */
  extraReplies: Record<string, InboxReply[]>;
}

let inboxMemory: InboxViewState | null = null;

const DEFAULT_VIEW: InboxViewState = {
  query: "",
  channel: "all",
  unreadOnly: false,
  readOverrides: {},
  starToggles: {},
  extraReplies: {},
};

/* ——— the attention surface: tab + raw reads ——— */

type AttentionTab = "now" | "history" | "decisions" | "proactive" | "messages";

let attentionTabMemory: AttentionTab = "now";

interface AttentionRaw {
  insights: ProactiveInsight[];
  systems: AgentSystemsStatus | null;
  handoffs: TeammateHandoffView[];
  computer: ComputerHandoffView | null;
  /** how many of the four reads failed — the list says so when > 0 */
  errors: number;
}

/* ——— the module ——— */

export function InboxModule() {
  const data = useBootData();
  const inboxLoaded = useOsBoot((s) => !!s.loaded.inbox);
  const isDesktop = useMediaQuery("(min-width: 768px)");

  const activeMessageId = useSelfImpulse((s) => s.activeMessageId);
  const setActiveMessageId = useSelfImpulse((s) => s.setActiveMessageId);
  const setModule = useSelfImpulse((s) => s.setModule);
  const openSession = useSelfImpulse((s) => s.openSession);

  const [view, setView] = useState<InboxViewState>(() => inboxMemory ?? DEFAULT_VIEW);
  useEffect(() => {
    inboxMemory = view;
  }, [view]);
  const patch = useCallback(
    (p: Partial<InboxViewState>) => setView((v) => ({ ...v, ...p })),
    [],
  );

  /* ——— attention: tab, source prefs, and the four reads ——— */

  const [tab, setTab] = useState<AttentionTab>(() => attentionTabMemory);
  useEffect(() => {
    attentionTabMemory = tab;
  }, [tab]);

  const [prefs, setPrefs] = useState<AttentionPrefs>(() => readAttentionPrefs());
  useEffect(() => subscribeAttentionPrefs(setPrefs), []);

  const [raw, setRaw] = useState<AttentionRaw | null>(null);
  const [attentionLoading, setAttentionLoading] = useState(true);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const attentionLoadedOnce = useRef(false);

  const loadAttention = useCallback(async () => {
    const api = window.selfimpulse;
    if (!api?.proactiveList || !api?.agentSystems?.status) {
      setBridgeMissing(true);
      setAttentionLoading(false);
      return;
    }
    if (!attentionLoadedOnce.current) setAttentionLoading(true);
    const settled = await Promise.allSettled([
      (async () => (await api.proactiveList()).insights)(),
      (async () => api.agentSystems.status())(),
      (async () => api.agentSystems.teammateHandoffsList({ limit: 500 }))(),
      (async () => api.agentSystems.computerHandoff.status())(),
    ]);
    const pick = <T,>(index: number, fallback: T): T =>
      settled[index]?.status === "fulfilled"
        ? ((settled[index] as PromiseFulfilledResult<T>).value ?? fallback)
        : fallback;
    setRaw({
      insights: pick<ProactiveInsight[]>(0, []),
      systems: pick<AgentSystemsStatus | null>(1, null),
      handoffs: pick<TeammateHandoffView[]>(2, []),
      computer: pick<ComputerHandoffView | null>(3, null),
      errors: settled.filter((r) => r.status === "rejected").length,
    });
    attentionLoadedOnce.current = true;
    setAttentionLoading(false);
  }, []);

  useEffect(() => {
    void loadAttention();
  }, [loadAttention]);

  const sessionTitles = useMemo(() => new Map(data.sessions.map((s) => [s.id, s.title])), [data.sessions]);
  const sessionIds = useMemo(() => data.sessions.map((s) => s.id), [data.sessions]);
  const attentionData: AttentionData = useMemo(
    () => ({
      insights: raw?.insights ?? [],
      systems: raw?.systems ?? null,
      handoffs: raw?.handoffs ?? [],
      computer: raw?.computer ?? null,
      sessionIds,
      sessionTitles,
    }),
    [raw, sessionIds, sessionTitles],
  );
  const nowItems = useMemo(() => buildNowItems(attentionData), [attentionData]);
  const historyItems = useMemo(() => buildHistoryItems(attentionData), [attentionData]);
  const nowVisible = useMemo(() => filterAttentionItems(nowItems, prefs), [nowItems, prefs]);
  const historyVisible = useMemo(
    () => filterAttentionItems(historyItems, prefs),
    [historyItems, prefs],
  );

  /* ——— attention actions (real bridges only) ——— */

  const runBusy = useCallback(
    async (id: string, action: () => Promise<unknown>, ok: string) => {
      setBusyId(id);
      try {
        await action();
        toast(ok);
        await loadAttention();
      } catch (err) {
        toast.error("That change did not take", {
          description: err instanceof Error ? err.message : "the service did not answer",
        });
      } finally {
        setBusyId(null);
      }
    },
    [loadAttention],
  );

  const attentionActions: AttentionPaneActions = {
    onInsightAct: (insightId) =>
      void runBusy(
        `insight:${insightId}`,
        () => window.selfimpulse.proactiveAct(insightId),
        "Work started",
      ),
    onInsightDismiss: (insightId) =>
      void runBusy(
        `insight:${insightId}`,
        () => window.selfimpulse.proactiveDismiss(insightId, "not_useful"),
        "Dismissed",
      ),
    onInsightDismissAll: (id, insightIds) =>
      void runBusy(
        id,
        async () => {
          for (const insightId of insightIds) await window.selfimpulse.proactiveDismiss(insightId, "not_useful");
        },
        `${insightIds.length} dismissed`,
      ),
    onOpenSession: (sessionId) => openSession(sessionId),
    onOpenModule: (moduleId) => setModule(moduleId),
    onResolveIncident: async (incidentId, approver, raiseLimitUsd) => {
      setBusyId(incidentId);
      try {
        await window.selfimpulse.agentSystems.incidentResolve({
          id: incidentId,
          approver,
          ...(raiseLimitUsd !== undefined ? { raiseLimitUsd } : {}),
        });
        toast("Incident resolved");
        await loadAttention();
      } catch (err) {
        toast.error("That resolution did not take", {
          description: err instanceof Error ? err.message : "the budget service did not answer",
        });
        throw err;
      } finally {
        setBusyId(null);
      }
    },
    onComputerTake: () =>
      void runBusy(
        "computer:takeover",
        () => window.selfimpulse.agentSystems.computerHandoff.take({ by: "operator" }),
        "You have control — agent computer use is paused",
      ),
    onComputerRelease: () =>
      void runBusy(
        "computer:held",
        () =>
          window.selfimpulse.agentSystems.computerHandoff.release({
            reason: "Released from My Attention",
          }),
        "Control released",
      ),
  };

  /* ——— people ——— */
  const resolve = useCallback(
    (id: string): ResolvedPerson => resolvePerson(id, data.agents, data.members),
    [data.agents, data.members],
  );

  /* ——— effective per-message state (seeded data + local overrides) ——— */
  const effectiveUnread = useCallback(
    (id: string) => view.readOverrides[id] ?? (data.messages.find((m) => m.id === id)?.unread ?? false),
    [view.readOverrides, data.messages],
  );
  const effectiveStarred = useCallback(
    (id: string) => view.starToggles[id] ?? (data.messages.find((m) => m.id === id)?.starred ?? false),
    [view.starToggles, data.messages],
  );
  const replyCountOf = useCallback(
    (id: string) =>
      (data.messages.find((m) => m.id === id)?.replies?.length ?? 0) +
      (view.extraReplies[id]?.length ?? 0),
    [data.messages, view.extraReplies],
  );

  /* ——— the filtered window ——— */
  const filtered = useMemo(() => {
    const q = view.query.trim().toLowerCase();
    return data.messages
      .filter((m) => {
        if (view.channel !== "all" && m.channel !== view.channel) return false;
        if (view.unreadOnly && !(view.readOverrides[m.id] ?? m.unread)) return false;
        if (q) {
          const from = resolve(m.fromId);
          const haystack = [
            m.subject,
            m.body,
            ...m.labels,
            from.name,
            from.kind === "agent" ? "agent" : "member",
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.at.localeCompare(a.at));
  }, [data.messages, view.query, view.channel, view.unreadOnly, view.readOverrides, resolve]);

  /* ——— stats (always over the whole inbox, unread is override-aware) ——— */
  const unreadCount = useMemo(
    () => data.messages.filter((m) => view.readOverrides[m.id] ?? m.unread).length,
    [data.messages, view.readOverrides],
  );
  const starredCount = useMemo(
    () => data.messages.filter((m) => view.starToggles[m.id] ?? m.starred).length,
    [data.messages, view.starToggles],
  );
  const channelCounts = useMemo(() => {
    const counts: Record<string, number> = { all: data.messages.length };
    for (const m of data.messages) counts[m.channel] = (counts[m.channel] ?? 0) + 1;
    return counts;
  }, [data.messages]);

  /* ——— the focused message ——— */
  const activeMessage: OsMessage | null =
    data.messages.find((m) => m.id === activeMessageId) ?? null;
  const activeReplies = useMemo(() => {
    if (!activeMessage) return [];
    return [...(activeMessage.replies ?? []), ...(view.extraReplies[activeMessage.id] ?? [])];
  }, [activeMessage, view.extraReplies]);

  const sessionExists = useCallback(
    (id: string) => data.sessions.some((s) => s.id === id),
    [data.sessions],
  );

  /* ——— actions ——— */
  const openMessage = (id: string) => {
    setActiveMessageId(id);
    /* opening reads the thread — an override, not a data write */
    if ((view.readOverrides[id] ?? data.messages.find((m) => m.id === id)?.unread) !== false) {
      patch({ readOverrides: { ...view.readOverrides, [id]: false } });
    }
  };

  const toggleStar = (id: string) => {
    const nowStarred = !effectiveStarred(id);
    patch({ starToggles: { ...view.starToggles, [id]: nowStarred } });
    const subject = data.messages.find((m) => m.id === id)?.subject ?? "thread";
    const short = subject.length > 42 ? `${subject.slice(0, 42)}…` : subject;
    toast(nowStarred ? `Starred · ${short}` : `Unstarred · ${short}`, {
      description: "Local view only — nothing was saved.",
    });
  };

  const markUnread = (id: string) => {
    patch({ readOverrides: { ...view.readOverrides, [id]: true } });
    toast("Marked unread", { description: "The thread moves back to the unread rail." });
  };

  const markAllRead = () => {
    const overrides: Record<string, boolean> = { ...view.readOverrides };
    for (const m of data.messages) overrides[m.id] = false;
    patch({ readOverrides: overrides });
    toast(`Marked ${data.messages.length} messages read`, {
      description: "Local view only — the unread rail clears, nothing was written.",
    });
  };

  const appendReply = (id: string, body: string) => {
    const reply: InboxReply = {
      id: `local-${Date.now().toString(36)}`,
      authorId: "you",
      body,
      at: new Date().toISOString(),
    };
    patch({ extraReplies: { ...view.extraReplies, [id]: [...(view.extraReplies[id] ?? []), reply] } });
    toast("Reply sent (local)", {
      description: "Appended to this thread in the workspace — no message left the building.",
    });
  };

  /* ——— responsive: full-width list ⇄ full-width reader on mobile ——— */
  const readerOpen = activeMessage !== null;
  const showReader = isDesktop || readerOpen;
  const showList = isDesktop || !readerOpen;

  const tabs: { id: AttentionTab; label: string; icon: typeof Bell; count?: number }[] = [
    { id: "now", label: "Now", icon: Bell, count: nowVisible.length },
    { id: "history", label: "History", icon: HistoryIcon },
    { id: "decisions", label: "Decisions", icon: ListChecks },
    { id: "proactive", label: "Proactive", icon: Sparkles },
    { id: "messages", label: "Messages", icon: Mail },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* ——— header + tab bar ——— */}
      <div className="shrink-0 border-b border-border px-4 pb-3 pt-5 sm:px-6">
        {(tab === "now" || tab === "history" || tab === "decisions") && (
          <PageHeader
            title="Inbox"
            subtitle="Things that need a decision from you."
            meta={
              !attentionLoading && !bridgeMissing && nowVisible.length > 0 ? (
                <span className="text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
                  <span className="text-foreground/80">{nowVisible.length}</span>{" "}
                  {nowVisible.length === 1 ? "thing needs" : "things need"} you
                </span>
              ) : undefined
            }
            actions={
              tab !== "decisions" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={attentionLoading || busyId !== null}
                  onClick={() => void loadAttention()}
                  className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw className="size-3.5" strokeWidth={1.7} aria-hidden />
                  Refresh
                </Button>
              ) : undefined
            }
          />
        )}
        <ViewTabs label="My Attention view" tabs={tabs} value={tab} onChange={setTab} className={cn(tab !== "messages" && "mt-4")} />
      </div>

      {/* ——— body ——— */}
      {tab === "proactive" ? (
        <PageScroll>
          <PageBody>
            <ProactiveLoopHub />
          </PageBody>
        </PageScroll>
      ) : tab === "decisions" ? (
        <PageScroll>
          <PageBody>
            <WorkQueues />
          </PageBody>
        </PageScroll>
      ) : tab === "messages" ? (
        <div className="flex h-full min-h-0 flex-1">
          {/* ——— list pane ——— */}
          <div
            className={cn(
              "h-full min-h-0 w-full md:w-[42%] md:max-w-md md:border-r md:border-border",
              !showList && "hidden",
            )}
          >
            <InboxListPane
              messages={filtered}
              loaded={inboxLoaded}
              query={view.query}
              onQueryChange={(query) => patch({ query })}
              channel={view.channel}
              onChannelChange={(channel) => patch({ channel: channel as InboxChannel | "all" })}
              unreadOnly={view.unreadOnly}
              onUnreadOnlyChange={(unreadOnly) => patch({ unreadOnly })}
              channelCounts={channelCounts}
              unreadCount={unreadCount}
              starredCount={starredCount}
              totalCount={data.messages.length}
              activeMessageId={activeMessageId}
              effectiveUnread={effectiveUnread}
              effectiveStarred={effectiveStarred}
              replyCountOf={replyCountOf}
              resolveFrom={resolve}
              onOpen={openMessage}
              onToggleStar={toggleStar}
              onMarkAllRead={markAllRead}
            />
          </div>

          {/* ——— reader pane ——— */}
          <div className={cn("h-full min-h-0 min-w-0 flex-1", !showReader && "hidden")}>
            <ReaderPane
              message={activeMessage}
              from={activeMessage ? resolve(activeMessage.fromId) : null}
              replies={activeReplies}
              starred={activeMessage ? effectiveStarred(activeMessage.id) : false}
              isDesktop={isDesktop}
              resolve={resolve}
              onBack={() => setActiveMessageId(null)}
              onToggleStar={toggleStar}
              onMarkUnread={markUnread}
              onReply={appendReply}
              sessionExists={sessionExists}
            />
          </div>
        </div>
      ) : bridgeMissing ? (
        <PageScroll>
          <PageBody>
            <p className="max-w-xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
              The desktop bridge is unavailable here, so what needs your attention cannot be read.
              Restart the app and try again.
            </p>
          </PageBody>
        </PageScroll>
      ) : (
        <PageScroll>
          <PageBody>
            <AttentionPane
              items={tab === "now" ? nowVisible : historyVisible}
              mode={tab}
              loading={attentionLoading}
              busyId={busyId}
              hiddenCount={
                tab === "now" ? nowItems.length - nowVisible.length : 0
              }
              unreadable={(raw?.errors ?? 0) > 0 && !attentionLoading}
              actions={attentionActions}
            />
          </PageBody>
        </PageScroll>
      )}
    </div>
  );
}

export default InboxModule;
