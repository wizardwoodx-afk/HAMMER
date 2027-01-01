"use client";

/* ============================================================================
   SETTINGS — AGENT SYSTEMS status
   ----------------------------------------------------------------------------
   A read-only window onto the native agent-mechanism services: persistent
   teammates, credential references (metadata only — values never cross
   this bridge), tool trust scores, and the open-counts that need a human
   (sandbox denials, pending approvals, handoffs). One secret-free snapshot
   over agentSystems.status(); every section tolerates the bridge being
   absent by rendering its honest empty row.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { InlineActivity } from "@/components/loaders";
import { PrimaryButton, SettingsSection, SettingRow, SettingValue, StatusPill, TextInput } from "./shared";

interface TeammateView {
  id: string;
  name: string;
  job: string;
  isPrimary: boolean;
}

interface CredentialRefView {
  ref: string;
  label: string;
  headerName: string;
  scopes: string[];
}

interface ToolTrustView {
  name: string;
  score: number;
  tier: string;
}

interface AgentSystemsStatusView {
  teammates: TeammateView[];
  credentialRefs: CredentialRefView[];
  toolTrust: ToolTrustView[];
  openSandboxDenials: number;
  pendingApprovals: number;
  pendingHandoffsToPrimary: number;
  routines: number;
  rewind?: { trackedActions: number; irreversible: number };
  agentAuthority?: {
    agents: number;
    revokedAgents: number;
    killSwitchActive: boolean;
    pendingApprovals: number;
  };
  sensitivity?: {
    total: number;
    byRoute: Record<string, number>;
  };
  flightRecorder?: { events: number; verified: boolean };
  coworkPlans?: number;
  proceeder?: {
    state: string;
    mode: string;
    plannerRef: string;
    framesSent: number;
    framesSkipped: number;
    stepsRun: number;
    journalEntries: number;
    lastError?: string;
  } | null;
}

interface AgentSystemsBridge {
  agentSystems?: {
    status: () => Promise<AgentSystemsStatusView>;
  };
}

export function AgentSystemsCard() {
  const [status, setStatus] = useState<AgentSystemsStatusView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const api = window.selfimpulse as unknown as AgentSystemsBridge | undefined;
    if (!api?.agentSystems?.status) {
      setStatus(null);
      setLoading(false);
      return;
    }
    try {
      setStatus(await api.agentSystems.status());
      setError(null);
    } catch (err) {
      setStatus(null);
      setError(err instanceof Error ? err.message : "The agent systems service did not answer.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <SettingsSection label="Agent systems">
        <SettingRow
          title="Reading agent systems…"
          description="One snapshot of the native execution and governance services."
        />
      </SettingsSection>
    );
  }

  if (!status) {
    return (
      <SettingsSection label="Agent systems">
        <SettingRow
          title="The desktop bridge did not answer"
          description={error ?? "Agent systems status is not exposed in this window."}
          control={<StatusPill tone="neutral">Unavailable</StatusPill>}
        />
      </SettingsSection>
    );
  }

  const weakestTools = [...status.toolTrust].sort((a, b) => a.score - b.score).slice(0, 5);
  const attention =
    status.openSandboxDenials + status.pendingApprovals + status.pendingHandoffsToPrimary;

  return (
    <div className="space-y-6">
      {/* ——— the workforce, one row per agent ——— */}
      <SettingsSection
        label="Agent workforce"
        hint={`${status.teammates.length} teammate${status.teammates.length === 1 ? "" : "s"}`}
      >
        {status.teammates.length === 0 ? (
          <SettingRow
            title="No teammates registered this session"
            description="Persistent teammates are created from the Agents module; their state appears here once registered."
            control={<StatusPill tone="neutral">None</StatusPill>}
          />
        ) : (
          status.teammates.map((teammate) => (
            <SettingRow
              key={teammate.id}
              title={teammate.name}
              description={teammate.job || "No job line reported."}
              control={
                teammate.isPrimary ? (
                  <StatusPill tone="accent">Primary</StatusPill>
                ) : (
                  <StatusPill tone="success">Ready</StatusPill>
                )
              }
            />
          ))
        )}
      </SettingsSection>

      {/* ——— what is waiting on a human ——— */}
      <SettingsSection label="Queues">
        <SettingRow
          title="Pending approvals"
          description="Requests waiting for a human verdict before they run."
          control={
            <StatusPill tone={status.pendingApprovals > 0 ? "warning" : "neutral"}>
              {status.pendingApprovals}
            </StatusPill>
          }
        />
        <SettingRow
          title="Open sandbox denials"
          description="Tool calls the sandbox refused and nobody has resolved."
          control={
            <StatusPill tone={status.openSandboxDenials > 0 ? "warning" : "neutral"}>
              {status.openSandboxDenials}
            </StatusPill>
          }
        />
        <SettingRow
          title="Handoffs to primary"
          description="Work waiting for the primary agent to pick it up."
          control={
            <StatusPill tone={status.pendingHandoffsToPrimary > 0 ? "warning" : "neutral"}>
              {status.pendingHandoffsToPrimary}
            </StatusPill>
          }
        />
        <SettingRow
          title="Active routines"
          description="Runnable teammate routines in the store."
          control={<SettingValue mono>{status.routines}</SettingValue>}
        />
        <SettingRow
          title="Attention"
          description="Approvals, denials, and handoffs together."
          control={
            <StatusPill tone={attention > 0 ? "warning" : "success"}>
              {attention > 0 ? `${attention} open` : "Clear"}
            </StatusPill>
          }
        />
      </SettingsSection>

      {/* ——— guardians: the mechanisms that watch the mechanisms ——— */}
      <SettingsSection label="Guardians">
        <SettingRow
          title="Rewind-classified actions"
          description="Actions tracked for reversibility before they ran."
          control={
            <SettingValue mono>
              {status.rewind
                ? `${status.rewind.trackedActions} · ${status.rewind.irreversible} irreversible`
                : "—"}
            </SettingValue>
          }
        />
        <SettingRow
          title="Registered agents"
          description="Agent principals under the authority service."
          control={
            status.agentAuthority ? (
              <StatusPill tone={status.agentAuthority.killSwitchActive ? "danger" : "success"}>
                {status.agentAuthority.agents}
                {status.agentAuthority.killSwitchActive ? " · KILL SWITCH ACTIVE" : ""}
              </StatusPill>
            ) : (
              <SettingValue>—</SettingValue>
            )
          }
        />
        <SettingRow
          title="Authority approvals"
          description="Intent grants waiting for a human."
          control={
            <SettingValue mono>
              {status.agentAuthority ? status.agentAuthority.pendingApprovals : "—"}
            </SettingValue>
          }
        />
        <SettingRow
          title="Sensitivity-routed dispatches"
          description="Outbound decisions routed by the sensitivity tiers."
          control={
            <SettingValue mono>
              {status.sensitivity ? status.sensitivity.total : "—"}
            </SettingValue>
          }
        />
        <SettingRow
          title="Flight timeline"
          description="The tamper-evident record of this run."
          control={
            status.flightRecorder ? (
              <StatusPill tone={status.flightRecorder.verified ? "success" : "danger"}>
                {status.flightRecorder.events} events ·{" "}
                {status.flightRecorder.verified ? "chain verified" : "CHAIN BROKEN"}
              </StatusPill>
            ) : (
              <SettingValue>—</SettingValue>
            )
          }
        />
        <SettingRow
          title="Work plans"
          description="Plans the orchestrator has produced."
          control={<SettingValue mono>{status.coworkPlans ?? 0}</SettingValue>}
        />
        <SettingRow
          title="Proceeder loop"
          description="The planner-driven step loop behind long runs."
          control={
            <SettingValue className="max-w-[320px]" title={status.proceeder?.lastError}>
              {status.proceeder
                ? `${status.proceeder.state} · ${status.proceeder.mode} · ${status.proceeder.stepsRun} steps · ${status.proceeder.journalEntries} journal entries`
                : "not started"}
            </SettingValue>
          }
        />
      </SettingsSection>

      {/* ——— credential references: names and scopes, never values ——— */}
      <SettingsSection
        label="Credential references"
        hint={`${status.credentialRefs.length}`}
      >
        {status.credentialRefs.length === 0 ? (
          <SettingRow
            title="None registered this session"
            description="Values never leave the machine through this surface; only the reference metadata would appear here."
          />
        ) : (
          status.credentialRefs.map((ref) => (
            <SettingRow
              key={ref.ref}
              title={<span className="font-mono text-[length:var(--t-12)]">cred://{ref.ref}</span>}
              description={`${ref.label} · ${ref.headerName} · scopes ${ref.scopes.join(", ")}`}
              control={<StatusPill tone="success">In memory</StatusPill>}
            />
          ))
        )}
      </SettingsSection>

      {/* ——— tool trust: the lowest scores first ——— */}
      {weakestTools.length > 0 && (
        <SettingsSection label="Lowest tool trust" hint={`${status.toolTrust.length} tools scored`}>
          {weakestTools.map((tool) => (
            <SettingRow
              key={tool.name}
              title={<span className="font-mono text-[length:var(--t-12)]">{tool.name}</span>}
              description={`Trust tier: ${tool.tier}`}
              control={
                <StatusPill tone={tool.score < 500 ? "warning" : "neutral"}>
                  {tool.score}/1000
                </StatusPill>
              }
            />
          ))}
        </SettingsSection>
      )}

      <div className="flex justify-end">
        <PrimaryButton onClick={() => void load()}>Refresh</PrimaryButton>
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Dual vault — the Personal ↔ Work wall, surfaced in Settings.
   The backend (two encrypted compartments behind one principal, a
   zero-knowledge Busy/Free bridge as the only automatic cross-vault
   channel) already exists; this card is its missing window: read the
   active compartment, switch compartments, and toggle the airgap.
   Switching is explicit and user-initiated — never silent.
   ———————————————————————————————————————————————————————— */

interface VaultStateView {
  vault: "personal" | "work";
  airgapped: boolean;
  ledgerOk: boolean;
  workLocked?: boolean;
  policyBundleId?: string | null;
  activeFacts?: number;
  quarantinedFacts?: number;
  ledgerCount?: number;
  workflowsCount?: number;
}

interface VaultBridge {
  os?: {
    getState?: () => Promise<VaultStateView>;
    switchVault?: (vault: "personal" | "work") => Promise<{ vault: "personal" | "work" }>;
    setAirgap?: (enabled: boolean) => Promise<{ airgapped: boolean }>;
  };
}

export function VaultCard() {
  const [state, setState] = useState<VaultStateView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const api = window.selfimpulse as unknown as VaultBridge | undefined;
    if (!api?.os?.getState) {
      setState(null);
      setLoading(false);
      return;
    }
    try {
      setState(await api.os.getState());
      setError(null);
    } catch {
      setState(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const bridge = (): VaultBridge["os"] =>
    (window.selfimpulse as unknown as VaultBridge | undefined)?.os;

  const switchTo = async (vault: "personal" | "work") => {
    const os = bridge();
    if (!os?.switchVault || busy) return;
    setBusy(vault);
    setError(null);
    try {
      await os.switchVault(vault);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The vault switch was refused.");
    } finally {
      setBusy(null);
    }
  };

  const toggleAirgap = async () => {
    const os = bridge();
    if (!os?.setAirgap || !state || busy) return;
    setBusy("airgap");
    setError(null);
    try {
      await os.setAirgap(!state.airgapped);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The airgap switch was refused.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsSection
      label="Dual vault"
      hint="Personal ↔ Work"
      footer={
        state ? (
          <>
            <PrimaryButton
              onClick={() => void switchTo("personal")}
              disabled={busy !== null || state.vault === "personal" || !bridge()?.switchVault}
              spinning={busy === "personal"}
            >
              Switch to Personal
            </PrimaryButton>
            <PrimaryButton
              onClick={() => void switchTo("work")}
              disabled={busy !== null || state.vault === "work" || !bridge()?.switchVault}
              spinning={busy === "work"}
            >
              Switch to Work
            </PrimaryButton>
            <PrimaryButton
              onClick={() => void toggleAirgap()}
              disabled={busy !== null || !bridge()?.setAirgap}
              spinning={busy === "airgap"}
            >
              {state.airgapped ? "Lift airgap" : "Enable airgap"}
            </PrimaryButton>
            <PrimaryButton onClick={() => void load()} disabled={busy !== null}>
              Refresh
            </PrimaryButton>
          </>
        ) : undefined
      }
    >
      <SettingRow
        title="Two walled compartments"
        description="Memory, sessions, browser profiles, and tool allowlists stay inside the active vault; crossing asks is checked, never silent."
        control={
          loading ? (
            <InlineActivity label="Reading" />
          ) : state ? (
            <StatusPill tone={state.airgapped ? "warning" : "neutral"}>
              {state.airgapped ? "Airgapped" : "Network reachable"}
            </StatusPill>
          ) : (
            <StatusPill tone="neutral">Unavailable</StatusPill>
          )
        }
      />
      {state && (
        <>
          <SettingRow
            title="Active vault"
            description="Every read and write lands in this compartment."
            control={
              <StatusPill tone="accent">
                {state.vault === "work" ? "Work" : "Personal"}
              </StatusPill>
            }
          />
          <SettingRow
            title="Airgap"
            description="On seals the network surfaces for this vault."
            control={
              <SettingValue tone={state.airgapped ? "warning" : "muted"}>
                {state.airgapped ? "on" : "off"}
              </SettingValue>
            }
          />
          <SettingRow
            title="Receipt ledger"
            description="The vault's hash-chained receipt log."
            control={
              <StatusPill tone={state.ledgerOk ? "success" : "danger"}>
                {state.ledgerOk ? "Chain verified" : "Check needed"}
              </StatusPill>
            }
          />
          {state.workLocked !== undefined && (
            <SettingRow
              title="Work vault lock"
              description="The Work compartment asks for its unlock before reads."
              control={<SettingValue>{state.workLocked ? "locked" : "unlocked"}</SettingValue>}
            />
          )}
          {state.activeFacts !== undefined && (
            <SettingRow
              title="Active facts"
              description="Facts read into the current context."
              control={<SettingValue mono>{state.activeFacts}</SettingValue>}
            />
          )}
          {state.quarantinedFacts !== undefined && (
            <SettingRow
              title="Quarantined facts"
              description="Facts held back by the vault's own checks."
              control={
                <SettingValue mono tone={state.quarantinedFacts > 0 ? "warning" : "muted"}>
                  {state.quarantinedFacts}
                </SettingValue>
              }
            />
          )}
          {state.ledgerCount !== undefined && (
            <SettingRow
              title="Ledger entries"
              description="Receipts recorded by this vault."
              control={<SettingValue mono>{state.ledgerCount}</SettingValue>}
            />
          )}
          {state.workflowsCount !== undefined && (
            <SettingRow
              title="Workflows"
              description="Workflow records stored in this vault."
              control={<SettingValue mono>{state.workflowsCount}</SettingValue>}
            />
          )}
        </>
      )}
      {error && (
        <SettingRow
          title="The last vault action was refused"
          description={error}
          control={<StatusPill tone="danger">Refused</StatusPill>}
        />
      )}
    </SettingsSection>
  );
}

/* ————————————————————————————————————————————————————————
   Kill switch — engage from here, release only with re-authentication:
   the release prompt takes the Secured Memory password; unlocking the
   vault at that prompt is the fresh proof the gate mints from. A bare
   button press can engage, never disengage.
   ———————————————————————————————————————————————————————— */

interface KillSummaryView {
  killEngaged: boolean;
  killReason: string | null;
  killAt: string | null;
  killBy: string | null;
}

interface KillBridge {
  governanceSummary?: () => Promise<KillSummaryView>;
  governanceEngageKill?: (reason: string) => Promise<unknown>;
  governanceAuthorizeKillRelease?: (password?: string) => Promise<{ ok: true; at: string }>;
  governanceReleaseKill?: () => Promise<unknown>;
}

export function KillSwitchCard() {
  const [summary, setSummary] = useState<KillSummaryView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");

  const bridge = (): KillBridge | undefined =>
    window.selfimpulse as unknown as KillBridge | undefined;

  const load = useCallback(async () => {
    const api = bridge();
    if (!api?.governanceSummary) {
      setSummary(null);
      setLoading(false);
      return;
    }
    try {
      setSummary(await api.governanceSummary());
      setError(null);
    } catch {
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const engage = async () => {
    const api = bridge();
    if (!api?.governanceEngageKill || busy) return;
    setBusy("engage");
    setError(null);
    try {
      await api.governanceEngageKill(reason.trim() || "Engaged from Settings");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The kill switch could not be engaged.");
    } finally {
      setBusy(null);
    }
  };

  const release = async () => {
    const api = bridge();
    if (!api?.governanceAuthorizeKillRelease || !api?.governanceReleaseKill || busy) return;
    setBusy("release");
    setError(null);
    try {
      await api.governanceAuthorizeKillRelease(password || undefined);
      await api.governanceReleaseKill();
      setPassword("");
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Release refused — re-authentication did not succeed.",
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsSection label="Kill switch">
      <SettingRow
        title="State"
        description="Engaging stops every governed action for every agent until released; the state is persisted and signed."
        control={
          loading ? (
            <InlineActivity label="Reading" />
          ) : summary ? (
            <StatusPill tone={summary.killEngaged ? "danger" : "success"}>
              {summary.killEngaged ? "Engaged — all agents stopped" : "Released"}
            </StatusPill>
          ) : (
            <StatusPill tone="neutral">Unavailable</StatusPill>
          )
        }
      />
      {summary?.killEngaged && (
        <SettingRow
          title="Engaged record"
          description={
            <>
              {summary.killReason ?? "Engaged"}
              {summary.killAt ? ` · ${new Date(summary.killAt).toLocaleString()}` : ""}
              {summary.killBy ? ` · by ${summary.killBy}` : ""}
            </>
          }
          control={<StatusPill tone="danger">Signed</StatusPill>}
        />
      )}
      {summary &&
        (summary.killEngaged ? (
          <SettingRow
            title="Re-authenticate & release"
            description="Unlocking the vault with your Secured Memory password is the fresh proof the release gate mints from."
            control={
              <>
                <TextInput
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Secured Memory password"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Secured Memory password for kill switch release"
                  className="h-8 w-[min(220px,40vw)] font-mono text-[length:var(--t-12)]"
                />
                <PrimaryButton
                  onClick={() => void release()}
                  disabled={busy !== null}
                  spinning={busy === "release"}
                >
                  Release
                </PrimaryButton>
              </>
            }
          />
        ) : (
          <SettingRow
            title="Engage"
            description="A reason is optional; it is written into the signed record."
            control={
              <>
                <TextInput
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Reason (shown in the signed record)"
                  spellCheck={false}
                  aria-label="Kill switch engagement reason"
                  className="h-8 w-[min(240px,40vw)]"
                />
                <PrimaryButton
                  onClick={() => void engage()}
                  disabled={busy !== null}
                  spinning={busy === "engage"}
                >
                  Engage kill switch
                </PrimaryButton>
              </>
            }
          />
        ))}
      {error && (
        <SettingRow
          title="The last action did not take"
          description={error}
          control={<StatusPill tone="danger">Error</StatusPill>}
        />
      )}
    </SettingsSection>
  );
}
