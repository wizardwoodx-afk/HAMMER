import { coverageRun, coverageAuditorId } from './coverage';
import { freshnessRun, freshnessAuditorId } from './freshness';
import { consistencyRun, consistencyAuditorId } from './consistency';
import { contradictionRun, contradictionAuditorId } from './contradiction';
import { sampleSizeRun, sampleSizeAuditorId } from './sample-size';
import { driftRun, driftAuditorId } from './drift';
import { biasRun, biasAuditorId } from './bias';
import { completenessRun, completenessAuditorId } from './completeness';
import { perChannelAuditRun, perChannelAuditAuditorId } from './per-channel-audit';
import { temporalAuditRun, temporalAuditAuditorId } from './temporal-audit';
import { volumeAuditRun, volumeAuditAuditorId } from './volume-audit';
import { driftRateAuditRun, driftRateAuditAuditorId } from './drift-rate-audit';
import { registerCoverageAuditRun, registerCoverageAuditAuditorId } from './register-coverage-audit';
import { recipeFitAuditRun, recipeFitAuditAuditorId } from './recipe-fit-audit';
import { attributeStalenessAuditRun, attributeStalenessAuditAuditorId } from './attribute-staleness-audit';
import { signalAgreementAuditRun, signalAgreementAuditAuditorId } from './signal-agreement-audit';
import { secondaryMetricAuditRun, secondaryMetricAuditAuditorId } from './secondary-metric-audit';
import { guardCollisionAuditRun, guardCollisionAuditAuditorId } from './guard-collision-audit';
import { freshnessUniformityAuditRun, freshnessUniformityAuditAuditorId } from './freshness-uniformity-audit';
import { attributePairingAuditRun, attributePairingAuditAuditorId } from './attribute-pairing-audit';
import { guardCoverageAuditRun, guardCoverageAuditAuditorId } from './guard-coverage-audit';

import type { BehaviorProfile, ProfileAudit } from '../types';

/** Run the full audit battery. */
export function auditProfile(profile: BehaviorProfile, now: number): readonly ProfileAudit[] {
  return [
    coverageRun(profile, now),
    freshnessRun(profile, now),
    consistencyRun(profile, now),
    contradictionRun(profile, now),
    sampleSizeRun(profile, now),
    driftRun(profile, now),
    biasRun(profile, now),
    completenessRun(profile, now),
    perChannelAuditRun(profile, now),
    temporalAuditRun(profile, now),
    volumeAuditRun(profile, now),
    driftRateAuditRun(profile, now),
    registerCoverageAuditRun(profile, now),
    recipeFitAuditRun(profile, now),
    attributeStalenessAuditRun(profile, now),
    signalAgreementAuditRun(profile, now),
    secondaryMetricAuditRun(profile, now),
    guardCollisionAuditRun(profile, now),
    freshnessUniformityAuditRun(profile, now),
    attributePairingAuditRun(profile, now),
    guardCoverageAuditRun(profile, now),
  ];
}

export const PROFILE_AUDITOR_COUNT = 21;

/** Aggregate score across the battery. */
export function overallAuditScore(profile: BehaviorProfile, now: number): number {
  const audits = auditProfile(profile, now);
  if (audits.length === 0) return 0;
  return audits.reduce((s, a) => s + a.score, 0) / audits.length;
}

/** All findings flattened, worst first. */
export function worstFindings(profile: BehaviorProfile, now: number, limit: number): readonly { auditorId: string; severity: string; message: string; weight: number }[] {
  return auditProfile(profile, now)
    .flatMap((a) => a.findings.map((f) => ({ auditorId: f.auditorId, severity: f.severity, message: f.message, weight: f.weight })))
    .sort((x, y) => y.weight - x.weight)
    .slice(0, limit);
}
