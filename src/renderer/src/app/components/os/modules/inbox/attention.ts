/* ============================================================================
   MY ATTENTION — sources, preferences, and item derivation
   ----------------------------------------------------------------------------
   Pure where it can be: the builders below turn the reads the app already
   exposes (the proactive snapshot via proactiveList, the agent-systems
   status snapshot, the teammate handoff list, and the computer-takeover
   status) into the two lists the My Attention surface shows — Now (things
   still waiting on a person) and History (things already settled). Nothing
   here invents a row: every item carries the id of the real record it came
   from, and a source with no read simply contributes nothing.

   Per-source visibility is a device preference (`selfimpulse.*` localStorage,
   the same guarded pattern os-store uses for its extras). There is no
   backend switch for it — watcherPolicy gates looks, cadence and budgets,
   never which surface a finding lands on — so hiding a source here filters
   the surface only; the watcher keeps recording exactly as before.
   ========================================================================= */

/* ——— sources & preferences ——— */

export type AttentionSource = "tasks" | "approvals" | "budgets" | "handoffs";

export const ATTENTION_SOURCES: { id: AttentionSource; label: string; hint: string }[] = [
  {
    id: "tasks",
    label: "My tasks",
    hint: "Findings the watcher raised from your tasks and folders.",
  },
  {
    id: "approvals",
    label: "Approvals",
    hint: "Teammate routine approvals and agent approvals waiting on you.",
  },
  {
    id: "budgets",
    label: "Budget incidents",
    hint: "Spend budgets that crossed their warning or hard-stop line.",
  },
  {
    id: "handoffs",
    label: "Teammate handoffs",
    hint: "Handoffs between teammates, and computer takeover asks.",
  },
];

export type AttentionPrefs = Record<AttentionSource, boolean>;

export const DEFAULT_ATTENTION_PREFS: AttentionPrefs = {
  tasks: true,
  approvals: true,
  budgets: true,
  handoffs: true,
};

export const ATTENTION_PREFS_KEY = "selfimpulse.attention-sources.v1";
export const ATTENTION_PREFS_EVENT = "selfimpulse:attention-sources-changed";

type StorageLike = Pick<Storage, "getItem"> & Partial<Pick<Storage, "setItem">>;

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    /* private mode — the preference lives for this page only */
    return null;
  }
}

/** Only an explicit `false` disables a source; anything missing or malformed
 *  falls back to the default (shown), so a corrupt value can never silently
 *  hide the approvals queue. */
export function parseAttentionPrefs(raw: string | null | undefined): AttentionPrefs {
  if (!raw) return { ...DEFAULT_ATTENTION_PREFS };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_ATTENTION_PREFS };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ...DEFAULT_ATTENTION_PREFS };
  }
  const record = parsed as Record<string, unknown>;
  const next = { ...DEFAULT_ATTENTION_PREFS };
  for (const source of ATTENTION_SOURCES) {
    if (record[source.id] === false) next[source.id] = false;
  }
  return next;
}

export function readAttentionPrefs(storage: StorageLike | null = defaultStorage()): AttentionPrefs {
  if (!storage) return { ...DEFAULT_ATTENTION_PREFS };
  try {
    return parseAttentionPrefs(storage.getItem(ATTENTION_PREFS_KEY));
  } catch {
    return { ...DEFAULT_ATTENTION_PREFS };
  }
}

export function writeAttentionPrefs(
  prefs: AttentionPrefs,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem?.(ATTENTION_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode — the preference lives for this page only */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ATTENTION_PREFS_EVENT));
  }
}

/** Re-read whenever another surface (same window or another) rewrites the
 *  preference. Returns the unsubscribe. */
export function subscribeAttentionPrefs(onChange: (prefs: AttentionPrefs) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const sameWindow = () => onChange(readAttentionPrefs());
  const crossWindow = (event: StorageEvent) => {
    if (event.key === ATTENTION_PREFS_KEY) sameWindow();
  };
  window.addEventListener(ATTENTION_PREFS_EVENT, sameWindow);
  window.addEventListener("storage", crossWindow);
  return () => {
    window.removeEventListener(ATTENTION_PREFS_EVENT, sameWindow);
    window.removeEventListener("storage", crossWindow);
  };
}

/* ——— the reads, structurally (only the fields the builders use) ——— */

export interface AttentionInsightLike {
  id: string;
  title: string;
  description: string;
  status: string;
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  dismissedAt?: string | null;
  actedAt?: string | null;
  taskId?: string | null;
  workspaceLabel?: string | null;
  /** Empty when the finding is about no folder at all. */
  workspacePath?: string | null;
  severity?: string | null;
  dismissReason?: string | null;
}

