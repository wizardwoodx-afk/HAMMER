import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Attribute Staleness Auditor: Finds individual attributes stale past their own freshness budget. */
export const attributeStalenessAuditAuditorId = 'attribute-staleness-audit';
export const attributeStalenessAuditWeight = 0.1;

/** Run this audit over a profile; returns its findings. */
export function attributeStalenessAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  const stale = profile.attributes.filter((a) => now - a.updatedAt > 60 * 86_400_000);
  for (const attr of stale.slice(0, 5)) {
    const age = Math.round((now - attr.updatedAt) / 86_400_000);
    findings.push({ auditorId: attributeStalenessAuditAuditorId, severity: 'warn', message: `attribute '${attr.key}' aged ${age}d past its freshness budget`, weight: Math.min(0.2, age / 180 * 0.2) });
  }
  if (profile.attributes.length > 0 && stale.length === profile.attributes.length) {
    findings.push({ auditorId: attributeStalenessAuditAuditorId, severity: 'gap', message: 'every attribute is stale; refresh the whole profile', weight: 0.25 });
  }
  if (findings.length === 0) findings.push({ auditorId: attributeStalenessAuditAuditorId, severity: 'info', message: 'no attributes past their freshness budget', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function attributeStalenessAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * attributeStalenessAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function attributeStalenessAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = attributeStalenessAuditAudit(profile, now);
  return { score: attributeStalenessAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function attributeStalenessAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${attributeStalenessAuditAuditorId}: clean.`;
  return `${attributeStalenessAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function attributeStalenessAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function attributeStalenessAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function attributeStalenessAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = attributeStalenessAuditRun(profile, now);
  const advice: string[] = [...attributeStalenessAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function attributeStalenessAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === attributeStalenessAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function attributeStalenessAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = attributeStalenessAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${attributeStalenessAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const attributeStalenessAuditNote: string = "Profiles age as a whole, but attributes age at their own speed; audit them one by one.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function attributeStalenessAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function attributeStalenessAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = attributeStalenessAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `attributeStalenessAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `attributeStalenessAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
