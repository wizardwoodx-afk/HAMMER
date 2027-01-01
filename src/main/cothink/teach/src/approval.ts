/**
 * Teach approval flow.
 *
 * Before a skill is installed, the user reviews a summary of what it does,
 * what it will never do, where it stops to ask, and what it costs. Clean
 * reversible skills get one tap; guarded skills need a review; anything with
 * an irreversible step needs a typed confirmation phrase.
 */

import { err, ok, stableHash } from "./types.js";
import type { EpochMs } from "./types.js";
import {
  ApprovalRequirement,
  FieldType,
  ForbiddenZone,
  ImportErrorCode,
  ImportPipelineStage,
  OverallVerdict,
  SafetyClass,
  stageFailure,
} from "./types.js";
import type {
  ApprovalRequirementValue,
  CompiledSkill,
  ForbiddenZoneValue,
  NormalizedSkill,
  SkillDiffSummary,
  StageResult,
  TeachApproval,
  TeachApprovalDecisionValue,
  VetReport,
} from "./types.js";
import { describeSafetyClass } from "./vetting.js";

export const APPROVAL_TTL_MS = 30 * 60_000;
export const CRITICAL_APPROVAL_TTL_MS = 5 * 60_000;
export const DIFF_MAX_LINES = 8;

export function requirementFor(vet: VetReport): ApprovalRequirementValue {
  if (vet.overall === OverallVerdict.Reject || vet.overall === OverallVerdict.NeedsApproval) {
    return ApprovalRequirement.TypedPhrase;
  }
  if (vet.overall === OverallVerdict.PassWithGuards) return ApprovalRequirement.Review;
  return ApprovalRequirement.OneTap;
}

export function confirmationPhraseFor(skill: NormalizedSkill, requirement: ApprovalRequirementValue): string {
  if (requirement !== ApprovalRequirement.TypedPhrase) return "";
  return `I APPROVE ${skill.name.toUpperCase()}`;
}

export function approvalId(skillKey: string, createdAt: EpochMs): string {
  return `appr_${stableHash(`${skillKey}:${createdAt}`).toString(36)}`;
}

const ZONE_GUARANTEES: Readonly<Record<ForbiddenZoneValue, string>> = {
  [ForbiddenZone.Secrets]: "never reads, copies, or writes secrets",
  [ForbiddenZone.Money]: "never moves money",
  [ForbiddenZone.IrreversibleDelete]: "never runs destructive deletes (rm -rf, DROP TABLE, shred)",
  [ForbiddenZone.ExternalSend]: "never sends anything outside the machine without asking",
  [ForbiddenZone.SystemConfig]: "never edits system configuration without asking",
};

export function buildDiffSummary(
  skill: NormalizedSkill,
  vet: VetReport,
  compiled?: CompiledSkill,
): SkillDiffSummary {
  const willDo = skill.steps
    .slice(0, DIFF_MAX_LINES)
    .map((step) => `${step.title} — ${describeSafetyClass(step.safety)}`);
  if (skill.steps.length > DIFF_MAX_LINES) {
    willDo.push(`…plus ${skill.steps.length - DIFF_MAX_LINES} more steps`);
  }

  const hitZones = new Set(vet.forbidden.map((hit) => hit.zone));
  const willNotDo: string[] = [];
  for (const zone of Object.values(ForbiddenZone) as readonly ForbiddenZoneValue[]) {
    if (!hitZones.has(zone)) willNotDo.push(ZONE_GUARANTEES[zone]);
  }
  if (vet.energy.fits) {
    willNotDo.push(`never exceeds the ${vet.energy.budget}-spoon energy budget`);
  }

  const asksBefore: string[] = [];
  if (compiled !== undefined) {
    for (const guardDirective of compiled.guards) {
      const step = skill.steps.find((s) => s.index === guardDirective.beforeStep);
      asksBefore.push(
        `before "${step !== undefined ? step.title : `step ${guardDirective.beforeStep}`}" (${guardDirective.reason})`,
      );
    }
  } else {
    for (const verdict of vet.steps) {
      if (verdict.verdict === "ask" || verdict.verdict === "guard") {
        asksBefore.push(`before "${verdict.title}" (${verdict.reasons.join("; ")})`);
      }
    }
  }

  const irreversible = skill.steps
    .filter((step) => step.safety === SafetyClass.Irreversible)
    .map((step) => `${step.title}: ${step.detail}`);

  const energyLine = `≈${skill.spoonCost} spoons per run (budget ${vet.energy.budget}; ${
    vet.energy.fits ? `fits with ${vet.energy.headroom} to spare` : "exceeds the budget"
  })`;

  const paramsLine =
    compiled !== undefined && compiled.parameters.length > 0
      ? `${compiled.parameters.length} parameter(s): ${compiled.parameters
          .map((parameter) => `${parameter.name} (${parameter.source})`)
          .join(", ")}`
      : skill.inputs.length > 0
        ? `${skill.inputs.length} input(s): ${skill.inputs.map((input) => input.name).join(", ")}`
        : "no parameters";

  const headline = `Install "${skill.name}" v${skill.version} (${skill.steps.length} steps, ${skill.safety})`;
  return { headline, willDo, willNotDo, asksBefore, irreversible, energyLine, paramsLine };
}

