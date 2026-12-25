import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Drift Auditor: Detects recent movement in the style vector itself. */
export const driftAuditorId = 'drift';
export const driftWeight = 0.1;

/** Run this audit over a profile; returns its findings. */
export function driftAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const axisValues = Object.values(profile.styleVector);
  const spread = Math.max(...axisValues) - Math.min(...axisValues);
  if (spread > 0.85) {
    return [{ auditorId: driftAuditorId, severity: 'warn', message: 'style vector spans most of the axis space: check for mixed-channel evidence', weight: 0.2 }];
  }
  return [{ auditorId: driftAuditorId, severity: 'info', message: 'no extreme drift detected', weight: 0 }];
}

/** Score from findings: 1 minus weighted penalties. */
export function driftScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * driftWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function driftRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = driftAudit(profile, now);
  return { score: driftScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function driftSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${driftAuditorId}: clean.`;
  return `${driftAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function driftFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function driftTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function driftAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = driftRun(profile, now);
  const advice: string[] = [...driftFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function driftMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === driftAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function driftFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = driftRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${driftAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const driftNote: string = "Fast drift after a role change is real; slow drift is noise to damp.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function driftSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function driftCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = driftRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `driftAuditorId and ${otherAuditorId} grade the profile alike`
    : `driftAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
