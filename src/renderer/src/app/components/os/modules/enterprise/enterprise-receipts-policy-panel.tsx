"use client";

/* Receipts & policy tab: Sphragis receipt summary/recent/verify, Nomos policy
   simulation over recorded actions (governanceSimulate), and the DLP text
   inspection. Every reading comes from a real bridge call; missing methods
   render as unavailable in this window. */

import { useCallback, useEffect, useState } from "react";
import { PageTitle } from "@/components/os/primitives/page-title";
import type {
  PolicySimulateInput,
  PolicySimulateView,
  ReceiptSummaryView,
  ReceiptVerifyView,
  ReceiptView
} from "@shared/enterprise";
import type { DlpInspection } from "@shared/governance";
import { cn } from "../../../../lib/utils";
import {
  enterpriseBridge,
  errorMessage,
  type EnterpriseReceiptBridge
} from "./enterprise-bridge";

type State<T> =
  | { status: "loading" }
  | { status: "ok"; value: T }
  | { status: "unavailable" }
  | { status: "error"; message: string };

/** Action results never sit in the mount-loading state. */
type SettledState<T> = Exclude<State<T>, { status: "loading" }>;

const MODES = ["plan", "manual", "auto", "skip"] as const;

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

function verdictTone(verdict: string): string {
  if (verdict === "deny") return "text-destructive";
  if (verdict === "steer") return "text-warning";
  return "text-success";
}

const INPUT_CLASS =
  "h-8 rounded-[var(--shape-control)] border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60";

function ModeSelect({
  label,
  value,
  onChange,
  disabled
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-[length:var(--t-12)] text-muted-foreground">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className={INPUT_CLASS}
      >
        <option value="">unchanged</option>
        {MODES.map((mode) => (
          <option key={mode} value={mode}>
            {mode}
          </option>
        ))}
      </select>
    </label>
  );
}

