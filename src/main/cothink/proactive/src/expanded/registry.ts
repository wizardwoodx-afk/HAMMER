/**
 * ProactiveCadencePolicies Registry
 *
 * Registry for the proactiveCadencePolicies expansion family.
 *
 */

import { CadenceMorningPushPolicy_SPEC, cadenceMorningPushMeta } from './cadence-morning-push';
import { CadencePostMeetingPolicy_SPEC, cadencePostMeetingMeta } from './cadence-post-meeting';
import { CadenceLowEnergyHushPolicy_SPEC, cadenceLowEnergyHushMeta } from './cadence-low-energy-hush';
import { CadenceStreakProtectPolicy_SPEC, cadenceStreakProtectMeta } from './cadence-streak-protect';
import { CadenceQuietRespectPolicy_SPEC, cadenceQuietRespectMeta } from './cadence-quiet-respect';
import { CadenceBatchDigestPolicy_SPEC, cadenceBatchDigestMeta } from './cadence-batch-digest';

export const ProactiveCadencePoliciesRegistry: Readonly<Record<string, { readonly spec: unknown; readonly meta: { readonly key: string; readonly family: string; readonly module: string; readonly version: number } }>> = {
  'cadence-morning-push': { spec: CadenceMorningPushPolicy_SPEC, meta: cadenceMorningPushMeta },
  'cadence-post-meeting': { spec: CadencePostMeetingPolicy_SPEC, meta: cadencePostMeetingMeta },
  'cadence-low-energy-hush': { spec: CadenceLowEnergyHushPolicy_SPEC, meta: cadenceLowEnergyHushMeta },
  'cadence-streak-protect': { spec: CadenceStreakProtectPolicy_SPEC, meta: cadenceStreakProtectMeta },
  'cadence-quiet-respect': { spec: CadenceQuietRespectPolicy_SPEC, meta: cadenceQuietRespectMeta },
  'cadence-batch-digest': { spec: CadenceBatchDigestPolicy_SPEC, meta: cadenceBatchDigestMeta },
};

export function proactiveCadencePoliciesKeys(): readonly string[] {
  return Object.keys(ProactiveCadencePoliciesRegistry).sort();
}

export function proactiveCadencePoliciesCount(): number {
  return Object.keys(ProactiveCadencePoliciesRegistry).length;
}
