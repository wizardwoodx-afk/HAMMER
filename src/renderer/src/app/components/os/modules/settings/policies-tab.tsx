"use client";

/* ============================================================================
   SETTINGS · POLICIES — the operating rules
   ----------------------------------------------------------------------------
   The controls the desktop manifest actually enforces: default permission
   mode, shell access, the daily token cap, and the governance block (agent
   role, custom risk ceiling, DLP mode, sovereign air-gap, dual approval).
   Each change is a saveSettings write; a device-managed policy that locks a
   key renders that control disabled with the source named.
   ========================================================================= */

import { useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import type { GovernanceSettings, PermissionMode, PermissionRule, SettingsPatch } from "@shared/types";
import { Trash2 } from '@/components/ui/icons';
import {
  AUTONOMY_CAPABILITIES,
  CAPABILITY_LABELS,
  DEFAULT_CAPABILITY_MATRIX,
  resolveCapabilitySetting,
  type AutonomyCapability,
  type CapabilitySetting,
} from "@shared/capabilityPolicy";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { FieldLabel, PanelCard, PrimaryButton, TabIntro, TextInput } from "./shared";
import { useSettings } from "./use-settings";
import { AgentSystemsCard, KillSwitchCard, VaultCard } from "./agent-systems-card";

const PERMISSION_MODES: { id: PermissionMode; label: string; note: string }[] = [
  { id: "plan", label: "Read only", note: "reads and browses; changes nothing" },
  { id: "manual", label: "Manual approval", note: "every change waits for a human" },
  { id: "auto", label: "Auto", note: "routine work runs; sensitive actions ask" },
  { id: "skip", label: "Full autonomy", note: "permitted actions run without prompts; blocks still apply" },
];

const AGENT_ROLES = ["executor", "researcher", "viewer", "custom"] as const;
const RISK_LEVELS = ["low", "medium", "high"] as const;
const DLP_MODES = ["off", "redact", "block"] as const;
const ESCALATION_ROLES = ["admin", "security_officer", "lead_engineer"] as const;

export function PoliciesTab() {
  const { settings, loading, error, setSettings } = useSettings();
  const [busy, setBusy] = useState<string | null>(null);
  const [tokenCap, setTokenCap] = useState("");

  useEffect(() => {
    if (settings) setTokenCap(settings.dailyTokenCap ? String(settings.dailyTokenCap) : "");
  }, [settings]);

  const persist = async (patch: SettingsPatch, key: string): Promise<boolean> => {
    const api = window.selfimpulse;
    if (!api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Policies are enforced by the desktop app.",
      });
      return false;
    }
    setBusy(key);
    try {
      const saved = await api.saveSettings(patch);
      setSettings(saved);
      return true;
    } catch (err) {
      toast.error("Could not save the policy", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const governance = settings?.governance;
  const locked = new Set<string>(settings?.managed?.lockedKeys ?? []);
  const capabilityMode = settings?.defaultPermissionMode ?? "manual";
  const capabilityOverrides = governance?.capabilityOverrides ?? {};

  const saveGovernance = async (patch: Partial<GovernanceSettings>, key: string) => {
    if (!governance) return;
    const next: GovernanceSettings = {
      defaultRole: governance.defaultRole,
      custom: governance.custom,
      dlp: governance.dlp,
      airGappedSovereign: governance.airGappedSovereign,
      approvalEscalation: governance.approvalEscalation,
      capabilityOverrides: governance.capabilityOverrides,
      ...patch,
    };
    const saved = await persist({ governance: next }, key);
    if (saved) toast("Policy saved", { description: "Applies to sessions opened from here on." });
  };

  const setCapability = async (capability: AutonomyCapability, value: CapabilitySetting) => {
    const next = { ...capabilityOverrides };
    if (DEFAULT_CAPABILITY_MATRIX[capabilityMode][capability] === value) delete next[capability];
    else next[capability] = value;
    await saveGovernance({ capabilityOverrides: next }, `capability:${capability}`);
  };

  const setPermissionMode = async (mode: PermissionMode) => {
    const saved = await persist({ defaultPermissionMode: mode }, "permissionMode");
    if (saved) {
      toast(`Permission mode set to ${mode}`, {
        description: PERMISSION_MODES.find((m) => m.id === mode)?.note ?? "",
      });
    }
  };

  const setShell = async (allow: boolean) => {
    const saved = await persist({ allowShell: allow }, "allowShell");
    if (saved) {
      toast(allow ? "Shell commands allowed" : "Shell commands blocked", {
        description: allow
          ? "Agents can run terminal commands under the permission mode above."
          : "No agent can start a shell process until this is back on.",
      });
    }
  };

  const saveTokenCap = async () => {
    const parsed = Math.floor(Number(tokenCap));
    const cap = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    const saved = await persist({ dailyTokenCap: cap }, "dailyTokenCap");
    if (saved) {
      toast(cap > 0 ? `Daily cap set to ${cap.toLocaleString()} tokens` : "Daily cap cleared", {
        description: "The ceiling is checked before a turn starts.",
      });
    }
  };

  const escalation = governance?.approvalEscalation;
  const busyNow = busy !== null;

  return (
    <div className="space-y-5">
      <TabIntro
        title="Policies"
        description="What agents may do alone, what needs you, and what is never allowed."
      />

      {error && (
        <p className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          Could not read settings: {error}
        </p>
      )}

      {settings?.managed && (
        <div className="rounded-xl border border-warning/25 bg-warning/[0.06] p-3.5">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">
            Some settings are managed by your organization
          </p>
          <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            Source <span className="font-mono">{settings.managed.source}</span> locks{" "}
            {settings.managed.lockedKeys.length > 0
              ? settings.managed.lockedKeys.join(", ")
              : "no keys right now"}
            .
          </p>
        </div>
      )}

      {!settings ? (
        <PanelCard title="Policies">
          <p className="text-[length:var(--t-13)] text-muted-foreground">
            {loading ? "Reading the manifest…" : "The desktop bridge did not answer."}
          </p>
        </PanelCard>
      ) : (
        <>
          {/* ——— access — the permission model and its ceilings ——— */}
          <PanelCard
            title="Access"
            description="How much autonomy a session gets and what it may spend."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <FieldLabel>Default permission mode</FieldLabel>
                <Select
                  value={settings.defaultPermissionMode}
                  onValueChange={(v) => void setPermissionMode(v as PermissionMode)}
                  disabled={locked.has("defaultPermissionMode") || busyNow}
                >
                  <SelectTrigger className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PERMISSION_MODES.map((mode) => (
                      <SelectItem key={mode.id} value={mode.id} className="text-[length:var(--t-13)]">
                        {mode.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {/* the explanation lives under the field so it is never clipped
                    inside the closed trigger */}
                <p className="mt-1.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {PERMISSION_MODES.find((m) => m.id === settings.defaultPermissionMode)?.note}
                </p>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-secondary/30 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[length:var(--t-13)] font-medium text-foreground">Allow shell commands</p>
                  <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
                    Agents can run commands on this computer.
                  </p>
                </div>
                <Switch
                  aria-label="Allow shell commands"
                  checked={settings.allowShell}
                  disabled={locked.has("allowShell") || busyNow}
                  onCheckedChange={(v) => void setShell(v)}
                />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="daily-cap" hint="tokens per day, empty = no cap">
                  Daily token cap
                </FieldLabel>
                <div className="flex items-center gap-2">
                  <TextInput
                    id="daily-cap"
                    type="number"
                    min={0}
                    value={tokenCap}
                    onChange={(e) => setTokenCap(e.target.value)}
                    placeholder="No cap"
                    disabled={locked.has("dailyTokenCap") || busyNow}
                    className="max-w-[200px]"
                  />
                  <PrimaryButton
                    onClick={() => void saveTokenCap()}
                    disabled={locked.has("dailyTokenCap") || busyNow}
                    spinning={busy === "dailyTokenCap"}
                  >
                    Apply cap
                  </PrimaryButton>
                </div>
              </div>
            </div>
          </PanelCard>

          {/* ——— governance — the agent policy and its walls ——— */}
          <PanelCard
            title="Governance"
            description="The policy every new task inherits: role, risk ceiling, data-loss prevention, and sovereignty."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <FieldLabel>Default agent role</FieldLabel>
                <Select
                  value={governance?.defaultRole}
                  onValueChange={(v) =>
                    void saveGovernance({ defaultRole: v as GovernanceSettings["defaultRole"] }, "role")
                  }
                  disabled={!governance || busyNow}
                >
                  <SelectTrigger className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)] capitalize">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {AGENT_ROLES.map((role) => (
                      <SelectItem key={role} value={role} className="text-[length:var(--t-13)] capitalize">
                        {role}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <FieldLabel>Custom risk ceiling</FieldLabel>
                <Select
                  value={governance?.custom.maxRisk}
                  onValueChange={(v) =>
                    void saveGovernance(
                      {
                        custom: {
                          ...governance!.custom,
                          maxRisk: v as GovernanceSettings["custom"]["maxRisk"],
                        },
                      },
                      "risk",
                    )
                  }
                  disabled={!governance || busyNow}
                >
                  <SelectTrigger className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)] capitalize">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RISK_LEVELS.map((risk) => (
                      <SelectItem key={risk} value={risk} className="text-[length:var(--t-13)] capitalize">
                        {risk}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <FieldLabel>DLP mode</FieldLabel>
                <Select
                  value={governance?.dlp.mode}
                  onValueChange={(v) =>
                    void saveGovernance(
                      { dlp: { ...governance!.dlp, mode: v as GovernanceSettings["dlp"]["mode"] } },
                      "dlp",
                    )
                  }
                  disabled={!governance || busyNow}
                >
                  <SelectTrigger className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)] capitalize">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DLP_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode} className="text-[length:var(--t-13)] capitalize">
                        {mode}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <FieldLabel>High-risk escalation role</FieldLabel>
                <Select
                  value={escalation?.escalationRole ?? "admin"}
                  onValueChange={(v) =>
                    void saveGovernance(
                      {
                        approvalEscalation: {
                          enabled: escalation?.enabled ?? true,
                          requireDualApprovalForHighRisk:
                            escalation?.requireDualApprovalForHighRisk ?? false,
                          escalationRole: v as NonNullable<
                            GovernanceSettings["approvalEscalation"]
                          >["escalationRole"],
                        },
                      },
                      "escalation",
                    )
                  }
                  disabled={!governance || busyNow}
                >
                  <SelectTrigger className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ESCALATION_ROLES.map((role) => (
                      <SelectItem key={role} value={role} className="text-[length:var(--t-13)]">
                        {role.replace("_", " ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-secondary/30 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[length:var(--t-13)] font-medium text-foreground">Air-gapped sovereign</p>
                  <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
                    restrict models and tools to localhost
                  </p>
                </div>
                <Switch
                  aria-label="Air-gapped sovereign mode"
                  checked={governance?.airGappedSovereign ?? false}
                  disabled={!governance || busyNow}
                  onCheckedChange={(v) =>
                    void saveGovernance({ airGappedSovereign: v }, "airgap")
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-secondary/30 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[length:var(--t-13)] font-medium text-foreground">Dual approval</p>
                  <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
                    two humans for high-risk actions
                  </p>
                </div>
                <Switch
                  aria-label="Require dual approval for high-risk actions"
                  checked={escalation?.requireDualApprovalForHighRisk ?? false}
                  disabled={!governance || busyNow}
                  onCheckedChange={(v) =>
                    void saveGovernance(
                      {
                        approvalEscalation: {
                          enabled: escalation?.enabled ?? true,
                          requireDualApprovalForHighRisk: v,
                          escalationRole: escalation?.escalationRole ?? "admin",
                        },
                      },
                      "dual",
                    )
                  }
                />
              </div>
            </div>
          </PanelCard>

          {/* -—— advanced permissions: the capability matrix -—— */}
          <PanelCard
            title="Advanced permissions"
            description={`What each capability may do under the current mode (${PERMISSION_MODES.find((m) => m.id === capabilityMode)?.label ?? "Manual approval"}). Allow runs it, Ask stops for you, Block never runs it - and no mode lifts a block.`}
          >
            <ul className="divide-y divide-border/60">
              {AUTONOMY_CAPABILITIES.map((capability) => {
                const setting = resolveCapabilitySetting(
                  capabilityMode,
                  capability,
                  capabilityOverrides,
                );
                const { label, hint } = CAPABILITY_LABELS[capability];
                return (
                  <li
                    key={capability}
                    className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[length:var(--t-13)] font-medium text-foreground">{label}</p>
                      <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">{hint}</p>
                    </div>
                    <div
                      role="group"
                      aria-label={`${label} permission`}
                      className="flex shrink-0 rounded-lg border border-border bg-secondary/40 p-0.5"
                    >
                      {(["allow", "ask", "block"] as const).map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={setting === value}
                          disabled={busyNow}
                          onClick={() => void setCapability(capability, value)}
                          className={cn(
                            "min-h-7 rounded-md px-2.5 py-1.5 text-[length:var(--t-12)] font-medium capitalize transition-colors",
                            setting === value
                              ? value === "block"
                                ? "bg-destructive/15 text-destructive"
                                : value === "ask"
                                  ? "bg-warning/15 text-warning"
                                  : "bg-success/15 text-success"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {value}
                        </button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              Rows show the mode&apos;s default unless you change them; choosing the default value
              again removes the override. Protected folders, workspace boundaries, credentials and
              the kill switch are enforced whatever this table says.
            </p>
          </PanelCard>
        </>
      )}

      <PermissionRulesSection />

      <PqStatusSection />

      <AgentSystemsCard />

      <VaultCard />

      <KillSwitchCard />

      <p className="pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
        {settings
          ? `permission ${settings.defaultPermissionMode} · shell ${settings.allowShell ? "on" : "off"} · DLP ${settings.governance.dlp.mode}${settings.managed ? " · managed by device policy" : ""}`
          : "Policies are enforced at the start of every turn"}
      </p>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Permission rules — your own allow / ask / deny patterns
   Resolved most-specific-wins (tool-specific beats catch-all, then the
   longer pattern, then the later rule). Rules only add scrutiny: deny
   blocks, ask forces your turn, allow never overrides the gate.
   ———————————————————————————————————————————————————————— */

const RULE_ACTIONS = ["allow", "ask", "deny"] as const;
type RuleAction = (typeof RULE_ACTIONS)[number];

function PermissionRulesSection() {
  const [rules, setRules] = useState<PermissionRule[] | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [tool, setTool] = useState("*");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<RuleAction>("ask");
  const [busy, setBusy] = useState(false);
  const [confirmRuleId, setConfirmRuleId] = useState<string | null>(null);

  const load = async () => {
    const api = window.selfimpulse;
    if (!api?.permissionsRulesList) {
      setRules([]);
      setRulesError("The desktop bridge does not expose permission rules in this window.");
      return;
    }
    try {
      setRules(await api.permissionsRulesList());
      setRulesError(null);
    } catch (err) {
      setRules([]);
      setRulesError(err instanceof Error ? err.message : "the rules store did not answer");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const add = async () => {
    const api = window.selfimpulse;
    if (!pattern.trim()) return;
    if (!api?.permissionsRulesAdd) {
      toast.error("Desktop bridge unavailable", {
        description: "Permission rules are stored by the desktop app.",
      });
      return;
    }
    setBusy(true);
    try {
      await api.permissionsRulesAdd({ tool: tool.trim() || "*", pattern: pattern.trim(), action });
      setPattern("");
      toast.success("Permission rule added");
      await load();
    } catch (err) {
      toast.error("Could not add the rule", {
        description: err instanceof Error ? err.message : "the rules store did not answer",
      });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    const api = window.selfimpulse;
    if (!api?.permissionsRulesRemove) {
      toast.error("Desktop bridge unavailable", {
        description: "Permission rules are stored by the desktop app.",
      });
      return;
    }
    setBusy(true);
    try {
      await api.permissionsRulesRemove(id);
      await load();
    } catch (err) {
      toast.error("Could not remove the rule", {
        description: err instanceof Error ? err.message : "the rules store did not answer",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelCard
      title="Permission rules"
      description="Your own patterns, matched most-specific-first: a tool-specific rule beats *, the longer pattern wins, ties go to the later rule. Deny blocks before anything runs; Ask forces your approval; Allow never overrides the safety gate above."
    >
      {rules === null ? (
        <OsLoader label="Reading rules" />
      ) : rulesError ? (
        <p className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          Could not read permission rules: {rulesError}
        </p>
      ) : rules.length === 0 ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          No rules yet — the gate and your permission mode govern everything. Add one to pin a
          pattern down, e.g. tool <span className="font-mono">shell.exec</span>, pattern{" "}
          <span className="font-mono">git push*</span>, action <span className="font-medium text-foreground">ask</span>.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {rules.map((rule) => (
            <li
              key={rule.id}
              className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-card/40 px-3 py-2"
            >
              <span
                className={cn(
                  "shrink-0 rounded-[var(--shape-control)] px-2 py-0.5 text-[length:var(--t-11)] font-medium capitalize",
                  rule.action === "deny" && "bg-destructive/15 text-destructive",
                  rule.action === "ask" && "bg-warning/15 text-warning",
                  rule.action === "allow" && "bg-success/15 text-success",
                )}
              >
                {rule.action}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-12)] text-foreground/90">
                {rule.tool} · {rule.pattern}
              </span>
              {confirmRuleId === rule.id ? (
                <span
                  className="flex shrink-0 items-center gap-1"
                  role="group"
                  aria-label={`Confirm removing rule ${rule.pattern}`}
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmRuleId(null)}
                    className="h-7 rounded-[var(--shape-control)] px-2 text-[length:var(--t-11)] text-muted-foreground hover:text-foreground"
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmRuleId(null);
                      void remove(rule.id);
                    }}
                    className="h-7 rounded-[var(--shape-control)] bg-destructive px-2 text-[length:var(--t-11)] font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
                  >
                    Remove rule
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmRuleId(rule.id)}
                  aria-label={`Remove rule ${rule.pattern}`}
                  className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end">
        <div>
          <FieldLabel htmlFor="rule-tool">Tool</FieldLabel>
          <TextInput
            id="rule-tool"
            value={tool}
            onChange={(e) => setTool(e.target.value)}
            placeholder="* or shell.exec"
            mono
          />
        </div>
        <div>
          <FieldLabel htmlFor="rule-pattern">Pattern</FieldLabel>
          <TextInput
            id="rule-pattern"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="git push*"
            mono
          />
        </div>
        <PrimaryButton disabled={busy || !pattern.trim()} onClick={() => void add()}>
          Add rule
        </PrimaryButton>
      </div>
      <div className="mt-2.5 flex items-center gap-1.5" role="group" aria-label="Rule action">
        {RULE_ACTIONS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            aria-pressed={action === candidate}
            onClick={() => setAction(candidate)}
            className={cn(
              "min-h-7 rounded-md px-2.5 py-1.5 text-[length:var(--t-12)] font-medium capitalize transition-colors",
              action === candidate
                ? candidate === "deny"
                  ? "bg-destructive/15 text-destructive"
                  : candidate === "ask"
                    ? "bg-warning/15 text-warning"
                    : "bg-success/15 text-success"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {candidate}
          </button>
        ))}
      </div>
    </PanelCard>
  );
}

/* ————————————————————————————————————————————————————————
   Post-quantum status — read-only posture of this build.
   ML-DSA-65 signatures dual-sign the audit identity alongside Ed25519 by
   default; ML-KEM-768 hybrid wrapping is available where the runtime
   supports it. Reported by the main process, never decided here.
   ———————————————————————————————————————————————————————— */

type PqStatus = {
  enabled: boolean;
  mlkem768: boolean;
  mldsa65: boolean;
  x25519: boolean;
  detail: string;
};

/** One read of the posture: never conflates "still reading" with "failed". */
type PqRead =
  | { kind: "loading" }
  | { kind: "unavailable"; reason: string }
  | { kind: "value"; status: PqStatus };

export function PqStatusSection() {
  const [read, setRead] = useState<PqRead>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    const api = window.selfimpulse;
    if (!api?.pqStatus) {
      setRead({
        kind: "unavailable",
        reason: "The desktop bridge does not expose the quantum posture in this window.",
      });
      return;
    }
    setRead({ kind: "loading" });
    api
      .pqStatus()
      .then((value) => {
        if (live) setRead({ kind: "value", status: value });
      })
      .catch((err: unknown) => {
        if (!live) return;
        setRead({
          kind: "unavailable",
          reason:
            err instanceof Error && err.message
              ? err.message
              : "The quantum posture could not be read.",
        });
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  const status = read.kind === "value" ? read.status : null;

  return (
    <PanelCard
      title="Post-quantum security"
      description="Quantum-resistant signing and key wrapping, built in and on by default where the runtime supports it."
    >
      <div className="mt-3 flex flex-col gap-1.5 text-[length:var(--t-12)]">
        <span
          role={read.kind === "unavailable" ? "alert" : "status"}
          className={cn(
            "font-medium",
            read.kind === "unavailable"
              ? "text-destructive"
              : status?.enabled
                ? "text-success"
                : "text-muted-foreground",
          )}
        >
          {read.kind === "loading"
            ? "Checking this build's quantum posture…"
            : read.kind === "unavailable"
              ? "Quantum posture unavailable"
              : status?.enabled
                ? "Active — audit signatures dual-signed (Ed25519 + ML-DSA-65)"
                : "Classical algorithms only on this build"}
        </span>
        {read.kind === "unavailable" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              {read.reason}
            </span>
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="inline-flex h-6 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2 text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            <span className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              {status?.detail ??
                "ML-KEM-768 hybrid key wrapping pairs with X25519 so either algorithm falling alone cannot open a seal."}
            </span>
            {status && (
              <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                ML-DSA-65 {status.mldsa65 ? "supported" : "unsupported"} · ML-KEM-768{" "}
                {status.mlkem768 ? "supported" : "unsupported"} · X25519{" "}
                {status.x25519 ? "supported" : "unsupported"}
              </span>
            )}
          </>
        )}
      </div>
    </PanelCard>
  );
}
