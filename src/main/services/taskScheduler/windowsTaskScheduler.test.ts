import { describe, expect, it } from 'vitest'
import { WindowsTaskSchedulerService } from './windowsTaskScheduler'

/* The OS-registration half (cronToSchtasksArgs etc.) was archived as dead
 * code — see windowsTaskScheduler.ts header. Its tests went with it. */

describe('WindowsTaskSchedulerService', () => {
  it('reports not-ready honestly when system state is unavailable', () => {
    /* In the test env powerMonitor is unusable; the old implementation
     * caught that and still returned ready:true — a fake gate. Unknown
     * state must report not-ready with a reason. */
    const service = new WindowsTaskSchedulerService()
    const readiness = service.checkSystemExecutionReadiness()
    expect(readiness.ready).toBe(false)
    expect(readiness.reason).toMatch(/Could not determine/)
  })
})
