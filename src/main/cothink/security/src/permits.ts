/**
 * Permit ladder: weighted risk assessment for consequential actions.
 *
 * The approval broker (in the policy package) owns binding an approval to an
 * action digest, and the grants service owns minting grants. This module is
 * the step before both: given a request ("send this email", "delete these
 * files", "deploy to production"), it scores the request against the policy
 * for its action class and says what the request needs - a preview diff, an
 * explicit confirmation, a second approval, a cooling period, or a denial.
 *
 * Eighteen action classes are governed. Each policy is data: named factors
 * with signed weights (a negative weight lowers risk), band lines, and a
 * suggested approval TTL. The assessor is pure and deterministic; the same
 * request always produces the same assessment.
 */

import { CoWorkError } from "@co-think/contracts";

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

/** Action classes the permit ladder governs. */
export type PermitActionClass =
  | "email-send"
  | "file-delete"
  | "purchase"
  | "publish"
  | "broadcast-message"
  | "calendar-write"
  | "contact-edit"
  | "drive-share"
  | "repo-push"
  | "deploy"
  | "database-write"
  | "payment-setup"
  | "identity-change"
  | "permission-grant"
  | "external-api"
  | "automation-enable"
  | "device-control"
  | "data-export";

/** Autonomy levels the ladder exposes. */
export type AutonomyLevel = "manual" | "confirm-heavy" | "confirm-light" | "standard";

/** Risk bands an assessment can land in. */
export type RiskBand = "low" | "moderate" | "high" | "severe";

/** Requirements an assessment can attach to a request. */
export type PermitRequirement = "pass" | "preview-diff" | "explicit-confirm" | "second-approval" | "cooling-period" | "deny";

/** A permission request the ladder evaluates. */
export interface PermitRequest {
  readonly id: string;
  readonly at: number;
  readonly actionClass: PermitActionClass;
  readonly summary: string;
  readonly autonomy: AutonomyLevel;
  /** Factor values keyed by the policy's factor labels: 0..1, boolean, or a short string. */
  readonly signals: Readonly<Record<string, number | boolean | string>>;
}

/** One risk factor with a signed weight. */
export interface RiskFactor {
  readonly label: string;
  readonly weight: number;
  readonly note: string;
}

/** Band lines for one policy, all strictly increasing. */
export interface PermitLines {
  readonly confirm: number;
  readonly secondApproval: number;
  readonly cooling: number;
  readonly deny: number;
}

/** A full permit policy: factors, lines, and TTL guidance. */
export interface PermitPolicy {
  readonly actionClass: PermitActionClass;
  readonly label: string;
  readonly purpose: string;
  readonly standingRule: string;
  readonly factors: readonly RiskFactor[];
  readonly lines: PermitLines;
}

/** The ladder's decision on one request. */
export interface RiskAssessment {
  readonly requestId: string;
  readonly policyId: PermitActionClass;
  readonly score: number;
  readonly band: RiskBand;
  readonly requirement: PermitRequirement;
  readonly factors: readonly { label: string; weight: number; contribution: number }[];
  readonly rationale: string;
  readonly at: number;
}

/**
 * What the approval flow should do with an assessment. Deliberately not a
 * grant: the grants service owns minting those, and the broker owns binding
 * an approval digest.
 */
export interface PermitGrantSuggestion {
  readonly actionClass: PermitActionClass;
  readonly scope: string;
  readonly ttlDays: number;
  readonly requiresApproval: boolean;
  readonly approvalTtlSeconds: number;
}

/** Typed failure for malformed permit requests. */
export class PermitError extends CoWorkError {
  constructor(message: string) {
    super({
      code: "common/invalid-input",
      message,
      userSafeMessage: "That permit request could not be assessed.",
    });
    this.name = "PermitError";
  }
}

/* ------------------------------------------------------------------ *
 * Policies
 * ------------------------------------------------------------------ */

function policy(
  actionClass: PermitActionClass,
  label: string,
  purpose: string,
  standingRule: string,
  factors: readonly RiskFactor[],
  lines: PermitLines,
): PermitPolicy {
  return { actionClass, label, purpose, standingRule, factors, lines };
}

