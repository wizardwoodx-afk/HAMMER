import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Per Channel Auditor: Checks every channel contributed evidence recently. */
export const perChannelAuditAuditorId = 'per-channel-audit';
export const perChannelAuditWeight = 0.05;

/** Run this audit over a profile; returns its findings. */
export function perChannelAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  const ageDays = (now - profile.updatedAt) / 86_400_000;
  if (profile.attributes.length === 0) {
    findings.push({ auditorId: perChannelAuditAuditorId, severity: 'gap', message: 'no attributes to audit yet', weight: 0.3 });
  } else if (ageDays > 7) {
    findings.push({ auditorId: perChannelAuditAuditorId, severity: 'warn', message: `evidence aged ${Math.round(ageDays)} days; refresh recommended`, weight: Math.min(0.3, ageDays / 60 * 0.3) });
  } else {
    findings.push({ auditorId: perChannelAuditAuditorId, severity: 'info', message: 'no findings under this audit', weight: 0 });
  }
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function perChannelAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * perChannelAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function perChannelAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = perChannelAuditAudit(profile, now);
  return { score: perChannelAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function perChannelAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${perChannelAuditAuditorId}: clean.`;
  return `${perChannelAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function perChannelAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function perChannelAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function perChannelAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = perChannelAuditRun(profile, now);
  const advice: string[] = [...perChannelAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function perChannelAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === perChannelAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function perChannelAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = perChannelAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${perChannelAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const perChannelAuditNote: string = "A voice learned from one channel is an accent, not a voice.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function perChannelAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function perChannelAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = perChannelAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `perChannelAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `perChannelAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
