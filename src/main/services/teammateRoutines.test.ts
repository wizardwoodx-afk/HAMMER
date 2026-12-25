/**
 * Teach-to-Skill, Routines, Handoffs, and Approvals contract: slug and
 * markdown shape (read back through the skills parser), cron matching,
 * once-per-minute routine firing, the handoff lifecycle, attended versus
 * unattended approval expiry, and persistence across instances.
 * Tmp-dir backed; no profile touched.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseSkillMarkdown } from './skills'
import { teammateService, wakeQueue } from './agentSystems'
import {
  cronMatches,
  teachToSkill,
  TeammateRoutines,
  TeammateRoutinesError,
  type Handoff
} from './teammateRoutines'

// The handoff ready-guard and wake read the shared teammate/wake
// singletons through the wiring module (lazy-imported by the service).
// Mock that wiring with temp-root instances — the same pattern the
// teammate tool tests use — so the guard sees a known profile store that
// no other suite touches.
vi.mock('./agentSystems', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'si-teammate-routines-wiring-'))
  const { TeammateService } = await import('./teammateProfile')
  const { WakeQueue } = await import('./wakeQueue')
  return {
    teammateService: new TeammateService({ rootDir: path.join(root, 'teammates') }),
    wakeQueue: new WakeQueue({ rootDir: path.join(root, 'wake-queue') })
  }
})

const START_MS = Date.parse('2026-01-05T12:00:00.000Z')

function makeService(opts?: { approvalTtlMs?: number; startMs?: number; handoffTtlMs?: number }) {
  const dir = mkdtempSync(join(tmpdir(), 'si-teammate-routines-'))
  let current = opts?.startMs ?? START_MS
  const service = new TeammateRoutines({
    rootDir: dir,
    now: () => current,
    ...(opts?.approvalTtlMs !== undefined ? { approvalTtlMs: opts.approvalTtlMs } : {}),
    ...(opts?.handoffTtlMs !== undefined ? { handoffTtlMs: opts.handoffTtlMs } : {})
  })
  return {
    service,
    dir,
    advance(ms: number) {
      current += ms
    },
    nowMs: () => current,
    reopen: () =>
      new TeammateRoutines({
        rootDir: dir,
        now: () => current,
        ...(opts?.approvalTtlMs !== undefined ? { approvalTtlMs: opts.approvalTtlMs } : {}),
        ...(opts?.handoffTtlMs !== undefined ? { handoffTtlMs: opts.handoffTtlMs } : {})
      })
  }
}

const DEMO_STEPS = [
  { action: 'Open the inbox', detail: 'Read the newest messages', tool: 'inbox-tool' },
  { action: 'Write the summary' }
]

describe('teachToSkill', () => {
  it('builds a skill document the skills parser reads back by name and description', () => {
    const skill = teachToSkill({
      name: 'Daily Inbox Summary!',
      steps: DEMO_STEPS,
      when: 'you prepare the morning digest'
    })

    expect(skill.slug).toBe('daily-inbox-summary')
    expect(skill.name).toBe('Daily Inbox Summary!')
    expect(skill.steps).toEqual(DEMO_STEPS)

    const parsed = parseSkillMarkdown(skill.markdown)
    expect(parsed.name).toBe('Daily Inbox Summary!')
    expect(parsed.description).toContain('Use when you prepare the morning digest.')
    expect(parsed.description).toContain('Do not use for unrelated tasks.')
    expect(parsed.body).toContain('# Daily Inbox Summary!')
    expect(parsed.body).toContain('## When to use')
    expect(parsed.body).toContain('## Steps')
    expect(parsed.body).toContain('1. Open the inbox')
    expect(parsed.body).toContain('`inbox-tool`')
    expect(parsed.body).toContain('2. Write the summary')
    expect(parsed.body).toContain('## Notes')
  })

  it('routes on the skill name when no occasion is given', () => {
    const skill = teachToSkill({ name: 'Weekly Report', steps: [{ action: 'Gather figures' }] })
    const parsed = parseSkillMarkdown(skill.markdown)
    expect(parsed.name).toBe('Weekly Report')
    expect(parsed.description).toBe('Use when Weekly Report. Do not use for unrelated tasks.')
  })

  it('slugifies with collapse and trim, falling back when nothing remains', () => {
    expect(teachToSkill({ name: '  Morning   Standup -- Notes!! ', steps: [] }).slug).toBe(
      'morning-standup-notes'
    )
    expect(teachToSkill({ name: 'A  B__C', steps: [] }).slug).toBe('a-b-c')
    expect(teachToSkill({ name: '!!!', steps: [] }).slug).toBe('teammate-skill')
    expect(teachToSkill({ name: 'UPPER Case 123', steps: [] }).slug).toBe('upper-case-123')
  })
})

describe('cronMatches', () => {
  // 2026-01-04 is a Sunday; all dates here are built from local fields.
  const sunday0930 = new Date(2026, 0, 4, 9, 30, 0)

  it('matches wildcards, steps, ranges, stepped ranges, and lists', () => {
    expect(sunday0930.getDay()).toBe(0)
    expect(cronMatches('* * * * *', sunday0930)).toBe(true)
    expect(cronMatches('*/15 * * * *', sunday0930)).toBe(true)
    expect(cronMatches('*/15 * * * *', new Date(2026, 0, 4, 9, 31, 0))).toBe(false)
    expect(cronMatches('30 9-17 * * *', sunday0930)).toBe(true)
    expect(cronMatches('30 10-17 * * *', sunday0930)).toBe(false)
    expect(cronMatches('0-30/15 9 * * *', new Date(2026, 0, 4, 9, 15, 0))).toBe(true)
    expect(cronMatches('0-30/15 9 * * *', new Date(2026, 0, 4, 9, 16, 0))).toBe(false)
    expect(cronMatches('0,30 9 * * *', sunday0930)).toBe(true)
    expect(cronMatches('5,10,30 9 * * *', sunday0930)).toBe(true)
    expect(cronMatches('30 9 4 1 *', sunday0930)).toBe(true)
    expect(cronMatches('30 9 5 1 *', sunday0930)).toBe(false)
    expect(cronMatches('30 9 4 2 *', sunday0930)).toBe(false)
  })

  it('treats both 0 and 7 as Sunday', () => {
    expect(cronMatches('30 9 * * 0', sunday0930)).toBe(true)
    expect(cronMatches('30 9 * * 7', sunday0930)).toBe(true)
    expect(cronMatches('30 9 * * 1', sunday0930)).toBe(false)
    expect(cronMatches('30 9 * * 5-7', sunday0930)).toBe(true)
    expect(cronMatches('30 9 * * 1-5', sunday0930)).toBe(false)
  })

  it('never matches an invalid expression', () => {
    const invalid = [
      '',
      '   ',
      '* * * *',
      '* * * * * *',
      '61 * * * *',
      '* 24 * * *',
      '* * 0 * *',
      '* * * 13 *',
      '* * * * 8',
      '*/0 * * * *',
      '5-2 * * * *',
      'a * * * *',
      '1,,2 * * * *',
      '1- * * * *',
      '*/x * * * *'
    ]
    for (const expr of invalid) {
      expect(cronMatches(expr, sunday0930), expr).toBe(false)
    }
    expect(cronMatches('* * * * *', new Date(Number.NaN))).toBe(false)
  })
})

