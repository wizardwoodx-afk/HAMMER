"use client";

/* ============================================================================
   PROCEEDER — Module root
   ----------------------------------------------------------------------------
   The voice + screen computer-use loop: a task box (typed or push-to-talk),
   a mode picker, the live companion readout, the step tape, and the browser
   tiers. Everything runs in main behind the Proceeder service; this surface
   only sends requests and renders what came back. The bridge is runtime-
   checked: outside Electron the module says so instead of pretending.
   ========================================================================= */

import { useEffect, useMemo, useState } from "react";
import { PageBody, PageHeader, PageScroll, SectionHeading } from "@/components/os/primitives";
import type { ProceedMode, ProceedRunRequest, ProceedRunResult } from "@shared/proceeder/core";
import { ProceederPanel } from "./ProceederPanel";
import { ProceederCompanion } from "./ProceederCompanion";
import { StepLog } from "./StepLog";
import { BrowserPane } from "./BrowserPane";
import { ConfirmHost } from "./ConfirmHost";
import { JournalReplay } from "./JournalReplay";
import { ProceederSettings } from "./ProceederSettings";
import { getProceederBridge } from "./bridge";
import { useProceederStore } from "./store";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ProceederModule() {
  const bridge = useMemo(() => getProceederBridge(), []);
  const mode = useProceederStore((s) => s.mode);
  const setMode = useProceederStore((s) => s.setMode);
  const runState = useProceederStore((s) => s.runState);
  const setRunState = useProceederStore((s) => s.setRunState);
  const steps = useProceederStore((s) => s.steps);
  const error = useProceederStore((s) => s.error);
  const upsertStep = useProceederStore((s) => s.upsertStep);
  const clearSteps = useProceederStore((s) => s.clearSteps);
  const applyResult = useProceederStore((s) => s.applyResult);
  const setError = useProceederStore((s) => s.setError);
  const [hydrating, setHydrating] = useState(Boolean(bridge));

  /* Hydrate from the service on mount: a run may have finished while the
     operator was on another module. Metadata only, and a failed probe is
     reported, never swallowed. */
  useEffect(() => {
    if (!bridge) {
      setHydrating(false);
      return;
    }
    let cancelled = false;
    setHydrating(true);
    bridge
      .status()
      .then((status) => {
        if (cancelled) return;
        setRunState(status.state);
        setMode(status.mode);
        if (status.lastError) setError(status.lastError);
      })
      .catch((probeError: unknown) => {
        if (!cancelled) setError(errorMessage(probeError));
      })
      .finally(() => {
        if (!cancelled) setHydrating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, setMode, setRunState, setError]);

  /* Live events when the host exposes them (optional channel). */
  useEffect(() => {
    const subscribe = bridge?.onEvent;
    if (!subscribe) return;
    const unsubscribe = subscribe((event) => {
      if (event.type === "state") setRunState(event.state);
      else if (event.type === "step") {
        upsertStep({
          index: event.index,
          label: event.label,
          outcome: event.status,
          ...(event.detail !== undefined ? { detail: event.detail } : {}),
          at: Date.now()
        });
      } else if (event.type === "done") setRunState("done");
      else if (event.type === "error") {
        setRunState("error");
        setError(errorMessage(event.message));
      }
    });
    return unsubscribe;
  }, [bridge, setRunState, upsertStep, setError]);

  const handleModeChange = (next: ProceedMode): void => {
    setMode(next);
    if (!bridge) return;
    void bridge
      .setMode(next)
      .then((status) => {
        const mode = (status as { mode?: ProceedMode } | undefined)?.mode;
        if (mode) setMode(mode);
      })
      .catch((modeError: unknown) => setError(errorMessage(modeError)));
  };

  const handleRun = async (req: ProceedRunRequest): Promise<ProceedRunResult | void> => {
    if (!bridge) throw new Error("Proceeder bridge unavailable — run this inside the SelfImpulse desktop app.");
    setError(null);
    clearSteps();
    setRunState("working");
    try {
      const result = await bridge.run(req);
      applyResult(result);
      return result;
    } catch (runError) {
      setRunState("error");
      setError(errorMessage(runError));
      throw runError;
    }
  };

  const handleStop = async (): Promise<void> => {
    if (!bridge) throw new Error("Proceeder bridge unavailable — cannot stop a run from here.");
    try {
      await bridge.stop();
      setRunState("idle");
    } catch (stopError) {
      setError(errorMessage(stopError));
      throw stopError;
    }
  };

  return (
    <PageScroll>
      <PageBody>
        <PageHeader
          title="Proceeder"
          subtitle="Say what you want done on this computer. It asks before anything important."
        />
        <h2 className="sr-only">Proceeder workspace</h2>
        {!bridge && (
          <p
            className="mt-4 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-3 py-2 text-[length:var(--t-12)] text-muted-foreground"
            role="status"
          >
            Proceeder only works in the desktop app.
          </p>
        )}
        {bridge && hydrating ? (
          <p
            className="mt-4 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-3 py-2 text-[length:var(--t-12)] text-muted-foreground"
            role="status"
            aria-live="polite"
          >
            Getting ready…
          </p>
        ) : null}
        <div className="mt-5 grid gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <ConfirmHost bridge={bridge} onError={setError} />
            <ProceederCompanion
              state={runState}
              detail={steps.length > 0 ? `${steps.length} step${steps.length === 1 ? "" : "s"} this run` : undefined}
            />
            <ProceederPanel
              bridge={bridge}
              state={runState}
              mode={mode}
              onModeChange={handleModeChange}
              onRun={handleRun}
              onStop={handleStop}
            />
            <StepLog steps={steps} />
          </div>
          <div className="min-w-0 space-y-4">
            <BrowserPane bridge={bridge} />
            <SectionHeading label="Past runs" />
            <JournalReplay bridge={bridge} />
            {bridge?.getSettings && bridge.setSettings ? (
              <>
                <ProceederSettings bridge={bridge} />
              </>
            ) : null}
            {error ? (
              <div className="pw-panel__error flex items-center justify-between gap-2" role="alert">
                <span>{error}</span>
                <button
                  type="button"
                  className="shrink-0 rounded px-1.5 py-0.5 text-[length:var(--t-11)] underline-offset-2 hover:underline"
                  onClick={() => setError(null)}
                >
                  Dismiss
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </PageBody>
    </PageScroll>
  );
}

export default ProceederModule;

/* The full component surface stays reachable from the module entry. */
export { getProceederBridge } from "./bridge";
export type {
  BrowserElementLike,
  BrowserSnapshotLike,
  JournalEntryLike,
  ProceederBridge,
  ProceedObserveLike,
  ProceedSettingsLike,
  ProceedStatusLike
} from "./bridge";
export { ProceederPanel, PwKeycaps, MODE_DESCRIPTIONS } from "./ProceederPanel";
export type { ProceederPanelProps } from "./ProceederPanel";
export { ProceederCompanion, COMPANION_PRESENTATIONS } from "./ProceederCompanion";
export type { CompanionPresentation, ProceederCompanionProps } from "./ProceederCompanion";
export { StepLog } from "./StepLog";
export type { StepLogEntry, StepLogProps } from "./StepLog";
export { ConfirmCard } from "./ConfirmCard";
export type { ConfirmCardProps, ConfirmCardRequest } from "./ConfirmCard";
export { ConfirmHost } from "./ConfirmHost";
export type { ConfirmAnswerReason, ConfirmHostProps } from "./ConfirmHost";
export { JournalReplay } from "./JournalReplay";
export type { JournalReplayProps } from "./JournalReplay";
export { ProceederSettings } from "./ProceederSettings";
export type { ProceederSettingsProps } from "./ProceederSettings";
export { BrowserPane } from "./BrowserPane";
export type { BrowserBridgeLike, BrowserPaneProps } from "./BrowserPane";
export { ReplayViewer } from "./ReplayViewer";
export type { ReplayViewerProps } from "./ReplayViewer";
export { OnboardingWizard } from "./OnboardingWizard";
export type { OnboardingWizardProps } from "./OnboardingWizard";
export {
  AlertIcon,
  CheckIcon,
  GearIcon,
  GlobeIcon,
  MicIcon,
  PlayIcon,
  StopIcon,
  TerminalIcon,
  XIcon
} from "./icons";
export type { PwIconProps } from "./icons";
