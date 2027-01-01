/**
 * Control-plane posture: weighted domain scores over the security module's
 * own mechanisms.
 *
 * `posture.ts` scores the application-hardening checks (sandbox, isolation,
 * vault placement) from declared booleans. This module scores the CONTROL
 * plane instead - whether the vault guards, permit ladder, capability
 * fences, anomaly wall, inbound screens, and incident desk are actually
 * ready and quiet - using the live diagnostics each of those modules
 * exports. It reuses the severity vocabulary from `posture.ts` so both
 * reports speak the same language.
 *
 * Pure and deterministic: every input has a documented default derived from
 * static diagnostics, and runtime facts default to the honest middle when no
 * evidence is supplied.
 */

import type { PostureSeverity } from "./posture.js";
import { vaultGuardDiagnostics } from "./vaultGuard.js";
import { permitDiagnostics } from "./permits.js";
import { fenceDiagnostics } from "./payloadFences.js";
import { anomalyDiagnostics } from "./anomaly.js";
import { screeningDiagnostics } from "./inboundScreen.js";

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

export type DomainBand = "strong" | "sound" | "thin" | "exposed";

/** One weighted check inside a posture domain. */
export interface DomainCheck {
  readonly label: string;
  readonly weight: number;
  /** Satisfaction in [0, 1]. */
  readonly satisfied: number;
  readonly note: string;
}

/** A scored posture domain. */
export interface DomainScore {
  readonly scorerId: string;
  readonly domain: string;
  readonly checks: readonly DomainCheck[];
  readonly score: number;
  readonly band: DomainBand;
  readonly severity: PostureSeverity;
  readonly missing: readonly string[];
  readonly at: number;
}

/** Facts the control posture can be told; everything is optional. */
export interface ControlPostureInputs {
  readonly at: number;
  readonly vault?: {
    readonly readyGuards?: number;
    readonly totalGuards?: number;
    readonly overdueRotations?: number;
    readonly storedEntries?: number;
    readonly memoryBackendEntries?: number;
    readonly outboundSwept?: boolean;
  };
  readonly permits?: {
    readonly readyPolicies?: number;
    readonly totalPolicies?: number;
    readonly denyRate?: number;
  };
  readonly fences?: {
    readonly readyCapabilities?: number;
    readonly totalCapabilities?: number;
  };
  readonly anomaly?: {
    readonly readyDetectors?: number;
    readonly totalDetectors?: number;
    readonly loudRate?: number;
  };
  readonly screening?: {
    readonly readyRules?: number;
    readonly totalRules?: number;
    readonly blockRate?: number;
  };
  readonly incidents?: {
    readonly open?: number;
    readonly closed?: number;
    readonly oldestOpenAgeMs?: number | null;
    readonly withPostmortem?: number;
  };
}

/** The combined control posture report. */
export interface ControlPosture {
  readonly at: number;
  readonly domains: readonly DomainScore[];
  readonly overall: number;
  readonly band: DomainBand;
  readonly recommendations: readonly string[];
  readonly summary: string;
}

