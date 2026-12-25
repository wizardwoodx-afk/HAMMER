"use client";

/* ============================================================================
   SETTINGS · RECOVERY - durable-execution recovery
   ----------------------------------------------------------------------------
   Every row is a real run from the RECOVERR service: an interrupted journal
   step, a stale or paused run, or a staged effect intent. The service verifies
   the journal hash chain before it acts and refuses anything terminal,
   corrupt or from an unknown version - this surface shows the refusal in
   words instead of hiding the run.

   Recover takes the task lease, re-arms pending wakes and reports staged
   effects (never applies them). Suspend pauses the run (optionally until a
   wake time), Resume lets it continue, Cancel ends it - and Cancel is the one
   destructive action, so it always confirms first.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { EmptyState } from "@/components/os/primitives";
import { toast } from "@/lib/orbit-toast";
import type {
  RecoverrBridge,
  RecoverrRunState,
  RecoverrRunView,
  RecoverrStatusView,
} from "@shared/recoverr";
import { RECOVERR_STATE_LABELS } from "@shared/recoverr";
import {
  History,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from "@/components/ui/icons";
import {
  ConfirmDialog,
  GhostButton,
  InfoChip,
  SettingRow,
  SettingsSection,
  StatusPill,
} from "./shared";

function bridge(): RecoverrBridge | undefined {
  return typeof window !== "undefined" ? window.selfimpulse?.recoverr : undefined;
}

/** Short, honest age text for the last recorded activity. */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "just now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const STATE_TONE: Record<
  RecoverrRunState,
  "accent" | "success" | "warning" | "danger" | "neutral"
