import { IPC } from '@shared/ipc'
import { SELFIMPULSE_ENTERPRISE_IPC } from '@shared/selfimpulseCowork/ipc'

/**
 * IPC channels the main process deliberately registers without a preload
 * bridge method.
 *
 * Every `ipcMain.handle` door is otherwise reachable from the renderer through
 * exactly one fixed method in `src/preload/index.ts`; a registration with no
 * bridge method is either dead surface or a door that was forgotten. This map
 * is the explicit third answer: the door exists for the main-process subsystem
 * and its tests, and giving it to the renderer is a deliberate, reviewed
 * change (add the bridge method, then remove the entry here).
 *
 * `ipcReachability.test.ts` enforces both directions: every registered channel
 * is preload-reachable or listed here, and every entry here is still a real,
 * unreachable registration.
 */
export const INTERNAL_IPC_CHANNELS: Readonly<Record<string, string>> = {
  /* Enterprise mission control: the subsystem is driven in-process today and
   * the renderer has no Mission Control surface for these doors yet. */
  [SELFIMPULSE_ENTERPRISE_IPC.missionStart]: 'Enterprise mission control has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.missionPlan]: 'Enterprise mission control has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.missionCancel]: 'Enterprise mission control has no renderer surface yet.',

  /* Enterprise governance: policy and approval decisions stay in main until a
   * Mission Control pane exists that can present them with their evidence. */
  [SELFIMPULSE_ENTERPRISE_IPC.policyList]: 'Enterprise governance has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.policySimulate]: 'Enterprise governance has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.approvalListPending]: 'Enterprise governance has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.approvalResolve]: 'Enterprise governance has no renderer surface yet.',

  /* Enterprise audit ledger: read/verify/export are compliance operations the
   * audit pane will own; today they are reachable in-process only. */
  [SELFIMPULSE_ENTERPRISE_IPC.auditQuery]: 'Enterprise audit has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.auditVerifyChain]: 'Enterprise audit has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.auditExportSiem]: 'Enterprise audit has no renderer surface yet.',

  /* Enterprise kill switch: an emergency control with no UI yet. Exposing it
   * needs a confirmation surface, not just a bridge method. */
  [SELFIMPULSE_ENTERPRISE_IPC.killSwitchState]: 'Enterprise kill switch has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.killSwitchEngage]: 'Enterprise kill switch has no renderer surface yet.',
  [SELFIMPULSE_ENTERPRISE_IPC.killSwitchRelease]: 'Enterprise kill switch has no renderer surface yet.',

  [SELFIMPULSE_ENTERPRISE_IPC.blackboardList]: 'Enterprise blackboard has no renderer surface yet.',

  /* Active Self is the proactive hub's internal state machine; the renderer
   * reads the hub through the `proactive*` and `proactiveLoop*` methods. */
  [IPC.proactiveActiveSelfState]: 'Active Self state is read through the proactive hub surface.',
  [IPC.proactiveActiveSelfSlowTide]: 'Slow-tide runs are driven by the proactive hub, not the renderer.'
}