describe('routines', () => {
  it('validates the cron expression at creation and stores the routine enabled', async () => {
    const { service } = makeService()
    await expect(
      service.createRoutine({
        teammateId: 'teammate-a',
        name: 'Broken schedule',
        trigger: { kind: 'schedule', cron: '61 * * * *', timezone: 'local-time' }
      })
    ).rejects.toThrow(TeammateRoutinesError)
    await expect(
      service.createRoutine({
        teammateId: 'teammate-a',
        name: 'Short schedule',
        trigger: { kind: 'schedule', cron: '* * * *', timezone: 'local-time' }
      })
    ).rejects.toThrow(/Invalid cron/)

    const routine = await service.createRoutine({
      teammateId: 'teammate-a',
      name: 'Every minute check',
      trigger: { kind: 'schedule', cron: '* * * * *', timezone: 'local-time' }
    })
    expect(routine).toMatchObject({
      teammateId: 'teammate-a',
      name: 'Every minute check',
      enabled: true,
      trigger: { kind: 'schedule', cron: '* * * * *', timezone: 'local-time' }
    })
    expect(routine.createdAt).toBe(new Date(START_MS).toISOString())
    expect(await service.listRoutines()).toHaveLength(1)
    expect(await service.listRoutines('teammate-a')).toHaveLength(1)
    expect(await service.listRoutines('teammate-b')).toHaveLength(0)
  })

  it('fires a due routine once per minute, not twice, and not while disabled', async () => {
    const { service } = makeService()
    const everyMinute = await service.createRoutine({
      teammateId: 'teammate-a',
      name: 'Every minute',
      trigger: { kind: 'schedule', cron: '* * * * *', timezone: 'local-time' }
    })
    await service.createRoutine({
      teammateId: 'teammate-a',
      name: 'Later today',
      trigger: { kind: 'schedule', cron: '30 10 * * *', timezone: 'local-time' }
    })
    const manual = await service.createRoutine({
      teammateId: 'teammate-a',
      name: 'On request',
      trigger: { kind: 'manual' }
    })

    const first = new Date(2026, 0, 5, 9, 0, 10)
    const due1 = await service.dueRoutines(first)
    expect(due1.map((r) => r.id)).toEqual([everyMinute.id])
    expect(due1[0]?.lastFiredAt).toBe(first.toISOString())

    // Same minute bucket, later seconds: not due again.
    expect(await service.dueRoutines(new Date(2026, 0, 5, 9, 0, 45))).toEqual([])

    // The next minute fires again.
    const due3 = await service.dueRoutines(new Date(2026, 0, 5, 9, 1, 0))
    expect(due3.map((r) => r.id)).toEqual([everyMinute.id])

    const disabled = await service.setRoutineEnabled(everyMinute.id, false)
    expect(disabled.enabled).toBe(false)
    expect(await service.dueRoutines(new Date(2026, 0, 5, 9, 2, 0))).toEqual([])
    expect(manual.enabled).toBe(true)
    await expect(service.setRoutineEnabled('routine-missing', true)).rejects.toThrow(
      TeammateRoutinesError
    )
  })

  it('teachAndCreateRoutine writes the draft skill and creates its routine', async () => {
    const { service, dir } = makeService()
    const result = await service.teachAndCreateRoutine({
      teammateId: 'teammate-a',
      name: 'Daily Inbox Summary',
      steps: DEMO_STEPS,
      when: 'you prepare the morning digest',
      trigger: { kind: 'schedule', cron: '0 9 * * 1-5', timezone: 'local-time' }
    })
    expect(result.skill.slug).toBe('daily-inbox-summary')
    expect(result.skillPath).toBe(
      join(dir, 'teammate-skills', 'teammate-a', 'daily-inbox-summary', 'SKILL.md')
    )
    expect(readFileSync(result.skillPath, 'utf8')).toBe(result.skill.markdown)
    expect(result.routine).toMatchObject({
      teammateId: 'teammate-a',
      name: 'Daily Inbox Summary',
      trigger: { kind: 'schedule', cron: '0 9 * * 1-5', timezone: 'local-time' }
    })
    expect(await service.listRoutines('teammate-a')).toHaveLength(1)
  })

  it('saveSkillDraft overwrites the same slug for the same teammate only', async () => {
    const { service, dir } = makeService()
    const first = teachToSkill({ name: 'Checklist', steps: [{ action: 'First pass' }] })
    const path1 = await service.saveSkillDraft('teammate-a', first)
    expect(path1).toBe(join(dir, 'teammate-skills', 'teammate-a', 'checklist', 'SKILL.md'))
    expect(readFileSync(path1, 'utf8')).toBe(first.markdown)

    const second = teachToSkill({ name: 'Checklist', steps: [{ action: 'Second pass' }] })
    const path2 = await service.saveSkillDraft('teammate-a', second)
    expect(path2).toBe(path1)
    expect(readFileSync(path2, 'utf8')).toBe(second.markdown)

    const otherPath = await service.saveSkillDraft('teammate-b', first)
    expect(otherPath).toBe(join(dir, 'teammate-skills', 'teammate-b', 'checklist', 'SKILL.md'))
    expect(readFileSync(path1, 'utf8')).toBe(second.markdown)
  })
})

