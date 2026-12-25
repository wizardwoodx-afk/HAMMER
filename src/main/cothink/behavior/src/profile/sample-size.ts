import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Sample Size Auditor: Every attribute must clear its minimum sample floor. */
export const sampleSizeAuditorId = 'sample-size';
export const sampleSizeWeight = 0.1;

/** Run this audit over a profile; returns its findings. */
export function sampleSizeAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const thin = profile.attributes.filter((a) => a.sampleSize < 5 && a.confidence > 0.6);
  if (thin.length > 0) {
    return thin.slice(0, 5).map((a) => ({ auditorId: sampleSizeAuditorId, severity: 'gap' as const, message: `'${a.key}' claims ${(a.confidence * 100).toFixed(0)}% confidence from ${a.sampleSize} samples`, weight: 0.15 }));
  }
  return [{ auditorId: sampleSizeAuditorId, severity: 'info', message: 'sample floors respected', weight: 0 }];
}

/** Score from findings: 1 minus weighted penalties. */
export function sampleSizeScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * sampleSizeWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function sampleSizeRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = sampleSizeAudit(profile, now);
  return { score: sampleSizeScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function sampleSizeSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${sampleSizeAuditorId}: clean.`;
  return `${sampleSizeAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function sampleSizeFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function sampleSizeTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function sampleSizeAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = sampleSizeRun(profile, now);
  const advice: string[] = [...sampleSizeFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function sampleSizeMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === sampleSizeAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function sampleSizeFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = sampleSizeRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${sampleSizeAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const sampleSizeNote: string = "Confident claims from three samples are how assistants become annoying.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function sampleSizeSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function sampleSizeCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = sampleSizeRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `sampleSizeAuditorId and ${otherAuditorId} grade the profile alike`
    : `sampleSizeAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
