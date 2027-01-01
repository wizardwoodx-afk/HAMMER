"use client";

/* ============================================================================
   SETTINGS · PROACTIVE — the watcher that raises work before it is asked for
   ----------------------------------------------------------------------------
   The level switch writes the engine's real preset (cadence + severity floor
   + interruption budget move together); the granular controls patch the same
   engine state the level derives from. The inbox below is the engine's
   durable proposal list: Act hands a finding to a real task under your own
   permission mode, Dismiss teaches the observer that raised it.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import type {
  KubernisSeverity,
  ProactiveInsight,
  ProactiveSnapshot,
} from "@shared/types";

/** The engine's three honest levels (its own vocabulary lives in main). */
type ProactiveLevel = "off" | "balanced" | "high";
import { Clock, Eye, Play, RefreshCw } from '@/components/ui/icons';
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { FieldLabel, GhostButton, PanelCard, PrimaryButton, TabIntro, TextInput } from "./shared";
import {
  ATTENTION_SOURCES,
  readAttentionPrefs,
  writeAttentionPrefs,
  type AttentionPrefs,
  type AttentionSource,
} from "../inbox/attention";

/** The snapshot plus the runtime extras the main process rides along
 *  (level, quiet hours, budget, activity) — they arrive untouched over IPC. */
type SnapshotExtras = ProactiveSnapshot & {
  status: ProactiveSnapshot["status"] & {
    level?: ProactiveLevel;
    quietHours?: { start: number; end: number } | null;
    budget?: { spent: number; limit: number };
    lastRejected?: number;
    activity?: Array<{ id: string; kind: string; title?: string; detail?: string; at?: string }>;
  };
};

const CADENCES = [5, 15, 30, 60, 120];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const BRIEF_ZONES = [
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Pacific/Auckland",
];

function severityTone(severity: KubernisSeverity): string {
  if (severity === "warning") return "border-destructive/40 text-destructive";
  if (severity === "suggestion") return "border-border text-foreground";
  return "border-border/60 text-muted-foreground";
}