/* ------------------------------------------------------------------ *
 * Scoring helpers
 * ------------------------------------------------------------------ */

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function ratio(numerator: number, denominator: number): number {
  return denominator <= 0 ? 1 : clamp01(numerator / denominator);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Band label for a 0..1 domain score. */
export function domainBand(score: number): DomainBand {
  if (score >= 0.8) return "strong";
  if (score >= 0.55) return "sound";
  if (score >= 0.3) return "thin";
  return "exposed";
}

const SEVERITY_BY_BAND: Readonly<Record<DomainBand, PostureSeverity>> = {
  strong: "info",
  sound: "low",
  thin: "medium",
  exposed: "high",
};

/** Domains where exposure is a release blocker. */
const CRITICAL_DOMAINS: ReadonlySet<string> = new Set(["vault-hygiene", "incident-closure"]);

function severityFor(domain: string, band: DomainBand): PostureSeverity {
  if (CRITICAL_DOMAINS.has(domain) && band === "exposed") return "critical";
  return SEVERITY_BY_BAND[band];
}

function scoreDomain(scorerId: string, domain: string, checks: readonly DomainCheck[], at: number): DomainScore {
  const totalWeight = checks.reduce((sum, check) => sum + check.weight, 0);
  const earned = checks.reduce((sum, check) => sum + check.weight * clamp01(check.satisfied), 0);
  const score = totalWeight === 0 ? 1 : round2(earned / totalWeight);
  const band = domainBand(score);
  return {
    scorerId,
    domain,
    checks,
    score,
    band,
    severity: severityFor(domain, band),
    missing: checks.filter((check) => clamp01(check.satisfied) < 0.5).map((check) => check.label),
    at,
  };
}

/* ------------------------------------------------------------------ *
 * Domain scorers
 * ------------------------------------------------------------------ */

function vaultHygiene(inputs: ControlPostureInputs): DomainScore {
  const facts = inputs.vault ?? {};
  const diagnostics = vaultGuardDiagnostics();
  const total = facts.totalGuards ?? diagnostics.length;
  const ready = facts.readyGuards ?? diagnostics.filter((entry) => entry.ready).length;
  const stored = facts.storedEntries ?? 0;
  const memory = facts.memoryBackendEntries ?? 0;
  const overdue = facts.overdueRotations ?? 0;
  const checks: DomainCheck[] = [
    { label: "guard coverage", weight: 0.3, satisfied: ratio(ready, total), note: "Every vault guard is wired and weighted." },
    { label: "rotation timely", weight: 0.25, satisfied: 1 - clamp01(overdue / Math.max(1, total)), note: "No secret category is past its rotation cadence." },
    { label: "os-vault backend", weight: 0.2, satisfied: stored === 0 && memory === 0 ? 1 : 1 - clamp01(memory / Math.max(stored, memory)), note: "Secrets live in the OS vault, not the memory backend." },
    { label: "outbound redaction", weight: 0.25, satisfied: facts.outboundSwept === false ? 0 : 1, note: "The outbound sweep runs before text leaves." },
  ];
  return scoreDomain("vault-hygiene", "vault-hygiene", checks, inputs.at);
}

function permitTightness(inputs: ControlPostureInputs): DomainScore {
  const facts = inputs.permits ?? {};
  const diagnostics = permitDiagnostics();
  const total = facts.totalPolicies ?? diagnostics.length;
  const ready = facts.readyPolicies ?? diagnostics.filter((entry) => entry.ready).length;
  const withGaps = diagnostics.filter((entry) => entry.denyLine - entry.confirmLine < 0.3).length;
  const denyRate = facts.denyRate ?? 0;
  const checks: DomainCheck[] = [
    { label: "policy coverage", weight: 0.4, satisfied: ratio(ready, total), note: "Every action class has an ordered policy." },
    { label: "band spacing", weight: 0.3, satisfied: 1 - ratio(withGaps, Math.max(1, diagnostics.length)), note: "Confirm and deny lines are far enough apart to grade risk." },
    {
      label: "deny rate observable",
      weight: 0.3,
      satisfied: denyRate > 0.5 ? 0.4 : 1,
      note: "A deny rate above half means requests routinely exceed the ladder; review the factors.",
    },
  ];
  return scoreDomain("permit-tightness", "permit-tightness", checks, inputs.at);
}

function sandboxCoverage(inputs: ControlPostureInputs): DomainScore {
  const facts = inputs.fences ?? {};
  const diagnostics = fenceDiagnostics();
  const total = facts.totalCapabilities ?? diagnostics.length;
  const ready = facts.readyCapabilities ?? diagnostics.filter((entry) => entry.ready).length;
  const withDenyRules = diagnostics.filter((entry) => entry.denyRules > 0).length;
  const checks: DomainCheck[] = [
    { label: "capability coverage", weight: 0.5, satisfied: ratio(ready, total), note: "Every fenced capability has matchers for all its rules." },
    { label: "deny rules present", weight: 0.3, satisfied: ratio(withDenyRules, diagnostics.length), note: "Each fence can deny, not only confirm." },
    {
      label: "rule balance",
      weight: 0.2,
      satisfied: ratio(diagnostics.filter((entry) => entry.rules === 3).length, diagnostics.length),
      note: "Three rules per capability keeps coverage even.",
    },
  ];
  return scoreDomain("sandbox-coverage", "sandbox-coverage", checks, inputs.at);
}

function anomalyQuietness(inputs: ControlPostureInputs): DomainScore {
  const facts = inputs.anomaly ?? {};
  const diagnostics = anomalyDiagnostics();
  const total = facts.totalDetectors ?? diagnostics.length;
  const ready = facts.readyDetectors ?? diagnostics.filter((entry) => entry.ready).length;
  const loudRate = facts.loudRate ?? 0;
  const classes = new Set(diagnostics.map((entry) => entry.signalClass)).size;
  const checks: DomainCheck[] = [
    { label: "detector readiness", weight: 0.4, satisfied: ratio(ready, total), note: "Every detector has a unique id and a sane window." },
    { label: "loud rate", weight: 0.35, satisfied: 1 - clamp01(loudRate / 0.2), note: "A loud rate above a fifth means the wall is crying wolf or the stream is hostile." },
    { label: "signal diversity", weight: 0.25, satisfied: clamp01(classes / 10), note: "Detectors should span distinct signal classes." },
  ];
  return scoreDomain("anomaly-quietness", "anomaly-quietness", checks, inputs.at);
}

function screeningCoverage(inputs: ControlPostureInputs): DomainScore {
  const facts = inputs.screening ?? {};
  const diagnostics = screeningDiagnostics();
  const total = facts.totalRules ?? diagnostics.length;
  const ready = facts.readyRules ?? diagnostics.filter((entry) => entry.ready).length;
  const critical = diagnostics.filter((entry) => entry.severity === "critical").length;
  const averagePatterns = diagnostics.length === 0 ? 0 : diagnostics.reduce((sum, entry) => sum + entry.patterns, 0) / diagnostics.length;
  const blockRate = facts.blockRate ?? 0;
  const checks: DomainCheck[] = [
    { label: "rule readiness", weight: 0.4, satisfied: ratio(ready, total), note: "Every screening rule has a weighted catalog." },
    { label: "critical coverage", weight: 0.3, satisfied: clamp01(critical / 6), note: "At least six rules must guard the critical classes." },
    { label: "pattern depth", weight: 0.15, satisfied: clamp01(averagePatterns / 4), note: "Rules need more than one way to match." },
    {
      label: "block rate observable",
      weight: 0.15,
      satisfied: blockRate > 0.5 ? 0.4 : 1,
      note: "Blocking most inbound traffic means the catalog over-fires; review it.",
    },
  ];
  return scoreDomain("screening-coverage", "screening-coverage", checks, inputs.at);
}

function incidentClosure(inputs: ControlPostureInputs): DomainScore {
  const facts = inputs.incidents ?? {};
  const open = facts.open ?? 0;
  const closed = facts.closed ?? 0;
  const oldest = facts.oldestOpenAgeMs ?? null;
  const withPostmortem = facts.withPostmortem ?? 0;
  const ageSatisfaction = oldest === null ? 1 : 1 - clamp01(oldest / (7 * 86_400_000));
  const closureRatio = open + closed === 0 ? 0.5 : ratio(closed, open + closed);
  const postmortemCoverage = closed === 0 ? 1 : ratio(withPostmortem, closed);
  const checks: DomainCheck[] = [
    { label: "no stalled incidents", weight: 0.4, satisfied: ageSatisfaction, note: "An open incident older than a week is stalled." },
    { label: "closure ratio", weight: 0.3, satisfied: closureRatio, note: "More closed than open means the desk keeps up." },
    { label: "postmortem coverage", weight: 0.3, satisfied: postmortemCoverage, note: "Closed incidents should carry a postmortem." },
  ];
  return scoreDomain("incident-closure", "incident-closure", checks, inputs.at);
}

/* ------------------------------------------------------------------ *
 * Report
 * ------------------------------------------------------------------ */

/** Score every domain and combine into one report. */
export function assessControlPosture(inputs: ControlPostureInputs): ControlPosture {
  if (!Number.isFinite(inputs.at)) {
    throw new TypeError("control posture needs a finite `at` timestamp");
  }
  const domains: readonly DomainScore[] = [
    vaultHygiene(inputs),
    permitTightness(inputs),
    sandboxCoverage(inputs),
    anomalyQuietness(inputs),
    screeningCoverage(inputs),
    incidentClosure(inputs),
  ];
  const overall = round2(domains.reduce((sum, domain) => sum + domain.score, 0) / Math.max(1, domains.length));
  const band = domainBand(overall);
  const recommendations = domains.flatMap((domain) => domain.missing.map((label) => `Lift ${domain.domain}/${label}.`));
  const failing = domains.filter((domain) => domain.band === "thin" || domain.band === "exposed").length;
  const summary =
    failing === 0
      ? `Control posture ${overall.toFixed(2)} (${band}): every domain sound or better.`
      : `Control posture ${overall.toFixed(2)} (${band}): ${failing} domain${failing === 1 ? "" : "s"} need attention.`;
  return { at: inputs.at, domains, overall, band, recommendations, summary };
}

/** Plain-text rendering of a control posture, suitable for a release note. */
export function formatControlPosture(posture: ControlPosture): string {
  const lines: string[] = [posture.summary, ""];
  for (const domain of posture.domains) {
    lines.push(`[${domain.band.toUpperCase()}] ${domain.domain} ${domain.score.toFixed(2)} (${domain.severity})`);
    for (const label of domain.missing) lines.push(`        missing: ${label}`);
  }
  if (posture.recommendations.length > 0) {
    lines.push("", "Recommendations:");
    for (const recommendation of posture.recommendations) lines.push(`- ${recommendation}`);
  }
  return lines.join("\n");
}

export interface ControlPostureDiagnostics {
  readonly domain: string;
  readonly checks: number;
  readonly weightsSum: number;
  readonly ready: boolean;
}

/** Deterministic diagnostics: every domain weighs exactly one. */
export function controlPostureDiagnostics(): readonly ControlPostureDiagnostics[] {
  const probe = assessControlPosture({ at: 0 });
  return probe.domains.map((domain) => {
    const weightsSum = domain.checks.reduce((sum, check) => sum + check.weight, 0);
    return {
      domain: domain.domain,
      checks: domain.checks.length,
      weightsSum: Math.round(weightsSum * 100) / 100,
      ready: Math.abs(weightsSum - 1) < 0.01 && domain.checks.every((check) => check.weight > 0),
    };
  });
}