export interface AttentionIncidentLike {
  id: string;
  scopeKind: string;
  scopeId: string;
  threshold: string;
  observedUsd: number;
  limitUsd: number;
  pct: number;
  window: string;
  createdAt: string;
}

export interface AttentionSystemsLike {
  pendingApprovals?: number;
  pendingHandoffsToPrimary?: number;
  agentAuthority?: { pendingApprovals?: number } | null;
  budgetIncidents?: { open?: number; hardStops?: number } | null;
  openIncidents?: AttentionIncidentLike[];
  teammates?: { id: string; name: string }[];
}

export interface AttentionHandoffLike {
  id: string;
  fromTeammateId: string;
  toTeammateId: string;
  task: string;
  status: string;
  createdAt: string;
  resolvedAt?: string | null;
  taskId?: string | null;
}

export interface AttentionComputerLike {
  state: string;
  active: {
    reason?: string;
    createdAt?: string;
    takenAt?: string | null;
  } | null;
}

export interface AttentionData {
  insights?: AttentionInsightLike[];
  systems?: AttentionSystemsLike | null;
  handoffs?: AttentionHandoffLike[];
  computer?: AttentionComputerLike | null;
  /** boot-data session ids, so an item can offer a real "open" only when the
   *  session it points at is actually in the workspace */
  sessionIds?: Iterable<string>;
  /** What each of those chats is called: a chat's own folder carries its raw id. */
  sessionTitles?: ReadonlyMap<string, string>;
}

/* ——— items ——— */

export type AttentionAction =
  | { kind: "insight-act"; insightId: string }
  | { kind: "open-session"; sessionId: string }
  | { kind: "open-module"; moduleId: "enterprise" }
  | { kind: "computer-take" }
  | { kind: "computer-release" }
  | { kind: "incident-resolve"; incidentId: string };

export interface AttentionItem {
  id: string;
  source: AttentionSource;
  sourceLabel: string;
  title: string;
  detail: string;
  /** ISO timestamp when the source records one; null when it only keeps a
   *  count (the approvals queue), so the row shows no invented time. */
  at: string | null;
  actionLabel: string | null;
  action: AttentionAction | null;
  /** The same finding in several places is one row; these are the places. */
  places?: { insightId: string; name: string }[];
  /** Settled items only: "Dismissed", "Work started", "Completed", … */
  statusLabel?: string;
}

export const ATTENTION_SOURCE_LABELS: Record<AttentionSource, string> = {
  tasks: "My tasks",
  approvals: "Approvals",
  budgets: "Budget incidents",
  handoffs: "Teammate handoffs",
};

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function usd(value: number): string {
  return Number.isFinite(value) ? `$${value.toFixed(2)}` : "—";
}

function sessionSet(data: AttentionData): ReadonlySet<string> {
  return data.sessionIds ? new Set(data.sessionIds) : new Set<string>();
}

function byNewest(items: AttentionItem[]): AttentionItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const at = a.item.at;
      const bt = b.item.at;
      if (at && bt && at !== bt) return bt.localeCompare(at);
      if (at && !bt) return -1;
      if (!at && bt) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

function teammateName(data: AttentionData, id: string): string {
  return data.systems?.teammates?.find((t) => t.id === id)?.name ?? id;
}

/** A chat's own folder is named by the chat's id, which means nothing to anyone. */
function placeName(data: AttentionData, label: string): string {
  if (!/^task_[\w-]{8,}$/.test(label)) return label;
  const title = data.sessionTitles?.get(label)?.trim();
  return title ? `the chat “${title}”` : "a chat's own folder";
}

/** One row for a finding that repeats, however many places it turned up in. */
function foldRepeats(items: AttentionItem[], insights: readonly AttentionInsightLike[], data: AttentionData): AttentionItem[] {
  const byId = new Map(insights.map((insight) => [insight.id, insight]));
  const groups = new Map<string, AttentionItem[]>();
  for (const item of items) {
    const insight = item.action?.kind === "insight-act" ? byId.get(item.action.insightId) : undefined;
    const key = insight ? `${insight.title}\n${insight.description}` : item.id;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    if (group.length === 1) return first;
    const places = group.flatMap((item) => {
      const insight = item.action?.kind === "insight-act" ? byId.get(item.action.insightId) : undefined;
      return insight ? [{ insightId: insight.id, name: insight.workspaceLabel ? placeName(data, insight.workspaceLabel) : insight.title }] : [];
    });
    const latest = group.reduce((best, item) => ((item.at ?? "") > (best.at ?? "") ? item : best), first);
    return {
      ...first,
      detail: byId.get(places[0]!.insightId)!.description,
      at: latest.at,
      actionLabel: `See all ${places.length}`,
      places,
    };
  });
}