describe('handoffs', () => {
  it('runs pending to accepted to completed and empties the pending list', async () => {
    const { service } = makeService()
    const handoff = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Summarize the overnight notes',
      payload: { count: 3 }
    })
    expect(handoff).toMatchObject({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Summarize the overnight notes',
      payload: { count: 3 },
      status: 'pending'
    })
    expect((await service.pendingHandoffs('teammate-b')).map((h) => h.id)).toEqual([handoff.id])
    expect(await service.pendingHandoffs('teammate-a')).toEqual([])

    const accepted = await service.resolveHandoff(handoff.id, 'accepted')
    expect(accepted.status).toBe('accepted')
    expect(accepted.resolvedAt).toBe(new Date(START_MS).toISOString())
    expect(await service.pendingHandoffs('teammate-b')).toEqual([])

    const completed = await service.resolveHandoff(handoff.id, 'completed')
    expect(completed.status).toBe('completed')
    expect(completed.resolvedAt).toBeDefined()
  })

  it('allows rejection, and throws on invalid transitions from terminal states', async () => {
    const { service } = makeService()
    const done = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'First task'
    })
    await service.resolveHandoff(done.id, 'accepted')
    await expect(service.resolveHandoff(done.id, 'accepted')).rejects.toThrow(
      /Invalid handoff transition/
    )
    await service.resolveHandoff(done.id, 'completed')
    await expect(service.resolveHandoff(done.id, 'rejected')).rejects.toThrow(
      TeammateRoutinesError
    )

    const refused = await service.handoff({
      fromTeammateId: 'teammate-b',
      toTeammateId: 'teammate-a',
      task: 'Second task'
    })
    const rejected = await service.resolveHandoff(refused.id, 'rejected')
    expect(rejected.status).toBe('rejected')
    await expect(service.resolveHandoff(refused.id, 'accepted')).rejects.toThrow(
      TeammateRoutinesError
    )
    await expect(service.resolveHandoff('handoff-missing', 'accepted')).rejects.toThrow(
      TeammateRoutinesError
    )
  })
})

