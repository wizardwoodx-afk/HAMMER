"use client";

/* Missions tab: durable missions (missions:* IPC) and horizon missions
   (horizonMission* IPC). Every row is real bridge data; every action calls the
   real bridge and replaces the row with the response. Missing bridge methods
   or rejected reads are shown as unavailable/unknown, never as empty success. */

import { useCallback, useEffect, useState } from "react";
import { PageTitle } from "@/components/os/primitives/page-title";
import { LiveWord } from "@/components/loaders/fade-glow-text";
import { RingLoader } from "@/components/loaders/ring-loader";
import type { MissionSummaryView } from "@shared/enterprise";
import { RefreshCw } from "../../../ui/icons";
import { cn } from "../../../../lib/utils";
import {
  asRowArray,
  enterpriseBridge,
  errorMessage,
  type EnterpriseMissionBridge,
  type HorizonMissionRow
} from "./enterprise-bridge";

type Loadable<T> =
  | { status: "loading" }
  | { status: "ok"; rows: T[] }
  | { status: "unavailable" }
  | { status: "error"; message: string };

const TERMINAL = new Set(["done", "failed", "cancelled"]);

function Card({
  title,
  description,
  children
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

function ActionButton({
  label,
  onClick,
  disabled,
  danger,
  type = "button"
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex h-8 shrink-0 cursor-pointer items-center rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50",
        danger
          ? "border border-destructive/50 text-destructive hover:bg-destructive/10"
          : "si-key-primary bg-primary text-primary-foreground"
      )}
    >
      {label}
    </button>
  );
}

function missionTone(status: string): string {
  if (status === "failed") return "text-destructive";
  if (status === "waiting-approval" || status === "needs-reconciliation") return "text-warning";
  if (status === "running" || status === "done") return "text-success";
  return "text-muted-foreground";
}

function horizonTone(status: string): string {
  if (status === "failed") return "text-destructive";
  if (status === "awaiting_human" || status === "blocked") return "text-warning";
  if (status === "running" || status === "done") return "text-success";
  return "text-muted-foreground";
}

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;
  return (
    <div className="mt-1.5 flex items-center gap-2">
      <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary">
        <div className="h-full bg-ring" style={{ width: `${pct}%` }} />
      </div>
      <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
        {done}/{total} steps
      </span>
    </div>
  );
}

function ApprovalControls({
  busy,
  onDecide
}: {
  busy: boolean;
  onDecide: (approve: boolean, note: string) => void;
}) {
  const [note, setNote] = useState("");
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Note (optional)"
        aria-label="Approval note"
        className="h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60"
      />
      <ActionButton label="Approve" disabled={busy} onClick={() => onDecide(true, note)} />
      <ActionButton label="Reject" danger disabled={busy} onClick={() => onDecide(false, note)} />
    </div>
  );
}

function RepoScanForm({
  busy,
  onStart
}: {
  busy: boolean;
  onStart: (root: string) => void;
}) {
  const [root, setRoot] = useState("");
  const valid = root.trim().length > 0;
  return (
    <form
      className="mt-2 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onStart(root.trim());
      }}
    >
      <input
        value={root}
        onChange={(e) => setRoot(e.target.value)}
        placeholder="Folder path to scan"
        aria-label="Repository folder to scan"
        className="h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-background px-2.5 font-mono text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60"
      />
      <ActionButton type="submit" label="Start scan" disabled={busy || !valid} onClick={() => undefined} />
    </form>
  );
}

function HorizonCreateForm({
  busy,
  onStart
}: {
  busy: boolean;
  onStart: (input: { goal: string; title?: string }) => void;
}) {
  const [goal, setGoal] = useState("");
  const [title, setTitle] = useState("");
  const valid = goal.trim().length > 0;
  return (
    <form
      className="mt-2 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onStart({ goal: goal.trim(), ...(title.trim() ? { title: title.trim() } : {}) });
      }}
    >
      <input
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        placeholder="What should the long mission achieve?"
        aria-label="Horizon mission goal"
        className="h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60"
      />
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title (optional)"
        aria-label="Horizon mission title (optional)"
        className="h-8 w-40 rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60"
      />
      <ActionButton type="submit" label="Start mission" disabled={busy || !valid} onClick={() => undefined} />
    </form>
  );
}