export function ProactiveTab() {
  const [snapshot, setSnapshot] = useState<SnapshotExtras | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [budgetDraft, setBudgetDraft] = useState("");
  const [attentionPrefs, setAttentionPrefs] = useState<AttentionPrefs>(() => readAttentionPrefs());

  const load = useCallback(async () => {
    const api = window.selfimpulse;
    if (!api?.proactiveList) {
      setLoading(false);
      return;
    }
    try {
      const next = (await api.proactiveList()) as unknown as SnapshotExtras;
      setSnapshot(next);
      setBudgetDraft(next.status.budget ? String(next.status.budget.limit) : "");
    } catch (err) {
      toast.error("Could not load proactive status", {
        description: err instanceof Error ? err.message : "the watcher did not answer",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
  const status = snapshot?.status;
  const config = status?.config;
  const level: ProactiveLevel = status?.level ?? (config?.enabled ? "balanced" : "off");

  const run = async (key: string, action: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await action();
      toast(ok);
      await load();
    } catch (err) {
      toast.error("That change did not take", {
        description: err instanceof Error ? err.message : "the watcher did not answer",
      });
    } finally {
      setBusy(null);
    }
  };

  const insights = snapshot?.insights ?? [];
  const openInsights = insights.filter((i) => i.status === "open");
  const dismissedInsights = insights
    .filter((i) => i.status === "dismissed")
    .slice()
    .sort((a, b) => (b.dismissedAt ?? "").localeCompare(a.dismissedAt ?? ""));
  const activity = status?.activity ?? [];

  /* Attention-source visibility is a device preference (the watcher has no
     backend switch for which surface a finding lands on), so it persists in
     the same guarded localStorage pattern the timeline extras use. Hiding a
     source only filters My Attention — the watcher keeps recording. */
  const setAttentionSource = (source: AttentionSource, enabled: boolean) => {
    const next = { ...attentionPrefs, [source]: enabled };
    setAttentionPrefs(next);
    writeAttentionPrefs(next);
    const label = ATTENTION_SOURCES.find((s) => s.id === source)?.label ?? source;
    toast(enabled ? `${label} shown in My Attention` : `${label} hidden from My Attention`);
  };

  return (
    <div className="space-y-7">
      <TabIntro
        title="Proactive"
        description="The watcher notices work before you ask — folders that drift, tasks stuck waiting, findings worth a look — and raises them in an inbox you decide on. Nothing runs, interrupts, or spends without the budgets below."
      />

      {loading ? (
        <OsLoader label="Reading the watcher" />
      ) : !api?.proactiveList ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so proactive status cannot be shown or changed.
        </p>
      ) : (
        <>
          {/* ——— level + status ——— */}
          <PanelCard
            title="Watcher"
            description="Off stops every look. Balanced and High are real presets — cadence, severity floor, and the daily interruption allowance move together."
          >
            <div className="flex flex-wrap items-center gap-2">
              {(["off", "balanced", "high"] as ProactiveLevel[]).map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void run(`level:${candidate}`, () => api.proactiveSetLevel(candidate), `Watcher ${candidate}`)
                  }
                  aria-pressed={level === candidate}
                  className={cn(
                    "h-8 rounded-[var(--shape-control)] border px-3.5 text-[length:var(--t-12)] font-medium capitalize transition-colors",
                    level === candidate
                      ? "border-foreground bg-foreground text-background"
                      : "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {candidate}
                </button>
              ))}
              <PrimaryButton
                className="ml-auto"
                disabled={busy !== null || level === "off"}
                onClick={() =>
                  void run("look", async () => {
                    await api.proactiveRefresh();
                  }, "Looked now")
                }
              >
                <RefreshCw className="size-3.5" aria-hidden /> Look now
              </PrimaryButton>
            </div>
            <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--t-12)] text-muted-foreground">
              <span>{status?.attached ? "Listening" : "Not attached"}</span>
              <span>{status?.running ? "Looking now" : "Idle"}</span>
              <span>
                Last look {status?.lastRunAt ? timeAgo(status.lastRunAt) : "never"}
                {status?.dueInMinutes != null ? ` · next in ${status.dueInMinutes}m` : ""}
              </span>
              <span>
                Interruptions today {status?.budget ? `${status.budget.spent}/${status.budget.limit}` : "—"}
              </span>
              {(status?.lastRejected ?? 0) > 0 && (
                <span>{status!.lastRejected} turned away by the gate at the last look</span>
              )}
              {status?.lastError && <span className="text-destructive">Last look had trouble: {status.lastError}</span>}
            </p>
            {(status?.watching?.length ?? 0) > 0 && (
              <ul className="mt-3 divide-y divide-border/40">
                {status!.watching!.map((record) => (
                  <li
                    key={record.path}
                    className="flex items-center gap-2 py-1 text-[length:var(--t-12)] text-muted-foreground"
                  >
                    <Eye className="size-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{record.label}</span>
                    {record.readable ? (
                      <span className="shrink-0 tabular-nums">{record.raisedCount} raised</span>
                    ) : (
                      <span className="min-w-0 truncate text-destructive" title={record.note}>
                        Unreadable{record.note ? ` — ${record.note}` : ""}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </PanelCard>

          {/* ——— attention sources ——— */}
          <PanelCard
            title="Attention sources"
            description="What appears in My Attention → Now. Hiding a source only hides it there — the watcher keeps recording either way."
          >
            <ul className="space-y-2 pr-1">
              {ATTENTION_SOURCES.map((source) => (
                <li key={source.id} className="flex items-center gap-4 rounded-lg px-2 py-2 transition-colors hover:bg-accent/40">
                  <div className="min-w-0 flex-1">
                    <p className="text-[length:var(--t-13)] font-medium text-foreground">{source.label}</p>
                    <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                      {source.hint}
                    </p>
                  </div>
                  <Switch
                    checked={attentionPrefs[source.id] !== false}
                    onCheckedChange={(checked) => setAttentionSource(source.id, checked)}
                    aria-label={`Show ${source.label} in My Attention`}
                  />
                </li>
              ))}
            </ul>
          </PanelCard>

          {/* ——— behaviour ——— */}
          {config && (
            <PanelCard title="How it looks" description="Granular overrides. The level above re-derives from these, so the switch never lies.">
              <div className="grid gap-5 sm:grid-cols-2">
                <div>
                  <FieldLabel>Look cadence</FieldLabel>
                  <Select
                    value={String(config.cadenceMinutes)}
                    onValueChange={(value) =>
                      void run("cadence", () => api.proactiveSetConfig({ ...config, cadenceMinutes: Number(value) }), "Cadence saved")
                    }
                  >
                    <SelectTrigger aria-label="Look cadence"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CADENCES.map((m) => (
                        <SelectItem key={m} value={String(m)}>Every {m} minutes</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <FieldLabel>Quietest finding raised</FieldLabel>
                  <Select
                    value={config.minSeverity}
                    onValueChange={(value) =>
                      void run("severity", () => api.proactiveSetConfig({ ...config, minSeverity: value as KubernisSeverity }), "Severity floor saved")
                    }
                  >
                    <SelectTrigger aria-label="Minimum severity"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="info">Everything (info+)</SelectItem>
                      <SelectItem value="suggestion">Suggestions and up</SelectItem>
                      <SelectItem value="warning">Warnings only</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <FieldLabel hint="Toasts per day; findings always land in the inbox below.">Interruptions per day</FieldLabel>
                  <div className="flex gap-2">
                    <TextInput
                      value={budgetDraft}
                      onChange={(e) => setBudgetDraft(e.target.value.replace(/[^0-9]/g, ""))}
                      inputMode="numeric"
                      aria-label="Interruptions per day"
                      placeholder={status?.budget ? String(status.budget.limit) : "3"}
                    />
                    <PrimaryButton
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          "budget",
                          () => api.proactiveBudgetSet(budgetDraft.trim() ? Number(budgetDraft) : null),
                          "Budget saved",
                        )
                      }
                    >
                      Save
                    </PrimaryButton>
                  </div>
                </div>
                <div>
                  <FieldLabel hint="Also look in folders your tasks already work in.">Task workspaces</FieldLabel>
                  <div className="flex h-9 items-center">
                    <Switch
                      checked={config.includeTaskWorkspaces}
                      onCheckedChange={(checked) =>
                        void run("workspaces", () => api.proactiveSetConfig({ ...config, includeTaskWorkspaces: checked }), checked ? "Task workspaces watched" : "Task workspaces off")
                      }
                      aria-label="Watch task workspaces"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-6 grid gap-5 sm:grid-cols-2">
                <div>
                  <FieldLabel hint="One short brief at 09:00, only on days something happened.">Daily brief</FieldLabel>
                  <div className="flex h-9 items-center gap-3">
                    <Switch
                      checked={config.dailyBrief === true}
                      onCheckedChange={(checked) =>
                        void run("brief", () => api.proactiveSetConfig({ ...config, dailyBrief: checked }), checked ? "Daily brief on" : "Daily brief off")
                      }
                      aria-label="Daily brief"
                    />
                    <span className="text-[length:var(--t-12)] text-muted-foreground">09:00 in your brief zone</span>
                  </div>
                </div>
                <div>
                  <FieldLabel>Brief timezone</FieldLabel>
                  <Select
                    value={config.briefTimezone ?? "UTC"}
                    onValueChange={(value) =>
                      void run("brief-tz", () => api.proactiveSetConfig({ ...config, briefTimezone: value }), "Brief timezone saved")
                    }
                  >
                    <SelectTrigger aria-label="Brief timezone"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {BRIEF_ZONES.map((zone) => (
                        <SelectItem key={zone} value={zone}>{zone}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="mt-6">
                <FieldLabel hint="No toasts inside this window; the inbox still fills.">Quiet hours</FieldLabel>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={String(status?.quietHours?.start ?? 22)}
                    onValueChange={(value) =>
                      void run("quiet", () => api.proactiveQuietSet({ start: Number(value), end: status?.quietHours?.end ?? 7 }), "Quiet hours saved")
                    }
                  >
                    <SelectTrigger className="w-28" aria-label="Quiet hours start"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {HOURS.map((h) => (
                        <SelectItem key={h} value={String(h)}>{String(h).padStart(2, "0")}:00</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="text-[length:var(--t-12)] text-muted-foreground">to</span>
                  <Select
                    value={String(status?.quietHours?.end ?? 7)}
                    onValueChange={(value) =>
                      void run("quiet", () => api.proactiveQuietSet({ start: status?.quietHours?.start ?? 22, end: Number(value) }), "Quiet hours saved")
                    }
                  >
                    <SelectTrigger className="w-28" aria-label="Quiet hours end"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {HOURS.map((h) => (
                        <SelectItem key={h} value={String(h)}>{String(h).padStart(2, "0")}:00</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {status?.quietHours && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void run("quiet-clear", () => api.proactiveQuietSet(null), "Quiet hours cleared")}
                      className="h-8 rounded-[var(--shape-control)] border border-border px-3 text-[length:var(--t-12)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <p className="mt-6 flex items-start gap-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                Standing checks live in <span className="font-mono">data/proactive/scratch.md</span> — edit that file
                and the watcher picks due checks (with their own intervals) up on its next look.
              </p>
            </PanelCard>
          )}

          {/* ——— inbox ——— */}
          <PanelCard
            title="Inbox"
            description="Findings the watcher raised. Act starts real work under your permission mode; dismissing teaches the observer that raised it."
          >
            {openInsights.length === 0 ? (
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                Nothing waiting. When the watcher finds something, it lands here — quiet hours and budgets only
                ever hold back the toast, never this list.
              </p>
            ) : (
              <ul className="space-y-2">
                {openInsights.map((insight: ProactiveInsight) => (
                  <li
                    key={insight.id}
                    className="flex items-start gap-3 rounded-xl border border-border/70 bg-card/40 px-3.5 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 text-[length:var(--t-13)] font-medium text-foreground">
                        <span className={cn("rounded-full border px-1.5 py-px text-[length:var(--t-11)] capitalize", severityTone(insight.severity))}>
                          {insight.severity}
                        </span>
                        {insight.title}
                      </p>
                      <p className="mt-1 line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                        {insight.description}
                      </p>
                      <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                        {insight.workspaceLabel} · {timeAgo(insight.firstSeenAt)}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      <PrimaryButton
                        disabled={busy !== null}
                        onClick={() => void run(`act:${insight.id}`, () => api.proactiveAct(insight.id), "Work started")}
                      >
                        <Play className="size-3.5" aria-hidden /> Act
                      </PrimaryButton>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void run(`dismiss:${insight.id}`, () => api.proactiveDismiss(insight.id, "not_useful"), "Dismissed")}
                        className="h-8 rounded-[var(--shape-control)] border border-border px-3 text-[length:var(--t-12)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                      >
                        Dismiss
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {dismissedInsights.length > 0 && (
              <div className="mt-5 border-t border-border/60 pt-4">
                <h4 className="text-[length:var(--t-12)] font-medium text-foreground">
                  Dismissed
                </h4>
                <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  Findings you put away. Restore returns one to the inbox and eases the penalty on its
                  source.
                </p>
                <ul className="mt-2.5 space-y-1.5">
                  {dismissedInsights.map((insight: ProactiveInsight) => (
                    <li
                      key={insight.id}
                      className="flex items-center gap-3 rounded-xl border border-border/60 bg-card/30 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[length:var(--t-12)] text-foreground/85">
                          {insight.title}
                        </p>
                        <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
                          {insight.workspaceLabel}
                          {insight.dismissedAt ? ` · dismissed ${timeAgo(insight.dismissedAt)}` : ""}
                        </p>
                      </div>
                      <GhostButton
                        className="h-8 shrink-0 px-3 text-[length:var(--t-12)]"
                        disabled={busy !== null}
                        aria-label={`Restore ${insight.title}`}
                        onClick={() =>
                          void run(
                            `restore:${insight.id}`,
                            () => api.proactiveRestore(insight.id),
                            "Restored",
                          )
                        }
                      >
                        Restore
                      </GhostButton>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </PanelCard>

          {/* ——— activity ——— */}
          {activity.length > 0 && (
            <PanelCard title="Recent activity" description="Every raise, surface, dismissal, and act, newest first.">
              <ul className="space-y-1.5">
                {activity.slice(0, 15).map((entry) => (
                  <li key={entry.id} className="flex items-baseline gap-2 text-[length:var(--t-12)]">
                    <span className="w-20 shrink-0 font-mono text-[length:var(--t-11)] uppercase text-muted-foreground">
                      {entry.kind}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-foreground/85">
                      {entry.title ?? entry.detail ?? ""}
                    </span>
                    {entry.at && <span className="shrink-0 text-muted-foreground">{timeAgo(entry.at)}</span>}
                  </li>
                ))}
              </ul>
            </PanelCard>
          )}
        </>
      )}
    </div>
  );
}
