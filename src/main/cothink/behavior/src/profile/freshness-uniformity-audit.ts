import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Freshness Uniformity Audit: Checks attributes age together instead of the profile being patched piecemeal. */
export const freshnessUniformityAuditAuditorId = 'freshness-uniformity-audit';
export const freshnessUniformityAuditWeight = 0.1;

/** Run this audit over a profile; returns its findings. */
export function freshnessUniformityAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  if (profile.attributes.length >= 4) {
    const ages = profile.attributes.map((a) => (now - a.updatedAt) / 86_400_000);
    const meanAge = ages.reduce((s, v) => s + v, 0) / ages.length;
    const spread = Math.sqrt(ages.reduce((s, v) => s + (v - meanAge) * (v - meanAge), 0) / ages.length);
    if (spread > 45) findings.push({ auditorId: freshnessUniformityAuditAuditorId, severity: 'warn', message: `attribute ages spread ${Math.round(spread)}d apart: the profile is patched, not refreshed`, weight: 0.15 });
    const freshest = Math.min(...ages);
    const oldest = Math.max(...ages);
    if (oldest > 120 && freshest < 7) findings.push({ auditorId: freshnessUniformityAuditAuditorId, severity: 'warn', message: 'a fresh patch rides on ancient evidence: re-collect the stale attributes instead of layering', weight: 0.12 });
  }
  if (findings.length === 0) findings.push({ auditorId: freshnessUniformityAuditAuditorId, severity: 'info', message: 'attribute ages are uniform across the profile', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function freshnessUniformityAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * freshnessUniformityAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function freshnessUniformityAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = freshnessUniformityAuditAudit(profile, now);
  return { score: freshnessUniformityAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function freshnessUniformityAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${freshnessUniformityAuditAuditorId}: clean.`;
  return `${freshnessUniformityAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function freshnessUniformityAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function freshnessUniformityAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function freshnessUniformityAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = freshnessUniformityAuditRun(profile, now);
  const advice: string[] = [...freshnessUniformityAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function freshnessUniformityAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === freshnessUniformityAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function freshnessUniformityAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = freshnessUniformityAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${freshnessUniformityAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const freshnessUniformityAuditNote: string = "A profile whose newest attribute is fresh and oldest is ancient is two profiles wearing one name.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function freshnessUniformityAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function freshnessUniformityAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = freshnessUniformityAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `freshnessUniformityAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `freshnessUniformityAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
