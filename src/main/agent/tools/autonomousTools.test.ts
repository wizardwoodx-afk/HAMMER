import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  autonomousScheduleRoutineTool,
  autonomousTriggerEventTool,
  autonomousListRoutinesTool,
  autonomousCancelRoutineTool
} from './autonomousTools'
import { selfImpulseAutonomousEngine } from '../../services/autonomousEngine'
import type { ToolContext } from './types'

describe('autonomousTools', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('autonomous_schedule_routine registers routine with triggers', async () => {
    vi.spyOn(selfImpulseAutonomousEngine, 'scheduleRoutine').mockResolvedValue({
      id: 'routine_test_123',
      name: 'Continuous Health Check',
      cronOrInterval: 'every 30m',
      intervalMinutes: 30,
      taskObjective: 'Run test suite',
      mode: 'cowork',
      subAgent: 'research',
      triggerType: 'schedule',
      enabled: true,
      nextRun: new Date().toISOString(),
      createdAt: new Date().toISOString()
    })

    const res = await autonomousScheduleRoutineTool.execute(
      {
        name: 'Continuous Health Check',
        intervalMinutes: 30,
        taskObjective: 'Run test suite',
        mode: 'cowork'
      },
      { taskId: 't1', workspace: 'D:/test' } as unknown as ToolContext
    )

    expect(res.content).toContain('Scheduled 24/7 Autonomous Routine')
    expect(res.content).toContain('Continuous Health Check')
  })

  it('autonomous_trigger_event dispatches event and returns triggered routines', async () => {
    vi.spyOn(selfImpulseAutonomousEngine, 'triggerEvent').mockResolvedValue([
      {
        id: 'routine_1',
        name: 'Post-Commit Static Analysis',
        cronOrInterval: 'hook',
        intervalMinutes: 0,
        taskObjective: 'Run linter',
        mode: 'cowork',
        subAgent: 'verify',
        enabled: true,
        nextRun: new Date().toISOString(),
        createdAt: new Date().toISOString()
      }
    ])

    const res = await autonomousTriggerEventTool.execute(
      {
        eventName: 'git_commit',
        vector: 'hook'
      },
      {} as unknown as ToolContext
    )

    expect(res.content).toContain('Dispatched event "git_commit"')
    expect(res.content).toContain('Post-Commit Static Analysis')
  })

  it('autonomous_list_routines returns active routines formatted', async () => {
    vi.spyOn(selfImpulseAutonomousEngine, 'listRoutines').mockResolvedValue([
      {
        id: 'routine_abc',
        name: 'Nightly Review',
        cronOrInterval: 'every 60m',
        intervalMinutes: 60,
        taskObjective: 'Review PRs',
        mode: 'cowork',
        subAgent: 'verify',
        enabled: true,
        nextRun: new Date().toISOString(),
        createdAt: new Date().toISOString()
      }
    ])

    const res = await autonomousListRoutinesTool.execute({}, {} as unknown as ToolContext)
    expect(res.content).toContain('Active 24/7 Autonomous Routines (1)')
    expect(res.content).toContain('Nightly Review')
  })

  it('autonomous_cancel_routine cancels routine', async () => {
    vi.spyOn(selfImpulseAutonomousEngine, 'cancelRoutine').mockResolvedValue(true)

    const res = await autonomousCancelRoutineTool.execute({ id: 'routine_abc' }, {} as unknown as ToolContext)
    expect(res.content).toContain('Successfully cancelled routine routine_abc')
  })
})