describe('handoff lifecycle sweep', () => {
  it('rejects every pending handoff addressed to a teammate that can no longer act', async () => {
    const { service } = makeService()
    const stuck = await service.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: 'teammate-paused',
      task: 'Stuck task'
    })
    const live = await service.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: 'teammate-live',
      task: 'Live task'
    })
    const done = await service.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: 'teammate-paused',
      task: 'Already done'
    })
    await service.resolveHandoff(done.id, 'completed', 'Handled earlier.')

    const rejected = await service.rejectPendingHandoffs('teammate-paused', 'it is paused')
    expect(rejected.map((h) => h.id)).toEqual([stuck.id])

    const listed = await service.listHandoffs()
    expect(listed.find((h) => h.id === stuck.id)).toMatchObject({
      status: 'rejected',
      resolvedBy: 'system'
    })
    expect(listed.find((h) => h.id === stuck.id)?.result).toContain('paused')
    expect(listed.find((h) => h.id === live.id)?.status).toBe('pending')
    expect(listed.find((h) => h.id === done.id)).toMatchObject({
      status: 'completed',
      result: 'Handled earlier.'
    })
    expect(await service.pendingHandoffs('teammate-paused')).toEqual([])
  })

  it('expires pending handoffs past their TTL and leaves fresh, resolved, and other-teammate records alone', async () => {
    const { service, advance } = makeService({ handoffTtlMs: 60_000 })
    const old = await service.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: 'teammate-b',
      task: 'Old task'
    })
    advance(30_000)
    const done = await service.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: 'teammate-b',
      task: 'Done task'
    })
    await service.resolveHandoff(done.id, 'completed', 'Finished.')
    advance(30_000) // the first is exactly at the TTL; the second is half-way
    const fresh = await service.handoff({
      fromTeammateId: 'teammate-sender',
      toTeammateId: 'teammate-b',
      task: 'Fresh task'
    })

    const expired = await service.expireHandoffs()
    expect(expired.map((h) => h.id)).toEqual([old.id])
    const listed = await service.listHandoffs()
    expect(listed.find((h) => h.id === old.id)).toMatchObject({
      status: 'rejected',
      resolvedBy: 'system'
    })
    expect(listed.find((h) => h.id === old.id)?.result).toMatch(/expired/i)
    expect(listed.find((h) => h.id === done.id)?.status).toBe('completed')
    expect(listed.find((h) => h.id === fresh.id)?.status).toBe('pending')
    expect((await service.pendingHandoffs('teammate-b')).map((h) => h.id)).toEqual([fresh.id])

    // An explicit ttl wins over the constructor default.
    advance(10_000)
    expect((await service.expireHandoffs(5_000)).map((h) => h.id)).toEqual([fresh.id])
  })

  it('validates the handoff TTL and keeps the default when none is given', async () => {
    expect(() => new TeammateRoutines({ approvalTtlMs: 0, handoffTtlMs: -1 })).toThrow(
      /time-to-live/i
    )
    const { service } = makeService()
    const handoff = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Young task'
    })
    expect(await service.expireHandoffs()).toEqual([])
    expect((await service.pendingHandoffs('teammate-b')).map((h) => h.id)).toEqual([handoff.id])
  })
})

