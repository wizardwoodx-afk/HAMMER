"use client";

/* ============================================================================
   ENTERPRISE · MISSION CONTROL — container
   ----------------------------------------------------------------------------
   Fetches one snapshot from the existing bridges (agent systems status,
   governance summary + recent decisions, vault state, settings channels/
   providers, cowork wiring) and hands it to the pure view. Every read is
   isolated: one failing bridge empties only its own section. Operational
   actions (pause/resume runs, set budgets, resolve incidents, revoke
   grants, probe compute drivers) act through the same governed services;
   kill-switch and vault switching stay in Settings → Policies.
   ============================================================================ */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { Gauge } from "../../../ui/icons";
import { EmptyState } from "../../primitives";
import { useSelfImpulse } from "../../../../lib/stores/os-store";
import { cn } from "../../../../lib/utils";
import { EnterpriseDashboardView, type EnterpriseData, type EnterpriseBudgetRow, type EnterpriseRunRow } from "./enterprise-view";
import { EnterpriseMissionsPanel } from "./enterprise-missions-panel";
import { EnterpriseReceiptsPolicyPanel } from "./enterprise-receipts-policy-panel";
import { EnterpriseCoworkPanel } from "./enterprise-cowork-panel";

export { EnterpriseDashboardView } from "./enterprise-view";
export type { EnterpriseBudgetRow, EnterpriseData, EnterpriseRunRow } from "./enterprise-view";

type EnterpriseTab = "overview" | "missions" | "receipts" | "cowork";

const ENTERPRISE_TABS: { id: EnterpriseTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "missions", label: "Missions" },
  { id: "receipts", label: "Receipts & policy" },
  { id: "cowork", label: "CoWork" }
];