/* ——— Now: what still needs a person ——— */

export function buildNowItems(data: AttentionData): AttentionItem[] {
  const items: AttentionItem[] = [];
  const sessions = sessionSet(data);

  /* watcher findings the person has not decided yet */
  for (const insight of data.insights ?? []) {
    if (insight.status !== "open") continue;
    const base: AttentionItem = {
      id: `insight:${insight.id}`,
      source: "tasks",
      sourceLabel: ATTENTION_SOURCE_LABELS.tasks,
      title: insight.title.replace(/^(Standing check: )(.+)$/, (_, lead: string, name: string) => lead + name.replace(/[-_]+/g, " ")),
      detail: insight.workspaceLabel && insight.workspacePath !== ""
        ? `${insight.description} In ${placeName(data, insight.workspaceLabel)}.`
        : insight.description,
      at: insight.firstSeenAt ?? insight.lastSeenAt ?? null,
      actionLabel: "Act",
      action: { kind: "insight-act", insightId: insight.id },
    };
    if (insight.taskId && sessions.has(insight.taskId)) {
      items.push({ ...base, actionLabel: "Open task", action: { kind: "open-session", sessionId: insight.taskId } });
    } else {
      items.push(base);
    }
  }
  items.splice(0, items.length, ...foldRepeats(items, data.insights ?? [], data));

  /* approval counts (the status snapshot is counts-only by design) */
  const systems = data.systems;
  if (systems) {
    const teammateApprovals = systems.pendingApprovals ?? 0;
    if (teammateApprovals > 0) {
      items.push({
        id: "approvals:teammate",
        source: "approvals",
        sourceLabel: ATTENTION_SOURCE_LABELS.approvals,
        title: "Teammate approvals waiting",
        detail: `${plural(teammateApprovals, "routine approval is", "routine approvals are")} waiting for a decision.`,
        at: null,
        actionLabel: "Review approvals",
        action: { kind: "open-module", moduleId: "enterprise" },
      });
    }
    const agentApprovals = systems.agentAuthority?.pendingApprovals ?? 0;
    if (agentApprovals > 0) {
      items.push({
        id: "approvals:agent",
        source: "approvals",
        sourceLabel: ATTENTION_SOURCE_LABELS.approvals,
        title: "Agent approvals waiting",
        detail: `${plural(agentApprovals, "agent approval is", "agent approvals are")} waiting for a decision.`,
        at: null,
        actionLabel: "Review approvals",
        action: { kind: "open-module", moduleId: "enterprise" },
      });
    }
  }

  /* open budget incidents, one row per incident */
  const incidents = systems?.openIncidents ?? [];
  for (const incident of incidents) {
    const hardStop = incident.threshold === "hard-stop";
    items.push({
      id: `incident:${incident.id}`,
      source: "budgets",
      sourceLabel: ATTENTION_SOURCE_LABELS.budgets,
      title: hardStop ? "Budget hard stop" : "Budget warning",
      detail:
        `${incident.scopeKind}:${incident.scopeId} — ${usd(incident.observedUsd)} of ` +
        `${usd(incident.limitUsd)} spent in ${incident.window} (${Math.round(incident.pct)}%).`,
      at: incident.createdAt,
      actionLabel: "Resolve",
      action: { kind: "incident-resolve", incidentId: incident.id },
    });
  }
  /* the count says open incidents exist but the detail list came back empty:
   * keep the count honest with one summary row instead of silence */
  const openCount = systems?.budgetIncidents?.open ?? 0;
  if (incidents.length === 0 && openCount > 0) {
    items.push({
      id: "incident:summary",
      source: "budgets",
      sourceLabel: ATTENTION_SOURCE_LABELS.budgets,
      title: "Budget incidents open",
      detail: `${plural(openCount, "incident is", "incidents are")} open.`,
      at: null,
      actionLabel: "Open Mission Control",
      action: { kind: "open-module", moduleId: "enterprise" },
    });
  }

  /* teammate handoffs still pending */
  const pendingHandoffs = (data.handoffs ?? []).filter((h) => h.status === "pending");
  for (const handoff of pendingHandoffs) {
    const taskId = handoff.taskId ?? null;
    items.push({
      id: `handoff:${handoff.id}`,
      source: "handoffs",
      sourceLabel: ATTENTION_SOURCE_LABELS.handoffs,
      title: `Handoff from ${teammateName(data, handoff.fromTeammateId)}`,
      detail: handoff.task,
      at: handoff.createdAt,
      actionLabel: taskId && sessions.has(taskId) ? "Open task" : "Open Mission Control",
      action:
        taskId && sessions.has(taskId)
          ? { kind: "open-session", sessionId: taskId }
          : { kind: "open-module", moduleId: "enterprise" },
    });
  }
  const pendingToPrimary = systems?.pendingHandoffsToPrimary ?? 0;
  if (pendingHandoffs.length === 0 && pendingToPrimary > 0) {
    items.push({
      id: "handoff:summary",
      source: "handoffs",
      sourceLabel: ATTENTION_SOURCE_LABELS.handoffs,
      title: "Handoffs waiting",
      detail: `${plural(pendingToPrimary, "handoff is", "handoffs are")} waiting for the primary teammate.`,
      at: null,
      actionLabel: "Open Mission Control",
      action: { kind: "open-module", moduleId: "enterprise" },
    });
  }

  /* computer takeover: someone (or the agent) is at the keyboard */
  const computer = data.computer;
  if (computer?.active && computer.state !== "idle" && computer.state !== "released") {
    const active = computer.active;
    if (computer.state === "requested") {
      items.push({
        id: "computer:takeover",
        source: "handoffs",
        sourceLabel: ATTENTION_SOURCE_LABELS.handoffs,
        title: "Computer takeover requested",
        detail: active.reason ?? "The agent needs a person at the computer.",
        at: active.createdAt ?? null,
        actionLabel: "Take control",
        action: { kind: "computer-take" },
      });
    } else if (computer.state === "taken" || computer.state === "expired") {
      items.push({
        id: "computer:held",
        source: "handoffs",
        sourceLabel: ATTENTION_SOURCE_LABELS.handoffs,
        title: computer.state === "expired" ? "Control window lapsed — agent still paused" : "The computer is being held",
        detail:
          active.reason ??
          "Agent computer use is paused while a person holds the desktop.",
        at: active.takenAt ?? active.createdAt ?? null,
        actionLabel: "Release control",
        action: { kind: "computer-release" },
      });
    }
  }

  return byNewest(items);
}

