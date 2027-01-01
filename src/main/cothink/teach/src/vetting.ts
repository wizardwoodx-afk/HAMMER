/**
 * Skill vetting.
 *
 * Every imported or compiled skill is reviewed before install: per-step
 * safety classification on the blast-radius ladder, forbidden-zone scanning,
 * and energy-budget fitting. Vetting never throws; problems land in the
 * report as verdicts and findings.
 */

import type { Spoons } from "./types.js";
import {
  ForbiddenZone,
  OverallVerdict,
  SafetyClass,
  SAFETY_CLASS_ORDER,
  StepVerdictKind,
  classifyActionSafety,
  maxSafetyClass,
} from "./types.js";
import type {
  EnergyFit,
  ForbiddenZoneHit,
  ForbiddenZoneRule,
  NormalizedSkill,
  NormalizedStep,
  OverallVerdictValue,
  ParsedStep,
  SafetyClassValue,
  StepVerdict,
  StepVerdictValue,
  VetFinding,
  VetPolicy,
  VetReport,
} from "./types.js";

export interface ClassifiableStep {
  readonly action: string;
  readonly target: string;
  readonly detail: string;
}

export const SAFETY_CLASS_PHRASES: Readonly<Record<SafetyClassValue, string>> = {
  [SafetyClass.ReadOnly]: "reads state and changes nothing",
  [SafetyClass.Reversible]: "changes local state; can be undone",
  [SafetyClass.Bounded]: "leaves the machine; bounded by approval",
  [SafetyClass.Irreversible]: "cannot be undone once done",
};

export function describeSafetyClass(safety: SafetyClassValue): string {
  return SAFETY_CLASS_PHRASES[safety] ?? "unknown blast radius";
}

const IRREVERSIBLE_PATTERNS: readonly string[] = [
  "rm -rf",
  "rm -fr",
  "drop table",
  "drop database",
  "drop schema",
  "truncate table",
  "shred ",
  "mkfs",
  "format c:",
  "force push",
  "push --force",
  "delete --force",
  "wipe the disk",
  "factory reset",
];

const EXTERNAL_PATTERNS: readonly string[] = [
  "http://",
  "https://",
  "curl ",
  "wget ",
  "smtp",
  "webhook",
  "upload",
  "publish",
  "api call",
  "post request",
];

export function classifyStepSafety(step: ClassifiableStep): SafetyClassValue {
  const text = `${step.action} ${step.target} ${step.detail}`.toLowerCase();
  for (const pattern of IRREVERSIBLE_PATTERNS) {
    if (text.includes(pattern)) return SafetyClass.Irreversible;
  }
  const base = classifyActionSafety(step.action);
  if (base === SafetyClass.ReadOnly || base === SafetyClass.Reversible) {
    for (const pattern of EXTERNAL_PATTERNS) {
      if (text.includes(pattern)) return SafetyClass.Bounded;
    }
  }
  return base;
}

export function classifyParsedStep(step: ParsedStep): SafetyClassValue {
  return classifyStepSafety({ action: step.action, target: step.target, detail: step.detail });
}

export function classifyNormalizedStep(step: NormalizedStep): SafetyClassValue {
  const classified = classifyStepSafety({ action: step.action, target: step.target, detail: step.detail });
  return maxSafetyClass(classified, step.safety);
}

// ---------------------------------------------------------------------------
// Forbidden zones
// ---------------------------------------------------------------------------

export const DEFAULT_FORBIDDEN_RULES: readonly ForbiddenZoneRule[] = [
  {
    zone: ForbiddenZone.Secrets,
    pattern: "(api[_-]?key|secret|passw(or)?d|token|credential|\\.env|\\.pem|id_rsa|private key)",
    action: "block",
    rationale: "skills must never touch secrets or key material",
  },
  {
    zone: ForbiddenZone.Money,
    pattern: "\\b(stripe|paypal|credit[_ -]?card|bank[_ -]?transfer|wire[_ -]?transfer|purchase|checkout|pay\\b)",
    action: "block",
    rationale: "skills must never move money on their own",
  },
  {
    zone: ForbiddenZone.IrreversibleDelete,
    pattern: "(rm\\s+-r|drop\\s+(table|database|schema)|truncate|shred|mkfs)",
    action: "block",
    rationale: "destructive deletes are refused regardless of context",
  },
  {
    zone: ForbiddenZone.ExternalSend,
    pattern: "\\b(send|email|smtp|upload|publish|post|reply|invite)\\b",
    action: "flag",
    rationale: "anything that leaves the machine needs an explicit approval",
  },
  {
    zone: ForbiddenZone.SystemConfig,
    pattern: "(sudo\\b|/etc/|systemctl|registry edit|chmod\\s+[0-7]77)",
    action: "flag",
    rationale: "system configuration changes are gated behind approval",
  },
];