const STANDARD_LINES: PermitLines = { confirm: 0.35, secondApproval: 0.6, cooling: 0.75, deny: 0.9 };
const HIGH_STAKES_LINES: PermitLines = { confirm: 0.3, secondApproval: 0.55, cooling: 0.7, deny: 0.85 };

export const PERMIT_POLICIES: readonly PermitPolicy[] = [
  policy("email-send", "Email send permit", "Governs outbound email.", "External recipients and attachments raise the floor; bulk sends need a second look.", [
    { label: "external recipient", weight: 0.5, note: "Recipients outside known domains raise risk." },
    { label: "attachment present", weight: 0.3, note: "Attachments can carry what the text does not show." },
    { label: "recipient count", weight: 0.4, note: "Bulk sends multiply the blast radius." },
  ], STANDARD_LINES),
  policy("file-delete", "File delete permit", "Governs deletion of workspace files.", "Deletion is irreversible; the permit asks what the only copy is.", [
    { label: "volume", weight: 0.5, note: "Deleting many items at once multiplies irreversibility." },
    { label: "age of target", weight: 0.3, note: "Old files are more likely to be the only copy." },
    { label: "shared target", weight: 0.4, note: "Deleting shared work destroys other people's access." },
  ], STANDARD_LINES),
  policy("purchase", "Purchase permit", "Governs spending money.", "Every purchase is a real transfer; the amount is the primary dial.", [
    { label: "amount", weight: 0.8, note: "The primary risk dial; bands rise with the spend." },
    { label: "recurring flag", weight: 0.5, note: "Subscriptions commit future money, not just today's." },
    { label: "new vendor", weight: 0.4, note: "First-time vendors have no trust history." },
  ], HIGH_STAKES_LINES),
  policy("publish", "Publish permit", "Governs publishing content outward.", "Public beats team beats draft in blast radius; the vault sweep rides into the score.", [
    { label: "audience size", weight: 0.6, note: "Public beats team beats draft in blast radius." },
    { label: "permanence", weight: 0.4, note: "Published content is hard to fully retract." },
    { label: "sensitive scan", weight: 0.8, note: "The vault sweep result rides straight into the risk score." },
  ], STANDARD_LINES),
  policy("broadcast-message", "Broadcast permit", "Governs messages sent to many people.", "Reach multiplies mistakes; tone matters at scale.", [
    { label: "audience size", weight: 0.6, note: "Broadcast reach multiplies mistakes." },
    { label: "tone sensitivity", weight: 0.4, note: "Sensitive topics read worse at scale." },
    { label: "thread hijack risk", weight: 0.3, note: "Reply-alls and channel-wide pings carry social cost." },
  ], STANDARD_LINES),
  policy("calendar-write", "Calendar write permit", "Governs creating and changing events.", "Events that claim other people's time need their consent path.", [
    { label: "other attendee", weight: 0.7, note: "Events that claim other people's time need their consent path." },
    { label: "deletion of existing", weight: 0.5, note: "Destroying commitments is worse than adding them." },
    { label: "focus overlap", weight: 0.4, note: "Overwriting protected deep-work blocks breaks the focus contract." },
  ], STANDARD_LINES),
  policy("contact-edit", "Contact edit permit", "Governs changes to the address book.", "Merges and deletes are the destructive shapes; bulk edits spread one mistake.", [
    { label: "merge risk", weight: 0.6, note: "Merges are destructive and hard to split again." },
    { label: "delete risk", weight: 0.5, note: "Deleted contacts lose history silently." },
    { label: "bulk count", weight: 0.4, note: "Bulk edits spread one mistake across many records." },
  ], STANDARD_LINES),
  policy("drive-share", "Drive share permit", "Governs changing who can see a file.", "Anyone-with-link is the widest door; the vault sweep rides into the score.", [
    { label: "external scope", weight: 0.8, note: "Anyone-with-link shares are the widest door." },
    { label: "sensitivity scan", weight: 0.7, note: "The vault sweep result rides into the score." },
    { label: "no expiry", weight: 0.4, note: "Perpetual shares accumulate risk quietly." },
  ], STANDARD_LINES),
  policy("repo-push", "Repository push permit", "Governs writing to shared code history.", "Force pushes rewrite shared history; the secret sweep rides into the score.", [
    { label: "force flag", weight: 0.8, note: "Force pushes rewrite shared history." },
    { label: "protected branch", weight: 0.7, note: "Protected branches carry deployment coupling." },
    { label: "secret scan", weight: 0.9, note: "The vault sweep over the diff rides into the score." },
  ], HIGH_STAKES_LINES),
  policy("deploy", "Deploy permit", "Governs deployments and rollbacks.", "Production deploys require a named rollback plan; staging passes at higher autonomy.", [
    { label: "environment tier", weight: 0.8, note: "Production outranks staging in every factor." },
    { label: "migration attached", weight: 0.6, note: "Schema changes make rollback expensive." },
    { label: "rollback readiness", weight: -0.3, note: "A rehearsed rollback lowers the risk; the only negative factor." },
  ], HIGH_STAKES_LINES),
  policy("database-write", "Database write permit", "Governs direct writes to durable data.", "Volume multiplies a wrong WHERE clause; a fresh backup lowers the risk.", [
    { label: "row volume", weight: 0.7, note: "Volume multiplies the cost of a wrong WHERE clause." },
    { label: "schema change", weight: 0.6, note: "Schema edits outlive every row they touch." },
    { label: "backup freshness", weight: -0.3, note: "A fresh backup lowers the risk of any write." },
  ], HIGH_STAKES_LINES),
  policy("payment-setup", "Payment setup permit", "Governs standing payment authority.", "Setup commits future charges; it is the widest money door.", [
    { label: "standing authority", weight: 0.9, note: "Setup commits future charges, the widest money door." },
    { label: "instrument change", weight: 0.5, note: "Replacing instruments invalidates fraud history." },
    { label: "new payee", weight: 0.6, note: "First-time payees have no trust history." },
  ], HIGH_STAKES_LINES),
  policy("identity-change", "Identity change permit", "Governs account identity and recovery changes.", "Recovery changes can lock the real owner out.", [
    { label: "recovery impact", weight: 0.9, note: "Changing recovery paths can lock the real owner out." },
    { label: "propagation breadth", weight: 0.5, note: "Identity changes fan out across services." },
    { label: "recency of account", weight: 0.3, note: "Fresh accounts change identity more safely than old ones." },
  ], HIGH_STAKES_LINES),
  policy("permission-grant", "Permission grant permit", "Governs widening access for someone.", "Wide scopes amplify every later mistake; standing grants outlive their need.", [
    { label: "grantee novelty", weight: 0.6, note: "New grantees have no track record." },
    { label: "scope width", weight: 0.8, note: "Wide scopes amplify every later mistake." },
    { label: "persistence", weight: 0.5, note: "Standing grants outlive the need that created them." },
  ], HIGH_STAKES_LINES),
  policy("external-api", "External API permit", "Governs calling third-party services.", "Unfamiliar endpoints have no history; the vault sweep over the payload rides in.", [
    { label: "endpoint novelty", weight: 0.6, note: "Unfamiliar endpoints have no history of good behavior." },
    { label: "payload sensitivity", weight: 0.8, note: "The vault sweep over the payload rides into the score." },
    { label: "credential class", weight: 0.5, note: "Higher-value credentials raise the ceiling of harm." },
  ], STANDARD_LINES),
  policy("automation-enable", "Automation enable permit", "Governs unattended recurring runs.", "Frequency multiplies an embedded mistake; a wired stop button lowers risk.", [
    { label: "run frequency", weight: 0.5, note: "Frequent runs multiply any embedded mistake." },
    { label: "action scope", weight: 0.7, note: "Automations inherit every permit their actions need." },
    { label: "kill-switch presence", weight: -0.3, note: "A wired stop button lowers the risk of unattended runs." },
  ], STANDARD_LINES),
  policy("device-control", "Device control permit", "Governs remote and local device actions.", "Wipes and resets sit at the top of the harm ladder.", [
    { label: "destructive potential", weight: 0.9, note: "Wipes and resets are the top of the harm ladder." },
    { label: "device ownership", weight: 0.5, note: "Shared devices affect people beyond the operator." },
    { label: "reversibility", weight: -0.2, note: "Reversible settings changes lower the risk." },
  ], HIGH_STAKES_LINES),
  policy("data-export", "Data export permit", "Governs moving data out in bulk.", "Volume, destination, and the vault sweep all ride into the score.", [
    { label: "volume", weight: 0.7, note: "Bulk exports concentrate risk into single artifacts." },
    { label: "destination", weight: 0.8, note: "External destinations ride the exfiltration screen's verdict." },
    { label: "sensitivity scan", weight: 0.9, note: "The vault sweep result rides straight into the score." },
  ], HIGH_STAKES_LINES),
];