> = {
  recoverable: "warning",
  suspended: "neutral",
  active: "success",
  terminal: "neutral",
  corrupt: "danger",
};

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function RecoveryTab() {
  const [runs, setRuns] = useState<RecoverrRunView[] | null>(null);
  const [status, setStatus] = useState<RecoverrStatusView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const api = bridge();
    if (!api) {
      setLoading(false);
      setError(
        "The desktop bridge is unavailable here, so recovery cannot be shown or changed.",
      );
      return;
    }
    try {
      const [nextStatus, nextRuns] = await Promise.all([api.status(), api.list()]);
      setStatus(nextStatus);
      setRuns(nextRuns);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The recovery service did not answer.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** One action at a time per row; always reload the real state after it. */
  const act = async (taskId: string, action: () => Promise<void>): Promise<void> => {
    setBusyId(taskId);
    try {
      await action();
      await load();
    } catch (err) {
      toast.error("That recovery action did not take", {
        description: err instanceof Error ? err.message : "the recovery service did not answer",
      });
    } finally {
      setBusyId(null);
    }
  };

  const recover = (run: RecoverrRunView): void => {
    void act(run.taskId, async () => {
      const attempt = await bridge()!.recover({ taskId: run.taskId });
      toast(attempt.repeated ? "Already recovered" : "Recovery prepared", {
        description: attempt.repeated
          ? "This run state already had a recovery attempt; nothing was done twice."
          : [
              plural(attempt.openSteps, "open step"),
              `${plural(attempt.rearmedTimers, "timer")} re-armed`,
              attempt.stagedEffects.length > 0
                ? `${plural(attempt.stagedEffects.length, "staged effect")} left untouched`
                : null,
            ]
              .filter(Boolean)
              .join(" · "),
      });
    });
  };

  const suspend = (run: RecoverrRunView): void => {
    void act(run.taskId, async () => {
      await bridge()!.suspend({ taskId: run.taskId });
      toast("Run suspended", { description: "Resume it when you are ready to continue." });
    });
  };

  const resume = (run: RecoverrRunView): void => {
    void act(run.taskId, async () => {
      await bridge()!.resume({ taskId: run.taskId });
      toast("Run resumed", { description: "The run was let continue." });
    });
  };

  const cancel = (run: RecoverrRunView): void => {
    void act(run.taskId, async () => {
      await bridge()!.cancel({ taskId: run.taskId, reason: "Cancelled from Settings" });
      toast("Run cancelled", {
        description: "Staged effects stay staged so a compensation can still be run.",
      });
    });
  };

  if (loading) return <OsLoader label="Reading interrupted runs" />;

  if (error) {
    return (
      <div className="space-y-3 rounded-xl border border-border/50 bg-card/50 px-4 py-4">
        <p className="text-[length:var(--t-13)] font-medium text-foreground">
          Recovery is unavailable
        </p>
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{error}</p>
        <GhostButton
          icon={RefreshCw}
          onClick={() => {
            setLoading(true);
            setError(null);
            void load();
          }}
        >
          Retry
        </GhostButton>
      </div>
    );
  }

  /* Settled runs are not something to recover: counting them above the
     "Nothing to recover" empty state contradicted it. Pills show only
     states that need attention. */
  const states = status
    ? (Object.keys(RECOVERR_STATE_LABELS) as RecoverrRunState[]).filter(
        (state) => state !== "terminal" && status.counts[state] > 0,
      )
    : [];
  const actionableTotal = states.reduce((sum, state) => sum + (status?.counts[state] ?? 0), 0);

  return (
    <div className="space-y-6">
      {/* the live counts, straight from status(): no row is invented here */}
      {status && actionableTotal > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-1">
          {states.map((state) => (
            <StatusPill key={state} tone={STATE_TONE[state]}>
              {RECOVERR_STATE_LABELS[state]}{" "}
              <span className="font-mono tabular-nums">{status.counts[state]}</span>
            </StatusPill>
          ))}
        </div>
      )}

      {/* a store that could not be read is named, never silently treated as empty */}
      {status && status.unreadable.length > 0 && (
        <div className="rounded-xl border border-warning/30 bg-warning/[0.06] px-4 py-3">
          <p className="text-[length:var(--t-12)] leading-relaxed text-foreground">
            {`Some stores could not be read (${status.unreadable.join(", ")}). RECOVERR reports only what it can verify and refuses the rest - nothing was reset.`}
          </p>
        </div>
      )}

      {/* counted but deliberately not listed: recovery refuses them, it never resets them */}
      {status && status.counts.corrupt > 0 && (
        <p className="px-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          {`${status.counts.corrupt} run${status.counts.corrupt === 1 ? "" : "s"} need repair and are not listed - a broken journal chain or an unreadable store is refused, never reset.`}
        </p>
      )}

      {runs && runs.length === 0 ? (
        <div className="rounded-xl border border-border/50 bg-card/50">
          <EmptyState
            icon={History}
            title="Nothing to recover"
            description="Interrupted runs, unfinished journal steps and staged effects appear here after a crash or a stopped run. This list is empty while everything is settled."
          />
        </div>
      ) : (
        <SettingsSection
          label="Interrupted runs"
          hint={`${runs?.length ?? 0} awaiting a decision`}
        >
          {(runs ?? []).map((run) => (
            <SettingRow
              key={run.taskId}
              icon={run.state === "corrupt" ? ShieldAlert : History}
              title={run.title}
              description={
                <>
                  {run.reason}
                  {run.lastStepAt && <> · last step {formatAge(run.ageMs)}</>}
                  {run.runStatus && <> · run {run.runStatus}</>}
                </>
              }
              control={
                <>
                  <InfoChip>{run.engine}</InfoChip>
                  <StatusPill tone={STATE_TONE[run.state]}>
                    {RECOVERR_STATE_LABELS[run.state]}
                  </StatusPill>
                </>
              }
            >
              <div className="flex flex-wrap justify-end gap-2">
                <GhostButton
                  icon={RotateCcw}
                  disabled={busyId === run.taskId}
                  onClick={() => recover(run)}
                >
                  Recover
                </GhostButton>
                {run.state === "suspended" ? (
                  <GhostButton
                    icon={Play}
                    disabled={busyId === run.taskId}
                    onClick={() => resume(run)}
                  >
                    Resume
                  </GhostButton>
                ) : (
                  <GhostButton
                    icon={Pause}
                    disabled={busyId === run.taskId}
                    onClick={() => suspend(run)}
                  >
                    Suspend
                  </GhostButton>
                )}
                <ConfirmDialog
                  trigger={
                    <GhostButton icon={XCircle} tone="danger" disabled={busyId === run.taskId}>
                      Cancel
                    </GhostButton>
                  }
                  title={`Cancel ${run.title}?`}
                  description="Its runs are cancelled and its suspension cleared. Staged effects stay staged so a compensation can still be run."
                  confirmLabel="Cancel run"
                  onConfirm={() => cancel(run)}
                />
              </div>
            </SettingRow>
          ))}
        </SettingsSection>
      )}
    </div>
  );
}
