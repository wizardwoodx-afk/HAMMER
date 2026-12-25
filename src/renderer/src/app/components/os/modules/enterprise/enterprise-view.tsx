"use client";

/* ============================================================================
   ENTERPRISE · MISSION CONTROL — presentational view
   ----------------------------------------------------------------------------
   Pure rendering of one EnterpriseData snapshot (fleet, spend budgets,
   durable runs, approval queues, governance, vault posture, channels,
   guardians, tool trust). Split from the container so unit tests can
   render it without the store/bridge import chain. Relative imports
    only, matching the other renderer-tested cards.
    ============================================================================ */

import { PageTitle } from "@/components/os/primitives/page-title";
import { LiveWord } from "@/components/loaders/fade-glow-text";
import { RingLoader } from "@/components/loaders/ring-loader";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { AgentFace } from "../session/agent-face";
import { useState } from "react";
import { RefreshCw } from "../../../ui/icons";
import { cn } from "../../../../lib/utils";

export interface EnterpriseBudgetRow {
  scopeKind: string;
  scopeId: string;
  spentUsd: number;
  limitUsd: number | null;
  pct: number | null;
  state: string;
}

export interface EnterpriseRunRow {
  runId: string;
  taskId: string;
  status: string;
  attempts: number;
  updatedAt: string;
}

/** The ready-made company template: charter, departments, roster, seats. */
export interface EnterpriseCompanyRow {
  mission: string;
  principles: number;
  departments: number;
  positions: number;
  bootstrapped: boolean;
  seatCount: number;
  bootstrappedAt: string | null;
  /** The charter on disk differs from the one in this build. */
  charterDrift: boolean;
}

export interface EnterpriseData {
  teammates: { id: string; name: string; job: string; isPrimary: boolean }[];
  routines: number;
  pendingApprovals: number;
  authorityApprovals: number;
  authorityAgents: number;
  revokedAgents: number;
  openSandboxDenials: number;
  pendingHandoffs: number;
  budgets: EnterpriseBudgetRow[];
  runsTotal: number;
  runsRunning: number;
  runsPaused: number;
  recentRuns: EnterpriseRunRow[];
  governance: {
    allow: number;
    steer: number;
    deny: number;
    approved: number;
    killEngaged: boolean;
    killReason: string | null;
  } | null;
  recentDecisions: { decision: string; tool?: string; reason?: string; ts?: string }[];
  vault: {
    vault: string;
    airgapped: boolean;
    ledgerOk: boolean;
    workLocked?: boolean;
    activeFacts?: number;
    quarantinedFacts?: number;
  } | null;
  channels: { kind: string; name: string; enabled: boolean; hasToken: boolean; messagesIn: number; messagesOut: number }[];
  providersCount: number;
  modelsCount: number;
  coworkWired: boolean | null;
  coworkPlans: number;
  rewindTracked: number;
  rewindIrreversible: number;
  sensitivityTotal: number;
  flightEvents: number;
  /** null when the flight recorder did not answer (never assumed verified). */
  flightVerified: boolean | null;
  weakestTools: { name: string; score: number; tier: string }[];
  openIncidents?: {
    id: string;
    scopeKind: string;
    scopeId: string;
    threshold: string;
    observedUsd: number;
    limitUsd: number;
    pct: number;
    window: string;
    createdAt: string;
  }[];
  sandboxGrants?: {
    id: string;
    namespaceId: string;
    kind: string;
    detail: string;
    approvedBy: string;
    createdAt: string;
  }[];
  computeDrivers?: {
    id: string;
    label: string;
    kind: string;
    enabled: boolean;
    endpoint: string | null;
    probeState: string;
    lastProbeAt: string | null;
    lastProbeDetail: string | null;
  }[];
  company?: EnterpriseCompanyRow | null;
}

/** Operational actions over the same governed services the cards display.
 *  Every callback is optional: without them the view stays a pure snapshot
 *  (which is how the unit tests render it). */
