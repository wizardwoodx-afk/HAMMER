/**
 * TelemetryCollectorsX Registry
 *
 * Registry for the telemetryCollectorsX expansion family.
 *
 */

import { TelLoopCyclesAdapter_SPEC, telLoopCyclesMeta } from './tel-loop-cycles';
import { TelGatewayLatencyAdapter_SPEC, telGatewayLatencyMeta } from './tel-gateway-latency';
import { TelToolSuccessAdapter_SPEC, telToolSuccessMeta } from './tel-tool-success';
import { TelMemoryGrowthAdapter_SPEC, telMemoryGrowthMeta } from './tel-memory-growth';
import { TelHeartbeatHealthAdapter_SPEC, telHeartbeatHealthMeta } from './tel-heartbeat-health';
import { TelDevicePresenceAdapter_SPEC, telDevicePresenceMeta } from './tel-device-presence';
import { TelCaptureVolumeAdapter_SPEC, telCaptureVolumeMeta } from './tel-capture-volume';
import { TelPursuitVelocityAdapter_SPEC, telPursuitVelocityMeta } from './tel-pursuit-velocity';
import { TelAssayOutcomesAdapter_SPEC, telAssayOutcomesMeta } from './tel-assay-outcomes';
import { TelUserCorrectionsAdapter_SPEC, telUserCorrectionsMeta } from './tel-user-corrections';

export const TelemetryCollectorsXRegistry: Readonly<Record<string, { readonly spec: unknown; readonly meta: { readonly key: string; readonly family: string; readonly module: string; readonly version: number } }>> = {
  'tel-loop-cycles': { spec: TelLoopCyclesAdapter_SPEC, meta: telLoopCyclesMeta },
  'tel-gateway-latency': { spec: TelGatewayLatencyAdapter_SPEC, meta: telGatewayLatencyMeta },
  'tel-tool-success': { spec: TelToolSuccessAdapter_SPEC, meta: telToolSuccessMeta },
  'tel-memory-growth': { spec: TelMemoryGrowthAdapter_SPEC, meta: telMemoryGrowthMeta },
  'tel-heartbeat-health': { spec: TelHeartbeatHealthAdapter_SPEC, meta: telHeartbeatHealthMeta },
  'tel-device-presence': { spec: TelDevicePresenceAdapter_SPEC, meta: telDevicePresenceMeta },
  'tel-capture-volume': { spec: TelCaptureVolumeAdapter_SPEC, meta: telCaptureVolumeMeta },
  'tel-pursuit-velocity': { spec: TelPursuitVelocityAdapter_SPEC, meta: telPursuitVelocityMeta },
  'tel-assay-outcomes': { spec: TelAssayOutcomesAdapter_SPEC, meta: telAssayOutcomesMeta },
  'tel-user-corrections': { spec: TelUserCorrectionsAdapter_SPEC, meta: telUserCorrectionsMeta },
};

export function telemetryCollectorsXKeys(): readonly string[] {
  return Object.keys(TelemetryCollectorsXRegistry).sort();
}

export function telemetryCollectorsXCount(): number {
  return Object.keys(TelemetryCollectorsXRegistry).length;
}