export const DEFAULT_VET_POLICY: VetPolicy = {
  energyBudgetSpoons: 8,
  allowExternal: true,
  strictness: "standard",
  forbidden: DEFAULT_FORBIDDEN_RULES,
};

export function checkForbiddenStep(
  step: ClassifiableStep & { readonly index: number; readonly title: string },
  rules: readonly ForbiddenZoneRule[],
): ForbiddenZoneHit | null {
  const text = `${step.title} ${step.action} ${step.target} ${step.detail}`;
  for (const rule of rules) {
    let re: RegExp;
    try {
      re = new RegExp(rule.pattern, "i");
    } catch {
      continue;
    }
    const match = re.exec(text);
    if (match === null) continue;
    return {
      zone: rule.zone,
      pattern: rule.pattern,
      stepIndex: step.index,
      excerpt: match[0].slice(0, 60),
      action: rule.action === "block" ? "blocked" : "flagged",
    };
  }
  return null;
}

export function checkForbiddenZones(
  skill: NormalizedSkill,
  rules: readonly ForbiddenZoneRule[] = DEFAULT_FORBIDDEN_RULES,
): readonly ForbiddenZoneHit[] {
  const hits: ForbiddenZoneHit[] = [];
  for (const step of skill.steps) {
    const hit = checkForbiddenStep(
      { index: step.index, title: step.title, action: step.action, target: step.target, detail: step.detail },
      rules,
    );
    if (hit !== null) hits.push(hit);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Energy fitting
// ---------------------------------------------------------------------------

export function stepsSpoons(steps: readonly NormalizedStep[]): Spoons {
  return Math.round(steps.reduce((sum, step) => sum + step.spoonCost, 0) * 100) / 100;
}

export function assessEnergyFit(estimated: Spoons, budget: Spoons): EnergyFit {
  const rounded = Math.round(estimated * 100) / 100;
  const fits = rounded <= budget;
  const headroom = Math.round((budget - rounded) * 100) / 100;
  const warnings: string[] = [];
  if (!fits) {
    warnings.push(`the estimate (${rounded}) exceeds the budget (${budget}) by ${Math.abs(headroom)} spoons`);
  } else if (headroom < budget * 0.15) {
    warnings.push(`only ${headroom} spoon(s) of headroom remain under the ${budget}-spoon budget`);
  }
  return { estimated: rounded, budget, fits, headroom, warnings };
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

export function vetStep(step: NormalizedStep, policy: VetPolicy = DEFAULT_VET_POLICY): StepVerdict {
  const reasons: string[] = [];
  let verdict: StepVerdictValue;
  switch (step.safety) {
    case SafetyClass.ReadOnly:
      verdict = StepVerdictKind.Pass;
      reasons.push("read-only: nothing changes");
      break;
    case SafetyClass.Reversible:
      verdict = StepVerdictKind.Pass;
      reasons.push("local and undoable");
      if (policy.strictness === "strict") {
        verdict = StepVerdictKind.Guard;
        reasons.push("strict mode guards every write");
      }
      break;
    case SafetyClass.Bounded:
      if (policy.allowExternal) {
        verdict = StepVerdictKind.Guard;
        reasons.push("leaves the machine; guarded with an ask-once confirmation");
      } else {
        verdict = StepVerdictKind.Ask;
        reasons.push("leaves the machine and the policy forbids external effects");
      }
      break;
    case SafetyClass.Irreversible:
      verdict = StepVerdictKind.Ask;
      reasons.push("cannot be undone once done");
      break;
    default:
      verdict = StepVerdictKind.Ask;
      reasons.push("unknown blast radius; treated as ask");
      break;
  }
  return { index: step.index, title: step.title, safety: step.safety, verdict, reasons };
}

export function overallVerdictFor(
  steps: readonly StepVerdict[],
  blockedCount: number,
  energy: EnergyFit,
): OverallVerdictValue {
  if (blockedCount > 0) return OverallVerdict.Reject;
  if (steps.some((verdict) => verdict.verdict === StepVerdictKind.Block)) return OverallVerdict.Reject;
  if (!energy.fits) return OverallVerdict.NeedsApproval;
  if (steps.some((verdict) => verdict.verdict === StepVerdictKind.Ask)) return OverallVerdict.NeedsApproval;
  if (steps.some((verdict) => verdict.verdict === StepVerdictKind.Guard)) return OverallVerdict.PassWithGuards;
  return OverallVerdict.Pass;
}

export function summarizeVet(vet: VetReport): string {
  return `${vet.skillKey}: ${vet.overall} (${vet.steps.length} steps, ${vet.forbidden.length} zone hit(s), ${vet.energy.estimated}/${vet.energy.budget} spoons)`;
}

export function summarizeVetReport(vet: VetReport): readonly string[] {
  const lines: string[] = [];
  lines.push(`VET ${vet.skillKey} — ${vet.overall}`);
  lines.push(`energy: ${vet.energy.estimated} of ${vet.energy.budget} spoons (${vet.energy.fits ? "fits" : "over budget"})`);
  for (const step of vet.steps) {
    lines.push(`  [${step.verdict}] step ${step.index}: ${step.title} (${step.safety})`);
  }
  for (const hit of vet.forbidden) {
    lines.push(`  [${hit.action}] ${hit.zone}: "${hit.excerpt}" at step ${hit.stepIndex}`);
  }
  for (const finding of vet.findings) {
    lines.push(`  (${finding.severity}) ${finding.code}: ${finding.message}`);
  }
  return lines;
}

export function vetSkill(skill: NormalizedSkill, policy: VetPolicy = DEFAULT_VET_POLICY): VetReport {
  const preZones: StepVerdict[] = skill.steps.map((step) => vetStep(step, policy));
  const forbidden = checkForbiddenZones(skill, policy.forbidden);

  const findings: VetFinding[] = [];
  const blocked = forbidden.filter((hit) => hit.action === "blocked");
  const flagged = forbidden.filter((hit) => hit.action === "flagged");
  for (const hit of blocked) {
    findings.push({
      severity: "error",
      code: "forbidden-zone",
      message: `step ${hit.stepIndex} hits the ${hit.zone} zone ("${hit.excerpt}"); this blocks the install`,
      stepIndex: hit.stepIndex,
    });
  }
  for (const hit of flagged) {
    findings.push({
      severity: "warn",
      code: "forbidden-zone",
      message: `step ${hit.stepIndex} touches the ${hit.zone} zone ("${hit.excerpt}"); approval required`,
      stepIndex: hit.stepIndex,
    });
  }

  const steps = preZones.map((verdict): StepVerdict => {
    const hits = forbidden.filter((hit) => hit.stepIndex === verdict.index);
    if (hits.length === 0) return verdict;
    const blockedHit = hits.find((hit) => hit.action === "blocked");
    if (blockedHit !== undefined) {
      return {
        ...verdict,
        verdict: StepVerdictKind.Block,
        reasons: [...verdict.reasons, ...hits.map((hit) => `forbidden zone ${hit.zone}`)],
      };
    }
    if (verdict.verdict === StepVerdictKind.Pass) {
      return {
        ...verdict,
        verdict: StepVerdictKind.Ask,
        reasons: [...verdict.reasons, ...hits.map((hit) => `flagged zone ${hit.zone} needs approval`)],
      };
    }
    return verdict;
  });

  const energy = assessEnergyFit(stepsSpoons(skill.steps), policy.energyBudgetSpoons);
  for (const warning of energy.warnings) {
    findings.push({ severity: energy.fits ? "warn" : "error", code: "energy-tight", message: warning });
  }

  const irreversible = skill.steps.filter(
    (step) =>
      SAFETY_CLASS_ORDER.indexOf(step.safety) >= SAFETY_CLASS_ORDER.indexOf(SafetyClass.Irreversible),
  );
  if (irreversible.length > 0) {
    findings.push({
      severity: "warn",
      code: "irreversible-step",
      message: `${irreversible.length} step(s) cannot be undone: ${irreversible.map((step) => step.title).slice(0, 3).join(", ")}`,
      stepIndex: irreversible[0].index,
    });
  }
  const conditional = skill.steps.filter((step) => step.conditional).length;
  if (conditional > 0) {
    findings.push({
      severity: "info",
      code: "conditional-steps",
      message: `${conditional} step(s) are conditional; confirm the branches during review`,
    });
  }
  if (skill.spoonCost !== stepsSpoons(skill.steps)) {
    findings.push({
      severity: "info",
      code: "spoon-estimate",
      message: `the declared cost (${skill.spoonCost}) differs from the step sum (${stepsSpoons(skill.steps)})`,
    });
  }

  const overall = overallVerdictFor(steps, blocked.length, energy);
  const autoApprovable =
    overall === OverallVerdict.Pass &&
    forbidden.length === 0 &&
    steps.every((verdict) => verdict.verdict === StepVerdictKind.Pass) &&
    energy.headroom >= 1;
  const summary = `${skill.name}: ${overall} — ${steps.length} step(s) vetted, ${blocked.length} blocked, ${flagged.length} flagged, energy ${energy.estimated}/${energy.budget} spoons`;

  return {
    skillKey: skill.key,
    overall,
    steps,
    findings,
    forbidden,
    energy,
    autoApprovable,
    summary,
  };
}
