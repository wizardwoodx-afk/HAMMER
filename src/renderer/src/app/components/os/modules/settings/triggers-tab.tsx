"use client";

/* ============================================================================
   SETTINGS · TRIGGERS — what starts agents with nobody at the keyboard
   ----------------------------------------------------------------------------
   The trigger registry. Each row carries the real enable Switch (writes
   updateSchedule), the kind, the owning agent, the raw pattern, and the fire
   times; expanding a row reveals the code filter — the thing that drops noise
   before any model runs — plus the recent run log with session links where a
   run produced one.
   ========================================================================= */

import { Fragment, useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, Timer, XCircle, Zap } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { OsAgent, OsSessionSummary, OsTrigger, TriggerKind } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useWindowStore } from "@/lib/stores/window-store";
import { EmptyState, formatNumber, timeAgo } from "@/components/os/primitives";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { InfoChip, SettingsSection, SettingRow, SettingValue } from "./shared";
import { AgentFace } from "@/components/os/modules/session/agent-face";

const KIND_LABELS: Record<TriggerKind, string> = {
  schedule: "cron",
  webhook: "webhook",
  connector_event: "connector",
  app_event: "app",
  change_request_merged: "on merge",
  loop: "loop",
};

/** "in 8h" — timeAgo's mirror for a scheduled future fire. */
function timeUntil(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(diff)) return "—";
  const mins = Math.round(diff / 60_000);
  if (mins < 1) return "any minute";
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);
  return `in ${days}d`;
}

