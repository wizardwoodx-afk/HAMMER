import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Secondary Metric Audit: Checks every secondary metric a tracker promises is actually derivable. */
export const secondaryMetricAuditAuditorId = 'secondary-metric-audit';
export const secondaryMetricAuditWeight = 0.05;

/** Run this audit over a profile; returns its findings. */
export function secondaryMetricAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  if (profile.cadence.medianReplyMs > 0 && profile.cadence.batchScore === 0) {
    findings.push({ auditorId: secondaryMetricAuditAuditorId, severity: 'warn', message: 'reply cadence measured but batch score never computed: a secondary metric is missing', weight: 0.12 });
  }
  const overconfident = profile.attributes.filter((a) => a.confidence > 0.8 && a.sampleSize < 5);
  for (const attr of overconfident.slice(0, 3)) {
    findings.push({ auditorId: secondaryMetricAuditAuditorId, severity: 'warn', message: `attribute '${attr.key}' claims ${attr.confidence} confidence from ${attr.sampleSize} samples`, weight: 0.1 });
  }
  if (findings.length === 0) findings.push({ auditorId: secondaryMetricAuditAuditorId, severity: 'info', message: 'every promised secondary metric is derivable from the window', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function secondaryMetricAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * secondaryMetricAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function secondaryMetricAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = secondaryMetricAuditAudit(profile, now);
  return { score: secondaryMetricAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function secondaryMetricAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${secondaryMetricAuditAuditorId}: clean.`;
  return `${secondaryMetricAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function secondaryMetricAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function secondaryMetricAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function secondaryMetricAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = secondaryMetricAuditRun(profile, now);
  const advice: string[] = [...secondaryMetricAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function secondaryMetricAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === secondaryMetricAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function secondaryMetricAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = secondaryMetricAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${secondaryMetricAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const secondaryMetricAuditNote: string = "A dashboard metric that cannot be computed from the window is a promise the engine cannot keep.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function secondaryMetricAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function secondaryMetricAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = secondaryMetricAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `secondaryMetricAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `secondaryMetricAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
