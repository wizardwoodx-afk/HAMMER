import { RtGatewayFallbackPolicy_SPEC, rtGatewayFallbackMeta } from './rt-gateway-fallback.js';
import { RtKeyNeverLogPolicy_SPEC, rtKeyNeverLogMeta } from './rt-key-never-log.js';
import { RtStoreBufferedPolicy_SPEC, rtStoreBufferedMeta } from './rt-store-buffered.js';
import { RtToolBlastCapPolicy_SPEC, rtToolBlastCapMeta } from './rt-tool-blast-cap.js';
import { RtHeartbeatQuietPolicy_SPEC, rtHeartbeatQuietMeta } from './rt-heartbeat-quiet.js';
import { RtProviderRankCostPolicy_SPEC, rtProviderRankCostMeta } from './rt-provider-rank-cost.js';

export const RuntimePoliciesRegistry: Readonly<Record<string, { readonly spec: unknown; readonly meta: { readonly key: string; readonly family: string; readonly module: string; readonly version: number } }>> = {
  'rt-gateway-fallback': { spec: RtGatewayFallbackPolicy_SPEC, meta: rtGatewayFallbackMeta },
  'rt-key-never-log': { spec: RtKeyNeverLogPolicy_SPEC, meta: rtKeyNeverLogMeta },
  'rt-store-buffered': { spec: RtStoreBufferedPolicy_SPEC, meta: rtStoreBufferedMeta },
  'rt-tool-blast-cap': { spec: RtToolBlastCapPolicy_SPEC, meta: rtToolBlastCapMeta },
  'rt-heartbeat-quiet': { spec: RtHeartbeatQuietPolicy_SPEC, meta: rtHeartbeatQuietMeta },
  'rt-provider-rank-cost': { spec: RtProviderRankCostPolicy_SPEC, meta: rtProviderRankCostMeta },
};

export function runtimePoliciesKeys(): readonly string[] {
  return Object.keys(RuntimePoliciesRegistry).sort();
}

export function runtimePoliciesCount(): number {
  return Object.keys(RuntimePoliciesRegistry).length;
}
