import type { AuditFinding, BehaviorProfile, ProfileAudit } from '../types';

/** Recipe Fit Auditor: Checks the recipe library actually fits the channels and habits in evidence. */
export const recipeFitAuditAuditorId = 'recipe-fit-audit';
export const recipeFitAuditWeight = 0.1;

/** Run this audit over a profile; returns its findings. */
export function recipeFitAuditAudit(profile: BehaviorProfile, now: number): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  if (profile.attributes.length < 3) {
    findings.push({ auditorId: recipeFitAuditAuditorId, severity: 'gap', message: 'too few attributes to fit recipes against', weight: 0.2 });
  }
  const stated = profile.attributes.filter((a) => a.source === 'stated').length;
  if (profile.attributes.length > 0 && stated === 0) {
    findings.push({ auditorId: recipeFitAuditAuditorId, severity: 'warn', message: 'no stated preferences; recipe fits rest on inference only', weight: 0.1 });
  }
  if (profile.greeting.openRate === 0 && profile.greeting.closeRate === 0) {
    findings.push({ auditorId: recipeFitAuditAuditorId, severity: 'gap', message: 'no greeting evidence; email recipes cannot match open and close habits', weight: 0.15 });
  }
  if (findings.length === 0) findings.push({ auditorId: recipeFitAuditAuditorId, severity: 'info', message: 'recipe library fits the evidence on record', weight: 0 });
  return findings;
}

/** Score from findings: 1 minus weighted penalties. */
export function recipeFitAuditScore(findings: readonly AuditFinding[]): number {
  const penalty = findings.reduce((s, f) => s + f.weight * recipeFitAuditWeight, 0);
  return Math.max(0, Math.min(1, 1 - penalty));
}

/** Convenience: audit + score in one call. */
export function recipeFitAuditRun(profile: BehaviorProfile, now: number): ProfileAudit {
  const findings = recipeFitAuditAudit(profile, now);
  return { score: recipeFitAuditScore(findings), findings, auditedAt: now };
}

/** Prose summary of one audit run. */
export function recipeFitAuditSummary(audit: ProfileAudit): string {
  if (audit.findings.length === 0) return `${recipeFitAuditAuditorId}: clean.`;
  return `${recipeFitAuditAuditorId}: ${audit.findings.length} finding(s), score ${(audit.score * 100).toFixed(0)}%. First: ${audit.findings[0]!.message}`;
}

/** Suggested fixes derived from findings. */
export function recipeFitAuditFixes(audit: ProfileAudit): readonly string[] {
  return audit.findings.filter((f) => f.severity !== 'info').map((f) => `resolve: ${f.message}`);
}

/** Audit score trend across runs. */
export function recipeFitAuditTrend(scores: readonly number[]): { slope: number; verdict: string } {
  if (scores.length < 2) return { slope: 0, verdict: 'not enough audit history' };
  const slope = scores[scores.length - 1]! - scores[scores.length - 2]!;
  const verdict = slope > 0.02 ? 'profile quality improving' : slope < -0.02 ? 'profile quality degrading; re-collect evidence' : 'stable';
  return { slope, verdict };
}

/** Actionable advice strings from a profile + findings. */
export function recipeFitAuditAdvice(profile: BehaviorProfile, now: number): readonly string[] {
  const audit = recipeFitAuditRun(profile, now);
  const advice: string[] = [...recipeFitAuditFixes(audit)];
  if (advice.length === 0) advice.push('profile is healthy under this auditor; keep collecting evidence');
  return advice;
}

/** Finding filter: only findings above a weight floor, for noisy surfaces. */
export function recipeFitAuditMaterialFindings(audit: ProfileAudit, floor: number): readonly AuditFinding[] {
  return audit.findings.filter((f) => f.weight >= Math.max(0, floor) && f.auditorId === recipeFitAuditAuditorId);
}

/** Fix plan: findings ordered by weight, rendered as actions, capped. */
export function recipeFitAuditFixPlan(profile: BehaviorProfile, now: number, limit: number): readonly string[] {
  const audit = recipeFitAuditRun(profile, now);
  const ranked = [...audit.findings].sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, limit));
  if (ranked.length === 0) return [`${recipeFitAuditAuditorId}: nothing to fix; the profile is clean under this audit.`];
  return ranked.map((f) => `[${f.severity}] ${f.message} (impact ${f.weight.toFixed(2)})`);
}

/** Note. */
export const recipeFitAuditNote: string = "Recipes that fit the channel but not the user's habits produce drafts that feel rented.";

/** Severity table: findings counted per severity with a one-line verdict. */
export function recipeFitAuditSeverityTable(findings: readonly AuditFinding[]): { info: number; warn: number; gap: number; verdict: string } {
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
export function recipeFitAuditCompareScores(otherAuditorId: string, otherScore: number, profile: BehaviorProfile, now: number): { delta: number; verdict: string } {
  const mine = recipeFitAuditRun(profile, now).score;
  const delta = mine - otherScore;
  const verdict = Math.abs(delta) < 0.05
    ? `recipeFitAuditAuditorId and ${otherAuditorId} grade the profile alike`
    : `recipeFitAuditAuditorId grades ${delta > 0 ? 'kinder' : 'harsher'} than ${otherAuditorId} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}
