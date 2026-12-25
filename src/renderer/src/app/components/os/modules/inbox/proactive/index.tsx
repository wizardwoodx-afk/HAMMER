"use client";

/* ============================================================================
   PROACTIVE LOOP · HUB
   ----------------------------------------------------------------------------
   The standing-watch engine's front door: the master pause, today's spend
   against the daily ceiling, a manual heartbeat ("check now") for one
   agent, and the ledgers below it (watches, initiatives, nudges, cadence)
   plus the company template. Every value comes from the real state document
   through the preload bridge; an empty surface is an empty ledger, never a
   sample.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import type { ProactiveLoopHeartbeatView, ProactiveLoopOverviewView } from "@shared/types";
import { Switch } from "@/components/ui/switch";
import { FieldLabel, InfoChip, PanelCard, PrimaryButton, TextInput } from "./ui";
import { WatchEditor } from "./watch-editor";
import { CadencePanel, InitiativeList, NudgeList } from "./ledger-lists";
import { CompanyOverview } from "./company-overview";
import { ProactiveFindingsCard } from "./watcher-feed";

export function ProactiveLoopHub() {
  const [overview, setOverview] = useState<ProactiveLoopOverviewView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [coworkerId, setCoworkerId] = useState("");
  const [brief, setBrief] = useState<ProactiveLoopHeartbeatView | null>(null);

  const api = typeof window !== "undefined" ? window.selfimpulse?.agentSystems?.proactiveLoop : undefined;

  const load = useCallback(async () => {
    if (!api) return;
    setLoadError(null);
    try {
      setOverview(await api.overview());
    } catch (err) {
      /* keep any last good overview; the inline row says the read failed */
      setLoadError(err instanceof Error && err.message ? err.message : "the loop did not answer");
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const setPaused = async (paused: boolean) => {
    if (!api) return;
    setBusy("pause");
    try {
      await api.setPaused({ paused });
      await load();
      toast(paused ? "Proactivity paused" : "Proactivity resumed");
    } catch (err) {
      toast.error("That switch did not take", {
        description: err instanceof Error ? err.message : "the loop did not answer",
      });
    } finally {
      setBusy(null);
    }
  };

  const beat = async () => {
    if (!api || coworkerId.trim() === "") return;
    setBusy("beat");
    try {
      const next = await api.beat({ coworkerId: coworkerId.trim() });
      setBrief(next);
      await load();
    } catch (err) {
      toast.error("The heartbeat did not run", {
        description: err instanceof Error ? err.message : "the loop did not answer",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-7">
      <PanelCard
        title="Proactive loop"
        description="The standing-watch engine: signals from the live app, watches with their fences, the initiative lifecycle, the nudge ladder, per-agent heartbeats and the operating cadence. The master pause freezes all of it."
      >
        {!api ? (
          <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            The desktop bridge is unavailable here, so the proactive loop cannot be shown.
          </p>
        ) : overview === null && loadError ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-[length:var(--t-12)] font-medium text-destructive">
              Could not read the proactive loop
            </p>
            <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              Retry
            </button>
          </div>
        ) : overview === null ? (
          <OsLoader label="Reading the loop" />
        ) : (
          <>
            {loadError && (
              <div
                role="alert"
                className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2"
              >
                <span className="min-w-0 flex-1 text-[length:var(--t-11)] text-destructive">
                  The last read failed: {loadError}
                </span>
                <button
                  type="button"
                  onClick={() => void load()}
                  className="shrink-0 rounded-[var(--shape-control)] border border-border bg-card px-2 py-0.5 text-[length:var(--t-11)] font-medium text-foreground"
                >
                  Retry
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2.5 text-[length:var(--t-13)] text-foreground">
                <Switch
                  checked={!overview.paused}
                  disabled={busy !== null}
                  onCheckedChange={(checked) => void setPaused(!checked)}
                  aria-label="Proactivity running"
                />
                {overview.paused ? "Paused" : "Running"}
              </label>
              <span className="flex flex-wrap gap-1.5">
                <InfoChip>{overview.watchedCoworkers} watched agents</InfoChip>
                <InfoChip>{overview.openInitiatives} open initiatives</InfoChip>
                <InfoChip>{overview.openNudges} open nudges</InfoChip>
                <InfoChip>
                  today ${(overview.spendTodayMicros / 1_000_000).toFixed(2)} of $
                  {(overview.dailyCapMicros / 1_000_000).toFixed(2)}
                </InfoChip>
              </span>
            </div>

            <div className="mt-5 flex flex-wrap items-end gap-2">
              <div className="w-64">
                <FieldLabel hint="one agent">Check now</FieldLabel>
                <TextInput
                  value={coworkerId}
                  onChange={(event) => setCoworkerId(event.target.value)}
                  placeholder="agent id"
                  aria-label="Agent id to beat"
                />
              </div>
              <PrimaryButton
                disabled={busy !== null || coworkerId.trim() === ""}
                onClick={() => void beat()}
              >
                Beat now
              </PrimaryButton>
            </div>
            {brief !== null && (
              <div className="mt-3 rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-3">
                <p className="text-[length:var(--t-12)] text-muted-foreground">
                  Cycle {brief.cycle} · {brief.decision} · {brief.quiet ? "quiet" : "acted"} ·{" "}
                  {new Date(brief.startedAt).toLocaleString()}
                  {brief.initiativeId ? ` · initiative ${brief.initiativeId}` : ""}
                </p>
                {brief.scored.length === 0 ? (
                  <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">
                    No signal crossed the action floor this cycle.
                  </p>
                ) : (
                  <ul className="mt-1 flex flex-wrap gap-1.5">
                    {brief.scored.map((entry) => (
                      <li key={entry.kind}>
                        <InfoChip>
                          {entry.kind.replace(/_/g, " ")} {entry.score.toFixed(2)}
                        </InfoChip>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </PanelCard>

      <ProactiveFindingsCard />
      <WatchEditor />
      <InitiativeList />
      <NudgeList />
      <CadencePanel />
      <CompanyOverview />
    </div>
  );
}
