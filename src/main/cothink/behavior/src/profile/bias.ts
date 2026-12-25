import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Bias Auditor: Checks whether one channel dominates the learned voice. */
export const biasAuditorId = 'bias';
export const biasWeight = 0.05;

/** Run this audit over a profile; returns its findings. */
export function biasAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const sources = profile.attributes.map((a) => a.source);
  const stated = sources.filter((s) => s === 'stated').length;
  const inferred = sources.filter((s) => s === 'inferred').length;
  if (inferred > stated * 4 && inferred > 10) {
    return [{ auditorId: biasAuditorId, severity: 'warn', message: 'inferred attributes dominate: ask the user to confirm the top three', weight: 0.1 }];
  }
  return [{ auditorId: biasAuditorId, severity: 'info', message: 'source mix healthy', weight: 0 }];
}

/** Score from findings: 1 minus weighted penalties. */
export function biasScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * biasWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function biasRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = biasAudit(profile, now);
  return { score: biasScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function biasSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${biasAuditorId}: clean.`;
  return `${biasAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function biasFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function biasTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function biasAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = biasRun(profile, now);
  const advice: string[] = [...biasFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function biasMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === biasAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function biasFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = biasRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${biasAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const biasNote: string = "Email-only evidence makes chat drafts sound like letters. Nobody wants that.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function biasSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function biasCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = biasRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `biasAuditorId and ${otherAuditorId} grade the profile alike`
    : `biasAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