const POLICY_BY_CLASS = new Map<PermitActionClass, PermitPolicy>(PERMIT_POLICIES.map((entry) => [entry.actionClass, entry]));

/** All action classes the ladder knows, in policy order. */
export function knownActionClasses(): readonly PermitActionClass[] {
  return PERMIT_POLICIES.map((entry) => entry.actionClass);
}

/** The policy that governs one action class, or null. */
export function policyFor(actionClass: string): PermitPolicy | null {
  return POLICY_BY_CLASS.get(actionClass as PermitActionClass) ?? null;
}

/* ------------------------------------------------------------------ *
 * Assessment
 * ------------------------------------------------------------------ */

const AUTONOMY_DISCOUNT: Readonly<Record<AutonomyLevel, number>> = {
  manual: 0.1,
  "confirm-heavy": 0.05,
  "confirm-light": 0.02,
  standard: 0,
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Normalize one signal to 0..1. Unknown shapes default to mild risk, never zero. */
export function normalizeSignal(raw: number | boolean | string | undefined): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0.5;
  }
  if (typeof raw === "boolean") {
    return raw ? 1 : 0;
  }
  if (typeof raw === "string") {
    return raw.length > 0 ? 0.5 : 0;
  }
  return 0.3;
}

function bandFor(score: number, lines: PermitLines): RiskBand {
  if (score >= lines.deny) return "severe";
  if (score >= lines.cooling) return "high";
  if (score >= lines.confirm) return "moderate";
  return "low";
}