export interface EnterpriseActions {
  onPauseRun?: (runId: string) => void;
  onResumeRun?: (runId: string) => void;
  onSetBudget?: (scopeKind: string, scopeId: string, limitUsd: number) => void;
  onResolveIncident?: (id: string, approver: string, raiseLimitUsd?: number) => void;
  onRevokeGrant?: (grantId: string) => void;
  onProbeCompute?: (id: string) => void;
  busy?: boolean;
}

function Card({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card px-4 py-4 shadow-[var(--shadow-tint)] sm:px-5">
      <h2 className="text-[length:var(--t-15)] font-semibold tracking-tight text-foreground">{title}</h2>
      {description && (
        <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{description}</p>
      )}
      {children}
    </section>
  );
}

function Row({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={danger ? "text-right font-semibold text-destructive" : "text-right font-medium text-foreground"}>
        {value}
      </span>
    </div>
  );
}

function Kpi({ label, value, sub, danger }: { label: string; value: string; sub?: string; danger?: boolean }) {
  return (
    <div className="panel-surface px-4 py-3.5">
      <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">{label}</p>
      <p className={`mt-1 text-[length:var(--t-20)] font-semibold leading-tight ${danger ? "text-destructive" : "text-foreground"}`}>
        {value}
      </p>
      {sub && <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">{sub}</p>}
    </div>
  );
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

function ActionButton({
  label,
  onClick,
  disabled,
  danger,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex h-8 shrink-0 cursor-pointer items-center rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50",
        danger
          ? "border border-destructive/50 text-destructive hover:bg-destructive/10"
          : "si-key-primary bg-primary text-primary-foreground",
      )}
    >
      {label}
    </button>
  );
}

function BudgetLimitForm({
  currentLimit,
  onSet,
  disabled,
}: {
  currentLimit: number | null;
  onSet: (limitUsd: number) => void;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(currentLimit !== null ? String(currentLimit) : "");
  const parsed = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(parsed) && parsed >= 0;
  return (
    <form
      className="mt-1.5 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSet(parsed);
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        inputMode="decimal"
        placeholder="Monthly limit USD"
        aria-label="Monthly budget limit in USD"
        className="h-8 w-40 rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-13)] text-foreground outline-none focus:border-ring/60"
      />
      <ActionButton label="Set limit" disabled={disabled || !valid} onClick={() => onSet(parsed)} />
    </form>
  );
}

function IncidentResolveForm({
  onResolve,
  disabled,
}: {
  onResolve: (approver: string, raiseLimitUsd?: number) => void;
  disabled?: boolean;
}) {
  const [approver, setApprover] = useState("");
  const [raise, setRaise] = useState("");
  const parsedRaise = raise.trim() === "" ? undefined : Number(raise);
  const valid =
    approver.trim().length > 0 &&
    (parsedRaise === undefined || (Number.isFinite(parsedRaise) && parsedRaise >= 0));
  return (
    <form
      className="mt-1.5 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onResolve(approver.trim(), parsedRaise);
      }}
    >
      <input
        value={approver}
        onChange={(e) => setApprover(e.target.value)}
        placeholder="Approver name"
        aria-label="Approver name"
        className="h-8 w-36 rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-13)] text-foreground outline-none focus:border-ring/60"
      />
      <input
        value={raise}
        onChange={(e) => setRaise(e.target.value)}
        inputMode="decimal"
        placeholder="Raise limit to (optional)"
        aria-label="New monthly limit in USD (optional)"
        className="h-8 w-44 rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-13)] text-foreground outline-none focus:border-ring/60"
      />
      <ActionButton label="Resolve" disabled={disabled || !valid} onClick={() => onResolve(approver.trim(), parsedRaise)} />
    </form>
  );
}

