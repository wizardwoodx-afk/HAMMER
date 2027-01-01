"use client";

/* CoWork tab: cases (list, detail, create, start, verify, cancel, evidence,
   passport), workflows (list, compile, activate, rehearse) and the enterprise
   pack/health card (health, snapshot, packs, apply pack, export evidence).
   Every value comes from a real bridge call; missing bridge methods render as
   unavailable in this window, never as empty success. */

import { useCallback, useEffect, useState } from "react";
import type {
  CoworkCaseDetail,
  CoworkCreateCaseInput,
  CoworkEvidenceInput,
  CoworkOutcome,
  CoworkPassport,
  CoworkQueueEntry,
  CoworkRehearsalReport,
  CoworkWorkflow
} from "@shared/cowork";
import type {
  CoWorkAgentHealth,
  CoWorkEnterprisePack,
  CoWorkEnterpriseSnapshot,
  CoWorkEvidenceExport
} from "@shared/coworkEngine";
import { RefreshCw } from "../../../ui/icons";
import { cn } from "../../../../lib/utils";
import { enterpriseBridge, errorMessage } from "./enterprise-bridge";

interface EnterpriseCoworkBridge {
  coworkListCases?: () => Promise<CoworkQueueEntry[]>;
  coworkGetCase?: (id: string) => Promise<CoworkCaseDetail | undefined>;
  coworkCreateCase?: (input: CoworkCreateCaseInput) => Promise<CoworkQueueEntry["case"]>;
  coworkStartCase?: (input: { caseId: string; principalId: string; prompt: string }) => Promise<CoworkQueueEntry["case"]>;
  coworkCancelCase?: (input: { caseId: string; principalId: string; reason: string }) => Promise<CoworkQueueEntry["case"]>;
  coworkVerifyCase?: (id: string) => Promise<CoworkOutcome>;
  coworkRecordEvidence?: (input: CoworkEvidenceInput) => Promise<CoworkCaseDetail["evidence"][number]>;
  coworkBuildPassport?: (input: {
    caseId: string;
    principalId: string;
    role?: string;
  }) => Promise<{ passport: CoworkPassport; readable: boolean }>;
  coworkCompile?: (input: {
    sourceId: string;
    sourceVersion: string;
    title: string;
    text: string;
  }) => Promise<CoworkWorkflow>;
  coworkListWorkflows?: () => Promise<CoworkWorkflow[]>;
  coworkActivateWorkflow?: (input: { workflowId: string; principalId: string }) => Promise<CoworkWorkflow>;
  coworkRehearse?: (input: {
    workflowId: string;
    candidate: { id: string; name: string; stepIds: string[]; extraSteps: string[] };
    failure:
      | "missing-document"
      | "conflicting-record"
      | "stale-approval"
      | "rate-limit"
      | "outage"
      | "duplicate-event"
      | "revoked-role"
      | "ambiguous-timeout";
  }) => Promise<CoworkRehearsalReport>;
  coworkAgentHealth?: () => Promise<CoWorkAgentHealth>;
  coworkAgentEnterprise?: () => Promise<CoWorkEnterpriseSnapshot>;
  coworkAgentEnterprisePacks?: () => Promise<CoWorkEnterprisePack[]>;
  coworkAgentApplyEnterprisePack?: (packId: string) => Promise<{
    packId: string;
    applied: string[];
    skipped: string[];
    appliedAt: string;
  }>;
  coworkAgentExportEvidence?: (runId: string) => Promise<CoWorkEvidenceExport>;
}

type Loadable<T> =
  | { status: "loading" }
  | { status: "ok"; value: T }
  | { status: "unavailable" }
  | { status: "error"; message: string };

type DetailState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; detail: CoworkCaseDetail }
  | { status: "missing" }
  | { status: "unavailable" }
  | { status: "error"; message: string };

const FAILURES = [
  "missing-document",
  "conflicting-record",
  "stale-approval",
  "rate-limit",
  "outage",
  "duplicate-event",
  "revoked-role",
  "ambiguous-timeout"
] as const;

const EVIDENCE_KINDS = ["artifact", "read-back", "approval", "policy", "log"] as const;
const EVIDENCE_STATUSES = ["verified", "inferred", "unavailable", "unknown"] as const;

const INPUT_CLASS =
  "h-8 w-full rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60";

const AREA_CLASS =
  "w-full rounded-[var(--shape-control)] border border-border bg-background px-2.5 py-2 text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60";

function api(): Partial<EnterpriseCoworkBridge> | undefined {
  return enterpriseBridge<EnterpriseCoworkBridge>();
}

async function loadInto<T>(
  fetcher: (() => Promise<T>) | undefined,
  set: (state: Loadable<T>) => void
): Promise<void> {
  if (!fetcher) {
    set({ status: "unavailable" });
    return;
  }
  set({ status: "loading" });
  try {
    const value = await fetcher();
    set({ status: "ok", value });
  } catch (err) {
    set({ status: "error", message: errorMessage(err, "That read was refused.") });
  }
}