function requirementFor(score: number, lines: PermitLines): PermitRequirement {
  if (score >= lines.deny) return "deny";
  if (score >= lines.cooling) return "cooling-period";
  if (score >= lines.secondApproval) return "second-approval";
  if (score >= lines.confirm) return "explicit-confirm";
  if (score >= lines.confirm / 2) return "preview-diff";
  return "pass";
}

/** Assess one request under its policy. Throws for an unknown action class. */
export function assessRequest(request: PermitRequest): RiskAssessment {
  const chosen = POLICY_BY_CLASS.get(request.actionClass);
  if (chosen === undefined) {
    throw new PermitError(`no permit policy governs action class ${request.actionClass}`);
  }
  if (request.id.trim().length === 0) {
    throw new PermitError("permit request id is empty");
  }
  // A malformed autonomy must never discount risk: an unknown value used to
  // produce a NaN score that every band comparison read as "low / pass".
  const discount = (AUTONOMY_DISCOUNT as Readonly<Record<string, number | undefined>>)[request.autonomy];
  if (discount === undefined) {
    throw new PermitError(`unknown autonomy level ${String(request.autonomy)}`);
  }
  const factors = chosen.factors.map((factor) => {
    const value = normalizeSignal(request.signals[factor.label]);
    return { label: factor.label, weight: factor.weight, contribution: round2(factor.weight * value) };
  });
  let score = 0.1; // every action carries a floor of risk
  for (const factor of factors) score += factor.contribution;
  score -= discount;
  const bounded = round2(Math.max(0, Math.min(1, score)));
  const band = bandFor(bounded, chosen.lines);
  const requirement = requirementFor(bounded, chosen.lines);
  const topFactor = [...factors].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))[0];
  const rationale =
    topFactor === undefined
      ? chosen.standingRule
      : `Driven by ${topFactor.label} (contribution ${topFactor.contribution.toFixed(2)}); ${chosen.standingRule}`;
  return {
    requestId: request.id,
    policyId: chosen.actionClass,
    score: bounded,
    band,
    requirement,
    factors,
    rationale,
    at: request.at,
  };
}