export function EnterpriseReceiptsPolicyPanel() {
  const [caps] = useState(() => {
    const api = enterpriseBridge<EnterpriseReceiptBridge>();
    return {
      summary: typeof api?.receiptSummary === "function",
      recent: typeof api?.receiptRecent === "function",
      verify: typeof api?.receiptVerify === "function",
      simulate: typeof api?.governanceSimulate === "function" || typeof api?.policySimulate === "function",
      dlp: typeof api?.inspectDlp === "function"
    };
  });
  const [summary, setSummary] = useState<State<ReceiptSummaryView>>({ status: "loading" });
  const [recent, setRecent] = useState<State<ReceiptView[]>>({ status: "loading" });

  const load = useCallback(async () => {
    const api = enterpriseBridge<EnterpriseReceiptBridge>();
    const [s, r] = await Promise.allSettled([
      caps.summary && api?.receiptSummary ? api.receiptSummary() : Promise.resolve(null),
      caps.recent && api?.receiptRecent ? api.receiptRecent(12) : Promise.resolve(null)
    ]);
    setSummary(
      !caps.summary
        ? { status: "unavailable" }
        : s.status === "fulfilled" && s.value
          ? { status: "ok", value: s.value as ReceiptSummaryView }
          : { status: "error", message: s.status === "rejected" ? errorMessage(s.reason, "The receipt summary did not answer.") : "The receipt summary did not answer." }
    );
    setRecent(
      !caps.recent
        ? { status: "unavailable" }
        : r.status === "fulfilled"
          ? { status: "ok", value: Array.isArray(r.value) ? (r.value as ReceiptView[]) : [] }
          : { status: "error", message: errorMessage(r.reason, "Recent receipts did not answer.") }
    );
  }, [caps]);

  useEffect(() => {
    void load();
  }, [load]);

  const [verifyState, setVerifyState] = useState<SettledState<ReceiptVerifyView> | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

  const verifyChain = async () => {
    const api = enterpriseBridge<EnterpriseReceiptBridge>();
    if (!api?.receiptVerify) {
      setVerifyState({ status: "unavailable" });
      return;
    }
    setVerifyBusy(true);
    setVerifyState(null);
    try {
      setVerifyState({ status: "ok", value: await api.receiptVerify() });
    } catch (err) {
      setVerifyState({ status: "error", message: errorMessage(err, "The chain check did not answer.") });
    } finally {
      setVerifyBusy(false);
    }
  };

  const [activeMode, setActiveMode] = useState("");
  const [candidateMode, setCandidateMode] = useState("");
  const [rulesText, setRulesText] = useState("");
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<PolicySimulateView | null>(null);

  const simulate = async () => {
    const api = enterpriseBridge<EnterpriseReceiptBridge>();
    const runSim = api?.governanceSimulate
      ? (input: PolicySimulateInput) => api.governanceSimulate!(input)
      : api?.policySimulate
        ? (input: PolicySimulateInput) => api.policySimulate!(input)
        : null;
    if (!runSim) {
      setSimError("Policy simulation is unavailable in this window.");
      return;
    }
    const input: PolicySimulateInput = {};
    if (activeMode) input.activeMode = activeMode;
    if (candidateMode) input.candidateMode = candidateMode;
    if (rulesText.trim()) {
      try {
        const parsed = JSON.parse(rulesText) as unknown;
        if (
          !Array.isArray(parsed) ||
          parsed.some((rule) => !rule || typeof rule !== "object" || Array.isArray(rule))
        ) {
          setSimError("Candidate rules must be a JSON array of rule objects.");
          return;
        }
        input.candidateRules = parsed as Array<Record<string, unknown>>;
      } catch {
        setSimError("Candidate rules are not valid JSON.");
        return;
      }
    }
    setSimBusy(true);
    setSimError(null);
    setSimResult(null);
    try {
      setSimResult(await runSim(input));
    } catch (err) {
      setSimError(errorMessage(err, "The simulation was refused."));
    } finally {
      setSimBusy(false);
    }
  };

  const [dlpText, setDlpText] = useState("");
  const [dlpBusy, setDlpBusy] = useState(false);
  const [dlpError, setDlpError] = useState<string | null>(null);
  const [dlpResult, setDlpResult] = useState<DlpInspection | null>(null);

  const inspect = async () => {
    const api = enterpriseBridge<EnterpriseReceiptBridge>();
    if (!api?.inspectDlp) {
      setDlpError("Sensitive data inspection is unavailable in this window.");
      return;
    }
    if (!dlpText.trim()) {
      setDlpError("Paste some text to check.");
      return;
    }
    setDlpBusy(true);
    setDlpError(null);
    setDlpResult(null);
    try {
      setDlpResult(await api.inspectDlp(dlpText));
    } catch (err) {
      setDlpError(errorMessage(err, "The inspection did not answer."));
    } finally {
      setDlpBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <PageTitle className="font-serif text-[1.625rem] font-medium leading-tight tracking-[-0.015em] text-foreground">
        Receipts &amp; policy
      </PageTitle>
      <p className="mt-1 max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
        Signed records of what ran, a check of their chain, and a dry run of policy changes before you publish them.
      </p>

      <div className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card
          title="Signed receipts"
          description="Each governed action leaves an intent and a result in the receipt chain."
        >
          {summary.status === "loading" || summary.status === "unavailable" || summary.status === "error" ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              {summary.status === "loading"
                ? "Reading the receipt ledger."
                : summary.status === "unavailable"
                  ? "Receipts are unavailable in this window."
                  : `This could not be read: ${summary.message}`}
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-13)]">
              <Row label="Intents" value={String(summary.value.intents)} />
              <Row label="Results" value={String(summary.value.results)} />
              <Row label="Signed" value={String(summary.value.signed)} />
              <Row
                label="Unsigned"
                value={String(summary.value.unsigned)}
                danger={summary.value.unsigned > 0}
              />
              <Row label="Open intents" value={String(summary.value.openIntents)} />
              <Row label="Signing key" value={summary.value.keyId ?? "none"} />
              <Row label="Last receipt" value={summary.value.lastTs ?? "none yet"} />
            </div>
          )}
          <div className="mt-3 border-t border-border pt-3">
            {caps.verify ? (
              <ActionButton
                label={verifyBusy ? "Checking..." : "Verify chain"}
                disabled={verifyBusy}
                onClick={() => void verifyChain()}
              />
            ) : (
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                Chain verification is unavailable in this window.
              </p>
            )}
            {verifyState && (
                <div role="status" className="mt-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5 text-[length:var(--t-12)]">
                  {verifyState.status === "unavailable" ? (
                    <p className="text-muted-foreground">Chain verification is unavailable in this window.</p>
                  ) : verifyState.status === "error" ? (
                    <p className="text-destructive">{verifyState.message}</p>
                  ) : (
                    <>
                      <p
                        className={cn(
                          "font-medium",
                          verifyState.value.ok ? "text-success" : "text-destructive"
                        )}
                      >
                        {verifyState.value.ok ? "Chain intact" : "Chain check found problems"}
                      </p>
                      <p className="mt-0.5 text-muted-foreground">
                        {verifyState.value.receipts} receipts ·{" "}
                        {verifyState.value.signed ? "signed" : "not signed"}
                      </p>
                      {verifyState.value.problems.length > 0 && (
                        <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-4 text-destructive">
                          {verifyState.value.problems.map((problem, i) => (
                            <li key={i} className="break-words">{problem}</li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </div>
            )}
          </div>
        </Card>

        <Card title="Recent receipts" description="The latest entries, newest first.">
          {recent.status === "loading" || recent.status === "unavailable" || recent.status === "error" ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              {recent.status === "loading"
                ? "Reading recent receipts."
                : recent.status === "unavailable"
                  ? "Receipts are unavailable in this window."
                  : `This could not be read: ${recent.message}`}
            </p>
          ) : recent.value.length === 0 ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              No receipts recorded yet. They appear when a governed action runs.
            </p>
          ) : (
            <div className="mt-3 flex flex-col divide-y divide-border/60 text-[length:var(--t-12)]">
              {recent.value.map((receipt) => (
                <div key={`${receipt.seq}-${receipt.actionId}-${receipt.kind}`} className="py-2">
                  <div className="flex items-baseline gap-2">
                    <span className="shrink-0 font-mono text-muted-foreground">#{receipt.seq}</span>
                    <span className="min-w-0 flex-1 truncate text-foreground">{receipt.tool}</span>
                    <span
                      className={cn(
                        "shrink-0 font-medium",
                        receipt.outcome === "denied" || receipt.outcome === "failure"
                          ? "text-destructive"
                          : receipt.outcome === "success"
                            ? "text-success"
                            : "text-muted-foreground"
                      )}
                    >
                      {receipt.outcome ?? receipt.kind}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-muted-foreground">
                    {receipt.kind} · {receipt.action} · {receipt.agentId} ·{" "}
                    {receipt.signed ? "signed" : "unsigned"} · {receipt.ts}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Policy simulation"
          description="Replay recorded actions under the standing rules and a candidate rule set."
        >
          {!caps.simulate ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              Policy simulation is unavailable in this window.
            </p>
          ) : (
            <form
              className="mt-3 flex flex-col gap-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                void simulate();
              }}
            >
              <div className="flex flex-wrap items-center gap-3">
                <ModeSelect label="Active mode" value={activeMode} onChange={setActiveMode} disabled={simBusy} />
                <ModeSelect label="Candidate mode" value={candidateMode} onChange={setCandidateMode} disabled={simBusy} />
              </div>
              <label className="flex flex-col gap-1 text-[length:var(--t-12)] text-muted-foreground">
                Candidate rules (JSON array, optional)
                <textarea
                  value={rulesText}
                  onChange={(e) => setRulesText(e.target.value)}
                  disabled={simBusy}
                  rows={3}
                  placeholder='[{"tool":"fs.*","decision":"deny","reason":"read only"}]'
                  className="w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-2.5 py-2 font-mono text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60"
                />
              </label>
              <p className="text-[length:var(--t-11)] text-muted-foreground">
                Rule fields: tool, agentId, risk, sideEffect, capability, decision, reason.
              </p>
              <div>
                <ActionButton
                  type="submit"
                  label={simBusy ? "Simulating..." : "Simulate"}
                  disabled={simBusy}
                  onClick={() => undefined}
                />
              </div>
            </form>
          )}
          {simError && (
            <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
              {simError}
            </p>
          )}
          {simResult && (
            <div className="mt-3 border-t border-border pt-3 text-[length:var(--t-13)]">
              <Row label="Recorded actions replayed" value={String(simResult.recorded)} />
              <div className="mt-1.5 flex flex-col gap-1.5">
                <Row
                  label="Active verdicts"
                  value={`${simResult.active.allow} allow · ${simResult.active.steer} steer · ${simResult.active.deny} deny`}
                />
                <Row
                  label="Candidate verdicts"
                  value={`${simResult.candidate.allow} allow · ${simResult.candidate.steer} steer · ${simResult.candidate.deny} deny`}
                />
                <Row label="Verdicts changed" value={String(simResult.changed.length)} danger={simResult.changed.length > 0} />
                <Row label="Unprofiled actions" value={String(simResult.unprofiled)} />
                <Row label="Standing rules kept" value={String(simResult.hardRulesKept)} />
              </div>
              {simResult.changed.length > 0 && (
                <div className="mt-3 flex flex-col gap-1.5">
                  <p className="text-[length:var(--t-12)] font-medium text-muted-foreground">
                    What would change
                  </p>
                  {simResult.changed.map((flip) => (
                    <div key={flip.actionId} className="rounded-lg border border-border bg-secondary/30 px-3 py-2 text-[length:var(--t-12)]">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-foreground">{flip.tool}</span>
                        <span className={cn("font-medium", verdictTone(flip.before))}>{flip.before}</span>
                        <span className="text-muted-foreground">to</span>
                        <span className={cn("font-medium", verdictTone(flip.after))}>{flip.after}</span>
                      </div>
                      <p className="mt-0.5 break-words text-muted-foreground">
                        {flip.agentId} · {flip.activeRule} to {flip.candidateRule}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </Card>

        <Card
          title="Sensitive data check"
          description="Paste a sample to see what the outbound detector would catch."
        >
          {!caps.dlp ? (
            <p className="mt-3 text-[length:var(--t-13)] text-muted-foreground">
              Sensitive data inspection is unavailable in this window.
            </p>
          ) : (
            <form
              className="mt-3 flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void inspect();
              }}
            >
              <label className="flex flex-col gap-1 text-[length:var(--t-12)] text-muted-foreground">
                Sample text
                <textarea
                  value={dlpText}
                  onChange={(e) => setDlpText(e.target.value)}
                  disabled={dlpBusy}
                  rows={3}
                  placeholder="Paste the text you want checked"
                  className="w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-2.5 py-2 text-[length:var(--t-12)] text-foreground outline-none focus:border-ring/60"
                />
              </label>
              <div>
                <ActionButton
                  type="submit"
                  label={dlpBusy ? "Checking..." : "Inspect"}
                  disabled={dlpBusy}
                  onClick={() => undefined}
                />
              </div>
            </form>
          )}
          {dlpError && (
            <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
              {dlpError}
            </p>
          )}
          {dlpResult && (
            <div role="status" className="mt-3 rounded-lg border border-border bg-secondary/30 px-3 py-2.5 text-[length:var(--t-13)]">
              {dlpResult.total === 0 ? (
                <p className="text-success">Nothing sensitive found.</p>
              ) : (
                <>
                  <p className="font-medium text-warning" >
                    {dlpResult.total} match{dlpResult.total === 1 ? "" : "es"} found
                  </p>
                  <div className="mt-1.5 flex flex-col gap-1">
                    {dlpResult.findings.map((finding) => (
                      <Row key={finding.category} label={finding.category} value={String(finding.count)} />
                    ))}
                  </div>
                  {dlpResult.redacted && (
                    <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background px-2.5 py-2 font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {dlpResult.redacted}
                    </pre>
                  )}
                </>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