function MissionDetails({ mission }: { mission: MissionSummaryView }) {
  return (
    <div className="mt-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5 text-[length:var(--t-12)]">
      <p className="text-muted-foreground">
        workflow <span className="font-mono text-foreground">{mission.workflowId}</span> · started{" "}
        {mission.startedAt} · updated {mission.updatedAt}
      </p>
      <div className="mt-1.5 flex flex-col gap-1">
        {mission.steps.map((step) => (
          <div key={step.id} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-foreground">{step.id}</span>
            <span className="shrink-0 text-muted-foreground">{step.kind}</span>
            <span className="shrink-0 text-muted-foreground">{step.attempts} attempt{step.attempts === 1 ? "" : "s"}</span>
            <span className="shrink-0 font-medium text-foreground">{step.status}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function HorizonDetails({ mission }: { mission: HorizonMissionRow }) {
  return (
    <div className="mt-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5 text-[length:var(--t-12)]">
      <p className="break-words text-muted-foreground">{mission.goal}</p>
      {mission.note && <p className="mt-1 text-warning">{mission.note}</p>}
      <div className="mt-1.5 flex flex-col gap-1">
        {mission.steps.map((step) => (
          <div key={step.id}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-foreground">{step.title}</span>
              <span className="shrink-0 text-muted-foreground">{step.kind}</span>
              <span className="shrink-0 font-medium text-foreground">{step.status}</span>
            </div>
            {step.lastError && (
              <p className="mt-0.5 text-destructive">{step.lastError}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function stepProgress(steps: { status: string }[]): { done: number; total: number } {
  return {
    done: steps.filter((s) => s.status === "succeeded" || s.status === "done" || s.status === "skipped").length,
    total: steps.length
  };
}

export function EnterpriseMissionsPanel() {
  const [caps] = useState(() => {
    const api = enterpriseBridge<EnterpriseMissionBridge>();
    return {
      durable: typeof api?.missionList === "function",
      horizon: typeof api?.horizonMissionList === "function",
      approve: typeof api?.missionApprove === "function",
      cancel: typeof api?.missionCancel === "function",
      resume: typeof api?.missionResume === "function",
      reconcile: typeof api?.missionReconcile === "function",
      repoScan: typeof api?.missionStartRepoScan === "function",
      horizonCreate: typeof api?.horizonMissionCreate === "function",
      horizonCancel: typeof api?.horizonMissionCancel === "function",
      horizonResume: typeof api?.horizonMissionResume === "function"
    };
  });
  const [durable, setDurable] = useState<Loadable<MissionSummaryView>>({ status: "loading" });
  const [horizon, setHorizon] = useState<Loadable<HorizonMissionRow>>({ status: "loading" });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedDurable, setExpandedDurable] = useState<string | null>(null);
  const [expandedHorizon, setExpandedHorizon] = useState<string | null>(null);
  const [detailById, setDetailById] = useState<Record<string, MissionSummaryView>>({});

  const load = useCallback(
    async (isRefresh: boolean) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      const api = enterpriseBridge<EnterpriseMissionBridge>();
      const [d, h] = await Promise.allSettled([
        caps.durable && api?.missionList ? api.missionList() : Promise.resolve(null),
        caps.horizon && api?.horizonMissionList ? api.horizonMissionList() : Promise.resolve(null)
      ]);
      setDurable(
        !caps.durable
          ? { status: "unavailable" }
          : d.status === "fulfilled"
            ? { status: "ok", rows: asRowArray<MissionSummaryView>(d.value) }
            : { status: "error", message: errorMessage(d.reason, "The mission list did not answer.") }
      );
      setHorizon(
        !caps.horizon
          ? { status: "unavailable" }
          : h.status === "fulfilled"
            ? { status: "ok", rows: asRowArray<HorizonMissionRow>(h.value) }
            : { status: "error", message: errorMessage(h.reason, "The horizon mission list did not answer.") }
      );
      setLoading(false);
      setRefreshing(false);
    },
    [caps]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const upsertDurable = (mission: MissionSummaryView) => {
    setDurable((prev) => {
      const rows = prev.status === "ok" ? prev.rows : [];
      return {
        status: "ok",
        rows: rows.some((r) => r.missionId === mission.missionId)
          ? rows.map((r) => (r.missionId === mission.missionId ? mission : r))
          : [mission, ...rows]
      };
    });
    setDetailById((prev) => ({ ...prev, [mission.missionId]: mission }));
  };

  const upsertHorizon = (mission: HorizonMissionRow) => {
    setHorizon((prev) => {
      const rows = prev.status === "ok" ? prev.rows : [];
      return {
        status: "ok",
        rows: rows.some((r) => r.id === mission.id)
          ? rows.map((r) => (r.id === mission.id ? mission : r))
          : [mission, ...rows]
      };
    });
  };

  const run = useCallback(
    async (key: string, done: string, action: (api: Partial<EnterpriseMissionBridge>) => Promise<void>) => {
      const api = enterpriseBridge<EnterpriseMissionBridge>();
      setBusyKey(key);
      setActionError(null);
      setNotice(null);
      try {
        await action(api ?? {});
        setNotice(done);
      } catch (err) {
        setActionError(errorMessage(err, "That action was refused."));
      } finally {
        setBusyKey(null);
      }
    },
    []
  );

  const busy = busyKey !== null;

  const decide = (mission: MissionSummaryView, approve: boolean, note: string) =>
    void run(`${mission.missionId}:approve`, approve ? "Approval recorded." : "Approval declined.", async (api) => {
      if (!api.missionApprove) throw new Error("Approvals are unavailable in this window.");
      const res = await api.missionApprove({
        missionId: mission.missionId,
        approve,
        by: "operator",
        ...(note.trim() ? { note: note.trim() } : {})
      });
      if (!res) {
        await load(true);
        throw new Error("That mission is no longer on record.");
      }
      upsertDurable(res);
    });

  const cancelDurable = (missionId: string) =>
    void run(`${missionId}:cancel`, "Mission cancelled.", async (api) => {
      if (!api.missionCancel) throw new Error("Cancelling is unavailable in this window.");
      const res = await api.missionCancel(missionId);
      if (!res) {
        await load(true);
        throw new Error("That mission is no longer on record.");
      }
      upsertDurable(res);
    });

  const resumeDurable = (missionId: string) =>
    void run(`${missionId}:resume`, "Mission resumed.", async (api) => {
      if (!api.missionResume) throw new Error("Resuming is unavailable in this window.");
      const res = await api.missionResume(missionId);
      if (!res) {
        await load(true);
        throw new Error("That mission is no longer on record.");
      }
      upsertDurable(res);
    });

  const reconcile = (missionId: string, resolution?: "done" | "failed") =>
    void run(`${missionId}:reconcile`, "Reconcile recorded.", async (api) => {
      if (!api.missionReconcile) throw new Error("Reconciling is unavailable in this window.");
      const res = await api.missionReconcile(missionId, resolution);
      if (!res) {
        await load(true);
        throw new Error("That mission is no longer on record.");
      }
      upsertDurable(res);
    });

  const startRepoScan = (root: string) =>
    void run("repo-scan", "Repository scan mission started.", async (api) => {
      if (!api.missionStartRepoScan) throw new Error("Repository scans are unavailable in this window.");
      const res = await api.missionStartRepoScan(root);
      upsertDurable(res);
    });

  const createHorizon = (input: { goal: string; title?: string }) =>
    void run("horizon:create", "Horizon mission started.", async (api) => {
      if (!api.horizonMissionCreate) throw new Error("Starting horizon missions is unavailable in this window.");
      const res = await api.horizonMissionCreate(input);
      upsertHorizon(res);
    });

  const cancelHorizon = (id: string) =>
    void run(`${id}:h-cancel`, "Horizon mission cancelled.", async (api) => {
      if (!api.horizonMissionCancel) throw new Error("Cancelling is unavailable in this window.");
      const res = await api.horizonMissionCancel(id);
      if (!res) {
        await load(true);
        throw new Error("That mission is no longer on record.");
      }
      upsertHorizon(res);
    });

  const resumeHorizon = (id: string) =>
    void run(`${id}:h-resume`, "Horizon mission resumed.", async (api) => {
      if (!api.horizonMissionResume) throw new Error("Resuming is unavailable in this window.");
      const res = await api.horizonMissionResume(id);
      upsertHorizon(res);
    });

  const toggleDurable = async (mission: MissionSummaryView) => {
    if (expandedDurable === mission.missionId) {
      setExpandedDurable(null);
      return;
    }
    setExpandedDurable(mission.missionId);
    const api = enterpriseBridge<EnterpriseMissionBridge>();
    if (!api?.missionGet) return;
    try {
      const fresh = await api.missionGet(mission.missionId);
      if (fresh) upsertDurable(fresh);
    } catch (err) {
      setActionError(errorMessage(err, "The mission details did not answer."));
    }
  };

  const toggleHorizon = async (mission: HorizonMissionRow) => {
    if (expandedHorizon === mission.id) {
      setExpandedHorizon(null);
      return;
    }
    setExpandedHorizon(mission.id);
    const api = enterpriseBridge<EnterpriseMissionBridge>();
    if (!api?.horizonMissionGet) return;
    try {
      const fresh = await api.horizonMissionGet(mission.id);
      if (fresh) upsertHorizon(fresh);
    } catch (err) {
      setActionError(errorMessage(err, "The mission details did not answer."));
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <PageTitle className="font-serif text-[1.625rem] font-medium leading-tight tracking-[-0.015em] text-foreground">
            Missions
          </PageTitle>
          <p className="mt-1 max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
            Long-running work that survives a restart, and the jobs waiting on your call.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={refreshing}
          className={cn(
            "inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-[var(--shape-control)] si-key px-3.5 text-[length:var(--t-13)] font-medium text-foreground",
            refreshing && "cursor-wait opacity-70"
          )}
        >
          {refreshing ? <RingLoader size={16} /> : <RefreshCw className="size-4" strokeWidth={1.8} aria-hidden />}
          {refreshing ? <LiveWord text="Refreshing" /> : "Refresh"}
        </button>
      </div>

      {actionError && (
        <p role="alert" className="mt-3 text-[length:var(--t-13)] text-destructive">
          {actionError}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
          {notice}
        </p>
      )}

      {loading ? (
        <div className="mt-5 flex items-center gap-2 text-[length:var(--t-13)] text-muted-foreground">
          <RingLoader size={16} />
          <span>Reading missions</span>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card
            title="Durable missions"
            description="Workflow runs that resume from their journal instead of starting over."
          >
            {caps.repoScan && (
              <div className="mt-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
                <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">
                  Start a repository scan
                </p>
                <RepoScanForm busy={busy} onStart={startRepoScan} />
                <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
                  Scans are limited to folders you chose in SelfImpulse.
                </p>
              </div>
            )}
            {durable.status === "loading" || durable.status === "unavailable" || durable.status === "error" ? (
              <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
                {durable.status === "loading"
                  ? "Reading durable missions."
                  : durable.status === "unavailable"
                    ? "Durable missions are unavailable in this window."
                    : `This could not be read: ${durable.message}`}
              </p>
            ) : durable.rows.length === 0 ? (
              <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
                No durable missions yet. Start a repository scan or let an agent begin a long workflow.
              </p>
            ) : (
              <div className="mt-3 flex flex-col gap-2.5">
                {durable.rows.map((m) => {
                  const progress = stepProgress(m.steps);
                  return (
                    <div key={m.missionId} className="rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="min-w-0 break-all font-mono text-[length:var(--t-13)] text-foreground">
                          {m.missionId}
                        </span>
                        <span className={cn("shrink-0 text-[length:var(--t-12)] font-medium", missionTone(m.status))}>
                          {m.status}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
                        workflow <span className="font-mono text-foreground">{m.workflowId}</span>
                      </p>
                      <Progress done={progress.done} total={progress.total} />
                      {m.pendingApproval && (
                        <div className="mt-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2">
                          <p className="text-[length:var(--t-12)] font-medium text-warning">
                            {m.pendingApproval.title}
                          </p>
                          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                            {m.pendingApproval.summary}
                          </p>
                          {caps.approve && (
                            <ApprovalControls
                              busy={busy}
                              onDecide={(approve, note) => decide(m, approve, note)}
                            />
                          )}
                        </div>
                      )}
                      {m.error && (
                        <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-destructive">
                          {m.error}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <ActionButton
                          label={expandedDurable === m.missionId ? "Hide details" : "Details"}
                          disabled={busy}
                          onClick={() => void toggleDurable(m)}
                        />
                        {caps.resume && (m.status === "sleeping" || m.status === "waiting-signal") && (
                          <ActionButton
                            label="Resume"
                            disabled={busy}
                            onClick={() => resumeDurable(m.missionId)}
                          />
                        )}
                        {caps.reconcile && m.status === "needs-reconciliation" && (
                          <>
                            <ActionButton
                              label="Let step decide"
                              disabled={busy}
                              onClick={() => reconcile(m.missionId)}
                            />
                            <ActionButton
                              label="Mark done"
                              disabled={busy}
                              onClick={() => reconcile(m.missionId, "done")}
                            />
                            <ActionButton
                              label="Mark failed"
                              danger
                              disabled={busy}
                              onClick={() => reconcile(m.missionId, "failed")}
                            />
                          </>
                        )}
                        {caps.cancel && !TERMINAL.has(m.status) && (
                          <ActionButton
                            label="Cancel"
                            danger
                            disabled={busy}
                            onClick={() => cancelDurable(m.missionId)}
                          />
                        )}
                      </div>
                      {expandedDurable === m.missionId && (
                        <MissionDetails mission={detailById[m.missionId] ?? m} />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card
            title="Horizon missions"
            description="Long goals broken into checkpointed steps with retries and human review."
          >
            {caps.horizonCreate && (
              <div className="mt-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
                <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">
                  Start a horizon mission
                </p>
                <HorizonCreateForm busy={busy} onStart={createHorizon} />
              </div>
            )}
            {horizon.status === "loading" || horizon.status === "unavailable" || horizon.status === "error" ? (
              <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
                {horizon.status === "loading"
                  ? "Reading horizon missions."
                  : horizon.status === "unavailable"
                    ? "Horizon missions are unavailable in this window."
                    : `This could not be read: ${horizon.message}`}
              </p>
            ) : horizon.rows.length === 0 ? (
              <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
                No horizon missions yet. Describe a goal and it will be planned into steps.
              </p>
            ) : (
              <div className="mt-3 flex flex-col gap-2.5">
                {horizon.rows.map((h) => {
                  const progress = stepProgress(h.steps);
                  const terminal = TERMINAL.has(h.status) || h.status === "cancelled";
                  return (
                    <div key={h.id} className="rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="min-w-0 break-words text-[length:var(--t-13)] font-medium text-foreground">
                          {h.title || h.goal}
                        </span>
                        <span className={cn("shrink-0 text-[length:var(--t-12)] font-medium", horizonTone(h.status))}>
                          {h.status}
                        </span>
                      </div>
                      <p className="mt-0.5 break-words text-[length:var(--t-12)] text-muted-foreground">
                        {h.title ? h.goal : `mission ${h.id}`}
                        {h.folder ? ` · ${h.folder}` : ""}
                        {h.permissionMode ? ` · ${h.permissionMode}` : ""}
                      </p>
                      <Progress done={progress.done} total={progress.total} />
                      {h.steps.some((s) => s.lastError) && (
                        <div className="mt-1.5 flex flex-col gap-0.5">
                          {h.steps.filter((s) => s.lastError).slice(0, 2).map((s) => (
                            <p key={s.id} className="text-[length:var(--t-12)] leading-relaxed text-destructive">
                              {s.title}: {s.lastError}
                            </p>
                          ))}
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <ActionButton
                          label={expandedHorizon === h.id ? "Hide details" : "Details"}
                          disabled={busy}
                          onClick={() => void toggleHorizon(h)}
                        />
                        {caps.horizonResume && h.status !== "running" && h.status !== "done" && (
                          <ActionButton
                            label="Resume"
                            disabled={busy}
                            onClick={() => resumeHorizon(h.id)}
                          />
                        )}
                        {caps.horizonCancel && !terminal && (
                          <ActionButton
                            label="Cancel"
                            danger
                            disabled={busy}
                            onClick={() => cancelHorizon(h.id)}
                          />
                        )}
                      </div>
                      {expandedHorizon === h.id && <HorizonDetails mission={h} />}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