/** Assess without throwing: null when no policy governs the action class. */
export function tryAssessRequest(request: PermitRequest): RiskAssessment | null {
  if (POLICY_BY_CLASS.get(request.actionClass) === undefined) return null;
  return assessRequest(request);
}

/** Suggested approval TTL in seconds for an assessment's band. */
export function approvalTtlSeconds(assessment: RiskAssessment): number {
  const table: Readonly<Record<RiskBand, number>> = { low: 3600, moderate: 1800, high: 900, severe: 0 };
  return table[assessment.band];
}

/**
 * Translate an assessment into what the approval flow should set up. Returns
 * null when the ladder already says deny - there is nothing to approve.
 */
export function suggestGrant(assessment: RiskAssessment, scope: string): PermitGrantSuggestion | null {
  if (assessment.requirement === "deny") return null;
  const ttlDays: Readonly<Record<RiskBand, number>> = { low: 30, moderate: 14, high: 3, severe: 0 };
  return {
    actionClass: assessment.policyId,
    scope,
    ttlDays: ttlDays[assessment.band],
    requiresApproval: assessment.requirement !== "pass",
    approvalTtlSeconds: approvalTtlSeconds(assessment),
  };
}

/* ------------------------------------------------------------------ *
 * Stateful desk and diagnostics
 * ------------------------------------------------------------------ */

/** Records assessments and exposes counters for the posture report. */
export class PermitDesk {
  private readonly assessments = new Map<string, RiskAssessment>();

  assess(request: PermitRequest): RiskAssessment {
    const assessment = assessRequest(request);
    this.assessments.set(assessment.requestId, assessment);
    return assessment;
  }

  get(requestId: string): RiskAssessment | null {
    return this.assessments.get(requestId) ?? null;
  }

  history(): readonly RiskAssessment[] {
    return [...this.assessments.values()].sort((a, b) => a.at - b.at);
  }

  stats(): { assessments: number; denied: number; confirmations: number; denyRate: number } {
    const all = [...this.assessments.values()];
    const denied = all.filter((entry) => entry.requirement === "deny").length;
    const confirmations = all.filter((entry) => entry.requirement === "explicit-confirm" || entry.requirement === "second-approval").length;
    return {
      assessments: all.length,
      denied,
      confirmations,
      denyRate: all.length === 0 ? 0 : Math.round((denied / all.length) * 1000) / 1000,
    };
  }

  reset(): void {
    this.assessments.clear();
  }
}

export interface PermitDiagnostics {
  readonly policy: PermitActionClass;
  readonly actionClass: PermitActionClass;
  readonly factors: number;
  readonly confirmLine: number;
  readonly denyLine: number;
  readonly ready: boolean;
}

/** Deterministic diagnostics: lines must be ordered and weights finite. */
export function permitDiagnostics(): readonly PermitDiagnostics[] {
  return PERMIT_POLICIES.map((entry) => ({
    policy: entry.actionClass,
    actionClass: entry.actionClass,
    factors: entry.factors.length,
    confirmLine: entry.lines.confirm,
    denyLine: entry.lines.deny,
    ready:
      entry.factors.length > 0 &&
      entry.factors.every((factor) => Number.isFinite(factor.weight) && factor.weight !== 0) &&
      entry.lines.confirm > 0 &&
      entry.lines.confirm < entry.lines.secondApproval &&
      entry.lines.secondApproval < entry.lines.cooling &&
      entry.lines.cooling < entry.lines.deny &&
      entry.lines.deny <= 1,
  }));
}
