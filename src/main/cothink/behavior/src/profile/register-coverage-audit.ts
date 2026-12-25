import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Register Coverage Auditor: Checks every surface the user writes in carries matching register evidence. */
export const registerCoverageAuditAuditorId = 'register-coverage-audit';
export const registerCoverageAuditWeight = 0.1;

/** Run this audit over a profile; returns its findings. */
export function registerCoverageAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  const surfaces: readonly [string, boolean][] = [
    ['greeting evidence', profile.greeting.opens.length > 0 || profile.greeting.closes.length > 0],
    ['punctuation evidence', profile.punctuation.exclaimRate > 0 || profile.punctuation.questionRate > 0 || profile.punctuation.emojiRate > 0],
    ['cadence evidence', profile.cadence.medianReplyMs > 0],
    ['vocabulary evidence', profile.vocabulary.topConnectors.length > 0 || profile.vocabulary.avgWordLength > 0],
  ];
  for (const [label, ok] of surfaces) {
    if (!ok) findings.push({ auditorId: registerCoverageAuditAuditorId, severity: 'gap', message: `no register evidence for: ${label}`, weight: 0.15 });
  }
  if (findings.length === 0) findings.push({ auditorId: registerCoverageAuditAuditorId, severity: 'info', message: 'every written surface carries register evidence', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function registerCoverageAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * registerCoverageAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function registerCoverageAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = registerCoverageAuditAudit(profile, now);
  return { score: registerCoverageAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function registerCoverageAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${registerCoverageAuditAuditorId}: clean.`;
  return `${registerCoverageAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function registerCoverageAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function registerCoverageAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function registerCoverageAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = registerCoverageAuditRun(profile, now);
  const advice: string[] = [...registerCoverageAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function registerCoverageAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === registerCoverageAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function registerCoverageAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = registerCoverageAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${registerCoverageAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const registerCoverageAuditNote: string = "A voice without a register for its channel drafts in an accent the user never had.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function registerCoverageAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function registerCoverageAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = registerCoverageAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `registerCoverageAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `registerCoverageAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
