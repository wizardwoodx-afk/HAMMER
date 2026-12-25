import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_ATTENDANT_RULES, type AttendantObservation } from '@shared/attendant'
import type { ChatMessage, Task } from '@shared/types'

const paths = vi.hoisted(() => ({ root: '' }))
vi.mock('../paths', () => ({ getPaths: () => paths }))

import { AttendantStore, attendantFile, attendantStore, applyCandidate, emptyProfile } from './store'
import { attendantPromptBlock, attendantViews, promptReadyViews } from './recall'
import { AttendantExtraction, attendantExtraction, MODEL_REVIEW_EVERY } from './extract'

const DAY_MS = 86_400_000
const NOW = Date.parse('2026-06-15T12:00:00.000Z')

let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'si-attendant-'))
  paths.root = root
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

function iso(offsetDays: number): string {
  return new Date(NOW + offsetDays * DAY_MS).toISOString()
}

function taskFixture(id: string, title: string, messages: ChatMessage[] = [], extra: Partial<Task> = {}): Task {
  return {
    id,
    title,
    objective: title,
    mode: 'chat',
    status: 'done',
    permissionMode: 'manual',
    plan: [],
    artifacts: [],
    folders: ['D:\\fake-workspace'],
    messages,
    steps: [],
    createdAt: iso(0),
    updatedAt: iso(0),
    completedAt: iso(0),
    ...extra
  } as unknown as Task
}

function userMessage(id: string, content: string): ChatMessage {
  return { id, role: 'user', content, createdAt: iso(0) }
}

async function disk(): Promise<{ observations: AttendantObservation[] }> {
  return JSON.parse(await fs.readFile(attendantFile(), 'utf8'))
}

