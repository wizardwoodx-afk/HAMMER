"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  Moon,
  Play,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "@/components/ui/icons";
import { toast } from "@/lib/orbit-toast";
import type {
  EphemeralLifecycleStage,
  EphemeralSubagentRun,
  EphemeralSubagentSnapshot,
  EphemeralTriggerKind,
} from "@shared/types";
import { engineDisplayName } from "@shared/engines";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionHeading } from "@/components/os/primitives";
import { SiGeoLoader } from "@/components/loaders/impulse-geo-loader";
import { cn } from "@/lib/utils";

/* ============================================================================
   AGENTS module — Event-Triggered Ephemeral Sub-Agents panel
   ----------------------------------------------------------------------------
   Surfaces live and recent short-lived, isolated sub-agent runs from
   `window.selfimpulse.ephemeralSubagentsList()`. Every run binds to an
   immutable engine ('personal' | 'work'), enforces read-only least-privilege
   tool scoping, emits structured lifecycle events, records an audit entry,
   and disposes cleanly on completion, timeout, or cancellation.
   ========================================================================= */

const TRIGGER_KINDS: { value: EphemeralTriggerKind; label: string }[] = [
  { value: "delegation", label: "Delegation" },
  { value: "schedule", label: "Schedule" },
  { value: "file", label: "File event" },
  { value: "webhook", label: "Webhook" },
];

const STATUS_STYLE: Record<EphemeralLifecycleStage, string> = {
  spawned: "border-ring/30 bg-ring/10 text-ring",
  running: "border-ring/35 bg-ring/12 text-ring",
  completed: "border-success/30 bg-success/10 text-success",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  timed_out: "border-warning/30 bg-warning/10 text-warning",
  cancelled: "border-border bg-secondary/60 text-muted-foreground",
  disposed: "border-border bg-secondary/50 text-muted-foreground",
};

function isActiveStage(stage: EphemeralLifecycleStage): boolean {
  return stage === "spawned" || stage === "running";
}

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatStageLabel(stage: EphemeralLifecycleStage): string {
  return stage.replace(/_/g, " ");
}

function EnginePill({ engineId }: { engineId: "personal" | "work" }) {
  const Icon = engineId === "work" ? Zap : Moon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-[var(--shape-control)] border px-1.5 py-0.5 text-[length:var(--t-11)] font-medium",
        engineId === "work"
          ? "border-ring/25 bg-ring/10 text-ring"
          : "border-border bg-secondary/60 text-muted-foreground",
      )}
    >
      <Icon className="size-3" strokeWidth={1.8} aria-hidden />
      {engineDisplayName(engineId)}
    </span>
  );
}

function StatusPill({ status }: { status: EphemeralLifecycleStage }) {
  const active = isActiveStage(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border px-1.5 py-0.5 text-[length:var(--t-11)] font-medium capitalize",
        STATUS_STYLE[status],
      )}
    >
      {active && <SiGeoLoader size={11} label={formatStageLabel(status)} tone="accent" />}
      {status === "completed" && <Check className="size-3" strokeWidth={2.2} aria-hidden />}
      {(status === "failed" || status === "timed_out") && (
        <CircleAlert className="size-3" strokeWidth={1.9} aria-hidden />
      )}
      {status === "cancelled" && <Ban className="size-3" strokeWidth={1.8} aria-hidden />}
      {formatStageLabel(status)}
    </span>
  );
}

