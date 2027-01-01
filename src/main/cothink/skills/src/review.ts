/**
 * Skill install review flow (blueprint §7.2 CW-015): every imported or
 * user-dropped skill passes a deterministic review gate before it can be
 * enabled. The review computes a risk summary the UI shows; the user makes
 * the final call. Review NEVER auto-enables anything.
 */

import {
  scanForInjectionPatterns,
  type SkillDescriptor,
  type SkillPackage,
} from "@co-think/contracts";
import { scanSkill, type SkillScanResult } from "./loader.js";
import { validateAllowedTools } from "./loader.js";

export type ReviewVerdict = "clean" | "caution" | "blocked";

export interface ReviewFinding {
  readonly kind: "injection-pattern" | "unknown-tool" | "script-present" | "oversized" | "duplicate-name" | "unusual-metadata";
  readonly detail: string;
  readonly severity: "info" | "warning" | "critical";
}

export interface SkillReview {
  readonly verdict: ReviewVerdict;
  readonly findings: readonly ReviewFinding[];
  readonly summary: string;
  readonly scan: SkillScanResult;
  readonly recommendedAction: string;
}

export interface ReviewContext {
  readonly registeredToolIds: readonly string[];
  readonly existingSkillNames: ReadonlySet<string>;
  readonly maxBodyBytes: number;
}

export const DEFAULT_REVIEW_CONTEXT: ReviewContext = {
  registeredToolIds: [],
  existingSkillNames: new Set<string>(),
  maxBodyBytes: 180_000,
};

/**
 * Deterministic review of one skill package. Findings feed the review card;
 * the verdict is advisory to the user, not an auto-decision.
 */
export function reviewSkill(pkg: SkillPackage, context: ReviewContext): SkillReview {
  const findings: ReviewFinding[] = [];
  const scan = scanSkill(pkg);

  for (const flag of scan.flagged) {
    findings.push({
      kind: "injection-pattern",
      detail: `${flag.label}: "${flag.excerpt.slice(0, 140)}"`,
      severity: "critical",
    });
  }

  const toolCheck = validateAllowedTools(pkg.frontmatter, context.registeredToolIds);
  for (const unknown of toolCheck.unknown) {
    findings.push({
      kind: "unknown-tool",
      detail: `declares tool "${unknown}" which is not registered in this build`,
      severity: "warning",
    });
  }

  for (const script of pkg.descriptor.scripts) {
    findings.push({
      kind: "script-present",
      detail: `contains executable file "${script}" — Co-THINK will not run it; review what it claims to do`,
      severity: "warning",
    });
  }

  if (pkg.descriptor.bodyBytes > context.maxBodyBytes) {
    findings.push({
      kind: "oversized",
      detail: `body is ${pkg.descriptor.bodyBytes} bytes (cap ${context.maxBodyBytes})`,
      severity: "warning",
    });
  }

  if (context.existingSkillNames.has(pkg.descriptor.name)) {
    findings.push({
      kind: "duplicate-name",
      detail: `another skill named "${pkg.descriptor.name}" is already installed`,
      severity: "warning",
    });
  }

  if (pkg.frontmatter.allowedTools !== undefined && pkg.frontmatter.allowedTools.length > 10) {
    findings.push({
      kind: "unusual-metadata",
      detail: `declares ${pkg.frontmatter.allowedTools.length} tools (unusually broad)`,
      severity: "info",
    });
  }

  const critical = findings.filter((finding) => finding.severity === "critical").length;
  const warnings = findings.filter((finding) => finding.severity === "warning").length;
  const verdict: ReviewVerdict = critical > 0 ? "blocked" : warnings > 0 ? "caution" : "clean";

  const summary =
    verdict === "blocked"
      ? `${critical} critical finding(s): this skill text contains instruction-injection patterns. Installing it is refused by default.`
      : verdict === "caution"
        ? `${warnings} finding(s) need your judgment before enabling.`
        : "No issues found by the deterministic review (not a security guarantee).";

  const recommendedAction =
    verdict === "blocked"
      ? "Do not install. If you authored this skill, remove the prompt-injection text and repackage."
      : verdict === "caution"
        ? "Review the findings, then enable manually if acceptable."
        : "Safe to enable; it still cannot widen permissions.";

  return { verdict, findings, summary, scan, recommendedAction };
}

/**
 * Re-review an installed skill after its content changed on disk (e.g. the
 * user edited it). Returns null when the descriptor hash still matches.
 */
export function reReviewChanged(
  current: SkillDescriptor,
  rawSkillMd: string,
  context: ReviewContext,
): SkillReview | null {
  const { contentHashOfUtf8 } = require("@co-think/contracts") as typeof import("@co-think/contracts");
  if (contentHashOfUtf8(rawSkillMd) === current.contentHash) {
    return null;
  }
  const flags = scanForInjectionPatterns(rawSkillMd);
  const findings: ReviewFinding[] = flags.map((flag) => ({
    kind: "injection-pattern",
    detail: `${flag.label}: "${flag.excerpt.slice(0, 140)}"`,
    severity: "critical",
  }));
  return {
    verdict: findings.length > 0 ? "blocked" : "caution",
    findings: [
      ...findings,
      { kind: "unusual-metadata", detail: "content changed after install; hash mismatch", severity: "warning" },
    ],
    summary: "The skill file changed on disk since it was installed.",
    scan: { flagged: flags, note: "Changed content re-scanned." },
    recommendedAction: "Review the diff, then keep it enabled or disable it.",
  };
}

export function reviewSummaryLine(review: SkillReview): string {
  switch (review.verdict) {
    case "clean":
      return "clean — no findings";
    case "caution":
      return `caution — ${review.findings.length} finding(s)`;
    case "blocked":
      return "blocked — injection patterns";
  }
}