export function EnterpriseDashboardView({
  data,
  onRefresh,
  refreshing,
  actions,
  actionError,
}: {
  data: EnterpriseData;
  onRefresh?: () => void;
  refreshing?: boolean;
  actions?: EnterpriseActions;
  actionError?: string | null;
}) {
  const worstBudget = data.budgets.reduce<{ pct: number; label: string } | null>((worst, b) => {
    if (b.pct === null) return worst;
    return worst === null || b.pct > worst.pct
      ? { pct: b.pct, label: `${b.scopeKind}:${b.scopeId}` }
      : worst;
  }, null);
  const killEngaged = data.governance?.killEngaged ?? false;
  const killKnown = data.governance !== null;
  const flight = data.flightVerified;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <PageTitle className="font-serif text-[1.625rem] font-medium leading-tight tracking-[-0.015em] text-foreground">
            Mission Control
          </PageTitle>
          <p className="mt-1 max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
            Everything your agents are doing, what it costs, and what waits for you.
          </p>
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className={cn(
              "inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-[var(--shape-control)] si-key px-3.5 text-[length:var(--t-13)] font-medium text-foreground",
              refreshing && "cursor-wait opacity-70",
            )}
          >
            {refreshing ? <RingLoader size={16} /> : <RefreshCw className="size-4" strokeWidth={1.8} aria-hidden />}
            {refreshing ? <LiveWord text="Refreshing" /> : "Refresh"}
          </button>
        )}
      </div>

      {actionError && (
        <p role="alert" className="mt-3 text-[length:var(--t-13)] text-destructive">
          {actionError}
        </p>
      )}

      <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Agents" value={String(data.teammates.length)} sub={`${data.routines} active routines`} />
        <Kpi
          label="Waiting for you"
          value={String(data.pendingApprovals + data.authorityApprovals)}
          sub={`${data.pendingHandoffs} handed over`}
        />
        <Kpi
          label="Emergency stop"
          value={!killKnown ? "Unknown" : killEngaged ? "On" : "Off"}
          danger={killEngaged}
          sub={
            !killKnown
              ? "could not be read"
              : killEngaged
                ? (data.governance?.killReason ?? "all agents stopped")
                : "ready if you need it"
          }
        />
        <Kpi
          label="Most used budget"
          value={worstBudget ? `${Math.round(worstBudget.pct)}%` : "—"}
          danger={Boolean(worstBudget && worstBudget.pct >= 100)}
          sub={worstBudget ? worstBudget.label.replace(/^project:task_[\w-]+$/, "one chat") : "no budgets set"}
        />
        <Kpi
          label="Running now"
          value={String(data.runsRunning)}
          sub={`${data.runsPaused} paused, ${data.runsTotal} in all`}
        />
        <Kpi
          label="Activity record"
          value={flight === null ? "Unknown" : flight ? "Intact" : "Damaged"}
          danger={flight === false}
          sub={flight === null ? "could not be read" : `${data.flightEvents} events kept`}
        />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card
          title="Your agents"
          description="What each one is there to do."
        >
          {data.teammates.length === 0 ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              No teammates yet. Create one from chat and it appears here with its job and memory.
            </p>
          ) : (
            <div className="si-cascade mt-2 flex flex-col divide-y divide-border/50">
              {data.teammates.map((t) => (
                <div key={t.id} className="flex items-center gap-3 py-2.5">
                  <TeammateFace id={t.id} name={t.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[length:var(--t-14)] font-medium text-foreground">
                      {t.name}
                      {t.isPrimary && (
                        <span className="ml-2 rounded-full bg-ring/15 px-2 py-0.5 align-middle text-[length:var(--t-11)] font-medium text-ring">
                          primary
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-[length:var(--t-12)] text-muted-foreground">{t.job}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-13)]">
            <Row label="Work mode" value={data.coworkWired === null ? "unknown" : data.coworkWired ? "ready" : "not set up"} />
            <Row label="Plans in progress" value={String(data.coworkPlans)} />
            <Row label="Models you can use" value={String(data.modelsCount)} />
          </div>
        </Card>

        <Card
          title="Company template"
          description="A ready-made team you can take on, a whole company at once."
        >
          {!data.company ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              The company template could not be read.
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-13)]">
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{data.company.mission}</p>
              <Row label="Departments and jobs" value={`${data.company.departments} and ${data.company.positions}`} />
              <Row label="Working rules" value={String(data.company.principles)} />
              <Row
                label="Jobs filled"
                value={data.company.bootstrapped ? `${data.company.seatCount} of ${data.company.positions}` : "None yet"}
              />
              {data.company.bootstrappedAt && <Row label="Set up on" value={data.company.bootstrappedAt} />}
              {data.company.charterDrift && (
                <Row label="Working rules" value="changed since setup" danger />
              )}
            </div>
          )}
        </Card>

        <Card
          title="Spend budgets"
          description="A monthly limit warns you at 80% and pauses the work at 100%."
        >
          {data.budgets.length === 0 ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              No limits yet. Ask any agent to set one, for example “limit this project to $20 a month”.
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-3">
              {data.budgets.map((b) => (
                <div key={`${b.scopeKind}:${b.scopeId}`}>
                  <div className="flex items-baseline justify-between gap-3 text-[length:var(--t-13)]">
                    <span className="truncate font-mono text-foreground">
                      {b.scopeKind}:{b.scopeId}
                    </span>
                    <span className={b.state === "paused" ? "font-semibold text-destructive" : b.state === "warning" ? "font-medium text-warning" : "text-muted-foreground"}>
                      {money(b.spentUsd)}
                      {b.limitUsd !== null ? ` of ${money(b.limitUsd)}` : ""} · {b.state}
                    </span>
                  </div>
                  {b.pct !== null && (
                    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-secondary">
                      <div
                        className={b.state === "paused" ? "h-full bg-destructive" : b.state === "warning" ? "h-full bg-warning" : "h-full bg-ring"}
                        style={{ width: `${Math.min(100, Math.max(0, b.pct))}%` }}
                      />
                    </div>
                  )}
                  {actions?.onSetBudget && (
                    <BudgetLimitForm
                      /* remount when the stored limit changes: the input is a
                         draft, but it must not keep a stale server value after
                         a save lands (or another surface changed the cap) */
                      key={`${b.scopeKind}:${b.scopeId}:${b.limitUsd ?? "none"}`}
                      currentLimit={b.limitUsd}
                      disabled={actions.busy}
                      onSet={(limitUsd) => actions.onSetBudget?.(b.scopeKind, b.scopeId, limitUsd)}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
          {actions?.onResolveIncident && (data.openIncidents?.length ?? 0) > 0 && (
            <div className="mt-4 border-t border-border pt-3">
              <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">
                Open incidents
              </p>
              <div className="mt-2 flex flex-col gap-3">
                {(data.openIncidents ?? []).map((incident) => (
                  <div key={incident.id} className="rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-[length:var(--t-13)]">
                      <span className="font-mono text-foreground">
                        {incident.scopeKind}:{incident.scopeId}
                      </span>
                      <span className="font-medium text-warning">
                        {incident.threshold} · {Math.round(incident.pct)}% of {money(incident.limitUsd)} ({incident.window})
                      </span>
                    </div>
                    <IncidentResolveForm
                      disabled={actions.busy}
                      onResolve={(approver, raiseLimitUsd) =>
                        actions.onResolveIncident?.(incident.id, approver, raiseLimitUsd)
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card
          title="Jobs"
          description="Every job can be paused, tried again or stopped."
        >
          {data.recentRuns.length === 0 ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              No jobs yet. They appear here as soon as an agent starts one.
            </p>
          ) : (
            <div className="mt-3 flex flex-col divide-y divide-border text-[length:var(--t-13)]">
              {data.recentRuns.map((r) => (
                <div key={r.runId} className="flex items-center gap-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-foreground">{r.runId}</span>
                    <span className="block truncate text-[length:var(--t-12)] text-muted-foreground">
                      task {r.taskId} · {r.attempts} attempt{r.attempts === 1 ? "" : "s"}
                    </span>
                  </span>
                  <span className={r.status === "running" ? "font-medium text-success" : r.status === "paused" ? "font-medium text-warning" : "text-muted-foreground"}>
                    {r.status}
                  </span>
                  {r.status === "running" && actions?.onPauseRun && (
                    <ActionButton label="Pause" disabled={actions.busy} onClick={() => actions.onPauseRun?.(r.runId)} />
                  )}
                  {r.status === "paused" && actions?.onResumeRun && (
                    <ActionButton label="Resume" disabled={actions.busy} onClick={() => actions.onResumeRun?.(r.runId)} />
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Approvals & queues"
          description="Everything waiting on a human — approvals expire rather than linger."
        >
          <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-13)]">
            <Row label="Routine approvals pending" value={String(data.pendingApprovals)} danger={data.pendingApprovals > 0} />
            <Row label="Authority approvals pending" value={String(data.authorityApprovals)} danger={data.authorityApprovals > 0} />
            <Row label="Handoffs to primary" value={String(data.pendingHandoffs)} />
            <Row label="Open sandbox denials" value={String(data.openSandboxDenials)} danger={data.openSandboxDenials > 0} />
            <Row label="Registered agents (authority)" value={`${data.authorityAgents}${data.revokedAgents ? ` · ${data.revokedAgents} revoked` : ""}`} />
          </div>
          {actions?.onRevokeGrant && (data.sandboxGrants?.length ?? 0) > 0 && (
            <div className="mt-3 border-t border-border pt-2.5">
              <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">
                Active sandbox grants
              </p>
              <div className="mt-1.5 flex flex-col gap-1.5 text-[length:var(--t-13)]">
                {(data.sandboxGrants ?? []).map((grant) => (
                  <div key={grant.id} className="flex items-center gap-3 rounded-lg border border-border bg-secondary/30 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-foreground">{grant.id}</span>
                      <span className="block truncate text-[length:var(--t-12)] text-muted-foreground">
                        {grant.kind} · {grant.detail} · approved by {grant.approvedBy}
                      </span>
                    </span>
                    <ActionButton label="Revoke" danger disabled={actions.busy} onClick={() => actions.onRevokeGrant?.(grant.id)} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card
          title="Permissions"
          description="What agents were allowed to do, and what was sent to you first."
        >
          {data.governance ? (
            <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-13)]">
              <Row label="Allowed" value={String(data.governance.allow)} />
              <Row label="Sent to you first" value={String(data.governance.steer)} />
              <Row label="Denied" value={String(data.governance.deny)} danger={data.governance.deny > 0} />
              <Row label="Approved by you" value={String(data.governance.approved)} />
            </div>
          ) : (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">This could not be read. Try Refresh.</p>
          )}
          {data.recentDecisions.length > 0 && (
            <div className="mt-3 flex flex-col divide-y divide-border border-t border-border pt-2 text-[length:var(--t-12)]">
              {data.recentDecisions.slice(0, 6).map((d, i) => (
                <div key={i} className="flex items-center gap-2 py-1.5">
                  <span className={d.decision === "deny" ? "font-semibold text-destructive" : d.decision === "steer" ? "font-medium text-warning" : "font-medium text-success"}>
                    {d.decision}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-foreground">{d.tool ?? ""}</span>
                  <span className="max-w-[45%] truncate text-muted-foreground">{d.reason ?? ""}</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Security"
          description="Where your keys are kept, and what can reach the internet."
        >
          <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-13)]">
            <Row label="Keys in use" value={data.vault ? (data.vault.vault === "work" ? "Work" : "Personal") : "unknown"} />
            <Row label="Offline mode" value={data.vault ? (data.vault.airgapped ? "on" : "off") : "—"} />
            <Row label="Receipts" value={data.vault ? (data.vault.ledgerOk ? "intact" : "check needed") : "—"} danger={Boolean(data.vault && !data.vault.ledgerOk)} />
            {data.vault?.workLocked !== undefined && (
              <Row label="Work keys" value={data.vault.workLocked ? "locked" : "unlocked"} />
            )}
            {data.vault?.activeFacts !== undefined && (
              <Row label="Facts in use" value={String(data.vault.activeFacts)} />
            )}
            {data.vault?.quarantinedFacts !== undefined && (
              <Row label="Facts set aside" value={String(data.vault.quarantinedFacts)} />
            )}
          </div>
          <div className="mt-3 border-t border-border pt-2.5">
            <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">Channels</p>
            {data.channels.length === 0 ? (
              <p className="mt-1.5 text-[length:var(--t-13)] text-muted-foreground">
                No channels configured — add a webhook or Telegram bot in Settings → Connections.
              </p>
            ) : (
              <div className="mt-1.5 flex flex-col gap-1 text-[length:var(--t-13)]">
                {data.channels.map((c, i) => (
                  <Row
                    key={`${c.kind}-${c.name}-${i}`}
                    label={`${c.kind} · ${c.name}`}
                    value={`${c.enabled ? "on" : "off"} · ${c.messagesIn} in / ${c.messagesOut} out`}
                  />
                ))}
              </div>
            )}
          </div>
        </Card>

        <Card
          title="Safety checks"
          description="What can be undone, and the tools that need watching."
        >
          <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-13)]">
            <Row label="Actions checked" value={`${data.rewindTracked}, ${data.rewindIrreversible} cannot be undone`} />
            <Row label="Private jobs kept local" value={String(data.sensitivityTotal)} />
            <Row label="Events on record" value={String(data.flightEvents)} />
          </div>
          {data.weakestTools.length > 0 && (
            <div className="mt-3 border-t border-border pt-2.5">
              <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">Least trusted tools</p>
              <div className="mt-1.5 flex flex-col gap-1 text-[length:var(--t-13)]">
                {data.weakestTools.map((t) => (
                  <Row key={t.name} label={t.name} value={`${t.score}/1000 · ${t.tier}`} danger={t.score < 500} />
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card
          title="Other computers"
          description="Machines your agents may run work on, once they have been checked."
        >
          {(data.computeDrivers?.length ?? 0) === 0 ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              None added. Ask an agent to add a server you can sign in to, then check it here.
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-2">
              {(data.computeDrivers ?? []).map((driver) => (
                <div key={driver.id} className="flex items-center gap-3 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[length:var(--t-14)] font-medium text-foreground">
                      {driver.label}
                      <span className="ml-2 text-[length:var(--t-12)] font-normal text-muted-foreground">
                        {driver.id} · {driver.kind}
                        {driver.endpoint ? ` · ${driver.endpoint}` : ""}
                      </span>
                    </span>
                    <span className="block truncate text-[length:var(--t-12)] text-muted-foreground">
                      {driver.enabled ? "enabled" : "disabled"} · check: {driver.probeState}
                      {driver.lastProbeAt ? ` at ${driver.lastProbeAt}` : ""}
                      {driver.lastProbeDetail ? ` — ${driver.lastProbeDetail}` : ""}
                    </span>
                  </span>
                  {actions?.onProbeCompute && (
                    <ActionButton label="Check" disabled={actions.busy || !driver.enabled} onClick={() => actions.onProbeCompute?.(driver.id)} />
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

/** The same face this agent wears in the sidebar and in its chats. */
function TeammateFace({ id, name }: { id: string; name: string }) {
  return <AgentFace agent={{ id, name, slug: "", accentIndex: 0 } as OsAgent} size={30} />;
}
