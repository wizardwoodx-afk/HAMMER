import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Completeness Auditor: Rolls everything into the single profile-quality score. */
export const completenessAuditorId = 'completeness';
export const completenessWeight = 0.05;

/** Run this audit over a profile; returns its findings. */
export function completenessAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const axisMean = Object.values(profile.styleVector).reduce((s, v) => s + v, 0) / 6;
  const attrConfidence = profile.attributes.length === 0 ? 0 : profile.attributes.reduce((s, a) => s + a.confidence, 0) / profile.attributes.length;
  const score = Math.max(0, Math.min(1, axisMean * 0.4 + attrConfidence * 0.6));
  return [{ auditorId: completenessAuditorId, severity: score < 0.5 ? 'gap' : 'info', message: `completeness ${(score * 100).toFixed(0)}%`, weight: 1 - score }];
}

/** Score from findings: 1 minus weighted penalties. */
export function completenessScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * completenessWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function completenessRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = completenessAudit(profile, now);
  return { score: completenessScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function completenessSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${completenessAuditorId}: clean.`;
  return `${completenessAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function completenessFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function completenessTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function completenessAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = completenessRun(profile, now);
  const advice: string[] = [...completenessFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function completenessMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === completenessAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function completenessFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = completenessRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${completenessAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const completenessNote: string = "One number for dashboards; the findings carry the truth.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function completenessSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
  let info = 0;
  let warn = 0;
  let gap = 0;
  for (const f of findings) {
    if (f.severity === 'info') info++;
    else if (f.severity === 'warn') warn++;
    else gap++;
  }
  const verdict = gap > 0 ? 'gaps present: fix before trusting the profile' : warn > 0 ? 'warnings only: usable with care' : 'clean';
  return { info, warn, gap, verdict };
}

/** Contrast this auditor's score against another auditor's score. */
export function completenessCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = completenessRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `completenessAuditorId and ${otherAuditorId} grade the profile alike`
    : `completenessAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