describe('attendant rules', () => {
  it('keeps a lone inference out of the prompt until it repeats enough times', async () => {
    const store = new AttendantStore()
    const first = await store.record({
      category: 'domain',
      claim: 'A recurring share of their tasks is about invoices.',
      source: 'inferred',
      evidence: ['task-1']
    }, NOW)
    expect(first.action).toBe('recorded')
    const profile = await store.get()
    expect(attendantViews(profile, NOW)[0]).toMatchObject({ status: 'forming', usable: false })
    expect(attendantPromptBlock(profile, NOW)).toBe('')

    await store.record({ category: 'domain', claim: 'A recurring share of their tasks is about invoices.', source: 'inferred', evidence: ['task-2'] }, NOW)
    const stillShort = await store.get()
    expect(promptReadyViews(stillShort, NOW)).toHaveLength(0)

    const done = await store.record({ category: 'domain', claim: 'A recurring share of their tasks is about invoices.', source: 'inferred', evidence: ['task-3'] }, NOW)
    expect(done.action).toBe('recorded')
    const believed = await store.get()
    expect(believed.observations[0]).toMatchObject({ sightings: 3, source: 'inferred' })
    expect(believed.observations[0].confidence).toBeGreaterThanOrEqual(DEFAULT_ATTENDANT_RULES.minConfidence)
    expect(attendantPromptBlock(believed, NOW)).toContain('invoices')
    expect(attendantPromptBlock(believed, NOW)).toContain('inferred from 3 evidence ids over 3 sightings')
  })

  it('uses something the person said outright on the very next turn', async () => {
    const store = new AttendantStore()
    const outcome = await store.record({
      category: 'preference',
      claim: 'They said: “keep the answers short”.',
      source: 'stated',
      evidence: ['msg-1']
    }, NOW)
    expect(outcome.action).toBe('recorded')
    const profile = await store.get()
    expect(promptReadyViews(profile, NOW)).toHaveLength(1)
    expect(attendantPromptBlock(profile, NOW)).toContain('they said this themselves')
  })

  it('lets a correction replace the old line and keeps the old one marked, not edited', async () => {
    const store = new AttendantStore()
    const prior = await store.record({ category: 'preference', claim: 'They said: “always send me PDFs”.', source: 'stated', evidence: ['msg-1'] }, NOW)
    expect(prior.action).toBe('recorded')
    const corrected = await store.correct(
      prior.action === 'recorded' ? prior.observation.id : 'nope',
      { claim: 'They said: “PDFs are too heavy, use plain text”.', evidence: ['msg-2'] },
    )
    expect(corrected.action).toBe('corrected')
    const profile = await store.get()
    const old = profile.observations.find((obs) => obs.claim.includes('always send me PDFs'))!
    expect(old.supersededById).toBe(corrected.action === 'corrected' ? corrected.observation.id : undefined)
    expect(old.source).toBe('stated')
    const ready = promptReadyViews(profile, NOW)
    expect(ready).toHaveLength(1)
    expect(ready[0].observation.claim).toContain('plain text')
    expect(attendantPromptBlock(profile, NOW)).not.toContain('always send me PDFs')
    expect((await disk()).observations).toHaveLength(2)
  })

  it('drops a stale inference and refuses to write anything without evidence', async () => {
    const store = new AttendantStore()
    const claim = 'Their tasks usually run through git.'
    await store.record({ category: 'habit', claim, source: 'inferred', evidence: ['task-1'] }, Date.parse(iso(-120)))
    await store.record({ category: 'habit', claim, source: 'inferred', evidence: ['task-2'] }, Date.parse(iso(-110)))
    const aged = await store.record({ category: 'habit', claim, source: 'inferred', evidence: ['task-3'] }, Date.parse(iso(-100)))
    expect(aged.action).toBe('recorded')
    const profile = await store.get()
    expect(promptReadyViews(profile, Date.parse(iso(0)))).toHaveLength(0)
    expect(attendantViews(profile, Date.parse(iso(0)))[0]).toMatchObject({ status: 'stale', usable: false })
    // Positive control: the same evidence, seen now, is genuinely usable.
    expect(promptReadyViews(profile, Date.parse(iso(-99)))).toHaveLength(1)

    const empty = await store.record({ category: 'habit', claim: 'They never work on weekends at all.', source: 'inferred', evidence: [] }, NOW)
    expect(empty).toMatchObject({ action: 'rejected' })
    expect((await store.get()).observations).toHaveLength(1)

    const vague = await store.record({ category: 'habit', claim: 'ok', source: 'stated', evidence: ['msg-9'] }, NOW)
    expect(vague.action).toBe('rejected')
  })

  it('never writes a role or a goal from inference alone', async () => {
    const store = new AttendantStore()
    const guessedRole = await store.record({ category: 'role', claim: 'They seem to be a finance manager.', source: 'inferred', evidence: ['task-1', 'task-2', 'task-3'] }, NOW)
    expect(guessedRole).toMatchObject({ action: 'rejected', reason: expect.stringContaining('role') })
    const guessedGoal = await store.record({ category: 'goal', claim: 'They probably want to launch this app soon.', source: 'inferred', evidence: ['task-1'] }, NOW)
    expect(guessedGoal.action).toBe('rejected')
    expect((await store.get()).observations).toHaveLength(0)

    const stated = await store.record({ category: 'role', claim: 'They said they are a nurse.', source: 'stated', evidence: ['msg-3'] }, NOW)
    expect(stated.action).toBe('recorded')
    expect(promptReadyViews(await store.get(), NOW)).toHaveLength(1)
  })

  it('counts a sighting once: replaying the same evidence does not inflate belief', async () => {
    const store = new AttendantStore()
    const candidate = { category: 'domain' as const, claim: 'A recurring share of their tasks is about calendars.', source: 'inferred' as const, evidence: ['task-1'] }
    await store.record(candidate, NOW)
    const replay = await store.record(candidate, NOW)
    expect(replay.action).toBe('seen')
    expect((await store.get()).observations[0]).toMatchObject({ sightings: 1 })
  })

  it('tells the model what it is refusing to act on, and lists the evidence chain it stands on', async () => {
    const store = new AttendantStore()
    await store.record({ category: 'preference', claim: 'They said: “no calls before coffee”.', source: 'stated', evidence: ['msg-1'] }, NOW)
    await store.record({ category: 'domain', claim: 'A recurring share of their tasks is about rosters.', source: 'inferred', evidence: ['task-1'] }, NOW)
    const block = attendantPromptBlock(await store.get(), NOW)
    expect(block).toContain('no calls before coffee')
    expect(block).toContain('they said this themselves')
    expect(block).not.toContain('rosters')
    expect(block).toContain('1 further observation exists but the rules will not let this app act on them yet')
    expect(block).toContain('not a fact file')
  })

  it('persists to its own file and survives a restart', async () => {
    const store = new AttendantStore()
    await store.record({ category: 'preference', claim: 'They said: “no meetings before ten”.', source: 'stated', evidence: ['msg-1'] }, NOW)
    expect(await fs.readFile(attendantFile(), 'utf8')).toContain('no meetings before ten')
    const reopened = await new AttendantStore().get()
    expect(reopened.observations).toHaveLength(1)
    expect(reopened.rules).toEqual(DEFAULT_ATTENDANT_RULES)
    // The note ledger is untouched: two stores, two files.
    expect(await fs.readdir(root)).toEqual(['attendant.json'])
  })

  it('applies the rules in the pure pass too, so no caller can skip them', () => {
    const profile = emptyProfile()
    expect(applyCandidate(profile, { category: 'habit', claim: 'They work late every single night.', source: 'inferred', evidence: [] }).outcome.action).toBe('rejected')
    const applied = applyCandidate(profile, { category: 'habit', claim: 'They work late every single night.', source: 'inferred', evidence: ['task-1'] }, NOW)
    expect(applied.outcome.action).toBe('recorded')
    expect(applied.profile.observations[0].confidence).toBeLessThan(DEFAULT_ATTENDANT_RULES.minConfidence)
  })

  it('switched off, refuses every inferred write but still takes the person at their word', async () => {
    const store = new AttendantStore()
    const updated = await store.setRecording(false)
    expect(updated.recordingEnabled).toBe(false)
    const guessed = await store.record({ category: 'domain', claim: 'A recurring share of their tasks is about ledgers.', source: 'inferred', evidence: ['task-1'] }, NOW)
    expect(guessed).toMatchObject({ action: 'rejected', reason: expect.stringContaining('switched off') })
    const stated = await store.record({ category: 'role', claim: 'They said they are a plumber.', source: 'stated', evidence: ['msg-1'] }, NOW)
    expect(stated.action).toBe('recorded')
    await store.setRecording(true)
    const reopened = await store.record({ category: 'domain', claim: 'A recurring share of their tasks is about ledgers.', source: 'inferred', evidence: ['task-1'] }, NOW)
    expect(reopened.action).toBe('recorded')
  })

  it('clears exactly the rows the surface marks stale, nothing older logic could grab', async () => {
    const store = new AttendantStore()
    const oldStated = await store.record({ category: 'preference', claim: 'They said: “ship it as a PDF”.', source: 'stated', evidence: ['msg-1'] }, Date.parse(iso(-200)))
    expect(oldStated.action).toBe('recorded')
    const fresh = await store.record({ category: 'goal', claim: 'They said they want to launch by June.', source: 'stated', evidence: ['msg-2'] }, NOW)
    expect(fresh.action).toBe('recorded')
    const cleared = await store.clearStale(Date.parse(iso(0)))
    expect(cleared.observations.map((obs) => obs.id)).toEqual([fresh.action === 'recorded' ? fresh.observation.id : 'nope'])
  })
})

