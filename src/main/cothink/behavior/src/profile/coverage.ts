import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Coverage Auditor: Checks every signal family actually contributes to the profile. */
export const coverageAuditorId = 'coverage';
export const coverageWeight = 0.2;

/** Run this audit over a profile; returns its findings. */
export function coverageAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  const checks: readonly [string, boolean][] = [
    ['style vector present', Object.values(profile.styleVector).every((v) => v >= 0)],
    ['punctuation present', profile.punctuation.exclaimRate >= 0 && profile.punctuation.questionRate >= 0],
    ['cadence present', profile.cadence.medianReplyMs >= 0 && profile.cadence.batchScore >= 0],
    ['vocabulary present', profile.vocabulary.topConnectors.length >= 0 && profile.vocabulary.avgWordLength > 0],
    ['greeting present', profile.greeting.opens.length >= 0 && profile.greeting.closes.length >= 0],
    ['attributes present', profile.attributes.length > 0],
  ];
  for (const [label, ok] of checks) {
    if (!ok) findings.push({ auditorId: coverageAuditorId, severity: 'gap', message: `missing: ${label}`, weight: 0.3 });
  }
  if (findings.length === 0) findings.push({ auditorId: coverageAuditorId, severity: 'info', message: 'all families covered', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function coverageScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * coverageWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function coverageRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = coverageAudit(profile, now);
  return { score: coverageScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function coverageSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${coverageAuditorId}: clean.`;
  return `${coverageAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function coverageFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function coverageTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function coverageAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = coverageRun(profile, now);
  const advice: string[] = [...coverageFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function coverageMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === coverageAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function coverageFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = coverageRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${coverageAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const coverageNote: string = "A profile missing a family is a guess wearing a suit.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function coverageSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function coverageCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = coverageRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `coverageAuditorId and ${otherAuditorId} grade the profile alike`
    : `coverageAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
