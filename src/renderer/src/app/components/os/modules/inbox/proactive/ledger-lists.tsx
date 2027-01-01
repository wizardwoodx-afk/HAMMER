"use client";

/* ============================================================================
   PROACTIVE LOOP · INITIATIVE, NUDGE AND CADENCE LEDGERS
   ----------------------------------------------------------------------------
   The initiative ledger is the governed lifecycle of self-initiated work:
   dispatch is the one transition with teeth (approval present, not paused,
   daily budget has room) and settle closes the loop with an outcome. The nudge
   ledger is the follow-up ladder (owner → manager → human), one rung at a time.
   The cadence pass fires due occurrences exactly once each.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import type {
  ProactiveLoopInitiativeStatus,
  ProactiveLoopInitiativeView,
  ProactiveLoopNudgeView,
} from "@shared/types";
import { FieldLabel, InfoChip, PanelCard, PrimaryButton, QuietButton, TextInput } from "./ui";

const INITIATIVE_TONE: Record<string, string> = {
  candidate: "border-border text-muted-foreground",
  triaged: "border-border text-foreground",
  drafted: "border-ring/40 text-foreground",
  dispatched: "border-ring/50 text-foreground",
  observed: "border-border text-muted-foreground",
  settled: "border-border/60 text-muted-foreground",
  parked: "border-border text-muted-foreground",
  dismissed: "border-border/60 text-muted-foreground",
};

function shortTime(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso;
}

export function InitiativeList() {
  const [rows, setRows] = useState<ProactiveLoopInitiativeView[]>([]);
  const [filter, setFilter] = useState<ProactiveLoopInitiativeStatus | "all">("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [runIds, setRunIds] = useState<Record<string, string>>({});
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});

  const api = typeof window !== "undefined" ? window.selfimpulse?.agentSystems?.proactiveLoop : undefined;

  const load = useCallback(async () => {
    if (!api) {
      setLoading(false);
      return;
    }
    try {
      setRows(await api.initiatives.list(filter === "all" ? {} : { status: filter }));
    } catch (err) {
      toast.error("Could not read the initiative ledger", {
        description: err instanceof Error ? err.message : "the loop did not answer",
      });
    } finally {
      setLoading(false);
    }
  }, [api, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const dispatch = async (initiative: ProactiveLoopInitiativeView) => {
    if (!api) return;
    const runId = (runIds[initiative.id] ?? "").trim();
    if (!runId) {
      toast.error("A dispatch needs the run id it starts");
      return;
    }
    setBusy(`dispatch:${initiative.id}`);
    try {
      await api.initiatives.dispatch({
        initiativeId: initiative.id,
        runId,
        estimatedCostMicros: Number(costs[initiative.id] ?? "0") || 0,
      });
      toast("Initiative dispatched");
      await load();
    } catch (err) {
      toast.error("Dispatch refused", {
        description: err instanceof Error ? err.message : "the ledger said no",
      });
    } finally {
      setBusy(null);
    }
  };

  const settle = async (initiative: ProactiveLoopInitiativeView) => {
    if (!api) return;
    const outcome = (outcomes[initiative.id] ?? "").trim();
    if (!outcome) {
      toast.error("Settling needs the outcome it produced");
      return;
    }
    setBusy(`settle:${initiative.id}`);
    try {
      await api.initiatives.settle({ initiativeId: initiative.id, outcome });
      toast("Initiative settled");
      await load();
    } catch (err) {
      toast.error("Settle refused", {
        description: err instanceof Error ? err.message : "the ledger said no",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <PanelCard
      title="Initiatives"
      description="Self-initiated work under a governed lifecycle. Dispatch refuses when the initiative needs an approval it does not carry, when proactivity is paused, or when the day's budget has no room. Settle records what actually changed."
    >
      <div className="mb-3 flex flex-wrap gap-1.5">
        {(["all", "candidate", "triaged", "drafted", "dispatched", "observed", "settled", "parked", "dismissed"] as const).map(
          (status) => (
            <button
              key={status}
              type="button"
              onClick={() => setFilter(status)}
              aria-pressed={filter === status}
              className={
                filter === status
                  ? "h-7 rounded-[var(--shape-control)] border border-foreground bg-foreground px-2.5 text-[length:var(--t-11)] font-medium capitalize text-background"
                  : "h-7 rounded-[var(--shape-control)] border border-border px-2.5 text-[length:var(--t-11)] capitalize text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
              }
            >
              {status}
            </button>
          ),
        )}
      </div>

      {loading ? (
        <OsLoader label="Reading the initiative ledger" />
      ) : !api ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so initiatives cannot be shown.
        </p>
      ) : rows.length === 0 ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Nothing in this state. Initiatives appear when a watch fires with the draft disposition, or
          when an agent proposes one.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((initiative) => {
            const dispatchable = initiative.status === "triaged" || initiative.status === "drafted";
            const settleable = initiative.status === "dispatched" || initiative.status === "observed";
            return (
              <li
                key={initiative.id}
                className="rounded-xl border border-border/70 bg-card/40 px-3.5 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full border px-1.5 py-px text-[length:var(--t-11)] capitalize ${INITIATIVE_TONE[initiative.status] ?? "border-border text-muted-foreground"}`}
                  >
                    {initiative.status}
                  </span>
                  <p className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground">
                    {initiative.title}
                  </p>
                  {initiative.requiresApproval && (
                    <InfoChip>{initiative.approvalId ? `approval ${initiative.approvalId}` : "needs approval"}</InfoChip>
                  )}
                </div>
                <p className="mt-1 line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                  {initiative.brief}
                </p>
                <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                  owner {initiative.coworkerId} · cap ${(initiative.budgetCapMicros / 1_000_000).toFixed(2)} ·{" "}
                  {initiative.runId ? `run ${initiative.runId} · ` : ""}
                  updated {shortTime(initiative.updatedAt)}
                </p>

                {dispatchable && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <TextInput
                      className="h-8 w-52"
                      value={runIds[initiative.id] ?? ""}
                      onChange={(event) =>
                        setRunIds((current) => ({ ...current, [initiative.id]: event.target.value }))
                      }
                      placeholder="run id to start"
                      aria-label={`Run id for ${initiative.title}`}
                    />
                    <TextInput
                      className="h-8 w-32"
                      value={costs[initiative.id] ?? ""}
                      inputMode="numeric"
                      onChange={(event) =>
                        setCosts((current) => ({
                          ...current,
                          [initiative.id]: event.target.value.replace(/[^0-9]/g, ""),
                        }))
                      }
                      placeholder="cost (µ$)"
                      aria-label={`Estimated cost in micros for ${initiative.title}`}
                    />
                    <PrimaryButton
                      disabled={busy !== null}
                      onClick={() => void dispatch(initiative)}
                    >
                      Dispatch
                    </PrimaryButton>
                  </div>
                )}

                {settleable && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <TextInput
                      className="h-8 flex-1"
                      value={outcomes[initiative.id] ?? ""}
                      onChange={(event) =>
                        setOutcomes((current) => ({ ...current, [initiative.id]: event.target.value }))
                      }
                      placeholder="what changed in the world"
                      aria-label={`Outcome for ${initiative.title}`}
                    />
                    <PrimaryButton
                      disabled={busy !== null}
                      onClick={() => void settle(initiative)}
                    >
                      Settle
                    </PrimaryButton>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </PanelCard>
  );
}

export function NudgeList() {
  const [rows, setRows] = useState<ProactiveLoopNudgeView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const api = typeof window !== "undefined" ? window.selfimpulse?.agentSystems?.proactiveLoop : undefined;

  const load = useCallback(async () => {
    if (!api) {
      setLoading(false);
      return;
    }
    try {
      setRows(await api.nudges.list({}));
    } catch (err) {
      toast.error("Could not read the nudge ledger", {
        description: err instanceof Error ? err.message : "the loop did not answer",
      });
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const resolve = async (nudge: ProactiveLoopNudgeView, resolution: "delivered" | "cancelled") => {
    if (!api) return;
    setBusy(nudge.id);
    try {
      await api.nudges.resolve({ nudgeId: nudge.id, resolution });
      await load();
    } catch (err) {
      toast.error("The nudge stayed open", {
        description: err instanceof Error ? err.message : "the ledger refused",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <PanelCard
      title="Open nudges"
      description="Follow-ups the company owes someone, climbing one rung at a time: owner, then manager, then the human. Resolving closes the nudge; a resolved follow-up stays resolved."
    >
      {loading ? (
        <OsLoader label="Reading the nudge ladder" />
      ) : !api ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so nudges cannot be shown.
        </p>
      ) : rows.length === 0 ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Nothing owed. Nudges open when an agent owes a follow-up and stay until delivered or
          cancelled.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((nudge) => (
            <li
              key={nudge.id}
              className="flex items-start gap-3 rounded-xl border border-border/70 bg-card/40 px-3.5 py-3"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[length:var(--t-13)] font-medium text-foreground">{nudge.what}</p>
                <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                  owner {nudge.ownerId} · rung {nudge.rung} · due {shortTime(nudge.dueAt)}
                  {nudge.owedTo ? ` · owed to ${nudge.owedTo}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <PrimaryButton disabled={busy !== null} onClick={() => void resolve(nudge, "delivered")}>
                  Delivered
                </PrimaryButton>
                <QuietButton disabled={busy !== null} onClick={() => void resolve(nudge, "cancelled")}>
                  Cancel
                </QuietButton>
              </div>
            </li>
          ))}
        </ul>
      )}
    </PanelCard>
  );
}

export function CadencePanel() {
  const [busy, setBusy] = useState(false);
  const [fired, setFired] = useState<string[] | null>(null);

  const api = typeof window !== "undefined" ? window.selfimpulse?.agentSystems?.proactiveLoop : undefined;

  const pass = async () => {
    if (!api) return;
    setBusy(true);
    try {
      const ids = await api.cadence.pass();
      setFired(ids);
      toast(ids.length === 0 ? "No cadence occurrence is due" : `${ids.length} cadence occurrence(s) fired`);
    } catch (err) {
      toast.error("The cadence pass failed", {
        description: err instanceof Error ? err.message : "the loop did not answer",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelCard
      title="Operating rhythm"
      description="The cadence engine fires each due occurrence exactly once (stable occurrence ids survive restarts). Definitions are installed by a company bootstrap or an operator; this pass runs whatever is installed."
    >
      <div className="flex flex-wrap items-center gap-3">
        <PrimaryButton disabled={!api || busy} onClick={() => void pass()}>
          Run cadence pass
        </PrimaryButton>
        {!api && (
          <span className="text-[length:var(--t-12)] text-muted-foreground">
            The desktop bridge is unavailable here.
          </span>
        )}
      </div>
      {fired !== null && (
        <div className="mt-3">
          <FieldLabel>Fired this pass</FieldLabel>
          {fired.length === 0 ? (
            <p className="text-[length:var(--t-12)] text-muted-foreground">None due.</p>
          ) : (
            <ul className="space-y-1">
              {fired.map((id) => (
                <li key={id} className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                  {id}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </PanelCard>
  );
}