describe('handoff replies, ready-guard, and wake', () => {
  it('stores the trimmed reply and the receiving teammate as resolver on completion', async () => {
    const { service } = makeService()
    const handoff = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Summarize the overnight notes'
    })
    const completed = await service.resolveHandoff(
      handoff.id,
      'completed',
      '  Done: three notes summarized.  '
    )
    expect(completed.status).toBe('completed')
    expect(completed.result).toBe('Done: three notes summarized.')
    expect(completed.resolvedBy).toBe('teammate-b')

    const listed = await service.listHandoffs({ teammateId: 'teammate-b' })
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({
      id: handoff.id,
      status: 'completed',
      result: 'Done: three notes summarized.',
      resolvedBy: 'teammate-b'
    })
  })

  it('honours an explicit resolver in both the options-object and positional forms', async () => {
    const { service } = makeService()
    const first = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Check the figures'
    })
    const rejected = await service.resolveHandoff(first.id, 'rejected', {
      result: 'Cannot take this on right now.',
      resolvedBy: 'teammate-b'
    })
    expect(rejected.result).toBe('Cannot take this on right now.')
    expect(rejected.resolvedBy).toBe('teammate-b')

    const second = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Second figures check'
    })
    const completed = await service.resolveHandoff(second.id, 'completed', 'Checked.', 'teammate-c')
    expect(completed.result).toBe('Checked.')
    expect(completed.resolvedBy).toBe('teammate-c')
  })

  it('omits a whitespace-only reply and caps an over-long reply at 8000 chars', async () => {
    const { service } = makeService()
    const first = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'First task'
    })
    const completed = await service.resolveHandoff(first.id, 'completed', '   \n\t  ')
    expect(completed.result).toBeUndefined()
    expect(completed.resolvedBy).toBe('teammate-b')
    const listed = await service.listHandoffs()
    expect(listed.find((h) => h.id === first.id)?.result).toBeUndefined()

    const second = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Long reply task'
    })
    const capped = await service.resolveHandoff(second.id, 'completed', 'x'.repeat(8100))
    expect(capped.result).toHaveLength(8000)
  })

  it('refuses a handoff to a known teammate that is not ready to act, persisting nothing', async () => {
    const { service } = makeService()
    const paused = await teammateService.create({
      name: 'Paused Scout',
      job: 'research supplier leads'
    })
    try {
      await teammateService.pauseTeammate(paused.id)
      await expect(
        service.handoff({
          fromTeammateId: 'teammate-a',
          toTeammateId: paused.id,
          task: 'Please take this on'
        })
      ).rejects.toThrow(TeammateRoutinesError)
      await expect(
        service.handoff({
          fromTeammateId: 'teammate-a',
          toTeammateId: paused.id,
          task: 'Please take this on'
        })
      ).rejects.toThrow(/not ready to act/)
      expect(await service.listHandoffs({ teammateId: paused.id })).toEqual([])
      expect(await service.pendingHandoffs(paused.id)).toEqual([])
    } finally {
      await teammateService.deleteTeammate(paused.id)
    }
  })

  it('still allows a handoff to a teammate id the profile store does not know', async () => {
    const { service } = makeService()
    const handoff = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-never-registered',
      task: 'Ad-hoc task'
    })
    expect(handoff.status).toBe('pending')
    expect(
      (await service.pendingHandoffs('teammate-never-registered')).map((h) => h.id)
    ).toEqual([handoff.id])
  })

  it('refuses the handoff when the teammate roster cannot be read (fail closed)', async () => {
    const { service } = makeService()
    const getSpy = vi
      .spyOn(teammateService, 'get')
      .mockRejectedValueOnce(new Error('profile store unreadable'))
    try {
      await expect(
        service.handoff({
          fromTeammateId: 'teammate-a',
          toTeammateId: 'teammate-might-exist',
          task: 'Do not let this slip through'
        })
      ).rejects.toThrow(/could not be read.*fail closed/i)
    } finally {
      getSpy.mockRestore()
    }
    expect(await service.listHandoffs()).toEqual([])
    expect(await service.pendingHandoffs('teammate-might-exist')).toEqual([])
  })

  it('enqueues a handoff wake for the receiving teammate on create', async () => {
    const { service } = makeService()
    const handoff = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-wake-check',
      task: 'Pick this up when you can',
      taskId: 'task-99'
    })
    expect(handoff.taskId).toBe('task-99')
    const wakes = wakeQueue.peek('teammate-wake-check')
    expect(wakes).toHaveLength(1)
    expect(wakes[0]).toMatchObject({ reason: 'handoff', taskId: 'task-99' })
    expect(wakes[0]?.detail).toContain(handoff.id)
  })

  it('loads a legacy handoff record written before the reply fields existed', async () => {
    const { service, dir } = makeService()
    const legacy = {
      id: 'handoff-legacy',
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Legacy task',
      status: 'completed',
      createdAt: '2026-01-05T12:00:00.000Z',
      resolvedAt: '2026-01-05T12:05:00.000Z'
    }
    const stateDir = join(dir, 'teammate-routines')
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(
      join(stateDir, 'state.json'),
      JSON.stringify({ version: 1, routines: [], handoffs: [legacy], approvals: [] }),
      'utf8'
    )
    const listed = await service.listHandoffs()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({
      id: 'handoff-legacy',
      status: 'completed',
      task: 'Legacy task'
    })
    expect(listed[0]?.result).toBeUndefined()
    expect(listed[0]?.resolvedBy).toBeUndefined()
    expect(listed[0]?.taskId).toBeUndefined()
  })
})