export function TriggersTab({
  triggers,
  agents,
  sessions,
}: {
  triggers: OsTrigger[];
  agents: OsAgent[];
  sessions: OsSessionSummary[];
}) {
  const openSession = useSelfImpulse((s) => s.openSession);
  const openSessionById = (id: string) => {
    useWindowStore.getState().setWindowsMode(false);
    openSession(id);
  };

  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const isEnabled = (trigger: OsTrigger) => enabled[trigger.id] ?? trigger.enabled;

  const stats = useMemo(() => {
    const isOn = (t: OsTrigger) => enabled[t.id] ?? t.enabled;
    const enabledCount = triggers.filter(isOn).length;
    const firesWeek = triggers.filter(isOn).reduce((sum, t) => sum + t.firesPerWeek, 0);
    const failures = triggers.reduce(
      (sum, t) => sum + (t.recentRuns ?? []).filter((r) => !r.ok).length,
      0,
    );
    return { enabledCount, firesWeek, failures };
  }, [triggers, enabled]);

  const toggleEnabled = async (trigger: OsTrigger, next: boolean) => {
    const api = window.selfimpulse;
    if (!api?.updateSchedule) {
      toast.error("Desktop bridge unavailable", {
        description: "Schedules are managed by the desktop app.",
      });
      return;
    }
    try {
      await api.updateSchedule(trigger.id, { enabled: next });
      setEnabled((prev) => ({ ...prev, [trigger.id]: next }));
      toast(next ? `${trigger.name} enabled` : `${trigger.name} paused`, {
        description: next
          ? `${trigger.patternLabel} — the filter runs before any model does.`
          : "In-flight runs finish; nothing new fires until it is back on.",
      });
    } catch (err) {
      toast.error(`Could not update ${trigger.name}`, {
        description: err instanceof Error ? err.message : "schedule write failed",
      });
    }
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-5">
      {/* ——— stat chips, straight from the registry ——— */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-ring/25 bg-ring/10 px-3 py-1 text-[length:var(--t-12)] font-medium text-foreground">
          <Zap className="size-3 text-ring" strokeWidth={1.8} aria-hidden />
          {stats.enabledCount} enabled
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-3 py-1 text-[length:var(--t-12)] font-medium text-muted-foreground">
          <Timer className="size-3" strokeWidth={1.8} aria-hidden />
          {formatNumber(Math.round(stats.firesWeek))} fires this week
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-destructive/25 bg-destructive/10 px-3 py-1 text-[length:var(--t-12)] font-medium text-destructive">
          <XCircle className="size-3" strokeWidth={1.8} aria-hidden />
          {stats.failures} failed runs (recent)
        </span>
      </div>

      {/* ——— the registry ——— */}
      {triggers.length === 0 ? (
        <div className="rounded-xl border border-border/50 bg-card/50">
          <EmptyState
            icon={Zap}
            title="No triggers yet"
            description="The desktop scheduler has no records for this workspace. Add a schedule from Automations and it appears here with its pattern, cadence, and run log."
          />
        </div>
      ) : (
        <SettingsSection
          label="Scheduled triggers"
          hint={`${triggers.length} record${triggers.length === 1 ? "" : "s"}`}
        >
          {triggers.map((trigger) => {
            const agent = agents.find((a) => a.id === trigger.agentId);
            const open = expanded.has(trigger.id);
            const on = isEnabled(trigger);
            const detailId = `trigger-detail-${trigger.id}`;
            return (
              <Fragment key={trigger.id}>
                <SettingRow
                  className={cn(!on && "opacity-70", open && "bg-secondary/20")}
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      {agent ? (
                        <AgentFace agent={agent} size={18} />
                      ) : (
                        <Zap className="size-3.5 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                      )}
                      <span className="truncate">{trigger.name}</span>
                      <InfoChip>{KIND_LABELS[trigger.kind]}</InfoChip>
                    </span>
                  }
                  description={trigger.patternLabel}
                  control={
                    <>
                      <Switch
                        aria-label={`${on ? "Pause" : "Enable"} ${trigger.name}`}
                        checked={on}
                        onCheckedChange={(next) => void toggleEnabled(trigger, next)}
                      />
                      <button
                        type="button"
                        onClick={() => toggleExpanded(trigger.id)}
                        aria-expanded={open}
                        aria-controls={detailId}
                        aria-label={`${open ? "Hide" : "Show"} details for ${trigger.name}`}
                        className="flex size-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        <ChevronDown
                          className={cn(
                            "size-3.5 transition-transform duration-200 ease-out",
                            open && "rotate-180",
                          )}
                          strokeWidth={1.8}
                          aria-hidden
                        />
                      </button>
                    </>
                  }
                />
                {open && (
                  <div id={detailId} className="space-y-4 px-4 py-4">
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[length:var(--t-12)] sm:grid-cols-4">
                      <div>
                        <dt className="text-muted-foreground">Agent</dt>
                        <dd className="mt-0.5 font-mono text-foreground">{agent?.slug ?? trigger.agentId}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Pattern</dt>
                        <dd className="mt-0.5 truncate font-mono text-foreground" title={trigger.pattern}>
                          {trigger.pattern}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Fires / week</dt>
                        <dd className="mt-0.5 tabular-nums text-foreground">
                          {trigger.firesPerWeek > 0 ? trigger.firesPerWeek : "not reported"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Last fired</dt>
                        <dd className="mt-0.5 text-foreground">
                          {trigger.lastFiredAt ? timeAgo(trigger.lastFiredAt) : "Never"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Next fire</dt>
                        <dd className="mt-0.5 text-foreground">
                          {trigger.nextFireAt ? timeUntil(trigger.nextFireAt) : "not reported"}
                        </dd>
                      </div>
                    </dl>

                    <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
                      {/* ——— the filter ——— */}
                      <div>
                        <p className="mb-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                          Event filter — drops noise before any model runs
                        </p>
                        <pre className="scrollbar-minimal overflow-x-auto rounded-xl border border-border bg-card p-3 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground/85">
                          <code>{trigger.filter || "no filter"}</code>
                        </pre>
                        <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">
                          Evaluates in-process, costs nothing.
                        </p>
                      </div>

                      {/* ——— recent runs ——— */}
                      <div>
                        <p className="mb-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                          Recent runs
                        </p>
                        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                          {(trigger.recentRuns ?? []).map((run, i) => {
                            const session = run.sessionId
                              ? sessions.find((s) => s.id === run.sessionId)
                              : null;
                            return (
                              <li key={i} className="flex items-center justify-between gap-2 px-3 py-2">
                                <span className="flex min-w-0 items-center gap-2">
                                  {run.ok ? (
                                    <CheckCircle2 className="size-3.5 shrink-0 text-success" strokeWidth={1.8} aria-hidden />
                                  ) : (
                                    <XCircle className="size-3.5 shrink-0 text-destructive" strokeWidth={1.8} aria-hidden />
                                  )}
                                  <span className="tabular-nums text-[length:var(--t-12)] text-muted-foreground">
                                    {timeAgo(run.at)}
                                  </span>
                                  {!run.ok && (
                                    <span className="text-[length:var(--t-11)] text-destructive/80">
                                      filtered — no session
                                    </span>
                                  )}
                                </span>
                                {session ? (
                                  <button
                                    type="button"
                                    onClick={() => openSessionById(session.id)}
                                    className="min-h-7 shrink-0 rounded-[var(--shape-control)] border border-border px-2.5 py-1 font-mono text-[length:var(--t-12)] text-muted-foreground transition-[background-color,color,border-color,transform] duration-200 ease-out hover:border-ring/25 hover:bg-accent/60 hover:text-ring active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                                  >
                                    open session →
                                  </button>
                                ) : run.sessionId ? (
                                  <SettingValue mono>{run.sessionId}</SettingValue>
                                ) : null}
                              </li>
                            );
                          })}
                          {(trigger.recentRuns ?? []).length === 0 && (
                            <li className="px-3 py-3 text-[length:var(--t-12)] text-muted-foreground">
                              No runs recorded yet.
                            </li>
                          )}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </SettingsSection>
      )}

      <p className="pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
        {triggers.length} scheduled {triggers.length === 1 ? "trigger" : "triggers"} · every row is a
        real scheduler record; a schedule with no runs yet shows an empty log
      </p>
    </div>
  );
}
