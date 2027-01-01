"use client";

/* ============================================================================
   AGENT STUDIO — Engine Selector & Backend-Bound Specification Matrix
   ----------------------------------------------------------------------------
   Renders two tactile machined cards for PersonalSpace vs WorkSpace straight
   from `@shared/engines` (`engineSpecs()` / `engineSpec()`), strips any
   accidental duplicate display-name prefix, and displays the exact backend-
   enforced contract across four machined quadrants:
     01 Tool Allowlist     (allowed packs, gated modes, blocked packs)
     02 Permission Law     (approval posture, shell gate, plan-mode read-only)
     03 Isolated Memory    (dbFile, isolation mode, provenance & audit log)
     04 Execution & Safety (budgets, durable policy, drift guards, kill-switches)
   ========================================================================= */

import { useMemo } from "react";
import {
  Check,
  Database,
  Lock,
  Moon,
  ShieldCheck,
  Timer,
  Wrench,
  Zap,
} from "@/components/ui/icons";
import { engineSpec, engineSpecs } from "@shared/engines";
import type { EngineId, EngineSpec } from "@shared/engines";
import { cn } from "@/lib/utils";

/** Defensive cleanup: strip repeated leading engine display-name prefixes. */
export function stripEnginePrefix(text: string, displayName: string): string {
  const escaped = displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^(?:${escaped}\\s*[·:—-]\\s*)+`, "i");
  const stripped = text.trim().replace(pattern, "").trim();
  return stripped || text.trim();
}

function approvalWord(value: "auto" | "auto_notify" | "always_ask"): string {
  if (value === "auto") return "auto";
  if (value === "auto_notify") return "auto + notify";
  return "always ask";
}

function formatDuration(ms: number): string {
  if (ms >= 3_600_000) {
    const hrs = Math.round((ms / 3_600_000) * 10) / 10;
    return `${hrs}h`;
  }
  if (ms >= 60_000) {
    return `${Math.round(ms / 60_000)}m`;
  }
  return `${Math.round(ms / 1_000)}s`;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return `${tokens}`;
}

/** Reusable read-only specification matrix driven directly from `engineSpec()`. */
export function EngineSpecMatrix({
  engineId,
  compact = false,
  showBullets = false,
}: {
  engineId: EngineId;
  compact?: boolean;
  showBullets?: boolean;
}) {
  const spec: EngineSpec = useMemo(() => engineSpec(engineId), [engineId]);

  return (
    <div className="si-spec-matrix" data-engine-spec={engineId}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hairline)] px-3.5 py-2">
        <span className="si-telemetry inline-flex items-center gap-1.5 text-[10.5px] uppercase tracking-[0.08em] text-foreground">
          <Lock className="size-3 text-[var(--accent-signal)]" strokeWidth={1.9} aria-hidden />
          {spec.displayName} policy contract · v{spec.version}
        </span>
        <span className="si-telemetry text-[10px] text-muted-foreground">
          pin: {spec.durablePolicy.workflowVersionPin} · cross-engine: {spec.crossEngineAccess}
        </span>
      </div>

      <div className="si-spec-grid">
        {/* 01 Tool Allowlist */}
        <div className="si-spec-cell">
          <h4 className="si-spec-heading">
            <Wrench className="size-3" strokeWidth={1.8} aria-hidden />
            Tool Allowlist
          </h4>
          <p className="mt-1 text-[11px] text-muted-foreground">{spec.toolAllowlist.label}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {spec.toolAllowlist.allowedPacks.map((pack) => {
              const mode = spec.toolAllowlist.gatedPackModes[pack];
              return (
                <span
                  key={pack}
                  className="si-chip-mono"
                  data-tone={mode ? "signal" : undefined}
                >
                  {pack}
                  {mode ? `:${mode}` : ""}
                </span>
              );
            })}
          </div>
          {!compact && spec.toolAllowlist.deniedPacks.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1">
              <span className="si-telemetry mr-0.5 text-[9.5px] uppercase tracking-[0.06em] text-muted-foreground">
                Blocked:
              </span>
              {spec.toolAllowlist.deniedPacks.map((pack) => (
                <span key={pack} className="si-chip-mono" data-tone="denied">
                  {pack}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* 02 Permission Law */}
        <div className="si-spec-cell">
          <h4 className="si-spec-heading">
            <ShieldCheck className="size-3" strokeWidth={1.8} aria-hidden />
            Permission Law
          </h4>
          <p className="mt-1 text-[12px] font-medium text-foreground">
            {spec.permissionLaw.label}
          </p>
          <dl className="mt-2 space-y-1 text-[11.5px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Read-only</dt>
              <dd className="si-telemetry text-foreground">
                {approvalWord(spec.permissionLaw.readOnly)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Local reversible</dt>
              <dd className="si-telemetry text-foreground">
                {approvalWord(spec.permissionLaw.localReversible)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Outbound / irreversible</dt>
              <dd className="si-telemetry text-[var(--accent-signal)]">
                {approvalWord(spec.permissionLaw.outboundOrIrreversible)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Drift guards</dt>
              <dd className="si-telemetry text-foreground">
                {spec.driftGuardDefaults.check1AtApproval && spec.driftGuardDefaults.check2AtExecution
                  ? "2-stage (C1 + C2)"
                  : spec.driftGuardDefaults.check1AtApproval
                    ? "check 1"
                    : "none"}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Timeout behavior</dt>
              <dd className="si-telemetry text-foreground">
                {spec.driftGuardDefaults.timeoutOutcome === "expired_fail_closed"
                  ? "fail closed"
                  : "escalate (no auto-ok)"}
              </dd>
            </div>
          </dl>
        </div>

        {/* 03 Isolated Memory Layer */}
        <div className="si-spec-cell">
          <h4 className="si-spec-heading">
            <Database className="size-3" strokeWidth={1.8} aria-hidden />
            Isolated Memory Layer
          </h4>
          <p className="mt-1.5 text-[12px] font-medium text-foreground">
            {spec.memoryLayer.label}
          </p>
          <p className="si-telemetry mt-0.5 text-[10.5px] text-muted-foreground">
            {spec.memoryLayer.dbFile} · {spec.memoryLayer.crossEngineExport} export
          </p>
          <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
            {spec.memoryLayer.description}
          </p>
          <div className="mt-2 flex flex-wrap gap-1">
            {spec.memoryLayer.provenanceRequired && (
              <span className="si-chip-mono" data-tone="signal">provenance</span>
            )}
            {spec.memoryLayer.auditLog && (
              <span className="si-chip-mono" data-tone="signal">audit log</span>
            )}
            {!spec.memoryLayer.provenanceRequired && (
              <span className="si-chip-mono">private-local</span>
            )}
            <span className="si-chip-mono">
              {spec.memoryLayer.categories.length} categories
            </span>
          </div>
        </div>

        {/* 04 Execution & Safety */}
        <div className="si-spec-cell">
          <h4 className="si-spec-heading">
            <Timer className="size-3" strokeWidth={1.8} aria-hidden />
            Execution &amp; Safety
          </h4>
          <dl className="mt-2 space-y-1 text-[11.5px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Run budgets</dt>
              <dd className="si-telemetry text-foreground">
                {spec.budgetDefaults.maxStepsPerTask} steps · ${spec.budgetDefaults.maxSpendPerTaskUsd}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Token / deadline cap</dt>
              <dd className="si-telemetry text-foreground">
                {formatCompactTokens(spec.budgetDefaults.maxTokensPerRun)} ·{" "}
                {formatDuration(spec.budgetDefaults.maxRunDeadlineMs)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Timers / gateway</dt>
              <dd className="si-telemetry text-foreground">
                {spec.durablePolicy.timerModel === "durable_timers" ? "durable" : "foreground"} ·{" "}
                {spec.durablePolicy.wall2MutationSerialization ? "wall-2" : "local"}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">Log retention</dt>
              <dd className="si-telemetry text-foreground">
                {spec.logging.level} · {spec.logging.retentionDays}d
              </dd>
            </div>
          </dl>
          {spec.killSwitchScopes.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {spec.killSwitchScopes
                .filter((scope) => scope.supported)
                .map((scope) => (
                  <span key={scope.id} className="si-chip-mono">
                    {scope.label}
                  </span>
                ))}
            </div>
          )}
        </div>
      </div>

      {showBullets && (
        <ul className="space-y-1 border-t border-[var(--hairline)] px-3.5 py-2.5">
          {spec.newCoworkerCard.bullets.map((bullet) => (
            <li
              key={bullet}
              className="flex items-start gap-2 text-[11.5px] leading-snug text-foreground/85"
            >
              <span
                className="mt-1.5 size-1 shrink-0 rounded-full bg-[var(--accent-signal)]"
                aria-hidden
              />
              <span>{bullet}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface EngineSelectorProps {
  value: EngineId | null;
  onChange: (id: EngineId) => void;
}

export function EngineSelector({ value, onChange }: EngineSelectorProps) {
  const specs: EngineSpec[] = useMemo(() => engineSpecs(), []);

  return (
    <fieldset className="si-section m-0 min-w-0 border-0 p-0">
      <legend className="sr-only">Where it works</legend>
      <div className="si-section-head">
        <div className="si-section-label">
          <span className="si-section-index">03</span>
          <span>Where it works</span>
        </div>
        <span className="si-section-note">One-time boundary</span>
      </div>

      <div className="si-engine-grid">
        {specs.map((spec) => {
          const selected = spec.id === value;
          const Icon = spec.id === "work" ? Zap : Moon;
          const cleanSummary = stripEnginePrefix(spec.newCoworkerCard.summary, spec.displayName);
          const cleanRole = stripEnginePrefix(spec.role, spec.displayName);
          return (
            <label
              key={spec.id}
              data-selected={selected || undefined}
              data-on={selected || undefined}
              className="si-engine-card"
            >
              <input
                type="radio"
                name="new-agent-engine"
                value={spec.id}
                checked={selected}
                onChange={() => onChange(spec.id)}
                className="sr-only"
              />
              <div className="flex items-start gap-2.5">
                <span
                  className={cn(
                    "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border",
                    selected
                      ? "border-[var(--accent-signal)]/50 bg-[var(--accent-soft)] text-[var(--accent-signal)]"
                      : "border-[var(--hairline-strong)] bg-[var(--bg-canvas,var(--background))] text-muted-foreground",
                  )}
                >
                  <Icon className="size-3.5" strokeWidth={1.85} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold tracking-[-0.01em] text-foreground">
                    {spec.displayName}
                  </span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">
                    {cleanRole}
                  </span>
                </div>
                <span
                  aria-hidden
                  data-selected={selected || undefined}
                  className="si-engine-check mt-0.5 shrink-0"
                >
                  <Check className="size-3" strokeWidth={3} />
                </span>
              </div>

              <p className="mt-3 text-[12px] leading-relaxed text-foreground/85">
                {cleanSummary}
              </p>

              <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3">
                <span className="si-chip-mono">
                  {spec.toolAllowlist.allowedPacks.length} packs
                </span>
                <span className="si-chip-mono">{spec.memoryLayer.dbFile}</span>
                <span className="si-chip-mono">
                  {spec.durablePolicy.enabled ? "durable wall-2" : "local-first"}
                </span>
              </div>
            </label>
          );
        })}
      </div>

      {value && <EngineSpecMatrix engineId={value} showBullets />}

      <p className="mt-2.5 px-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
        This choice is one-time. It decides the tools, models, isolated memory database, and
        approval policy the agent can reach.
      </p>
    </fieldset>
  );
}