describe('listHandoffs', () => {
  function writeHandoffs(dir: string, handoffs: Handoff[]): void {
    const stateDir = join(dir, 'teammate-routines')
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(
      join(stateDir, 'state.json'),
      JSON.stringify({ version: 1, routines: [], handoffs, approvals: [] }),
      'utf8'
    )
  }

  function handoffEntry(
    id: string,
    createdAt: string,
    fromTeammateId = 'teammate-a',
    toTeammateId = 'teammate-b'
  ): Handoff {
    return { id, fromTeammateId, toTeammateId, task: `Task ${id}`, status: 'pending', createdAt }
  }

  it('returns an empty list when no handoffs exist', async () => {
    const { service } = makeService()
    expect(await service.listHandoffs()).toEqual([])
    expect(await service.listHandoffs({ teammateId: 'teammate-a' })).toEqual([])
    expect(await service.listHandoffs({ limit: 10 })).toEqual([])
  })

  it('sorts ascending by createdAt, then by id for equal times', async () => {
    const { service, dir } = makeService()
    writeHandoffs(dir, [
      handoffEntry('handoff-c', '2026-01-05T12:00:02.000Z'),
      handoffEntry('handoff-b', '2026-01-05T12:00:01.000Z'),
      handoffEntry('handoff-a', '2026-01-05T12:00:01.000Z')
    ])
    expect((await service.listHandoffs()).map((h) => h.id)).toEqual([
      'handoff-a',
      'handoff-b',
      'handoff-c'
    ])
  })

  it('filters by teammate in both directions', async () => {
    const { service, advance } = makeService()
    const first = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'First task'
    })
    advance(1000)
    const second = await service.handoff({
      fromTeammateId: 'teammate-b',
      toTeammateId: 'teammate-c',
      task: 'Second task'
    })
    advance(1000)
    const third = await service.handoff({
      fromTeammateId: 'teammate-c',
      toTeammateId: 'teammate-a',
      task: 'Third task'
    })
    advance(1000)
    const unrelated = await service.handoff({
      fromTeammateId: 'teammate-c',
      toTeammateId: 'teammate-d',
      task: 'Unrelated task'
    })

    expect((await service.listHandoffs({ teammateId: 'teammate-a' })).map((h) => h.id)).toEqual([
      first.id,
      third.id
    ])
    expect((await service.listHandoffs({ teammateId: 'teammate-b' })).map((h) => h.id)).toEqual([
      first.id,
      second.id
    ])
    expect((await service.listHandoffs({ teammateId: 'teammate-c' })).map((h) => h.id)).toEqual([
      second.id,
      third.id,
      unrelated.id
    ])
    expect(await service.listHandoffs({ teammateId: 'teammate-z' })).toEqual([])
    expect((await service.listHandoffs()).map((h) => h.id)).toEqual([
      first.id,
      second.id,
      third.id,
      unrelated.id
    ])
  })

  it('defaults limit to 200 and clamps it to [1, 1000], with non-finite falling back to 200', async () => {
    const { service, dir } = makeService()
    const entries = Array.from({ length: 1005 }, (_, index) =>
      handoffEntry(
        `handoff-${String(index).padStart(4, '0')}`,
        new Date(START_MS + index * 1000).toISOString()
      )
    )
    // Stored reversed so the result cannot merely echo insertion order.
    writeHandoffs(dir, [...entries].reverse())

    expect(await service.listHandoffs()).toHaveLength(200)
    expect((await service.listHandoffs({ limit: 3 })).map((h) => h.id)).toEqual([
      'handoff-0000',
      'handoff-0001',
      'handoff-0002'
    ])
    expect((await service.listHandoffs({ limit: 1 })).map((h) => h.id)).toEqual(['handoff-0000'])
    expect(await service.listHandoffs({ limit: 0 })).toHaveLength(1)
    expect(await service.listHandoffs({ limit: -10 })).toHaveLength(1)
    expect(await service.listHandoffs({ limit: 10000 })).toHaveLength(1000)
    expect(await service.listHandoffs({ limit: Number.NaN })).toHaveLength(200)
    expect(await service.listHandoffs({ limit: Number.POSITIVE_INFINITY })).toHaveLength(200)
    expect(await service.listHandoffs({ limit: Number.NEGATIVE_INFINITY })).toHaveLength(200)
  })
})