interface EnterpriseBridge {
  agentSystems?: {
    status: () => Promise<Record<string, unknown>>;
    runPause?: (input: { runId: string; reason?: string }) => Promise<unknown>;
    runResume?: (input: { runId: string }) => Promise<unknown>;
    budgetSet?: (input: { scopeKind: "company" | "agent" | "project"; scopeId: string; limitUsd: number }) => Promise<unknown>;
    incidentResolve?: (input: { id: string; approver: string; raiseLimitUsd?: number; note?: string }) => Promise<unknown>;
    grantRevoke?: (input: { grantId: string }) => Promise<{ revoked: boolean }>;
    computeProbe?: (input: { id: string }) => Promise<unknown>;
    /* the ready-made company lives under agentSystems in the shared contract
       (SelfImpulseApi.agentSystems.company) - not at the bridge root */
    company?: {
      charter: () => Promise<{ mission: string; principles: string[] }>;
      departments: () => Promise<unknown[]>;
      roster: () => Promise<unknown[]>;
      bootstrapStatus: () => Promise<{
        bootstrapped: boolean;
        seatCount: number;
        bootstrappedAt: string | null;
        charterDigest: string;
        currentCharterDigest: string;
      }>;
    };
  };
  governanceSummary?: () => Promise<EnterpriseData["governance"]>;
  governanceRecent?: (limit?: number) => Promise<EnterpriseData["recentDecisions"]>;
  os?: { getState: () => Promise<NonNullable<EnterpriseData["vault"]>> };
  getSettings?: () => Promise<{
    channels?: EnterpriseData["channels"];
    providers?: { id: string; models: string[] }[];
  }>;
  coworkStatus?: () => Promise<{ wired: boolean }>;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function EnterpriseModule() {
  const setModule = useSelfImpulse((s) => s.setModule);
  const [data, setData] = useState<EnterpriseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /* sections whose bridge read rejected: the view's zeros are unknown there */
  const [snapshotErrors, setSnapshotErrors] = useState<string[]>([]);
  /* local tab state only: no store or nav changes */
  const [tab, setTab] = useState<EnterpriseTab>("overview");

  const load = useCallback(async (isRefresh: boolean) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    const api = window.selfimpulse as unknown as EnterpriseBridge | undefined;
    const settled = await Promise.allSettled([
      api?.agentSystems?.status() ?? Promise.reject(new Error("no bridge")),
      api?.governanceSummary?.() ?? Promise.resolve(null),
      api?.governanceRecent?.(12) ?? Promise.resolve([]),
      api?.os?.getState?.() ?? Promise.resolve(null),
      api?.getSettings?.() ?? Promise.resolve(null),
      api?.coworkStatus?.() ?? Promise.resolve(null),
      api?.agentSystems?.company
        ? Promise.all([
            api.agentSystems.company.charter(),
            api.agentSystems.company.departments(),
            api.agentSystems.company.roster(),
            api.agentSystems.company.bootstrapStatus()
          ])
        : Promise.resolve(null)
    ]);
    /* A rejected read is unknown, never zero. The whole snapshot depends on
       the agent-systems read, so its failure is the unavailable screen; the
       other failures ride a banner over the cards that did answer. */
    const SECTION_LABELS = [
      "agent systems",
      "governance summary",
      "recent decisions",
      "vault state",
      "settings",
      "work engine",
      "company template"
    ] as const;
    setSnapshotErrors(
      settled.flatMap((result, i) =>
        result.status === "rejected" ? [SECTION_LABELS[i] ?? `section ${i + 1}`] : []
      )
    );
    if (settled[0]?.status !== "fulfilled") {
      setData(null);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const pick = <T,>(i: number, fallback: T): T =>
      settled[i]?.status === "fulfilled" ? ((settled[i] as PromiseFulfilledResult<T>).value ?? fallback) : fallback;
    const systems = pick<Record<string, unknown>>(0, {});
    const authority = (systems.agentAuthority ?? {}) as Record<string, unknown>;
    const activeRuns = (systems.activeRuns ?? {}) as Record<string, unknown>;
    const settings = pick<{ channels?: EnterpriseData["channels"]; providers?: { models: string[] }[] } | null>(4, null);
    setData({
      teammates: asArray(systems.teammates),
      routines: num(systems.routines),
      pendingApprovals: num(systems.pendingApprovals),
      authorityApprovals: num(authority.pendingApprovals),
      authorityAgents: num(authority.agents),
      revokedAgents: num(authority.revokedAgents),
      openSandboxDenials: num(systems.openSandboxDenials),
      pendingHandoffs: num(systems.pendingHandoffsToPrimary),
      budgets: asArray<EnterpriseBudgetRow>(systems.wakeBudgets),
      runsTotal: num(activeRuns.total),
      runsRunning: num(activeRuns.running),
      runsPaused: num(activeRuns.paused),
      recentRuns: asArray<EnterpriseRunRow>(activeRuns.recent),
      governance: pick(1, null),
      recentDecisions: asArray(pick(2, [])),
      vault: pick(3, null),
      channels: asArray(settings?.channels),
      providersCount: asArray(settings?.providers).length,
      modelsCount: asArray<{ models: string[] }>(settings?.providers).reduce((n, p) => n + (p.models?.length ?? 0), 0),
      coworkWired: (() => {
        const cowork = pick<{ wired?: unknown } | null>(5, null);
        return typeof cowork?.wired === "boolean" ? cowork.wired : null;
      })(),
      coworkPlans: num(systems.coworkPlans),
      rewindTracked: num((systems.rewind as Record<string, unknown> | undefined)?.trackedActions),
      rewindIrreversible: num((systems.rewind as Record<string, unknown> | undefined)?.irreversible),
      sensitivityTotal: num((systems.sensitivity as Record<string, unknown> | undefined)?.total),
      flightEvents: num((systems.flightRecorder as Record<string, unknown> | undefined)?.events),
      /* no recorder answer is unknown, not verified */
      flightVerified: (() => {
        const verified = (systems.flightRecorder as Record<string, unknown> | undefined)?.verified;
        return typeof verified === "boolean" ? verified : null;
      })(),
      weakestTools: asArray<{ name: string; score: number; tier: string }>(systems.toolTrust)
        .slice()
        .sort((a, b) => a.score - b.score)
        .slice(0, 5),
      openIncidents: asArray<NonNullable<EnterpriseData["openIncidents"]>[number]>(systems.openIncidents),
      sandboxGrants: asArray<NonNullable<EnterpriseData["sandboxGrants"]>[number]>(systems.sandboxGrants),
      computeDrivers: asArray<NonNullable<EnterpriseData["computeDrivers"]>[number]>(systems.computeDrivers),
      company: (() => {
        const bundle = pick<
          [
            { mission: string; principles: string[] },
            unknown[],
            unknown[],
            {
              bootstrapped: boolean;
              seatCount: number;
              bootstrappedAt: string | null;
              charterDigest: string;
              currentCharterDigest: string;
            }
          ] | null
        >(6, null);
        if (!bundle) return null;
        const [charter, departments, roster, status] = bundle;
        return {
          mission: charter.mission,
          principles: charter.principles.length,
          departments: departments.length,
          positions: roster.length,
          bootstrapped: status.bootstrapped,
          seatCount: status.seatCount,
          bootstrappedAt: status.bootstrappedAt,
          charterDrift: status.bootstrapped && status.charterDigest !== status.currentCharterDigest
        };
      })()
    });
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  /* Operational actions: each call lands on the same governed service the
     cards display, then the snapshot reloads so the card shows the result.
     A refusal surfaces its own message instead of failing silently. */
  const runAction = useCallback(
    async (action: (api: NonNullable<EnterpriseBridge["agentSystems"]>) => Promise<unknown>) => {
      const api = (window.selfimpulse as unknown as EnterpriseBridge | undefined)?.agentSystems;
      if (!api) {
        setActionError("The desktop bridge did not answer.");
        return;
      }
      setActionBusy(true);
      setActionError(null);
      try {
        await action(api);
        await load(true);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "That action was refused.");
      } finally {
        setActionBusy(false);
      }
    },
    [load]
  );

  const actions = {
    busy: actionBusy,
    onPauseRun: (runId: string) =>
      void runAction((api) => api.runPause?.({ runId, reason: "Paused from Mission Control" }) ?? Promise.reject(new Error("Pause is unavailable in this window."))),
    onResumeRun: (runId: string) =>
      void runAction((api) => api.runResume?.({ runId }) ?? Promise.reject(new Error("Resume is unavailable in this window."))),
    onSetBudget: (scopeKind: string, scopeId: string, limitUsd: number) =>
      void runAction((api) =>
        api.budgetSet?.({
          scopeKind: scopeKind as "company" | "agent" | "project",
          scopeId,
          limitUsd
        }) ?? Promise.reject(new Error("Budget setting is unavailable in this window."))
      ),
    onResolveIncident: (id: string, approver: string, raiseLimitUsd?: number) =>
      void runAction((api) =>
        api.incidentResolve?.({
          id,
          approver,
          ...(raiseLimitUsd !== undefined ? { raiseLimitUsd } : {})
        }) ?? Promise.reject(new Error("Incident resolution is unavailable in this window."))
      ),
    onRevokeGrant: (grantId: string) =>
      void runAction((api) => api.grantRevoke?.({ grantId }) ?? Promise.reject(new Error("Grant revocation is unavailable in this window."))),
    onProbeCompute: (id: string) =>
      void runAction((api) => api.computeProbe?.({ id }) ?? Promise.reject(new Error("Compute probing is unavailable in this window.")))
  };

  if (loading && !data) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <OsLoader label="Reading the fleet" />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon={Gauge}
          title="Mission Control unavailable"
          description={
            snapshotErrors.length > 0
              ? `The desktop bridge did not answer for: ${snapshotErrors.join(", ")}. Nothing was measured, so no numbers are shown.`
              : "The desktop bridge did not answer. Restart the app and try again."
          }
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => void load(false)}
                className="inline-flex h-10 cursor-pointer items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97]"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => setModule("settings")}
                className="inline-flex h-10 cursor-pointer items-center rounded-[var(--shape-control)] border border-border bg-card px-4 text-[length:var(--t-13)] font-medium text-foreground transition-transform active:scale-[0.97]"
              >
                Open Settings instead
              </button>
            </div>
          }
        />
      </div>
    );
  }
  return (
    <>
      {snapshotErrors.length > 0 && (
        <div className="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-6">
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5"
          >
            <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              Some of this could not be read just now: {snapshotErrors.join(", ")}. It is missing
              for that reason, not because nothing exists.
            </span>
            <button
              type="button"
              onClick={() => void load(true)}
              className="inline-flex h-7 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              Retry
            </button>
          </div>
        </div>
      )}
      <div className="mx-auto w-full max-w-6xl px-4 pt-5 sm:px-6">
        <div
          role="tablist"
          aria-label="Mission Control views"
          className="inline-flex flex-wrap items-center gap-0.5 rounded-[var(--shape-control)] border border-border bg-secondary/60 p-0.5"
        >
          {ENTERPRISE_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={cn(
                "inline-flex h-8 cursor-pointer items-center rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                tab === item.id
                  ? "bg-card text-foreground shadow-[var(--shadow-tint)]"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" aria-label={ENTERPRISE_TABS.find((item) => item.id === tab)?.label ?? "Overview"}>
        {tab === "overview" ? (
          <EnterpriseDashboardView
            data={data}
            onRefresh={() => void load(true)}
            refreshing={refreshing}
            actions={actions}
            actionError={actionError}
          />
        ) : tab === "missions" ? (
          <EnterpriseMissionsPanel />
        ) : tab === "receipts" ? (
          <EnterpriseReceiptsPolicyPanel />
        ) : (
          <EnterpriseCoworkPanel />
        )}
      </div>
    </>
  );
}

export default EnterpriseModule;
