import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Freshness Auditor: Ages every attribute; stale evidence loses trust. */
export const freshnessAuditorId = 'freshness';
export const freshnessWeight = 0.2;

/** Run this audit over a profile; returns its findings. */
export function freshnessAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const ageDays = (now - profile.updatedAt) / 86_400_000;
  if (ageDays > 14) {
    return [{ auditorId: freshnessAuditorId, severity: 'warn', message: `profile aged ${Math.round(ageDays)} days since last update`, weight: Math.min(0.4, ageDays / 90 * 0.4) }];
  }
  return [{ auditorId: freshnessAuditorId, severity: 'info', message: `profile fresh (${Math.round(ageDays)}d)`, weight: 0 }];
}

/** Score from findings: 1 minus weighted penalties. */
export function freshnessScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * freshnessWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function freshnessRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = freshnessAudit(profile, now);
  return { score: freshnessScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function freshnessSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${freshnessAuditorId}: clean.`;
  return `${freshnessAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function freshnessFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function freshnessTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function freshnessAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = freshnessRun(profile, now);
  const advice: string[] = [...freshnessFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function freshnessMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === freshnessAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function freshnessFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = freshnessRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${freshnessAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const freshnessNote: string = "Preferences drift; a 90-day-old style vector is a memory of a person.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function freshnessSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function freshnessCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = freshnessRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `freshnessAuditorId and ${otherAuditorId} grade the profile alike`
    : `freshnessAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