describe('attendant extraction from finished tasks', () => {
  it('quotes stated facts and refuses to invent evidence ids', () => {
    const task = taskFixture('task-a', 'Q3 invoice report', [
      userMessage('m1', 'I am a nurse at the children’s hospital, so keep this short.'),
      userMessage('m2', 'We decided to ship the report as a PDF only.'),
      userMessage('m3', "I'm trying to finally get the clinic's books closed by June."),
      userMessage('m4', 'Please always use British spelling in what you write.'),
      userMessage('m5', 'I am a bit tired today, sorry.')
    ])
    const candidates = attendantExtraction.candidates(task)
    const byCategory = (category: string) => candidates.filter((candidate) => candidate.category === category)
    expect(byCategory('role').map((c) => c.claim).join()).toContain('nurse')
    expect(byCategory('role').map((c) => c.claim).join()).not.toContain('tired')
    expect(byCategory('decision')[0].claim).toContain('decided')
    expect(byCategory('goal')).toHaveLength(1)
    expect(byCategory('preference')[0].source).toBe('stated')
    for (const candidate of candidates) {
      expect(candidate.evidence.length).toBeGreaterThan(0)
      if (candidate.source === 'stated') expect(task.messages.some((message) => message.id === candidate.evidence[0])).toBe(true)
    }
  })

  it('builds an inferred pattern across three finished tasks and then believes it', async () => {
    const extraction = new AttendantExtraction()
    const store = new AttendantStore()
    const first = extraction.candidates(taskFixture('t1', 'Invoice reconciliation sheet', [], { artifacts: [{ id: 'art1', kind: 'spreadsheet' } as never] }))
    expect(first.some((candidate) => candidate.source === 'inferred')).toBe(true)
    await store.recordAll(first, NOW)
    expect(promptReadyViews(await store.get(), NOW)).toHaveLength(0)
    const second = extraction.candidates(taskFixture('t2', 'Invoice reconciliation sheet', []))
    await store.recordAll(second, NOW)
    expect(promptReadyViews(await store.get(), NOW)).toHaveLength(0)
    const third = extraction.candidates(taskFixture('t3', 'Invoice reconciliation summary', []))
    const summary = await store.recordAll(third, NOW)
    expect(summary.recorded).toBeGreaterThan(0)
    const ready = promptReadyViews(await store.get(), NOW)
    expect(ready).toHaveLength(1)
    expect(attendantPromptBlock(await store.get(), NOW)).toContain('reconciliation')
  })

  it('only accepts model proposals whose evidence exists in the task', () => {
    const task = taskFixture('t-model', 'Weekly standup notes', [userMessage('m1', 'I am a teacher.')])
    const parsed = attendantExtraction.parseModelCandidates(task, JSON.stringify({
      observations: [
        { category: 'habit', claim: 'They review notes every Monday.', source: 'inferred', evidence: ['m1'] },
        { category: 'role', claim: 'They are a headmaster.', source: 'inferred', evidence: ['task-model'] },
        { category: 'preference', claim: 'They like long emails.', source: 'stated', evidence: ['made-up-id'] },
        { category: 'domain', claim: 'No evidence at all.', source: 'inferred', evidence: [] }
      ]
    }))
    expect(parsed.candidates).toHaveLength(1)
    expect(parsed.candidates[0].claim).toContain('Monday')
    expect(parsed.rejected.map((item) => item.reason).join(' ')).toContain('evidence id that exists')
  })

  it('ignores tasks that are not finished and never throws on a broken file', async () => {
    const extraction = new AttendantExtraction()
    const running = await extraction.processTask(taskFixture('t-running', 'Invoice reconciliation', [], { status: 'running' as never }), NOW)
    expect(running.recorded).toBe(0)
    await fs.writeFile(attendantFile(), '{ not json')
    const store = new AttendantStore()
    expect(await store.getQuietly()).toBeNull()
    expect(attendantPromptBlock(null, NOW)).toBe('')
  })

  it('a finished task drives processTask all the way into the store on disk', async () => {
    await attendantStore.clearAll()
    const extraction = new AttendantExtraction()
    const summary = await extraction.processTask(
      taskFixture('t-live', 'Invoice reconciliation report', [
        userMessage('m1', 'I am a nurse at the children’s hospital, so keep this short.')
      ]),
      NOW
    )
    expect(summary.recorded).toBeGreaterThan(0)
    const profile = await attendantStore.get()
    const stated = profile.observations.find((obs) => obs.category === 'role')
    expect(stated).toBeDefined()
    expect(stated?.source).toBe('stated')
    expect(stated?.evidence).toEqual(['m1'])
    expect(stated?.sightings).toBe(1)
    expect(stated?.confidence).toBeGreaterThanOrEqual(DEFAULT_ATTENDANT_RULES.minConfidence)
    const inferred = profile.observations.find((obs) => obs.category === 'domain')
    expect(inferred?.source).toBe('inferred')
    expect(inferred?.sightings).toBe(1)
    expect(inferred?.confidence).toBeLessThan(DEFAULT_ATTENDANT_RULES.minConfidence)
    expect((await disk()).observations).toHaveLength(profile.observations.length)
    await attendantStore.clearAll()
  })

  it('switched off, the finished-task pass writes nothing, stated lines included', async () => {
    await attendantStore.setRecording(false)
    try {
      const extraction = new AttendantExtraction()
      const summary = await extraction.processTask(
        taskFixture('t-off', 'Invoice reconciliation sheet', [userMessage('m1', 'I am a nurse at the children’s hospital.')]),
        NOW
      )
      expect(summary.recorded).toBe(0)
      expect((await attendantStore.get()).observations).toHaveLength(0)
    } finally {
      await attendantStore.setRecording(true)
    }
  })
})

