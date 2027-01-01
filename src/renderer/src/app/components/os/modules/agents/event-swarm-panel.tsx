"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { SectionHeading } from "@/components/os/primitives";
import { cn } from "@/lib/utils";

/* ============================================================================
   AGENTS module — Event-driven Sub-agents & Proactive Mode panel
   ----------------------------------------------------------------------------
   Coworkers (NEW LANDS, FOJ, etc.) are persistent team members you create.
   Sub-agents are ephemeral helpers spawned automatically (or proposed in
   Suggest mode) by a coworker when real backend events fire:
     run.failed · goal.stalled · approval.expired · budget.warning ·
     file.changed · timer.fired
   Wired directly to `window.selfimpulse.proactive.*`. Zero mock rows.
   ========================================================================= */

type ProactiveMode = "off" | "suggest" | "auto";

interface SwarmRuleSummary {
  ruleId: string;
  enabled: boolean;
}

interface SwarmStatusView {
  mode: ProactiveMode;
  paused: boolean;
  rules: SwarmRuleSummary[];
}

interface SwarmProposalView {
  proposalId: string;
  engine: string;
  ruleId: string;
  ruleName: string;
  targetRole: string;
  instruction: string;
  status: string;
  event?: { type?: string };
}

interface SwarmSpawnView {
  spawnId: string;
  engine: string;
  ruleId: string;
  ruleName: string;
  targetRole: string;
  depth: number;
  status: string;
}

interface ProactiveBridge {
  status?: () => Promise<SwarmStatusView>;
  setMode?: (input: { mode: ProactiveMode }) => Promise<unknown>;
  listProposals?: (input?: { limit?: number }) => Promise<SwarmProposalView[]>;
  acceptProposal?: (input: { proposalId: string }) => Promise<unknown>;
  dismissProposal?: (input: { proposalId: string }) => Promise<unknown>;
  listSpawns?: (input?: { limit?: number }) => Promise<SwarmSpawnView[]>;
}

const MODE_OPTIONS: Array<{ id: ProactiveMode; label: string; hint: string }> = [
  { id: "off", label: "Off", hint: "Never spawn automatically" },
  { id: "suggest", label: "Suggest", hint: "Ask before spawning" },
  { id: "auto", label: "Auto", hint: "Spawn within caps" },
];

type LoadState = "loading" | "ready" | "unavailable" | "error";