/* ——— History: what has already settled ———
   Only what the existing stack durably records: watcher findings the person
   dismissed or acted on (kept on the insight record itself), and teammate
   handoffs that reached a resolution. Sources that keep no readable history
   (decided approvals, resolved budget incidents, past takeovers) contribute
   nothing here rather than a reconstructed guess. */

const HANDOFF_SETTLED_LABELS: Record<string, string> = {
  accepted: "Accepted",
  completed: "Completed",
  rejected: "Rejected",
};

export function buildHistoryItems(data: AttentionData): AttentionItem[] {
  const items: AttentionItem[] = [];
  const sessions = sessionSet(data);

  for (const insight of data.insights ?? []) {
    if (insight.status === "dismissed") {
      items.push({
        id: `insight:${insight.id}`,
        source: "tasks",
        sourceLabel: ATTENTION_SOURCE_LABELS.tasks,
        title: insight.title,
        detail: insight.description,
        at: insight.dismissedAt ?? insight.lastSeenAt ?? null,
        actionLabel: null,
        action: null,
        statusLabel: "Dismissed",
      });
    } else if (insight.status === "acted") {
      const hasSession = Boolean(insight.taskId && sessions.has(insight.taskId));
      items.push({
        id: `insight:${insight.id}`,
        source: "tasks",
        sourceLabel: ATTENTION_SOURCE_LABELS.tasks,
        title: insight.title,
        detail: insight.description,
        at: insight.actedAt ?? insight.lastSeenAt ?? null,
        actionLabel: hasSession ? "Open task" : null,
        action: hasSession
          ? { kind: "open-session", sessionId: insight.taskId as string }
          : null,
        statusLabel: "Work started",
      });
    }
  }

  for (const handoff of data.handoffs ?? []) {
    const label = HANDOFF_SETTLED_LABELS[handoff.status];
    if (!label) continue;
    const taskId = handoff.taskId ?? null;
    const hasSession = Boolean(taskId && sessions.has(taskId));
    items.push({
      id: `handoff:${handoff.id}`,
      source: "handoffs",
      sourceLabel: ATTENTION_SOURCE_LABELS.handoffs,
      title: `Handoff from ${teammateName(data, handoff.fromTeammateId)}`,
      detail: handoff.task,
      at: handoff.resolvedAt ?? handoff.createdAt,
      actionLabel: hasSession ? "Open task" : null,
      action: hasSession ? { kind: "open-session", sessionId: taskId as string } : null,
      statusLabel: label,
    });
  }

  return byNewest(items);
}

/* ——— visibility ——— */

export function filterAttentionItems(items: AttentionItem[], prefs: AttentionPrefs): AttentionItem[] {
  return items.filter((item) => prefs[item.source] !== false);
}