describe('attendant model review pass', () => {
  it('lands a model proposal as inferred and not yet usable, whatever source the model claimed', async () => {
    await attendantStore.clearAll()
    const extraction = new AttendantExtraction()
    extraction.finishedSinceReview = MODEL_REVIEW_EVERY - 1
    const task = taskFixture('t-prompt', 'Standup summary', [userMessage('m1', 'Summarise the standup as a table.')])
    let builtPrompt = ''
    const summary = await extraction.reviewFinishedTask(
      task,
      async (prompt) => {
        builtPrompt = prompt
        return JSON.stringify({
          observations: [
            { category: 'preference', claim: 'They read answers as tables, not prose.', source: 'stated', evidence: ['m1'] }
          ]
        })
      },
      NOW
    )
    expect(summary.ran).toBe(true)
    expect(summary.recorded).toBe(1)
    // The review is only ever handed ids that exist in this task.
    expect(builtPrompt).toContain('m1')
    expect(builtPrompt).toContain('Standup summary')
    const observation = (await attendantStore.get()).observations.find((obs) => obs.category === 'preference')
    expect(observation?.source).toBe('inferred')
    expect(observation?.sightings).toBe(1)
    expect(observation?.confidence).toBeLessThan(DEFAULT_ATTENDANT_RULES.minConfidence)
    await attendantStore.clearAll()
  })

  it('refuses role and goal from the model even when it claims the person said them', async () => {
    await attendantStore.clearAll()
    const extraction = new AttendantExtraction()
    extraction.finishedSinceReview = MODEL_REVIEW_EVERY - 1
    const task = taskFixture('t-refuse', 'Ward rota clean-up', [userMessage('m1', 'Sort the ward rota please.')])
    const summary = await extraction.reviewFinishedTask(
      task,
      async () =>
        JSON.stringify({
          observations: [
            { category: 'role', claim: 'They are a ward nurse at the city hospital.', source: 'stated', evidence: ['m1'] },
            { category: 'goal', claim: 'They want to leave shift work behind.', source: 'inferred', evidence: ['t-refuse'] }
          ]
        }),
      NOW
    )
    expect(summary.ran).toBe(true)
    expect(summary.recorded).toBe(0)
    expect(summary.rejected).toBe(2)
    expect(summary.reasons.join(' ')).toContain('role is only ever written')
    const profile = await attendantStore.get()
    expect(profile.observations.filter((obs) => obs.category === 'role' || obs.category === 'goal')).toHaveLength(0)
  })

  it('drops a model candidate that names an evidence id the task does not have', async () => {
    await attendantStore.clearAll()
    const extraction = new AttendantExtraction()
    extraction.finishedSinceReview = MODEL_REVIEW_EVERY - 1
    const task = taskFixture('t-fake', 'Invoice reconciliation sheet', [userMessage('m1', 'Reconcile the invoices.')])
    const summary = await extraction.reviewFinishedTask(
      task,
      async () =>
        JSON.stringify({
          observations: [
            { category: 'habit', claim: 'They open every invoice report before nine.', source: 'inferred', evidence: ['ghost-message-9'] }
          ]
        }),
      NOW
    )
    expect(summary.ran).toBe(true)
    expect(summary.recorded).toBe(0)
    expect(summary.rejected).toBe(1)
    expect(summary.reasons.join(' ')).toContain('evidence id that exists')
    expect((await attendantStore.get()).observations.filter((obs) => obs.category === 'habit')).toHaveLength(0)
  })

  it('with recording switched off the model pass spends no call and writes nothing', async () => {
    await attendantStore.clearAll()
    await attendantStore.setRecording(false)
    try {
      const extraction = new AttendantExtraction()
      extraction.finishedSinceReview = MODEL_REVIEW_EVERY - 1
      let calls = 0
      const summary = await extraction.reviewFinishedTask(
        taskFixture('t-off-model', 'Invoice reconciliation sheet', [userMessage('m1', 'Reconcile the invoices.')]),
        async () => {
          calls += 1
          return JSON.stringify({
            observations: [{ category: 'habit', claim: 'Their tasks lean on spreadsheets daily.', source: 'inferred', evidence: ['t-off-model'] }]
          })
        },
        NOW
      )
      expect(summary.ran).toBe(false)
      expect(summary.skipped).toBe('recording off')
      expect(calls).toBe(0)
      expect((await attendantStore.get()).observations).toHaveLength(0)
    } finally {
      await attendantStore.setRecording(true)
    }
  })

  it('the cadence holds: two finished tasks cost no model call, the third pays one', async () => {
    await attendantStore.clearAll()
    const extraction = new AttendantExtraction()
    const task = taskFixture('t-cadence', 'Invoice reconciliation sheet', [userMessage('m1', 'Reconcile the invoices.')])
    let calls = 0
    const runner = async (): Promise<string> => {
      calls += 1
      return '{"observations":[]}'
    }
    const first = await extraction.reviewFinishedTask(task, runner, NOW)
    const second = await extraction.reviewFinishedTask(task, runner, NOW)
    expect(first.skipped).toBe('cadence')
    expect(second.skipped).toBe('cadence')
    const third = await extraction.reviewFinishedTask(task, runner, NOW)
    expect(third.ran).toBe(true)
    expect(calls).toBe(1)
    expect(extraction.finishedSinceReview).toBe(0)
    await attendantStore.clearAll()
  })
})