export function EventSwarmPanel() {
  const [status, setStatus] = useState<SwarmStatusView | null>(null);
  const [proposals, setProposals] = useState<SwarmProposalView[]>([]);
  const [spawns, setSpawns] = useState<SwarmSpawnView[]>([]);
  const [state, setState] = useState<LoadState>("loading");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bridge = (): ProactiveBridge | undefined =>
    typeof window !== "undefined"
      ? ((window.selfimpulse as unknown as { proactive?: ProactiveBridge })?.proactive)
      : undefined;

  const load = useCallback(async (quiet = false) => {
    const api = bridge();
    if (!api?.status) {
      setState("unavailable");
      return;
    }
    if (!quiet) setState("loading");
    try {
      const [nextStatus, nextProposals, nextSpawns] = await Promise.all([
        api.status(),
        api.listProposals?.({ limit: 12 }) ?? Promise.resolve([]),
        api.listSpawns?.({ limit: 12 }) ?? Promise.resolve([]),
      ]);
      setStatus(nextStatus ?? null);
      setProposals(Array.isArray(nextProposals) ? nextProposals : []);
      setSpawns(Array.isArray(nextSpawns) ? nextSpawns : []);
      setError(null);
      setState("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach proactive engine.");
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setMode = async (mode: ProactiveMode) => {
    const api = bridge();
    if (!api?.setMode || busyId) return;
    setBusyId(`mode:${mode}`);
    setError(null);
    try {
      await api.setMode({ mode });
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to change proactive mode.");
    } finally {
      setBusyId(null);
    }
  };

  const handleProposal = async (proposalId: string, action: "accept" | "dismiss") => {
    const api = bridge();
    if (!api || busyId) return;
    setBusyId(proposalId);
    setError(null);
    try {
      if (action === "accept") {
        await api.acceptProposal?.({ proposalId });
      } else {
        await api.dismissProposal?.({ proposalId });
      }
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${action} proposal.`);
    } finally {
      setBusyId(null);
    }
  };

  const pendingProposals = proposals.filter((p) => p.status === "pending");
  const activeSpawns = spawns.filter((s) => s.status === "running" || s.status === "queued").length;

  return (
    <section aria-label="Event-driven sub-agents" className="space-y-3 pt-2">
      <SectionHeading
        label="Event-driven sub-agents"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {state === "ready" && (
              <div
                role="radiogroup"
                aria-label="Proactive spawn mode"
                className="inline-flex items-center rounded-lg border border-border bg-secondary/40 p-0.5"
              >
                {MODE_OPTIONS.map((opt) => {
                  const active = status?.mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      title={opt.hint}
                      disabled={busyId !== null}
                      onClick={() => void setMode(opt.id)}
                      className={cn(
                        "h-6 rounded-md px-2 text-[length:var(--t-11)] font-medium transition-colors",
                        active
                          ? "bg-foreground/[0.12] text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
            <span className="si-telemetry rounded-full border border-border bg-secondary/50 px-2 py-0.5 text-[length:var(--t-11)] text-muted-foreground">
              {activeSpawns} spawned
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Refresh event-driven sub-agents"
              disabled={state === "loading" || state === "unavailable"}
              onClick={() => void load()}
              className="h-7 px-2 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
            </Button>
          </div>
        }
      />

      <p className="text-[length:var(--t-12)] text-muted-foreground">
        Ephemeral helpers spawned by your coworkers when real events fire (failed runs, stalled goals, expired approvals, budget warnings, file changes, or timers).
      </p>

      <div className="panel-surface overflow-hidden rounded-[var(--shape-surface)] border border-border">
        {state === "loading" && !status ? (
          <p role="status" className="px-4 py-4 text-[length:var(--t-12)] text-muted-foreground">
            Loading event swarm status…
          </p>
        ) : state === "unavailable" ? (
          <p role="status" className="px-4 py-4 text-[length:var(--t-12)] text-muted-foreground">
            Event-driven sub-agent controls require the desktop bridge.
          </p>
        ) : state === "error" ? (
          <div role="alert" className="flex items-center justify-between gap-2 px-4 py-4">
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              Could not load event swarm.{error ? ` ${error}` : ""}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {pendingProposals.length > 0 && (
              <div className="p-3">
                <p className="si-telemetry mb-2 text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  Waiting for your approval ({pendingProposals.length})
                </p>
                <ul className="space-y-1.5">
                  {pendingProposals.map((p) => (
                    <li
                      key={p.proposalId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-secondary/30 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                          {p.event?.type ?? p.ruleName} · {p.targetRole}
                        </p>
                        <p className="truncate text-[length:var(--t-11)] text-muted-foreground">
                          {p.instruction}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === p.proposalId}
                          onClick={() => void handleProposal(p.proposalId, "accept")}
                          className="h-7 px-2.5 text-[length:var(--t-11)]"
                        >
                          Spawn
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busyId === p.proposalId}
                          onClick={() => void handleProposal(p.proposalId, "dismiss")}
                          className="h-7 px-2 text-[length:var(--t-11)] text-muted-foreground hover:text-foreground"
                        >
                          Dismiss
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {spawns.length === 0 ? (
              <p className="px-4 py-4 text-[length:var(--t-12)] text-muted-foreground">
                No event-driven sub-agents spawned yet. Mode is{" "}
                <span className="font-medium text-foreground">{status?.mode ?? "suggest"}</span>
                {status?.rules?.length
                  ? ` · ${status.rules.filter((r) => r.enabled).length}/${status.rules.length} rules enabled.`
                  : "."}
              </p>
            ) : (
              <ul aria-label="Event-driven sub-agent spawns" className="divide-y divide-border/50">
                {spawns.map((s) => (
                  <li key={s.spawnId} className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                        {s.targetRole} · <span className="si-telemetry text-[length:var(--t-11)] text-muted-foreground">{s.ruleName}</span>
                      </p>
                      <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
                        {s.engine} · depth {s.depth}
                      </p>
                    </div>
                    <span className="si-telemetry rounded-full border border-border bg-secondary/40 px-2 py-0.5 text-[11px] text-foreground">
                      {s.status}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {error && state === "ready" && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
