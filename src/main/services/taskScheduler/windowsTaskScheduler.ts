import { powerMonitor } from 'electron'

/**
 * Windows Task Scheduler integration — SURVIVING surface only.
 *
 * The OS-level registration half of the original module
 * (registerSchedule / unregisterSchedule / isRegistered /
 * cronToSchtasksArgs / getExecutableCommand) had zero production callers:
 * schedules run through the in-app node-cron Scheduler, and registering
 * them with schtasks as well would double-fire every job. That dead
 * surface was archived verbatim to
 * `D:\SELFIMPULSE\archive\dead-code-2026-12-11\...\windowsTaskScheduler.ts`
 * (per the move-don't-delete constitution) instead of being silently
 * kept as a trap for the next reader.
 *
 * What remains is the one live caller path: `executeJobDirectly`
 * (the `--run-job` headless entry) asks for a readiness notice before
 * running, and honesty matters there — unknown system state reports
 * not-ready instead of the old always-true fake gate.
 */
export class WindowsTaskSchedulerService {
  checkSystemExecutionReadiness(): { ready: boolean; reason?: string } {
    try {
      const idleState = powerMonitor.getSystemIdleState(1)
      const onBattery = powerMonitor.isOnBatteryPower()

      // Gating disclosure: if locked or user is actively engaged
      if (idleState === 'locked') {
        return { ready: true, reason: 'System locked; background task executing headlessly.' }
      }

      if (onBattery) {
        return { ready: true, reason: 'Device running on battery; executing with minimal throttle.' }
      }

      return { ready: true }
    } catch {
      /* Unknown is not ready: report honestly instead of the old
       * always-true fake gate. (The one caller only logs the reason.) */
      return { ready: false, reason: 'Could not determine system power/idle state.' }
    }
  }
}

export const windowsTaskScheduler = new WindowsTaskSchedulerService()
