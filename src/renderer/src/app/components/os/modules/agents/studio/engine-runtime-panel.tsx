"use client";

/* ============================================================================
   AGENT STUDIO — Engine Runtime Panel (detail-settings.tsx)
   ----------------------------------------------------------------------------
   Displays an agent's live, backend-bound:
     01 Engine Policy Contract   (straight from `@shared/engines`)
     02 Isolated Memory Layer    (real stats, search, add, delete via
                                  `window.selfimpulse.engine.*`, honest
                                  unavailable/empty states — zero fake metrics)
     03 Durable Execution        (4-axis budgets, Two-Stage Drift Guard status,
                                  real SQLite telemetry, parked approvals/timers,
                                  scoped kill-switches via
                                  `window.selfimpulse.durable.*`)
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Database,
  Pause,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Timer,
  Trash2,
  X,
} from "@/components/ui/icons";
import { engineSpec } from "@shared/engines";
import type { EngineId } from "@shared/engines";
import type {
  DurableApprovalView,
  DurableKillSwitchView,
  DurableRunListView,
  DurableTelemetryView,
  EngineMemoryEntryView,
  EngineMemoryProvenanceView,
  EngineMemorySearchHitView,
  EngineMemoryStatsView,
} from "@shared/types";
import { cn } from "@/lib/utils";
import { EngineSpecMatrix } from "./engine-selector";
import "./studio.css";

const FOCUS =
  "focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--accent-signal,var(--ring))] focus-visible:ring-offset-1 focus-visible:ring-offset-background";

function formatDuration(ms: number): string {
  if (ms >= 3_600_000) return `${Math.round((ms / 3_600_000) * 10) / 10}h`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;
  if (ms >= 1_000) return `${Math.round(ms / 1_000)}s`;
  return `${Math.max(0, Math.round(ms))}ms`;
}

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

function engineBridge() {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse?.engine;
  return api && typeof api.memoryStats === "function" ? api : undefined;
}

function durableBridge() {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse?.durable;
  return api && typeof api.telemetry === "function" ? api : undefined;
}

export interface EngineRuntimePanelProps {
  agentId: string;
  engineId: EngineId;
  tenantId?: string;
  workspaceId?: string;
}

export function EngineRuntimePanel({
  agentId,
  engineId,
  tenantId = "default",
  workspaceId = "default",
}: EngineRuntimePanelProps) {
  const spec = useMemo(() => engineSpec(engineId), [engineId]);

  const scope = useMemo(
    () =>
      engineId === "work"
        ? { engineId, agentId, tenantId, workspaceId }
        : { engineId, agentId },
    [engineId, agentId, tenantId, workspaceId],
  );

  /* ── Isolated Memory Layer state ── */
  const [memAvailable, setMemAvailable] = useState<boolean>(true);
  const [memLoading, setMemLoading] = useState(false);
  const [memError, setMemError] = useState<string | null>(null);
  const [memStats, setMemStats] = useState<EngineMemoryStatsView | null>(null);
  const [memEntries, setMemEntries] = useState<EngineMemoryEntryView[]>([]);
  const [memHits, setMemHits] = useState<EngineMemorySearchHitView[] | null>(null);
  const [memQuery, setMemQuery] = useState("");
  const [memAddOpen, setMemAddOpen] = useState(false);
  const [memBusyId, setMemBusyId] = useState<string | null>(null);
  const [newCategory, setNewCategory] = useState<string>(spec.memoryLayer.categories[0] ?? "semantic");
  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newSourceRef, setNewSourceRef] = useState("");
  const [newSourceType, setNewSourceType] =
    useState<EngineMemoryProvenanceView["sourceType"]>("user");

  /* ── Durable Execution state ── */
  const [durAvailable, setDurAvailable] = useState<boolean>(true);
  const [durLoading, setDurLoading] = useState(false);
  const [durError, setDurError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<DurableTelemetryView | null>(null);
  const [runList, setRunList] = useState<DurableRunListView | null>(null);
  const [durBusy, setDurBusy] = useState<string | null>(null);
  const [freezeScheduleId, setFreezeScheduleId] = useState("");

  useEffect(() => {
    setNewCategory(spec.memoryLayer.categories[0] ?? "semantic");
  }, [spec.memoryLayer.categories]);

  const loadMemory = useCallback(async () => {
    const api = engineBridge();
    if (!api) {
      setMemAvailable(false);
      setMemStats(null);
      setMemEntries([]);
      setMemHits(null);
      setMemError(null);
      return;
    }
    setMemAvailable(true);
    setMemLoading(true);
    setMemError(null);
    try {
      const [stats, list] = await Promise.all([
        api.memoryStats(scope),
        api.listMemory({ ...scope, limit: 25 }),
      ]);
      setMemStats(stats);
      setMemEntries(list);
      setMemHits(null);
    } catch (caught) {
      setMemError(
        caught instanceof Error ? caught.message : "Could not read the isolated memory store.",
      );
    } finally {
      setMemLoading(false);
    }
  }, [scope]);

  const searchMemory = useCallback(
    async (query: string) => {
      const trimmed = query.trim();
      if (!trimmed) {
        setMemHits(null);
        return;
      }
      const api = engineBridge();
      if (!api || typeof api.searchMemory !== "function") return;
      setMemLoading(true);
      setMemError(null);
      try {
        const hits = await api.searchMemory({ ...scope, query: trimmed, limit: 20 });
        setMemHits(hits);
      } catch (caught) {
        setMemError(caught instanceof Error ? caught.message : "Memory search failed.");
      } finally {
        setMemLoading(false);
      }
    },
    [scope],
  );

  const addMemory = async () => {
    const api = engineBridge();
    if (!api || typeof api.writeMemory !== "function") return;
    const content = newContent.trim();
    if (!content) {
      setMemError("Memory content is required.");
      return;
    }
    setMemBusyId("write");
    setMemError(null);
    try {
      await api.writeMemory({
        ...scope,
        category: newCategory,
        ...(newTitle.trim() ? { title: newTitle.trim() } : {}),
        content,
        ...(engineId === "work"
          ? {
              provenance: {
                sourceType: newSourceType,
                sourceRef: newSourceRef.trim() || `agent-settings:${agentId}`,
                inheritedPermission: "workspace-member",
              },
            }
          : {
              sourcePermission: "private-local",
              userEditable: true,
            }),
      });
      setNewTitle("");
      setNewContent("");
      setNewSourceRef("");
      setMemAddOpen(false);
      await loadMemory();
    } catch (caught) {
      setMemError(caught instanceof Error ? caught.message : "Could not write memory entry.");
    } finally {
      setMemBusyId(null);
    }
  };

  const deleteMemory = async (id: string) => {
    const api = engineBridge();
    if (!api || typeof api.deleteMemory !== "function") return;
    setMemBusyId(id);
    setMemError(null);
    try {
      await api.deleteMemory({ ...scope, id, actorId: "operator" });
      await loadMemory();
      if (memQuery.trim()) await searchMemory(memQuery);
    } catch (caught) {
      setMemError(caught instanceof Error ? caught.message : "Could not delete memory entry.");
    } finally {
      setMemBusyId(null);
    }
  };

  const loadDurable = useCallback(async () => {
    const api = durableBridge();
    if (!api) {
      setDurAvailable(false);
      setTelemetry(null);
      setRunList(null);
      setDurError(null);
      return;
    }
    setDurAvailable(true);
    setDurLoading(true);
    setDurError(null);
    try {
      const [snap, list] = await Promise.all([
        api.telemetry(),
        api.listRuns({ tenantId, limit: 20 }),
      ]);
      setTelemetry(snap);
      setRunList(list);
    } catch (caught) {
      setDurError(
        caught instanceof Error ? caught.message : "Could not read durable runtime telemetry.",
      );
    } finally {
      setDurLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    void loadMemory();
    void loadDurable();
  }, [loadMemory, loadDurable]);

  const decideApproval = async (approval: DurableApprovalView, decision: "approve" | "reject") => {
    const api = durableBridge();
    if (!api) return;
    setDurBusy(approval.approvalId);
    setDurError(null);
    try {
      if (decision === "approve") {
        await api.approve({
          approvalId: approval.approvalId,
          approver: "operator",
          tenantId: approval.tenantId,
          runId: approval.runId,
          stepId: approval.stepId,
          argsHash: approval.argsHash,
          policyVersion: approval.policyVersion,
          configRevision: approval.configRevision,
        });
      } else {
        await api.reject({
          approvalId: approval.approvalId,
          approver: "operator",
          reason: "Rejected from Agent Settings",
        });
      }
      await loadDurable();
    } catch (caught) {
      setDurError(
        caught instanceof Error ? caught.message : `Could not ${decision} approval.`,
      );
    } finally {
      setDurBusy(null);
    }
  };

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setDurBusy(key);
    setDurError(null);
    try {
      await fn();
      await loadDurable();
    } catch (caught) {
      setDurError(caught instanceof Error ? caught.message : "Runtime control action failed.");
    } finally {
      setDurBusy(null);
    }
  };

  const activeSwitches: DurableKillSwitchView[] =
    telemetry?.activeKillSwitches ?? runList?.activeKillSwitches ?? [];
  const mutationsHalted = activeSwitches.some(
    (sw) => sw.active && sw.scope === "global_mutations",
  );
  const displayedEntries = memHits ? memHits.map((hit) => hit.entry) : memEntries;
  const citationByEntry = useMemo(() => {
    const map = new Map<string, string>();
    if (memHits) {
      for (const hit of memHits) {
        if (hit.citation) map.set(hit.entry.id, `${hit.citation.sourceType}: ${hit.citation.sourceRef}`);
      }
    }
    return map;
  }, [memHits]);

  return (
    <div className="space-y-3" data-engine-runtime-panel={engineId}>
      {/* 01 Engine Policy Matrix straight from @shared/engines */}
      <EngineSpecMatrix engineId={engineId} compact />

      {/* 02 Isolated Memory Layer */}
      <div className="si-runtime-panel" aria-label={spec.memoryLayer.label}>
        <div className="si-runtime-band flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h4 className="si-spec-heading">
              <Database className="size-3 text-[var(--accent-signal)]" strokeWidth={1.85} aria-hidden />
              {spec.memoryLayer.label}
            </h4>
            <p className="si-telemetry mt-0.5 text-[10.5px] text-muted-foreground">
              {spec.memoryLayer.dbFile} · cross-engine export: {spec.memoryLayer.crossEngineExport}
            </p>
          </div>
          {memAvailable && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMemAddOpen((open) => !open)}
                className={cn("si-ghost-btn h-7 px-2.5 text-[11px]", FOCUS)}
              >
                <Plus className="size-3" strokeWidth={2} aria-hidden />
                Add entry
              </button>
              <button
                type="button"
                aria-label="Refresh isolated memory"
                onClick={() => void loadMemory()}
                disabled={memLoading}
                className={cn("si-ghost-btn h-7 px-2", FOCUS)}
              >
                <RefreshCw
                  className={cn("size-3", memLoading && "animate-spin motion-reduce:animate-none")}
                  strokeWidth={1.8}
                  aria-hidden
                />
              </button>
            </div>
          )}
        </div>

        {!memAvailable ? (
          <div className="si-runtime-band">
            <p className="text-[11.5px] leading-relaxed text-muted-foreground">
              The isolated memory bridge is unavailable in this window, so live vault entries and
              counts cannot be read here.
            </p>
          </div>
        ) : (
          <>
            {/* Real memory stats */}
            {memStats && (
              <div className="si-runtime-band">
                <div className="si-runtime-metrics">
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] uppercase tracking-[0.06em] text-muted-foreground">
                      Active
                    </span>
                    <span className="si-telemetry text-[14px] font-medium text-foreground">
                      {memStats.activeEntries}
                    </span>
                  </div>
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] uppercase tracking-[0.06em] text-muted-foreground">
                      Expired
                    </span>
                    <span className="si-telemetry text-[14px] font-medium text-foreground">
                      {memStats.expiredEntries}
                    </span>
                  </div>
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] uppercase tracking-[0.06em] text-muted-foreground">
                      Schema
                    </span>
                    <span className="si-telemetry text-[14px] font-medium text-foreground">
                      v{memStats.schemaVersion}
                    </span>
                  </div>
                  {memStats.auditLogCount != null && (
                    <div className="si-runtime-metric">
                      <span className="si-telemetry block text-[9.5px] uppercase tracking-[0.06em] text-muted-foreground">
                        Audit log
                      </span>
                      <span className="si-telemetry text-[14px] font-medium text-foreground">
                        {memStats.auditLogCount}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Add entry inline form */}
            {memAddOpen && (
              <div className="si-runtime-band space-y-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                      Category
                    </span>
                    <select
                      aria-label="Memory category"
                      value={newCategory}
                      onChange={(event) => setNewCategory(event.target.value)}
                      className="si-plate-inset h-8 w-full px-2.5 text-[12px] text-foreground outline-none"
                    >
                      {spec.memoryLayer.categories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                      Title
                    </span>
                    <input
                      aria-label="Memory title"
                      value={newTitle}
                      onChange={(event) => setNewTitle(event.target.value)}
                      placeholder="Concise label"
                      className="si-plate-inset h-8 w-full px-2.5 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/70"
                    />
                  </label>
                </div>
                {spec.memoryLayer.provenanceRequired && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="block space-y-1">
                      <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                        Source type
                      </span>
                      <select
                        aria-label="Provenance source type"
                        value={newSourceType}
                        onChange={(event) =>
                          setNewSourceType(
                            event.target.value as EngineMemoryProvenanceView["sourceType"],
                          )
                        }
                        className="si-plate-inset h-8 w-full px-2.5 text-[12px] text-foreground outline-none"
                      >
                        {(["user", "document", "code", "tool", "web", "ticket", "meeting", "api", "agent"] as const).map(
                          (src) => (
                            <option key={src} value={src}>
                              {src}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                        Source ref
                      </span>
                      <input
                        aria-label="Provenance source reference"
                        value={newSourceRef}
                        onChange={(event) => setNewSourceRef(event.target.value)}
                        placeholder="doc://runbook or PR #12"
                        className="si-plate-inset h-8 w-full px-2.5 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/70"
                      />
                    </label>
                  </div>
                )}
                <textarea
                  aria-label="Memory content"
                  rows={2}
                  value={newContent}
                  onChange={(event) => setNewContent(event.target.value)}
                  placeholder="Fact, preference, or runbook note to store in this isolated database…"
                  className="si-plate-inset w-full resize-none px-2.5 py-2 text-[12px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMemAddOpen(false)}
                    className={cn("si-ghost-btn h-7 px-2.5 text-[11px]", FOCUS)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={memBusyId === "write" || !newContent.trim()}
                    onClick={() => void addMemory()}
                    className={cn(
                      "inline-flex h-7 items-center rounded-[7px] bg-[var(--accent-signal)] px-3 text-[11px] font-semibold text-[var(--accent-ink)] disabled:opacity-45",
                      FOCUS,
                    )}
                  >
                    {memBusyId === "write" ? "Saving…" : "Save to vault"}
                  </button>
                </div>
              </div>
            )}

            {/* Search bar */}
            <div className="si-runtime-band space-y-2">
              <div className="flex items-center gap-2">
                <label className="relative min-w-0 flex-1">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground"
                    strokeWidth={1.8}
                    aria-hidden
                  />
                  <input
                    type="search"
                    aria-label="Search isolated memory"
                    value={memQuery}
                    onChange={(event) => setMemQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void searchMemory(memQuery);
                      }
                    }}
                    placeholder={`Search ${spec.memoryLayer.label}…`}
                    className="si-plate-inset h-8 w-full pl-7 pr-2.5 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/70"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void searchMemory(memQuery)}
                  disabled={memLoading}
                  className={cn("si-ghost-btn h-8 shrink-0 px-2.5 text-[11px]", FOCUS)}
                >
                  Search
                </button>
              </div>

              {memError && (
                <p role="alert" className="text-[11px] text-destructive">
                  {memError}
                </p>
              )}

              {displayedEntries.length === 0 ? (
                <p className="py-1 text-[11.5px] text-muted-foreground">
                  {memLoading
                    ? "Reading isolated memory…"
                    : memQuery.trim()
                      ? `No entries matched “${memQuery.trim()}”.`
                      : `No entries in ${spec.memoryLayer.label} yet.`}
                </p>
              ) : (
                <ul className="divide-y divide-[var(--hairline)] overflow-hidden rounded-[9px] border border-[var(--hairline)]">
                  {displayedEntries.map((entry) => {
                    const citation = citationByEntry.get(entry.id);
                    return (
                      <li key={entry.id} className="flex items-start gap-2.5 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[12px] font-medium text-foreground">
                              {entry.title || entry.category}
                            </span>
                            <span className="si-chip-mono text-[9.5px]">{entry.category}</span>
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-muted-foreground">
                            {entry.content}
                          </p>
                          {(citation || entry.provenance) && (
                            <p className="si-telemetry mt-1 truncate text-[10px] text-muted-foreground">
                              {citation ?? `${entry.provenance!.sourceType}: ${entry.provenance!.sourceRef}`}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={`Delete memory ${entry.title || entry.id}`}
                          disabled={memBusyId === entry.id}
                          onClick={() => void deleteMemory(entry.id)}
                          className={cn(
                            "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-40",
                            FOCUS,
                          )}
                        >
                          <Trash2 className="size-3" strokeWidth={1.8} aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </div>

      {/* 03 Durable Execution Controls */}
      <div className="si-runtime-panel" aria-label="Durable execution controls">
        <div className="si-runtime-band flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h4 className="si-spec-heading">
              <Timer className="size-3 text-[var(--accent-signal)]" strokeWidth={1.85} aria-hidden />
              Durable Execution Controls
            </h4>
            <p className="si-telemetry mt-0.5 text-[10.5px] text-muted-foreground">
              {spec.durablePolicy.enabled ? "wall-2 serialized" : "local guarded"} · drift:{" "}
              {spec.driftGuardDefaults.check1AtApproval && spec.driftGuardDefaults.check2AtExecution
                ? "C1+C2 active"
                : "C1 only"}{" "}
              · timeout: never auto-approves
            </p>
          </div>
          {durAvailable && (
            <button
              type="button"
              aria-label="Refresh durable telemetry"
              onClick={() => void loadDurable()}
              disabled={durLoading}
              className={cn("si-ghost-btn h-7 px-2", FOCUS)}
            >
              <RefreshCw
                className={cn("size-3", durLoading && "animate-spin motion-reduce:animate-none")}
                strokeWidth={1.8}
                aria-hidden
              />
            </button>
          )}
        </div>

        {/* 4-axis budget contract */}
        <div className="si-runtime-band">
          <p className="si-telemetry mb-1.5 text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
            4-axis budget policy
          </p>
          <div className="si-runtime-metrics">
            <div className="si-runtime-metric">
              <span className="si-telemetry block text-[9.5px] uppercase text-muted-foreground">
                Deadline
              </span>
              <span className="si-telemetry text-[12.5px] text-foreground">
                {formatDuration(spec.budgetDefaults.maxRunDeadlineMs)}
              </span>
            </div>
            <div className="si-runtime-metric">
              <span className="si-telemetry block text-[9.5px] uppercase text-muted-foreground">
                Step cap
              </span>
              <span className="si-telemetry text-[12.5px] text-foreground">
                {spec.budgetDefaults.maxStepsPerTask}
              </span>
            </div>
            <div className="si-runtime-metric">
              <span className="si-telemetry block text-[9.5px] uppercase text-muted-foreground">
                Tokens / cost
              </span>
              <span className="si-telemetry text-[12.5px] text-foreground">
                {formatTokens(spec.budgetDefaults.maxTokensPerRun)} · $
                {spec.budgetDefaults.maxSpendPerTaskUsd}
              </span>
            </div>
            <div className="si-runtime-metric">
              <span className="si-telemetry block text-[9.5px] uppercase text-muted-foreground">
                Retries
              </span>
              <span className="si-telemetry text-[12.5px] text-foreground">
                {spec.budgetDefaults.maxRetriesPerStep} max
              </span>
            </div>
          </div>
        </div>

        {!durAvailable ? (
          <div className="si-runtime-band">
            <p className="text-[11.5px] leading-relaxed text-muted-foreground">
              The durable execution bridge is unavailable in this window, so live run telemetry,
              parked approvals, and kill-switches cannot be controlled here.
            </p>
          </div>
        ) : (
          <>
            {/* Live SQLite telemetry */}
            {telemetry && (
              <div className="si-runtime-band">
                <p className="si-telemetry mb-1.5 text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
                  Live telemetry
                </p>
                <div className="si-runtime-metrics">
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] text-muted-foreground">
                      WAIT HUMAN
                    </span>
                    <span className="si-telemetry text-[13.5px] text-foreground">
                      {telemetry.parkedWaitingHuman}
                    </span>
                  </div>
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] text-muted-foreground">
                      WAIT TIMER
                    </span>
                    <span className="si-telemetry text-[13.5px] text-foreground">
                      {telemetry.parkedWaitingTimer}
                    </span>
                  </div>
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] text-muted-foreground">
                      DRIFT ABORT
                    </span>
                    <span className="si-telemetry text-[13.5px] text-foreground">
                      {telemetry.driftAborts}
                    </span>
                  </div>
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] text-muted-foreground">
                      STALE FENCE
                    </span>
                    <span className="si-telemetry text-[13.5px] text-foreground">
                      {telemetry.staleFenceRejects}
                    </span>
                  </div>
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] text-muted-foreground">
                      UNKNOWN
                    </span>
                    <span className="si-telemetry text-[13.5px] text-foreground">
                      {telemetry.unknownInvocations}
                    </span>
                  </div>
                  <div className="si-runtime-metric">
                    <span className="si-telemetry block text-[9.5px] text-muted-foreground">
                      BUDGET HIT
                    </span>
                    <span className="si-telemetry text-[13.5px] text-foreground">
                      {telemetry.budgetHits}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Scoped kill-switches */}
            <div className="si-runtime-band space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="si-telemetry inline-flex items-center gap-1.5 text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                  <ShieldAlert className="size-3" strokeWidth={1.8} aria-hidden />
                  Scoped kill-switches
                </span>
                <span className="si-telemetry text-[10px] text-muted-foreground">
                  {activeSwitches.filter((sw) => sw.active).length} active
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-active={mutationsHalted || undefined}
                  disabled={durBusy !== null}
                  onClick={() =>
                    void runAction("mutations", () => {
                      const api = durableBridge()!;
                      return mutationsHalted
                        ? api.resumeMutations()
                        : api.haltMutations({
                            reason: "Operator halted mutations from Agent Settings",
                            activatedBy: "operator",
                          });
                    })
                  }
                  className={cn("si-kill-btn", FOCUS)}
                >
                  {mutationsHalted ? (
                    <>
                      <ShieldCheck className="size-3.5" strokeWidth={1.85} aria-hidden />
                      Resume mutations
                    </>
                  ) : (
                    <>
                      <Square className="size-3" strokeWidth={2} aria-hidden />
                      Halt mutations
                    </>
                  )}
                </button>

                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <input
                    aria-label="Schedule id to freeze"
                    value={freezeScheduleId}
                    onChange={(event) => setFreezeScheduleId(event.target.value)}
                    placeholder="schedule_id"
                    className="si-plate-inset h-[30px] min-w-[110px] flex-1 px-2.5 si-telemetry text-[11px] text-foreground outline-none placeholder:text-muted-foreground/65"
                  />
                  <button
                    type="button"
                    disabled={durBusy !== null || !freezeScheduleId.trim()}
                    onClick={() =>
                      void runAction("freeze", async () => {
                        await durableBridge()!.freezeSchedule({
                          scheduleId: freezeScheduleId.trim(),
                          reason: "Operator froze schedule from Agent Settings",
                          activatedBy: "operator",
                        });
                        setFreezeScheduleId("");
                      })
                    }
                    className={cn("si-kill-btn shrink-0", FOCUS)}
                  >
                    Freeze schedule
                  </button>
                </div>
              </div>

              {durError && (
                <p role="alert" className="text-[11px] text-destructive">
                  {durError}
                </p>
              )}
            </div>

            {/* Parked approvals & active runs */}
            <div className="si-runtime-band space-y-2.5">
              <div>
                <p className="si-telemetry mb-1.5 text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
                  Parked approvals ({runList?.pendingApprovals.length ?? 0}) · timers (
                  {runList?.pendingTimers.length ?? 0})
                </p>
                {!runList || runList.pendingApprovals.length === 0 ? (
                  <p className="text-[11.5px] text-muted-foreground">
                    No parked approvals waiting on human review.
                  </p>
                ) : (
                  <ul className="divide-y divide-[var(--hairline)] overflow-hidden rounded-[9px] border border-[var(--hairline)]">
                    {runList.pendingApprovals.map((approval) => (
                      <li
                        key={approval.approvalId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="si-telemetry truncate text-[11.5px] font-medium text-foreground">
                            {approval.op} → {approval.target}
                          </p>
                          <p className="si-telemetry text-[10px] text-muted-foreground">
                            run: {approval.runId} · rev: {approval.configRevision}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={durBusy === approval.approvalId}
                            onClick={() => void decideApproval(approval, "approve")}
                            className={cn(
                              "inline-flex h-7 items-center gap-1 rounded-[7px] bg-[var(--accent-signal)] px-2.5 text-[11px] font-semibold text-[var(--accent-ink)] disabled:opacity-45",
                              FOCUS,
                            )}
                          >
                            <Check className="size-3" strokeWidth={2.5} aria-hidden />
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={durBusy === approval.approvalId}
                            onClick={() => void decideApproval(approval, "reject")}
                            className={cn("si-ghost-btn h-7 px-2.5 text-[11px]", FOCUS)}
                          >
                            <X className="size-3" strokeWidth={2} aria-hidden />
                            Reject
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {runList && runList.runs.length > 0 && (
                <div>
                  <p className="si-telemetry mb-1.5 text-[9.5px] uppercase tracking-[0.08em] text-muted-foreground">
                    Tracked runs ({runList.runs.length})
                  </p>
                  <ul className="divide-y divide-[var(--hairline)] overflow-hidden rounded-[9px] border border-[var(--hairline)]">
                    {runList.runs.slice(0, 6).map((run) => (
                      <li
                        key={run.runId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="si-telemetry truncate text-[11.5px] text-foreground">
                            {run.workflowName} ({run.workflowVersion})
                          </p>
                          <p className="si-telemetry text-[10px] text-muted-foreground">
                            {run.state} · steps: {run.stepCount} · fence #{run.fenceTok}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={`Pause run ${run.runId}`}
                          disabled={durBusy === run.runId}
                          onClick={() =>
                            void runAction(run.runId, () =>
                              durableBridge()!.pauseRun({
                                runId: run.runId,
                                reason: "Operator paused run from Agent Settings",
                                activatedBy: "operator",
                              }),
                            )
                          }
                          className={cn("si-kill-btn h-7 px-2 text-[10.5px]", FOCUS)}
                        >
                          <Pause className="size-3" strokeWidth={2} aria-hidden />
                          Pause run
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