describe('approvals', () => {
  it('attended requests never expire and can be decided at any later time', async () => {
    const { service, advance } = makeService()
    const approval = await service.requestApproval({
      teammateId: 'teammate-a',
      action: 'Send the summary out',
      detail: 'Shares the digest with the group'
    })
    expect(approval.status).toBe('pending')
    expect(approval.requestedAt).toBe(new Date(START_MS).toISOString())
    expect(approval.expiresAt).toBeNull()

    advance(2 * 60 * 60 * 1000)
    expect(await service.expireApprovals()).toEqual([])

    const decided = await service.decideApproval(approval.id, 'approved', 'owner')
    expect(decided).toMatchObject({
      status: 'approved',
      decidedBy: 'owner',
      decidedAt: new Date(START_MS + 2 * 60 * 60 * 1000).toISOString()
    })
    await expect(service.decideApproval(approval.id, 'denied', 'owner')).rejects.toThrow(
      TeammateRoutinesError
    )
  })

  it('unattended requests expire after the default 30 minutes', async () => {
    const { service, advance } = makeService()
    const approval = await service.requestApproval({
      teammateId: 'teammate-a',
      action: 'Post the summary',
      detail: 'Runs without anyone watching',
      unattended: true
    })
    expect(approval.expiresAt).not.toBeNull()
    expect(Date.parse(approval.expiresAt!) - Date.parse(approval.requestedAt)).toBe(
      30 * 60 * 1000
    )

    advance(31 * 60 * 1000)
    await expect(service.decideApproval(approval.id, 'approved', 'owner')).rejects.toThrow(
      new TeammateRoutinesError('expired')
    )

    // The late decision marked it expired rather than deciding it.
    const expired = await service.listApprovals('teammate-a', 'expired')
    expect(expired.map((a) => a.id)).toEqual([approval.id])
    expect(expired[0]?.decidedBy).toBeUndefined()
    expect(await service.listApprovals('teammate-a', 'pending')).toEqual([])
  })

  it('sweep expires due approvals once, honours a custom ttl, and leaves attended ones pending', async () => {
    const { service, advance } = makeService({ approvalTtlMs: 1000 })
    const unattended = await service.requestApproval({
      teammateId: 'teammate-a',
      action: 'Post the summary',
      detail: 'Runs without anyone watching',
      unattended: true
    })
    expect(Date.parse(unattended.expiresAt!) - Date.parse(unattended.requestedAt)).toBe(1000)
    const attended = await service.requestApproval({
      teammateId: 'teammate-a',
      action: 'Send the summary out',
      detail: 'Waits for a person'
    })

    advance(2000)
    const swept = await service.expireApprovals()
    expect(swept.map((a) => a.id)).toEqual([unattended.id])
    expect(swept[0]?.status).toBe('expired')
    expect(await service.expireApprovals()).toEqual([])

    const pending = await service.listApprovals('teammate-a', 'pending')
    expect(pending.map((a) => a.id)).toEqual([attended.id])
    await expect(service.decideApproval(unattended.id, 'approved', 'owner')).rejects.toThrow(
      TeammateRoutinesError
    )
  })
})

