import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Signal Agreement Audit: Checks signals sharing one axis actually agree in direction. */
export const signalAgreementAuditAuditorId = 'signal-agreement-audit';
export const signalAgreementAuditWeight = 0.05;

/** Run this audit over a profile; returns its findings. */
export function signalAgreementAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  if (profile.styleVector.warmth < 0.3 && profile.punctuation.emojiRate > 0.25) {
    findings.push({ auditorId: signalAgreementAuditAuditorId, severity: 'warn', message: 'cold warmth axis with warm punctuation: two signals disagree', weight: 0.15 });
  }
  if (profile.styleVector.intensity > 0.7 && profile.punctuation.exclaimRate < 0.02) {
    findings.push({ auditorId: signalAgreementAuditAuditorId, severity: 'warn', message: 'intensity axis high but exclamation evidence absent', weight: 0.12 });
  }
  if (profile.styleVector.precision > 0.7 && profile.vocabulary.avgWordLength < 4) {
    findings.push({ auditorId: signalAgreementAuditAuditorId, severity: 'warn', message: 'precision axis high but vocabulary reads short and loose', weight: 0.12 });
  }
  if (findings.length === 0) findings.push({ auditorId: signalAgreementAuditAuditorId, severity: 'info', message: 'co-habiting signals agree in direction', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function signalAgreementAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * signalAgreementAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function signalAgreementAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = signalAgreementAuditAudit(profile, now);
  return { score: signalAgreementAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function signalAgreementAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${signalAgreementAuditAuditorId}: clean.`;
  return `${signalAgreementAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function signalAgreementAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function signalAgreementAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function signalAgreementAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = signalAgreementAuditRun(profile, now);
  const advice: string[] = [...signalAgreementAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function signalAgreementAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === signalAgreementAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function signalAgreementAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = signalAgreementAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${signalAgreementAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const signalAgreementAuditNote: string = "Two signals on one axis pointing opposite ways means one is misreading the evidence.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function signalAgreementAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function signalAgreementAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = signalAgreementAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `signalAgreementAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `signalAgreementAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
