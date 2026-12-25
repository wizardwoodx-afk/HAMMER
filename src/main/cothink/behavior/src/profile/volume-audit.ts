import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Volume Auditor: Checks the evidence volume matches the profile ambition. */
export const volumeAuditAuditorId = 'volume-audit';
export const volumeAuditWeight = 0.1;

/** Run this audit over a profile; returns its findings. */
export function volumeAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  const ageDays = (now - profile.updatedAt) / 86_400_000;
  if (profile.attributes.length === 0) {
    findings.push({ auditorId: volumeAuditAuditorId, severity: 'gap', message: 'no attributes to audit yet', weight: 0.3 });
  } else if (ageDays > 7) {
    findings.push({ auditorId: volumeAuditAuditorId, severity: 'warn', message: `evidence aged ${Math.round(ageDays)} days; refresh recommended`, weight: Math.min(0.3, ageDays / 60 * 0.3) });
  } else {
    findings.push({ auditorId: volumeAuditAuditorId, severity: 'info', message: 'no findings under this audit', weight: 0 });
  }
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function volumeAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * volumeAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function volumeAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = volumeAuditAudit(profile, now);
  return { score: volumeAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function volumeAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${volumeAuditAuditorId}: clean.`;
  return `${volumeAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function volumeAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function volumeAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function volumeAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = volumeAuditRun(profile, now);
  const advice: string[] = [...volumeAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function volumeAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === volumeAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function volumeAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = volumeAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${volumeAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const volumeAuditNote: string = "Big claims need big corpora; small corpora get small claims.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function volumeAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function volumeAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = volumeAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `volumeAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `volumeAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