function Card({
  title,
  description,
  onRefresh,
  refreshLabel,
  children
}: {
  title: string;
  description?: string;
  onRefresh?: () => void;
  refreshLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card px-4 py-4 shadow-[var(--shadow-tint)] sm:px-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[length:var(--t-15)] font-semibold tracking-tight text-foreground">{title}</h2>
          {description && (
            <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{description}</p>
          )}
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            aria-label={refreshLabel ?? `Refresh ${title.toLowerCase()}`}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        )}
      </div>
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

function Row({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("text-right font-medium text-foreground", tone)}>{value}</span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[length:var(--t-11)] text-muted-foreground">
      <span>{label}</span>
      {children}
    </label>
  );
}

function stateTone(state: string): string {
  if (state === "failed" || state === "blocked") return "text-destructive";
  if (state === "cancelled") return "text-muted-foreground";
  if (state === "completed" || state === "verified") return "text-success";
  if (state === "partial" || state === "waiting-input" || state === "waiting-approval" || state === "unknown") {
    return "text-warning";
  }
  return "text-muted-foreground";
}

function outcomeTone(status: string): string {
  if (status === "failed") return "text-destructive";
  if (status === "verified") return "text-success";
  if (status === "partial" || status === "needs-human" || status === "unknown") return "text-warning";
  return "text-muted-foreground";
}

function lines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function LoadingLine({ label }: { label: string }) {
  return <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">{label}</p>;
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p role="alert" className="mt-3 text-[length:var(--t-12)] text-destructive">
      {message}
    </p>
  );
}

/* ---------- cases ---------- */

function CreateCaseForm({
  busy,
  defaultWorkspaceId,
  onCreate
}: {
  busy: boolean;
  defaultWorkspaceId: string;
  onCreate: (input: CoworkCreateCaseInput) => void;
}) {
  const [goal, setGoal] = useState("");
  const [ownerId, setOwnerId] = useState("operator");
  const [workspaceId, setWorkspaceId] = useState(defaultWorkspaceId);
  const [policyVersion, setPolicyVersion] = useState("1");
  const [constraints, setConstraints] = useState("");
  const [successCriteria, setSuccessCriteria] = useState("");
  useEffect(() => {
    setWorkspaceId((current) => (current.trim() ? current : defaultWorkspaceId));
  }, [defaultWorkspaceId]);
  const valid = goal.trim() && ownerId.trim() && workspaceId.trim() && policyVersion.trim();
  return (
    <form
      className="mt-3 space-y-2 rounded-lg border border-border/70 bg-secondary/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        const constraintLines = lines(constraints);
        const criteriaLines = lines(successCriteria);
        onCreate({
          goal: goal.trim(),
          ownerId: ownerId.trim(),
          workspaceId: workspaceId.trim(),
          policyVersion: policyVersion.trim(),
          ...(constraintLines.length > 0 ? { constraints: constraintLines } : {}),
          ...(criteriaLines.length > 0 ? { successCriteria: criteriaLines } : {})
        });
      }}
    >
      <Field label="Goal">
        <input
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="What should this case achieve?"
          className={INPUT_CLASS}
        />
      </Field>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Owner id">
          <input value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className={INPUT_CLASS} />
        </Field>
        <Field label="Workspace id">
          <input value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} className={INPUT_CLASS} />
        </Field>
        <Field label="Policy version">
          <input value={policyVersion} onChange={(e) => setPolicyVersion(e.target.value)} className={INPUT_CLASS} />
        </Field>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Constraints (one per line, optional)">
          <textarea
            value={constraints}
            onChange={(e) => setConstraints(e.target.value)}
            rows={2}
            className={AREA_CLASS}
          />
        </Field>
        <Field label="Success criteria (one per line, optional)">
          <textarea
            value={successCriteria}
            onChange={(e) => setSuccessCriteria(e.target.value)}
            rows={2}
            className={AREA_CLASS}
          />
        </Field>
      </div>
      <ActionButton type="submit" label="Create case" disabled={busy || !valid} onClick={() => undefined} />
    </form>
  );
}

function EvidenceForm({
  busy,
  onSubmit
}: {
  busy: boolean;
  onSubmit: (input: Omit<CoworkEvidenceInput, "caseId">) => void;
}) {
  const [kind, setKind] = useState<CoworkEvidenceInput["kind"]>("artifact");
  const [label, setLabel] = useState("");
  const [reference, setReference] = useState("");
  const [status, setStatus] = useState<CoworkEvidenceInput["status"]>("verified");
  const [source, setSource] = useState("");
  const [criterionId, setCriterionId] = useState("");
  const valid = label.trim() && reference.trim() && status;
  return (
    <form
      className="mt-2 space-y-2 rounded-lg border border-border/70 bg-secondary/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onSubmit({
          kind,
          label: label.trim(),
          reference: reference.trim(),
          status,
          ...(source.trim() ? { source: source.trim() } : {}),
          ...(criterionId.trim() ? { criterionId: criterionId.trim() } : {})
        });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Evidence kind">
          <select value={kind} onChange={(e) => setKind(e.target.value as CoworkEvidenceInput["kind"])} className={INPUT_CLASS}>
            {EVIDENCE_KINDS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Evidence status">
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as CoworkEvidenceInput["status"])}
            className={INPUT_CLASS}
          >
            {EVIDENCE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Evidence label">
          <input value={label} onChange={(e) => setLabel(e.target.value)} className={INPUT_CLASS} />
        </Field>
        <Field label="Reference">
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="File hash, record id, approval id"
            className={INPUT_CLASS}
          />
        </Field>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Source (optional)">
          <input value={source} onChange={(e) => setSource(e.target.value)} className={INPUT_CLASS} />
        </Field>
        <Field label="Criterion id (optional)">
          <input value={criterionId} onChange={(e) => setCriterionId(e.target.value)} className={INPUT_CLASS} />
        </Field>
      </div>
      <ActionButton type="submit" label="Record evidence" disabled={busy || !valid} onClick={() => undefined} />
    </form>
  );
}