describe('persistence', () => {
  it('round-trips routines, handoffs, approvals, and the fired-minute mark across instances', async () => {
    const { service, dir, reopen } = makeService()
    const { routine } = await service.teachAndCreateRoutine({
      teammateId: 'teammate-a',
      name: 'Daily Inbox Summary',
      steps: DEMO_STEPS,
      trigger: { kind: 'schedule', cron: '* * * * *', timezone: 'local-time' }
    })
    const handoff = await service.handoff({
      fromTeammateId: 'teammate-a',
      toTeammateId: 'teammate-b',
      task: 'Take the summary task',
      payload: { routineId: routine.id }
    })
    const approval = await service.requestApproval({
      teammateId: 'teammate-b',
      action: 'Send the summary out',
      detail: 'Shares the digest with the group',
      unattended: true
    })
    const firedAt = new Date(2026, 0, 5, 9, 0, 10)
    expect((await service.dueRoutines(firedAt)).map((r) => r.id)).toEqual([routine.id])

    const rawState = JSON.parse(
      readFileSync(join(dir, 'teammate-routines', 'state.json'), 'utf8')
    ) as { version: number; routines: unknown[]; handoffs: unknown[]; approvals: unknown[] }
    expect(rawState.version).toBe(1)
    expect(rawState.routines).toHaveLength(1)
    expect(rawState.handoffs).toHaveLength(1)
    expect(rawState.approvals).toHaveLength(1)

    const fresh = reopen()
    expect(await fresh.listRoutines('teammate-a')).toMatchObject([
      { id: routine.id, lastFiredAt: firedAt.toISOString() }
    ])
    // The fired minute is remembered on disk, not just in memory.
    expect(await fresh.dueRoutines(new Date(2026, 0, 5, 9, 0, 50))).toEqual([])
    expect((await fresh.pendingHandoffs('teammate-b')).map((h) => h.id)).toEqual([handoff.id])
    expect(await fresh.listApprovals('teammate-b', 'pending')).toMatchObject([
      { id: approval.id, expiresAt: approval.expiresAt }
    ])

    const decided = await fresh.decideApproval(approval.id, 'denied', 'owner')
    expect(decided.status).toBe('denied')
    expect(await reopen().listApprovals('teammate-b', 'denied')).toHaveLength(1)
  })
})

describe('concurrent writers', () => {
  it('serializes concurrent creates and handoffs so no update is lost', async () => {
    const { service, reopen } = makeService()
    const other = reopen()
    const [r1, r2, h1] = await Promise.all([
      service.createRoutine({
        teammateId: 'teammate-a',
        name: 'Routine one',
        trigger: { kind: 'manual' }
      }),
      other.createRoutine({
        teammateId: 'teammate-b',
        name: 'Routine two',
        trigger: { kind: 'manual' }
      }),
      service.handoff({ fromTeammateId: 'teammate-a', toTeammateId: 'teammate-b', task: 'Pass it on' })
    ])
    expect(r1.id).toBeTruthy()
    expect(r2.id).toBeTruthy()
    expect(h1.id).toBeTruthy()
    const fresh = reopen()
    expect(await fresh.listRoutines()).toHaveLength(2)
    expect(await fresh.pendingHandoffs('teammate-b')).toHaveLength(1)
  })

  it('fires a due routine at most once across concurrent dueRoutines calls', async () => {
    const { service } = makeService()
    const routine = await service.createRoutine({
      teammateId: 'teammate-a',
      name: 'Every minute',
      trigger: { kind: 'schedule', cron: '* * * * *', timezone: 'local-time' }
    })
    const at = new Date(2026, 0, 5, 9, 0, 10)
    const [first, second] = await Promise.all([service.dueRoutines(at), service.dueRoutines(at)])
    const firedIds = [...first, ...second].map((r) => r.id)
    expect(firedIds).toEqual([routine.id])
  })

  it('refuses a corrupt state file loudly and leaves it unchanged', async () => {
    const { service, dir } = makeService()
    const stateDir = join(dir, 'teammate-routines')
    mkdirSync(stateDir, { recursive: true })
    const stateFile = join(stateDir, 'state.json')
    writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        routines: [{ id: 'r-broken' }],
        handoffs: [],
        approvals: []
      }),
      'utf8'
    )
    const before = readFileSync(stateFile, 'utf8')
    await expect(service.listRoutines()).rejects.toThrow(TeammateRoutinesError)
    await expect(
      service.createRoutine({ teammateId: 'teammate-a', name: 'Nope', trigger: { kind: 'manual' } })
    ).rejects.toThrow(TeammateRoutinesError)
    expect(readFileSync(stateFile, 'utf8')).toBe(before)
  })
})