function EphemeralRunRow({
  run,
  onCancel,
  cancelling,
}: {
  run: EphemeralSubagentRun;
  onCancel: (id: string) => void;
  cancelling: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const active = isActiveStage(run.status);

  return (
    <article
      className={cn(
        "px-3.5 py-3 transition-colors duration-200",
        active && "bg-ring/[0.03]",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 rounded-md"
        >
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
              !expanded && "-rotate-90",
            )}
            strokeWidth={1.8}
            aria-hidden
          />
          <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">
            {run.instruction}
          </span>
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          <EnginePill engineId={run.engineId} />
          <span className="rounded-[var(--shape-control)] border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
            {run.triggerKind}
          </span>
          <StatusPill status={run.status} />
          {active && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={cancelling}
              onClick={() => onCancel(run.id)}
              className="h-6 px-2 text-[length:var(--t-11)] text-muted-foreground hover:text-destructive"
            >
              Cancel
            </Button>
          )}
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-5.5 text-[length:var(--t-11)] text-muted-foreground">
        <span className="font-mono">{run.triggerSource}</span>
        <span className="inline-flex items-center gap-1 tabular-nums">
          <Clock3 className="size-3" strokeWidth={1.7} aria-hidden />
          {formatDuration(run.durationMs)} · TTL {Math.round(run.ttlMs / 1000)}s
        </span>
        {run.audited && (
          <span className="inline-flex items-center gap-1 text-success">
            <ShieldCheck className="size-3" strokeWidth={1.8} aria-hidden />
            audited
          </span>
        )}
        {run.disposed && <span className="font-mono text-muted-foreground">disposed</span>}
      </div>

      {active && (
        <div
          className="si-shimmer-rail relative mt-2 h-0.5 overflow-hidden rounded-full"
          role="progressbar"
          aria-label={`Ephemeral run ${run.id} active`}
        />
      )}

      {expanded && (
        <div className="si-panel-mount mt-2.5 space-y-2 border-t border-border/50 pt-2.5 pl-5.5 text-[length:var(--t-12)]">
          <div className="flex flex-wrap gap-3 text-[length:var(--t-11)] text-muted-foreground">
            <span>
              Allowed:{" "}
              <span className="font-mono text-foreground/85">
                {run.allowedTools.length ? run.allowedTools.join(", ") : "none"}
              </span>
            </span>
            {run.deniedTools.length > 0 && (
              <span>
                Denied:{" "}
                <span className="font-mono text-destructive/85">
                  {run.deniedTools.join(", ")}
                </span>
              </span>
            )}
          </div>
          {run.summary && (
            <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">{run.summary}</p>
          )}
          {run.error && (
            <p className="rounded-md border border-destructive/25 bg-destructive/[0.06] px-2.5 py-1.5 font-mono text-[length:var(--t-11)] text-destructive">
              {run.errorCode ? `${run.errorCode}: ` : ""}
              {run.error}
            </p>
          )}
          {run.lifecycle.length > 0 && (
            <ol className="flex flex-wrap items-center gap-1.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
              {run.lifecycle.map((ev, idx) => (
                <li
                  key={`${ev.stage}-${ev.at}-${idx}`}
                  className="inline-flex items-center gap-1 rounded border border-border/70 bg-secondary/40 px-1.5 py-0.5"
                >
                  <span>{formatStageLabel(ev.stage)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </article>
  );
}

export function EphemeralSubagentsPanel() {
  const [snapshot, setSnapshot] = useState<EphemeralSubagentSnapshot | null>(null);
  const [bridgeAvailable, setBridgeAvailable] = useState(true);
  const [triggerOpen, setTriggerOpen] = useState(false);
  const [triggerKind, setTriggerKind] = useState<EphemeralTriggerKind>("delegation");
  const [engineId, setEngineId] = useState<"personal" | "work">("work");
  const [triggerSource, setTriggerSource] = useState("agents-workspace");
  const [instruction, setInstruction] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (typeof api?.ephemeralSubagentsList !== "function") {
      setBridgeAvailable(false);
      return;
    }
    setBridgeAvailable(true);
    try {
      const next = await api.ephemeralSubagentsList({ limit: 20 });
      setSnapshot(next);
    } catch {
      /* keep last known snapshot on transient poll errors */
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
    const id = window.setInterval(() => void loadSnapshot(), 2500);
    return () => window.clearInterval(id);
  }, [loadSnapshot]);

  const handleTrigger = async (e: React.FormEvent) => {
    e.preventDefault();
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (typeof api?.ephemeralSubagentTrigger !== "function") {
      toast.error("Ephemeral sub-agent bridge unavailable");
      return;
    }
    const trimmed = instruction.trim();
    if (!trimmed) {
      toast.error("Enter an instruction for the ephemeral run");
      return;
    }
    setSubmitting(true);
    try {
      const run = await api.ephemeralSubagentTrigger({
        triggerKind,
        triggerSource: triggerSource.trim() || "agents-workspace",
        instruction: trimmed,
        engineId,
        ttlMs: 30_000,
      });
      toast.success(`Triggered ${run.triggerKind} sub-agent`, {
        description: `${engineDisplayName(run.engineId)} · status ${formatStageLabel(run.status)}`,
      });
      setInstruction("");
      setTriggerOpen(false);
      await loadSnapshot();
    } catch (err) {
      toast.error("Could not trigger ephemeral sub-agent", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (id: string) => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (typeof api?.ephemeralSubagentCancel !== "function") return;
    setCancellingId(id);
    try {
      await api.ephemeralSubagentCancel(id);
      await loadSnapshot();
    } catch (err) {
      toast.error("Could not cancel run", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCancellingId(null);
    }
  };

  const runs = snapshot?.runs ?? [];

  return (
    <section aria-label="Ephemeral sub-agents" className="space-y-3">
      <SectionHeading
        label="Short-lived helpers"
        actions={
          <div className="flex items-center gap-2">
            {snapshot && (
              <span className="rounded-full border border-border bg-secondary/50 px-2 py-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {snapshot.activeCount}/{snapshot.maxConcurrency} active
              </span>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Refresh ephemeral sub-agents"
              onClick={() => void loadSnapshot()}
              className="h-7 px-2 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
            </Button>
            <Button
              type="button"
              size="sm"
              variant={triggerOpen ? "secondary" : "outline"}
              onClick={() => setTriggerOpen((v) => !v)}
              className="h-7 gap-1.5 px-2.5 text-[length:var(--t-12)]"
            >
              <Play className="size-3" strokeWidth={1.9} aria-hidden />
              Run one now
            </Button>
          </div>
        }
      />

      {triggerOpen && (
        <form
          onSubmit={handleTrigger}
          className="panel-surface si-panel-mount space-y-3 p-3.5"
        >
          <div className="grid gap-2.5 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="block text-[length:var(--t-11)] font-medium text-muted-foreground">
                Trigger kind
              </span>
              <select
                value={triggerKind}
                onChange={(e) => setTriggerKind(e.target.value as EphemeralTriggerKind)}
                className="h-8 w-full rounded-[var(--shape-control)] border border-border bg-background px-2 text-[length:var(--t-12)] text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                {TRIGGER_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-[length:var(--t-11)] font-medium text-muted-foreground">
                Engine (immutable)
              </span>
              <select
                value={engineId}
                onChange={(e) => setEngineId(e.target.value as "personal" | "work")}
                className="h-8 w-full rounded-[var(--shape-control)] border border-border bg-background px-2 text-[length:var(--t-12)] text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                <option value="work">{engineDisplayName("work")}</option>
                <option value="personal">{engineDisplayName("personal")}</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-[length:var(--t-11)] font-medium text-muted-foreground">
                Source
              </span>
              <Input
                value={triggerSource}
                onChange={(e) => setTriggerSource(e.target.value)}
                placeholder="agents-workspace"
                className="h-8 text-[length:var(--t-12)]"
              />
            </label>
          </div>
          <div className="block space-y-1">
            <label
              htmlFor="ephemeral-instruction-input"
              className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
            >
              Instruction
            </label>
            <div className="flex gap-2">
              <Input
                id="ephemeral-instruction-input"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="Inspect workspace status and summarize anomalies"
                className="h-8 flex-1 text-[length:var(--t-12)]"
              />
              <Button type="submit" size="sm" disabled={submitting} className="h-8 px-3">
                {submitting ? "Spawning..." : "Spawn"}
              </Button>
            </div>
          </div>
        </form>
      )}

      <div className="panel-surface si-depth-card overflow-hidden">
        {!bridgeAvailable ? (
          <p className="px-4 py-5 text-[length:var(--t-12)] text-muted-foreground">
            Ephemeral sub-agent runtime is unavailable outside the desktop bridge.
          </p>
        ) : runs.length === 0 ? (
          <p className="px-4 py-5 text-[length:var(--t-12)] text-muted-foreground">
            No helpers since the app was opened. Your agents start them when a job needs an extra pair of hands.
          </p>
        ) : (
          <div className="divide-y divide-border/50">
            {runs.map((run) => (
              <EphemeralRunRow
                key={run.id}
                run={run}
                onCancel={handleCancel}
                cancelling={cancellingId === run.id}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