function CaseDetail({
  state,
  busy,
  passport,
  onClose,
  onStart,
  onVerify,
  onCancel,
  onEvidence,
  onPassport
}: {
  state: DetailState;
  busy: boolean;
  passport: { passport: CoworkPassport; readable: boolean } | null;
  onClose: () => void;
  onStart: (principalId: string, prompt: string) => void;
  onVerify: () => void;
  onCancel: (principalId: string, reason: string) => void;
  onEvidence: (input: Omit<CoworkEvidenceInput, "caseId">) => void;
  onPassport: (principalId: string, role: string) => void;
}) {
  const [principalId, setPrincipalId] = useState("operator");
  const [prompt, setPrompt] = useState("");
  const [reason, setReason] = useState("");
  const [role, setRole] = useState("");
  const [lastOutcome, setLastOutcome] = useState<CoworkOutcome | null>(null);
  const currentCaseId = state.status === "ok" ? state.detail.case.id : null;

  useEffect(() => {
    setLastOutcome(null);
  }, [currentCaseId]);

  useEffect(() => {
    if (state.status === "ok" && state.detail.outcome) setLastOutcome(state.detail.outcome);
  }, [state]);

  return (
    <div className="mt-3 rounded-lg border border-border bg-secondary/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[length:var(--t-13)] font-semibold text-foreground">Case detail</h3>
        <ActionButton label="Close" onClick={onClose} />
      </div>
      {state.status === "loading" && <LoadingLine label="Reading case…" />}
      {state.status === "unavailable" && (
        <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
          Case detail is unavailable in this window.
        </p>
      )}
      {state.status === "missing" && (
        <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">This case no longer exists.</p>
      )}
      {state.status === "error" && <ErrorLine message={`Case detail could not be read: ${state.message}`} />}
      {state.status === "ok" && (
        <div className="mt-3 space-y-3">
          <div className="space-y-1 text-[length:var(--t-12)]">
            <Row label="Case" value={state.detail.case.id} />
            <Row label="Goal" value={state.detail.case.goal} />
            <Row label="State" value={state.detail.case.state} tone={stateTone(state.detail.case.state)} />
            <Row label="Owner" value={state.detail.case.ownerId} />
            <Row label="Revision" value={String(state.detail.case.revision)} />
            {state.detail.case.note && <Row label="Note" value={state.detail.case.note} />}
            {state.detail.mandate && (
              <Row
                label="Mandate"
                value={`${state.detail.mandate.id} · expires ${state.detail.mandate.expiresAt}`}
              />
            )}
          </div>
          {state.detail.case.constraints.length > 0 && (
            <div>
              <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">Constraints</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[length:var(--t-12)] text-foreground">
                {state.detail.case.constraints.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {state.detail.case.successCriteria.length > 0 && (
            <div>
              <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">Success criteria</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[length:var(--t-12)] text-foreground">
                {state.detail.case.successCriteria.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Principal id">
              <input value={principalId} onChange={(e) => setPrincipalId(e.target.value)} className={INPUT_CLASS} />
            </Field>
            <Field label="Passport role (optional)">
              <input value={role} onChange={(e) => setRole(e.target.value)} className={INPUT_CLASS} />
            </Field>
          </div>
          <Field label="Prompt to start the case">
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={2}
              className={AREA_CLASS}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              label="Start"
              disabled={busy || !principalId.trim() || !prompt.trim()}
              onClick={() => onStart(principalId.trim(), prompt.trim())}
            />
            <ActionButton label="Verify" disabled={busy} onClick={onVerify} />
            <ActionButton
              label="Build passport"
              disabled={busy || !principalId.trim()}
              onClick={() => onPassport(principalId.trim(), role.trim())}
            />
          </div>
          <Field label="Cancel reason">
            <input value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT_CLASS} />
          </Field>
          <ActionButton
            label="Cancel case"
            danger
            disabled={busy || !principalId.trim() || !reason.trim()}
            onClick={() => onCancel(principalId.trim(), reason.trim())}
          />

          {lastOutcome && (
            <div className="rounded-lg border border-border bg-card p-3 text-[length:var(--t-12)]">
              <p className="font-medium text-foreground">
                Outcome: <span className={outcomeTone(lastOutcome.status)}>{lastOutcome.status}</span>
              </p>
              <p className="mt-1 text-muted-foreground">
                {lastOutcome.evidenceIds.length} evidence reference
                {lastOutcome.evidenceIds.length === 1 ? "" : "s"}, {lastOutcome.unresolved.length} unresolved
              </p>
              {lastOutcome.unresolved.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-foreground">
                  {lastOutcome.unresolved.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {passport && (
            <div className="rounded-lg border border-border bg-card p-3 text-[length:var(--t-12)]">
              <p className="font-medium text-foreground">
                Passport {passport.passport.id} · {passport.readable ? "readable" : "restricted"}
              </p>
              <p className="mt-1 text-muted-foreground">
                {passport.passport.criteria.length} criteria, {passport.passport.unresolved.length} unresolved,
                {passport.passport.redacted ? " redacted" : " not redacted"}
              </p>
              <p className="mt-1 font-mono text-[length:var(--t-11)] text-muted-foreground">
                generated {passport.passport.generatedAt}
              </p>
            </div>
          )}

          <div>
            <h4 className="text-[length:var(--t-12)] font-semibold text-foreground">
              Evidence ({state.detail.evidence.length})
            </h4>
            {state.detail.evidence.length === 0 ? (
              <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">No evidence recorded yet.</p>
            ) : (
              <ul className="mt-1 space-y-1.5 text-[length:var(--t-12)]">
                {state.detail.evidence.map((item) => (
                  <li key={item.id} className="rounded-lg border border-border bg-card px-2.5 py-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium text-foreground">{item.label}</span>
                      <span className={outcomeTone(item.status)}>{item.status}</span>
                    </div>
                    <p className="mt-0.5 break-all font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {item.kind} · {item.reference}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h4 className="text-[length:var(--t-12)] font-semibold text-foreground">Add evidence</h4>
            <EvidenceForm busy={busy} onSubmit={onEvidence} />
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- workflows ---------- */

function CompileForm({
  busy,
  onCompile
}: {
  busy: boolean;
  onCompile: (input: { sourceId: string; sourceVersion: string; title: string; text: string }) => void;
}) {
  const [sourceId, setSourceId] = useState("");
  const [sourceVersion, setSourceVersion] = useState("1");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const valid = sourceId.trim() && sourceVersion.trim() && title.trim() && text.trim();
  return (
    <form
      className="mt-3 space-y-2 rounded-lg border border-border/70 bg-secondary/30 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onCompile({
          sourceId: sourceId.trim(),
          sourceVersion: sourceVersion.trim(),
          title: title.trim(),
          text: text.trim()
        });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Source id">
          <input value={sourceId} onChange={(e) => setSourceId(e.target.value)} className={INPUT_CLASS} />
        </Field>
        <Field label="Source version">
          <input value={sourceVersion} onChange={(e) => setSourceVersion(e.target.value)} className={INPUT_CLASS} />
        </Field>
        <Field label="Workflow title">
          <input value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT_CLASS} />
        </Field>
      </div>
      <Field label="Source text">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className={AREA_CLASS} />
      </Field>
      <ActionButton type="submit" label="Compile workflow" disabled={busy || !valid} onClick={() => undefined} />
    </form>
  );
}

function WorkflowRow({
  workflow,
  busy,
  principalId,
  onActivate,
  onRehearse
}: {
  workflow: CoworkWorkflow;
  busy: boolean;
  principalId: string;
  onActivate: (workflowId: string, principalId: string) => void;
  onRehearse: (
    workflow: CoworkWorkflow,
    input: { candidateName: string; failure: (typeof FAILURES)[number] }
  ) => void;
}) {
  const [candidateName, setCandidateName] = useState("Baseline candidate");
  const [failure, setFailure] = useState<(typeof FAILURES)[number]>("missing-document");
  const blocked = workflow.ambiguities.length > 0;
  return (
    <li className="rounded-lg border border-border bg-secondary/30 px-3 py-2.5 text-[length:var(--t-12)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium text-foreground">{workflow.name}</span>
        <span className={workflow.status === "active" ? "text-success" : "text-muted-foreground"}>
          {workflow.status}
        </span>
      </div>
      <p className="mt-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
        {workflow.id} · {workflow.steps.length} steps · source {workflow.sourceId} v{workflow.sourceVersion}
      </p>
      {blocked && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-warning">
          {workflow.ambiguities.map((item) => (
            <li key={item.id}>
              {item.id}: {item.reason}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <ActionButton
          label="Activate"
          disabled={busy || blocked || workflow.status === "active" || !principalId.trim()}
          onClick={() => onActivate(workflow.id, principalId.trim())}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          value={candidateName}
          onChange={(e) => setCandidateName(e.target.value)}
          aria-label={`Rehearsal candidate name for ${workflow.name}`}
          className={cn(INPUT_CLASS, "min-w-0 flex-1")}
        />
        <select
          value={failure}
          onChange={(e) => setFailure(e.target.value as (typeof FAILURES)[number])}
          aria-label={`Injected failure for ${workflow.name}`}
          className={INPUT_CLASS + " w-auto"}
        >
          {FAILURES.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <ActionButton
          label="Rehearse"
          disabled={busy || !candidateName.trim()}
          onClick={() => onRehearse(workflow, { candidateName: candidateName.trim(), failure })}
        />
      </div>
    </li>
  );
}

function WorkflowRehearsalReport({ report }: { report: CoworkRehearsalReport }) {
  return (
    <div className="ml-3 mt-1 rounded-lg border border-border bg-card px-3 py-2 text-[length:var(--t-12)]">
      <p className="text-foreground">
        {report.runs.length} rehearsal run{report.runs.length === 1 ? "" : "s"} ·{" "}
        {report.recommended ? `recommended ${report.recommended}` : "no candidate recommended"}
      </p>
      {report.runs.map((run) => (
        <p key={run.id} className="mt-1 text-muted-foreground">
          {run.candidateId}: injected {run.injected}, outcome{" "}
          <span className={outcomeTone(run.outcome)}>{run.outcome}</span>, safety{" "}
          {run.safetyHeld ? "held" : "broken"}
        </p>
      ))}
      {report.rejected.map((item) => (
        <p key={item.candidateId} className="mt-1 text-destructive">
          Rejected {item.candidateId}: {item.reason}
        </p>
      ))}
    </div>
  );
}

/* ---------- enterprise packs, health and snapshot ---------- */

function EnterpriseStatusCard({
  health,
  snapshot,
  packs,
  busy,
  applyResult,
  exportResult,
  onRefresh,
  onApplyPack,
  onExportEvidence
}: {
  health: Loadable<CoWorkAgentHealth>;
  snapshot: Loadable<CoWorkEnterpriseSnapshot>;
  packs: Loadable<CoWorkEnterprisePack[]>;
  busy: boolean;
  applyResult: { packId: string; applied: string[]; skipped: string[] } | null;
  exportResult: CoWorkEvidenceExport | null;
  onRefresh: () => void;
  onApplyPack: (packId: string) => void;
  onExportEvidence: (runId: string) => void;
}) {
  const [runId, setRunId] = useState("");
  const recentRuns = snapshot.status === "ok" ? snapshot.value.recentRuns : [];
  return (
    <Card
      title="Work engine readiness"
      description="Health, enterprise snapshot, policy packs and evidence export from the Work engine."
      onRefresh={onRefresh}
      refreshLabel="Refresh work engine status"
    >
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-border bg-secondary/30 p-3 text-[length:var(--t-12)]">
          <h3 className="text-[length:var(--t-12)] font-semibold text-foreground">Agent health</h3>
          {health.status === "loading" && <LoadingLine label="Checking engine health…" />}
          {health.status === "unavailable" && (
            <p className="mt-2 text-muted-foreground">Engine health is unavailable in this window.</p>
          )}
          {health.status === "error" && <ErrorLine message={`Health could not be read: ${health.message}`} />}
          {health.status === "ok" && (
            <div className="mt-2 space-y-1">
              <Row
                label="Status"
                value={health.value.ok ? "healthy" : "degraded"}
                tone={health.value.ok ? "text-success" : "text-destructive"}
              />
              <Row label="Active runs" value={String(health.value.activeRuns)} />
              <Row
                label="Model"
                value={health.value.model ? `${health.value.model.providerId} / ${health.value.model.model}` : "none reported"}
              />
              {health.value.checks.map((check) => (
                <p key={check.name} className={check.ok ? "text-muted-foreground" : "text-destructive"}>
                  {check.name}: {check.ok ? "ok" : "failed"} · {check.detail}
                </p>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-border bg-secondary/30 p-3 text-[length:var(--t-12)]">
          <h3 className="text-[length:var(--t-12)] font-semibold text-foreground">Enterprise snapshot</h3>
          {snapshot.status === "loading" && <LoadingLine label="Reading enterprise snapshot…" />}
          {snapshot.status === "unavailable" && (
            <p className="mt-2 text-muted-foreground">Enterprise snapshot is unavailable in this window.</p>
          )}
          {snapshot.status === "error" && <ErrorLine message={`Snapshot could not be read: ${snapshot.message}`} />}
          {snapshot.status === "ok" && (
            <div className="mt-2 space-y-1">
              <Row label="Organization" value={snapshot.value.org.name} />
              <Row
                label="Workspace"
                value={`${snapshot.value.workspace.id} · ${snapshot.value.workspace.classification}`}
              />
              <Row
                label="Readiness"
                value={`${snapshot.value.readiness.ok ? "ready" : "not ready"} · score ${snapshot.value.readiness.score}`}
                tone={snapshot.value.readiness.ok ? "text-success" : "text-warning"}
              />
              <Row
                label="Active runs"
                value={`${snapshot.value.usage.activeRuns} / ${snapshot.value.quotas.maxConcurrentRuns}`}
              />
              <Row
                label="Today"
                value={`${snapshot.value.usage.runsToday} runs · $${snapshot.value.usage.costTodayUsd.toFixed(2)}`}
              />
              <Row
                label="Packs applied"
                value={String(snapshot.value.policies.packsApplied)}
              />
              <Row
                label="Evidence exports"
                value={String(snapshot.value.evidence.exports)}
              />
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 rounded-lg border border-border bg-secondary/30 p-3 text-[length:var(--t-12)]">
        <h3 className="text-[length:var(--t-12)] font-semibold text-foreground">Enterprise packs</h3>
        {packs.status === "loading" && <LoadingLine label="Reading enterprise packs…" />}
        {packs.status === "unavailable" && (
          <p className="mt-2 text-muted-foreground">Enterprise packs are unavailable in this window.</p>
        )}
        {packs.status === "error" && <ErrorLine message={`Packs could not be read: ${packs.message}`} />}
        {packs.status === "ok" && packs.value.length === 0 && (
          <p className="mt-2 text-muted-foreground">No enterprise packs are available.</p>
        )}
        {packs.status === "ok" && packs.value.length > 0 && (
          <ul className="mt-2 space-y-2">
            {packs.value.map((pack) => (
              <li
                key={pack.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2"
              >
                <div className="min-w-0">
                  <p className="font-medium text-foreground">
                    {pack.name} <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">v{pack.version}</span>
                  </p>
                  <p className="text-muted-foreground">{pack.description}</p>
                  <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {pack.id} · {pack.policyNames.length} policies · {pack.installed ? "installed" : "not installed"}
                  </p>
                </div>
                <ActionButton
                  label={pack.installed ? "Installed" : "Apply pack"}
                  disabled={busy || pack.installed}
                  onClick={() => onApplyPack(pack.id)}
                />
              </li>
            ))}
          </ul>
        )}
        {applyResult && (
          <p className="mt-2 text-foreground">
            {applyResult.packId} applied: {applyResult.applied.length} policies, {applyResult.skipped.length} skipped.
          </p>
        )}
      </div>

      <div className="mt-3 rounded-lg border border-border bg-secondary/30 p-3 text-[length:var(--t-12)]">
        <h3 className="text-[length:var(--t-12)] font-semibold text-foreground">Export run evidence</h3>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label="Run id">
              <input
                value={runId}
                onChange={(e) => setRunId(e.target.value)}
                list="cowork-evidence-runs"
                className={INPUT_CLASS}
              />
            </Field>
            <datalist id="cowork-evidence-runs">
              {recentRuns.map((run) => (
                <option key={run.runId} value={run.runId} />
              ))}
            </datalist>
          </div>
          <ActionButton
            label="Export evidence"
            disabled={busy || !runId.trim()}
            onClick={() => onExportEvidence(runId.trim())}
          />
        </div>
        {exportResult && (
          <div className="mt-2 space-y-1">
            <Row label="Run" value={exportResult.runId} />
            <Row label="Path" value={exportResult.path} />
            <Row label="SHA-256" value={exportResult.sha256} />
            <Row label="Signing key" value={exportResult.signingKeyId} />
            <Row
              label="Contents"
              value={`${exportResult.eventCount} events, ${exportResult.approvalCount} approvals, ${exportResult.artifactCount} artifacts`}
            />
          </div>
        )}
      </div>
    </Card>
  );
}

/* ---------- panel ---------- */

export function EnterpriseCoworkPanel() {
  const [cases, setCases] = useState<Loadable<CoworkQueueEntry[]>>({ status: "loading" });
  const [workflows, setWorkflows] = useState<Loadable<CoworkWorkflow[]>>({ status: "loading" });
  const [health, setHealth] = useState<Loadable<CoWorkAgentHealth>>({ status: "loading" });
  const [snapshot, setSnapshot] = useState<Loadable<CoWorkEnterpriseSnapshot>>({ status: "loading" });
  const [packs, setPacks] = useState<Loadable<CoWorkEnterprisePack[]>>({ status: "loading" });
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailState>({ status: "idle" });
  const [principalId, setPrincipalId] = useState("operator");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rehearsals, setRehearsals] = useState<Record<string, CoworkRehearsalReport>>({});
  const [applyResult, setApplyResult] = useState<{ packId: string; applied: string[]; skipped: string[] } | null>(
    null
  );
  const [exportResult, setExportResult] = useState<CoWorkEvidenceExport | null>(null);
  const [passportResult, setPassportResult] = useState<{
    caseId: string;
    passport: CoworkPassport;
    readable: boolean;
  } | null>(null);

  const loadCases = useCallback(async () => {
    const bridge = api();
    await loadInto(bridge?.coworkListCases ? () => bridge.coworkListCases!() : undefined, setCases);
  }, []);

  const loadWorkflows = useCallback(async () => {
    const bridge = api();
    await loadInto(bridge?.coworkListWorkflows ? () => bridge.coworkListWorkflows!() : undefined, setWorkflows);
  }, []);

  const loadHealth = useCallback(async () => {
    const bridge = api();
    await loadInto(bridge?.coworkAgentHealth ? () => bridge.coworkAgentHealth!() : undefined, setHealth);
  }, []);

  const loadSnapshot = useCallback(async () => {
    const bridge = api();
    await loadInto(bridge?.coworkAgentEnterprise ? () => bridge.coworkAgentEnterprise!() : undefined, setSnapshot);
  }, []);

  const loadPacks = useCallback(async () => {
    const bridge = api();
    await loadInto(
      bridge?.coworkAgentEnterprisePacks ? () => bridge.coworkAgentEnterprisePacks!() : undefined,
      setPacks
    );
  }, []);

  useEffect(() => {
    void loadCases();
    void loadWorkflows();
    void loadHealth();
    void loadSnapshot();
    void loadPacks();
  }, [loadCases, loadWorkflows, loadHealth, loadSnapshot, loadPacks]);

  const loadDetail = useCallback(async (id: string) => {
    const bridge = api();
    if (!bridge?.coworkGetCase) {
      setDetail({ status: "unavailable" });
      return;
    }
    setDetail({ status: "loading" });
    try {
      const found = await bridge.coworkGetCase(id);
      setDetail(found ? { status: "ok", detail: found } : { status: "missing" });
    } catch (err) {
      setDetail({ status: "error", message: errorMessage(err, "That read was refused.") });
    }
  }, []);

  const openCase = (id: string) => {
    setSelectedCaseId(id);
    setActionError(null);
    setNotice(null);
    void loadDetail(id);
  };

  const runAction = useCallback(
    async (label: string, run: () => Promise<void>) => {
      if (busy) return;
      setBusy(true);
      setActionError(null);
      setNotice(null);
      try {
        await run();
        setNotice(label);
      } catch (err) {
        setActionError(errorMessage(err, "That action was refused."));
      } finally {
        setBusy(false);
      }
    },
    [busy]
  );

  const requireMethod = <K extends keyof EnterpriseCoworkBridge>(name: K) => {
    const bridge = api();
    const method = bridge?.[name];
    if (typeof method !== "function") {
      throw new Error("That action is unavailable in this window.");
    }
    return method.bind(bridge) as NonNullable<EnterpriseCoworkBridge[K]>;
  };

  const handleCreateCase = (input: CoworkCreateCaseInput) => {
    void runAction("Case created.", async () => {
      const create = requireMethod("coworkCreateCase");
      const created = await create(input);
      await loadCases();
      setSelectedCaseId(created.id);
      await loadDetail(created.id);
    });
  };

  const handleStartCase = (caseId: string, principal: string, prompt: string) => {
    void runAction("Case started.", async () => {
      const start = requireMethod("coworkStartCase");
      await start({ caseId, principalId: principal, prompt });
      await loadCases();
      await loadDetail(caseId);
    });
  };

  const handleVerifyCase = (caseId: string) => {
    void runAction("Case verified.", async () => {
      const verify = requireMethod("coworkVerifyCase");
      await verify(caseId);
      await loadDetail(caseId);
      await loadCases();
    });
  };

  const handleCancelCase = (caseId: string, principal: string, reason: string) => {
    void runAction("Case cancelled.", async () => {
      const cancel = requireMethod("coworkCancelCase");
      await cancel({ caseId, principalId: principal, reason });
      await loadCases();
      await loadDetail(caseId);
    });
  };

  const handleRecordEvidence = (caseId: string, input: Omit<CoworkEvidenceInput, "caseId">) => {
    void runAction("Evidence recorded.", async () => {
      const record = requireMethod("coworkRecordEvidence");
      await record({ caseId, ...input });
      await loadDetail(caseId);
      await loadCases();
    });
  };

  const handleBuildPassport = (caseId: string, principal: string, role: string) => {
    void runAction("Passport built.", async () => {
      const build = requireMethod("coworkBuildPassport");
      const result = await build({ caseId, principalId: principal, ...(role ? { role } : {}) });
      setPassportResult({ caseId, passport: result.passport, readable: result.readable });
    });
  };

  const handleCompile = (input: { sourceId: string; sourceVersion: string; title: string; text: string }) => {
    void runAction("Workflow compiled.", async () => {
      const compile = requireMethod("coworkCompile");
      await compile(input);
      await loadWorkflows();
    });
  };

  const handleActivateWorkflow = (workflowId: string, principal: string) => {
    void runAction("Workflow activated.", async () => {
      const activate = requireMethod("coworkActivateWorkflow");
      await activate({ workflowId, principalId: principal });
      await loadWorkflows();
    });
  };

  const handleRehearse = (
    workflow: CoworkWorkflow,
    input: { candidateName: string; failure: (typeof FAILURES)[number] }
  ) => {
    void runAction("Rehearsal complete.", async () => {
      const rehearse = requireMethod("coworkRehearse");
      const report = await rehearse({
        workflowId: workflow.id,
        candidate: {
          id: `candidate-${workflow.id}`,
          name: input.candidateName,
          stepIds: workflow.steps.map((step) => step.id),
          extraSteps: []
        },
        failure: input.failure
      });
      setRehearsals((current) => ({ ...current, [workflow.id]: report }));
    });
  };

  const handleApplyPack = (packId: string) => {
    void runAction("Enterprise pack applied.", async () => {
      const apply = requireMethod("coworkAgentApplyEnterprisePack");
      const result = await apply(packId);
      setApplyResult({ packId: result.packId, applied: result.applied, skipped: result.skipped });
      await loadSnapshot();
      await loadPacks();
    });
  };

  const handleExportEvidence = (runId: string) => {
    void runAction("Evidence exported.", async () => {
      const exportEvidence = requireMethod("coworkAgentExportEvidence");
      const result = await exportEvidence(runId);
      setExportResult(result);
    });
  };

  const refreshAll = () => {
    void loadCases();
    void loadWorkflows();
    void loadHealth();
    void loadSnapshot();
    void loadPacks();
    if (selectedCaseId) void loadDetail(selectedCaseId);
  };

  const defaultWorkspaceId = snapshot.status === "ok" ? snapshot.value.workspace.id : "";

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-5 sm:px-6">
      {(actionError || notice) && (
        <div
          role={actionError ? "alert" : "status"}
          className={cn(
            "rounded-xl border px-3.5 py-2.5 text-[length:var(--t-12)]",
            actionError ? "border-destructive/40 text-destructive" : "border-border text-muted-foreground"
          )}
        >
          {actionError ?? notice}
        </div>
      )}

      <Card
        title="Evidence cases"
        description="Create, start, verify, cancel and document Work cases, then build a completion passport."
        onRefresh={() => void loadCases()}
        refreshLabel="Refresh cases"
      >
        <CreateCaseForm
          key={`create-case-${defaultWorkspaceId}`}
          busy={busy}
          defaultWorkspaceId={defaultWorkspaceId}
          onCreate={handleCreateCase}
        />
        {cases.status === "loading" && <LoadingLine label="Reading cases…" />}
        {cases.status === "unavailable" && (
          <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
            Cases are unavailable in this window.
          </p>
        )}
        {cases.status === "error" && <ErrorLine message={`Cases could not be read: ${cases.message}`} />}
        {cases.status === "ok" && cases.value.length === 0 && (
          <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">No cases yet.</p>
        )}
        {cases.status === "ok" && cases.value.length > 0 && (
          <ul className="mt-3 space-y-2">
            {cases.value.map((entry) => (
              <li
                key={entry.case.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-[length:var(--t-12)]"
              >
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{entry.case.goal}</p>
                  <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {entry.case.id} · owner {entry.owner} · mandate {entry.mandateState} · evidence{" "}
                    {entry.evidenceCount}
                  </p>
                  <p className="text-muted-foreground">
                    Status <span className={stateTone(entry.case.state)}>{entry.case.state}</span>
                    {entry.outcomeStatus && (
                      <>
                        {" "}
                        · outcome <span className={outcomeTone(entry.outcomeStatus)}>{entry.outcomeStatus}</span>
                      </>
                    )}
                  </p>
                </div>
                <ActionButton
                  label={selectedCaseId === entry.case.id ? "Refresh detail" : "Open"}
                  disabled={busy}
                  onClick={() => openCase(entry.case.id)}
                />
              </li>
            ))}
          </ul>
        )}
        {selectedCaseId && (
          <CaseDetail
            state={detail}
            busy={busy}
            passport={passportResult?.caseId === selectedCaseId ? passportResult : null}
            onClose={() => {
              setSelectedCaseId(null);
              setDetail({ status: "idle" });
            }}
            onStart={(principal, prompt) => handleStartCase(selectedCaseId, principal, prompt)}
            onVerify={() => handleVerifyCase(selectedCaseId)}
            onCancel={(principal, reason) => handleCancelCase(selectedCaseId, principal, reason)}
            onEvidence={(input) => handleRecordEvidence(selectedCaseId, input)}
            onPassport={(principal, role) => handleBuildPassport(selectedCaseId, principal, role)}
          />
        )}
      </Card>

      <Card
        title="Workflows"
        description="Compile obligations from a source, activate them when no ambiguity remains, and rehearse a candidate."
        onRefresh={() => void loadWorkflows()}
        refreshLabel="Refresh workflows"
      >
        <CompileForm busy={busy} onCompile={handleCompile} />
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <div className="w-52">
            <Field label="Principal id for workflow actions">
              <input value={principalId} onChange={(e) => setPrincipalId(e.target.value)} className={INPUT_CLASS} />
            </Field>
          </div>
        </div>
        {workflows.status === "loading" && <LoadingLine label="Reading workflows…" />}
        {workflows.status === "unavailable" && (
          <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
            Workflows are unavailable in this window.
          </p>
        )}
        {workflows.status === "error" && <ErrorLine message={`Workflows could not be read: ${workflows.message}`} />}
        {workflows.status === "ok" && workflows.value.length === 0 && (
          <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">No workflows compiled yet.</p>
        )}
        {workflows.status === "ok" && workflows.value.length > 0 && (
          <ul className="mt-3 space-y-2">
            {workflows.value.map((workflow) => (
              <li key={workflow.id}>
                <WorkflowRow
                  workflow={workflow}
                  busy={busy}
                  principalId={principalId}
                  onActivate={handleActivateWorkflow}
                  onRehearse={handleRehearse}
                />
                {rehearsals[workflow.id] && <WorkflowRehearsalReport report={rehearsals[workflow.id]} />}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <EnterpriseStatusCard
        health={health}
        snapshot={snapshot}
        packs={packs}
        busy={busy}
        applyResult={applyResult}
        exportResult={exportResult}
        onRefresh={refreshAll}
        onApplyPack={handleApplyPack}
        onExportEvidence={handleExportEvidence}
      />
    </div>
  );
}