export interface CreateApprovalInput {
  readonly skill: NormalizedSkill;
  readonly vet: VetReport;
  readonly compiled?: CompiledSkill;
  readonly now: EpochMs;
  readonly ttlMs?: number;
  readonly notes?: readonly string[];
}

export function createTeachApproval(input: CreateApprovalInput): TeachApproval {
  const requirement = requirementFor(input.vet);
  const ttl =
    input.ttlMs ?? (requirement === ApprovalRequirement.TypedPhrase ? CRITICAL_APPROVAL_TTL_MS : APPROVAL_TTL_MS);
  return {
    id: approvalId(input.skill.key, input.now),
    skillKey: input.skill.key,
    skillName: input.skill.name,
    version: input.skill.version,
    diff: buildDiffSummary(input.skill, input.vet, input.compiled),
    requirement,
    confirmationPhrase: confirmationPhraseFor(input.skill, requirement),
    createdAt: input.now,
    expiresAt: input.now + ttl,
    decided: false,
    decision: null,
    notes: input.notes ?? [],
  };
}

/** One-tap shortcut; risky skills keep their stricter requirement. */
export function oneTapApproval(input: CreateApprovalInput): TeachApproval {
  const base = createTeachApproval(input);
  if (base.requirement !== ApprovalRequirement.OneTap) return base;
  return { ...base, decided: true, decision: "approved", decidedAt: input.now };
}

export function isTeachApprovalExpired(approval: TeachApproval, now: EpochMs): boolean {
  return now > approval.expiresAt;
}

export type TeachApprovalAction = "approve" | "reject";

export function decideTeachApproval(
  approval: TeachApproval,
  action: TeachApprovalAction,
  now: EpochMs,
  phrase?: string,
): StageResult<TeachApproval> {
  if (isTeachApprovalExpired(approval, now)) {
    return err(
      stageFailure(
        ImportPipelineStage.Stage,
        ImportErrorCode.ApprovalExpired,
        `the approval for "${approval.skillName}" expired`,
        "stage the approval again and decide within its lifetime",
        false,
      ),
    );
  }
  if (action === "reject") {
    return ok({ ...approval, decided: true, decision: "rejected", decidedAt: now });
  }
  if (approval.requirement === ApprovalRequirement.TypedPhrase) {
    if (phrase === undefined || phrase !== approval.confirmationPhrase) {
      return err(
        stageFailure(
          ImportPipelineStage.Stage,
          ImportErrorCode.ApprovalMismatch,
          "the confirmation phrase does not match",
          `type the phrase exactly: "${approval.confirmationPhrase}"`,
        ),
      );
    }
  }
  const decision: TeachApprovalDecisionValue = "approved";
  return ok({ ...approval, decided: true, decision, decidedAt: now });
}

export function renderDiffLines(diff: SkillDiffSummary): readonly string[] {
  const lines: string[] = [];
  lines.push(diff.headline);
  lines.push("");
  lines.push("WHAT IT WILL DO:");
  for (const item of diff.willDo) lines.push(`  + ${item}`);
  lines.push("WHAT IT WILL NOT DO:");
  for (const item of diff.willNotDo) lines.push(`  - ${item}`);
  if (diff.asksBefore.length > 0) {
    lines.push("IT ASKS FIRST:");
    for (const item of diff.asksBefore) lines.push(`  ? ${item}`);
  }
  if (diff.irreversible.length > 0) {
    lines.push("IRREVERSIBLE STEPS:");
    for (const item of diff.irreversible) lines.push(`  ! ${item}`);
  }
  lines.push(`ENERGY: ${diff.energyLine}`);
  lines.push(`PARAMETERS: ${diff.paramsLine}`);
  return lines;
}

export function renderApprovalLines(approval: TeachApproval): readonly string[] {
  const lines: string[] = [];
  lines.push(`APPROVAL ${approval.id} — ${approval.skillName} v${approval.version}`);
  lines.push("");
  lines.push(...renderDiffLines(approval.diff));
  lines.push("");
  switch (approval.requirement) {
    case ApprovalRequirement.OneTap:
      lines.push("One tap approves this install.");
      break;
    case ApprovalRequirement.Review:
      lines.push("Review the summary above, then approve.");
      break;
    case ApprovalRequirement.TypedPhrase:
      lines.push("This skill has irreversible steps. Type the phrase to approve:");
      lines.push(`  "${approval.confirmationPhrase}"`);
      break;
  }
  if (approval.decided) {
    lines.push(`DECIDED: ${approval.decision ?? "unknown"} at ${approval.decidedAt ?? "unknown time"}`);
  }
  return lines;
}

export function approvalStatusLine(approval: TeachApproval, now: EpochMs): string {
  const state = approval.decided
    ? `decided: ${approval.decision}`
    : isTeachApprovalExpired(approval, now)
      ? "expired"
      : `pending (${approval.requirement})`;
  return `${approval.skillName} v${approval.version} [${state}]`;
}

export function isOneTapEligible(compiled: CompiledSkill, vet: VetReport): boolean {
  return (
    vet.overall === OverallVerdict.Pass &&
    vet.autoApprovable &&
    compiled.draft.safety !== SafetyClass.Irreversible &&
    compiled.draft.inputs.every((input) => input.type !== FieldType.Object || input.required === false)
  );
}
