import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Guard Collision Audit: Checks no tracker digests a category a guard protects. */
export const guardCollisionAuditAuditorId = 'guard-collision-audit';
export const guardCollisionAuditWeight = 0.05;

/** Run this audit over a profile; returns its findings. */
export function guardCollisionAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  const protectedPattern = /(health|medication|therapy|finance|invoice|salary|legal|insurance|minor)/;
  const collisions = profile.attributes.filter((a) => protectedPattern.test(a.key));
  for (const attr of collisions.slice(0, 4)) {
    findings.push({ auditorId: guardCollisionAuditAuditorId, severity: 'warn', message: `attribute '${attr.key}' reads like a guard-protected category; verify the guard wall held`, weight: 0.15 });
  }
  if (collisions.length > 4) findings.push({ auditorId: guardCollisionAuditAuditorId, severity: 'gap', message: 'many protected-category attributes present: a guard collision is likely', weight: 0.25 });
  if (findings.length === 0) findings.push({ auditorId: guardCollisionAuditAuditorId, severity: 'info', message: 'no tracker digests a guard-protected category', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function guardCollisionAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * guardCollisionAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function guardCollisionAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = guardCollisionAuditAudit(profile, now);
  return { score: guardCollisionAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function guardCollisionAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${guardCollisionAuditAuditorId}: clean.`;
  return `${guardCollisionAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function guardCollisionAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function guardCollisionAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function guardCollisionAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = guardCollisionAuditRun(profile, now);
  const advice: string[] = [...guardCollisionAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function guardCollisionAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === guardCollisionAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function guardCollisionAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = guardCollisionAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${guardCollisionAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const guardCollisionAuditNote: string = "A tracker reading through a guard wall is not efficiency, it is a leak with a metric attached.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function guardCollisionAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function guardCollisionAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = guardCollisionAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `guardCollisionAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `guardCollisionAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
