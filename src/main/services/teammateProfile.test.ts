/**
 * Teammate contract: profile creation and primary demotion, own vs shared
 * memory separation, correcting and forgetting facts, primary resolution
 * for facts recorded without an owner, worklog entries, the memory digest
 * and profile markdown renderings, deletion keeping shared facts, and
 * persistence across instances. Tmp-dir backed; no profile touched.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveEngine } from '@shared/engines'
import { defaultTeammateAvatar } from '@shared/types'
import { EngineImmutableError } from '../engines/policy'
import {
  TeammateError,
  TeammateLifecycleError,
  TeammateService,
  assertTeammatePatchEngineUnchanged,
  isTeammateReadyToAct,
  teammateCanTransition
} from './teammateProfile'

function makeService(): { service: TeammateService; dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'si-teammate-'))
  return {
    service: new TeammateService({ rootDir: dir }),
    dir,
    file: join(dir, 'teammates', 'teammates.json')
  }
}

describe('create and primary demotion', () => {
  it('creates a teammate with trimmed fields and defaults instructions to empty', async () => {
    const { service } = makeService()

    const profile = await service.create({ name: '  Wren  ', job: '  Research assistant ' })
    expect(profile).toMatchObject({
      name: 'Wren',
      job: 'Research assistant',
      instructions: '',
      isPrimary: false
    })
    expect(profile.id).toBeTruthy()
    expect(profile.createdAt).toBeTruthy()
    expect(profile.updatedAt).toBe(profile.createdAt)

    await expect(service.get(profile.id)).resolves.toMatchObject({ id: profile.id, name: 'Wren' })
    await expect(service.get('teammate_missing')).resolves.toBeNull()
    await expect(service.primary()).resolves.toBeNull()
  })

  it('rejects an empty name or job', async () => {
    const { service } = makeService()
    await expect(service.create({ name: '   ', job: 'Research' })).rejects.toBeInstanceOf(
      TeammateError
    )
    await expect(service.create({ name: 'Wren', job: '' })).rejects.toThrow(/job/)
    expect(await service.list()).toHaveLength(0)
  })

  it('demotes the previous primary when a new primary is created or set', async () => {
    const { service } = makeService()
    const first = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      instructions: 'Be concise.',
      isPrimary: true
    })
    const second = await service.create({
      name: 'Milo',
      job: 'Planner',
      isPrimary: true
    })

    expect(second.isPrimary).toBe(true)
    await expect(service.get(first.id)).resolves.toMatchObject({ isPrimary: false })
    await expect(service.primary()).resolves.toMatchObject({ id: second.id, name: 'Milo' })
    expect(await service.list()).toHaveLength(2)

    const promoted = await service.setPrimary(first.id)
    expect(promoted.isPrimary).toBe(true)
    await expect(service.get(second.id)).resolves.toMatchObject({ isPrimary: false })
    await expect(service.primary()).resolves.toMatchObject({ id: first.id })

    await expect(service.setPrimary('teammate_missing')).rejects.toThrow(/No Teammate/)
  })

  it('rename, setJob, and updateInstructions update fields and bump updatedAt', async () => {
    const { service } = makeService()
    const profile = await service.create({ name: 'Wren', job: 'Research assistant' })

    const renamed = await service.rename(profile.id, 'Wren the Second')
    expect(renamed.name).toBe('Wren the Second')
    expect(renamed.updatedAt >= profile.updatedAt).toBe(true)

    const rejobbed = await service.setJob(profile.id, 'Planner')
    expect(rejobbed.job).toBe('Planner')
    expect(rejobbed.updatedAt >= renamed.updatedAt).toBe(true)

    const instructed = await service.updateInstructions(profile.id, 'Always cite sources.')
    expect(instructed.instructions).toBe('Always cite sources.')

    const cleared = await service.updateInstructions(profile.id, '')
    expect(cleared.instructions).toBe('')

    await expect(service.rename(profile.id, '  ')).rejects.toThrow(/name cannot be empty/)
    await expect(service.setJob('teammate_missing', 'Planner')).rejects.toThrow(/No Teammate/)
  })
})

describe('remember and recall', () => {
  it('separates a teammate own facts from shared facts, in chronological order', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })
    const milo = await service.create({ name: 'Milo', job: 'Planner' })

    const ownFirst = await service.remember({
      teammateId: wren.id,
      kind: 'preference',
      text: 'Prefers concise answers'
    })
    const shared = await service.remember({
      teammateId: null,
      kind: 'fact',
      text: "The person's timezone is UTC+1"
    })
    const ownSecond = await service.remember({
      teammateId: wren.id,
      kind: 'rule',
      text: 'Never send a draft without asking first',
      source: 'routine'
    })
    const milosOwn = await service.remember({
      teammateId: milo.id,
      kind: 'fact',
      text: 'Milo tracks the weekly plan'
    })

    expect(ownFirst).toMatchObject({ teammateId: wren.id, kind: 'preference', source: 'chat' })
    expect(shared.teammateId).toBeNull()
    expect(ownSecond).toMatchObject({ kind: 'rule', source: 'routine' })

    const wrenRecalled = await service.recall(wren.id)
    expect(wrenRecalled.map((fact) => fact.id)).toEqual([ownFirst.id, shared.id, ownSecond.id])

    const miloRecalled = await service.recall(milo.id)
    expect(miloRecalled.map((fact) => fact.id)).toEqual([shared.id, milosOwn.id])

    const sharedOnly = await service.recallShared()
    expect(sharedOnly.map((fact) => fact.id)).toEqual([shared.id])
  })

  it('validates the teammate, kind, and text of a remembered fact', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })

    await expect(
      service.remember({ teammateId: 'teammate_missing', kind: 'fact', text: 'A fact' })
    ).rejects.toThrow(/No Teammate/)
    await expect(
      service.remember({ teammateId: wren.id, kind: 'fact', text: '   ' })
    ).rejects.toThrow(/needs text/)
    await expect(service.recall('teammate_missing')).rejects.toThrow(/No Teammate/)
  })

  it('resolves an omitted teammateId to the primary teammate', async () => {
    const { service } = makeService()

    await expect(service.remember({ kind: 'fact', text: 'An ownerless fact' })).rejects.toThrow(
      /primary/
    )

    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })
    const fact = await service.remember({ kind: 'preference', text: 'Likes short summaries' })
    expect(fact.teammateId).toBe(wren.id)
    expect((await service.recall(wren.id)).map((entry) => entry.id)).toEqual([fact.id])
    expect(await service.recallShared()).toHaveLength(0)
  })

  it('keeps an explicit null teammateId shared even when a primary exists', async () => {
    const { service } = makeService()
    await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })

    const fact = await service.remember({
      teammateId: null,
      kind: 'fact',
      text: "The person's name is Sam"
    })
    expect(fact.teammateId).toBeNull()
    expect((await service.recallShared()).map((entry) => entry.id)).toEqual([fact.id])
  })
})

describe('correct and forget', () => {
  it('corrects a fact text in place and forgets a fact exactly once', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })
    const fact = await service.remember({
      teammateId: wren.id,
      kind: 'preference',
      text: 'Prefers long reports'
    })

    const corrected = await service.correctFact(fact.id, 'Prefers one-page reports')
    expect(corrected).toMatchObject({
      id: fact.id,
      teammateId: wren.id,
      kind: 'preference',
      text: 'Prefers one-page reports'
    })
    expect(corrected.updatedAt >= fact.updatedAt).toBe(true)
    expect((await service.recall(wren.id))[0]!.text).toBe('Prefers one-page reports')

    await expect(service.correctFact(fact.id, '   ')).rejects.toThrow(/needs text/)
    await expect(service.correctFact('fact_missing', 'Anything')).rejects.toThrow(/No Teammate fact/)

    await expect(service.forgetFact(fact.id)).resolves.toBe(true)
    expect(await service.recall(wren.id)).toHaveLength(0)
    await expect(service.forgetFact(fact.id)).resolves.toBe(false)
  })
})

describe('worklog and digests', () => {
  it('logs work as a system worklog fact on the teammate', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })

    const entry = await service.logWork(wren.id, 'Summarised the weekly planning notes')
    expect(entry).toMatchObject({
      teammateId: wren.id,
      kind: 'worklog',
      source: 'system',
      text: 'Summarised the weekly planning notes'
    })

    await expect(service.logWork('teammate_missing', 'Did a thing')).rejects.toThrow(/No Teammate/)
    await expect(service.logWork(wren.id, '  ')).rejects.toThrow(/needs text/)
  })

  it('renders a digest grouped by kind with labelled own and shared sections', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })
    await service.remember({
      teammateId: wren.id,
      kind: 'rule',
      text: 'Never send a draft without asking first'
    })
    await service.remember({
      teammateId: wren.id,
      kind: 'preference',
      text: 'Prefers concise answers'
    })
    await service.remember({
      teammateId: null,
      kind: 'fact',
      text: "The person's timezone is UTC+1"
    })
    await service.logWork(wren.id, 'Summarised the weekly planning notes')

    const digest = await service.renderMemoryDigest(wren.id)
    expect(digest).toContain('What I remember')
    expect(digest).toContain("This teammate's own memory")
    expect(digest).toContain('Shared memory')
    expect(digest).toContain('Rules')
    expect(digest).toContain('Never send a draft without asking first')
    expect(digest).toContain('Preferences')
    expect(digest).toContain('Prefers concise answers')
    expect(digest).toContain('Facts')
    expect(digest).toContain("The person's timezone is UTC+1")
    expect(digest).toContain('Recent work')
    expect(digest).toContain('Summarised the weekly planning notes')
    // Groups appear in display order: rules before preferences before work.
    expect(digest.indexOf('Never send a draft')).toBeLessThan(digest.indexOf('Prefers concise'))
    expect(digest.indexOf('Prefers concise')).toBeLessThan(
      digest.indexOf('Summarised the weekly planning notes')
    )
  })

  it('caps recent work in the digest at the last ten entries', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })
    for (let index = 1; index <= 12; index += 1) {
      await service.logWork(wren.id, `Work item ${index}`)
    }

    const digest = await service.renderMemoryDigest(wren.id)
    expect(digest).not.toContain('Work item 1\n')
    expect(digest).not.toContain('Work item 2')
    expect(digest).toContain('Work item 3')
    expect(digest).toContain('Work item 12')
    // All twelve entries are still in memory; only the digest is capped.
    expect(await service.recall(wren.id)).toHaveLength(12)
  })

  it('renders a profile markdown document with job, instructions, and memory', async () => {
    const { service } = makeService()
    const wren = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      instructions: 'Always cite sources.',
      isPrimary: true
    })
    await service.remember({
      teammateId: wren.id,
      kind: 'rule',
      text: 'Never send a draft without asking first'
    })

    const markdown = await service.renderProfileMarkdown(wren.id)
    expect(markdown.startsWith('# Wren')).toBe(true)
    expect(markdown).toContain('## Job')
    expect(markdown).toContain('Research assistant')
    expect(markdown).toContain('## Instructions')
    expect(markdown).toContain('Always cite sources.')
    expect(markdown).toContain('## Memory')
    expect(markdown).toContain('Never send a draft without asking first')

    await expect(service.renderProfileMarkdown('teammate_missing')).rejects.toThrow(/No Teammate/)
    await expect(service.renderMemoryDigest('teammate_missing')).rejects.toThrow(/No Teammate/)
  })
})

describe('delete and persistence', () => {
  it('deletes a teammate and its own facts but keeps shared facts', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })
    const milo = await service.create({ name: 'Milo', job: 'Planner' })
    await service.remember({
      teammateId: wren.id,
      kind: 'preference',
      text: 'Prefers concise answers'
    })
    const shared = await service.remember({
      teammateId: null,
      kind: 'fact',
      text: "The person's name is Sam"
    })

    await expect(service.deleteTeammate(wren.id)).resolves.toBe(true)
    await expect(service.get(wren.id)).resolves.toBeNull()
    await expect(service.primary()).resolves.toBeNull()
    await expect(service.deleteTeammate(wren.id)).resolves.toBe(false)

    // The shared fact survives for the remaining teammate.
    expect((await service.recallShared()).map((fact) => fact.id)).toEqual([shared.id])
    expect((await service.recall(milo.id)).map((fact) => fact.id)).toEqual([shared.id])
    expect(await service.list()).toHaveLength(1)
  })

  it('persists profiles and facts across instances on the same root', async () => {
    const { service, dir, file } = makeService()
    const wren = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      instructions: 'Always cite sources.',
      isPrimary: true
    })
    const own = await service.remember({
      teammateId: wren.id,
      kind: 'rule',
      text: 'Never send a draft without asking first'
    })
    const shared = await service.remember({
      teammateId: null,
      kind: 'fact',
      text: "The person's timezone is UTC+1"
    })
    await service.logWork(wren.id, 'Summarised the weekly planning notes')

    const raw = JSON.parse(readFileSync(file, 'utf8')) as { version: number }
    expect(raw.version).toBe(1)

    const reopened = new TeammateService({ rootDir: dir })
    await expect(reopened.list()).resolves.toHaveLength(1)
    await expect(reopened.get(wren.id)).resolves.toMatchObject({
      name: 'Wren',
      job: 'Research assistant',
      instructions: 'Always cite sources.',
      isPrimary: true
    })
    await expect(reopened.primary()).resolves.toMatchObject({ id: wren.id })

    const recalled = await reopened.recall(wren.id)
    expect(recalled.map((fact) => fact.id)).toContain(own.id)
    expect(recalled.map((fact) => fact.id)).toContain(shared.id)
    expect(recalled).toHaveLength(3)
    expect((await reopened.recallShared()).map((fact) => fact.id)).toEqual([shared.id])

    const digest = await reopened.renderMemoryDigest(wren.id)
    expect(digest).toContain('Never send a draft without asking first')
    expect(digest).toContain('Summarised the weekly planning notes')
  })

  it('starts empty on a fresh root and writes the file on first mutation', async () => {
    const { service, file } = makeService()
    expect(await service.list()).toEqual([])
    expect(await service.primary()).toBeNull()
    expect(await service.recallShared()).toEqual([])

    await service.create({ name: 'Wren', job: 'Research assistant' })
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      teammates: { name: string }[]
      facts: unknown[]
    }
    expect(raw.teammates.map((teammate) => teammate.name)).toEqual(['Wren'])
    expect(raw.facts).toEqual([])
  })
})

describe('renderPromptContext', () => {
  it('renders the primary teammate compactly from its own plus shared facts', async () => {
    const { service } = makeService()
    const wren = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      instructions: 'Always cite sources.',
      isPrimary: true
    })
    const milo = await service.create({ name: 'Milo', job: 'Planner' })
    await service.remember({
      teammateId: wren.id,
      kind: 'rule',
      text: 'Never send a draft without asking first'
    })
    await service.remember({
      teammateId: wren.id,
      kind: 'preference',
      text: 'Prefers concise answers'
    })
    await service.remember({
      teammateId: null,
      kind: 'fact',
      text: "The person's timezone is UTC+1"
    })
    await service.remember({
      teammateId: milo.id,
      kind: 'fact',
      text: 'Milo tracks the weekly plan'
    })
    await service.logWork(wren.id, 'Summarised the weekly planning notes')

    const context = await service.renderPromptContext()
    expect(context).toContain('[Teammate: Wren — Research assistant]')
    expect(context).toContain('Instructions: Always cite sources.')
    expect(context).toContain('Rules: Never send a draft without asking first')
    expect(context).toContain('Preferences: Prefers concise answers')
    expect(context).toContain("Facts: The person's timezone is UTC+1")
    // Another teammate's own facts and the worklog stay out of the prompt.
    expect(context).not.toContain('Milo tracks the weekly plan')
    expect(context).not.toContain('Summarised the weekly planning notes')

    // Empty instructions are omitted, not rendered as an empty line.
    await service.updateInstructions(wren.id, '')
    expect(await service.renderPromptContext()).not.toContain('Instructions:')
  })

  it('bounds the prompt context to maxChars with a trailing truncation marker', async () => {
    const { service } = makeService()
    const wren = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      instructions: 'Always cite sources.',
      isPrimary: true
    })
    await service.remember({
      teammateId: wren.id,
      kind: 'fact',
      text: `A very long fact ${'described at length '.repeat(20)}`
    })

    const context = await service.renderPromptContext(120)
    expect(context.length).toBeLessThanOrEqual(120)
    expect(context.endsWith('… [truncated]')).toBe(true)
    expect(context).toContain('[Teammate: Wren — Research assistant]')

    // Under the bound there is no marker.
    const full = await service.renderPromptContext(1500)
    expect(full.length).toBeLessThanOrEqual(1500)
    expect(full).not.toContain('[truncated]')
  })

  it('returns an empty string when no teammate is primary', async () => {
    const { service } = makeService()
    expect(await service.renderPromptContext()).toBe('')

    await service.create({ name: 'Wren', job: 'Research assistant' })
    expect(await service.renderPromptContext()).toBe('')
  })
})

describe('semantically corrupt stores', () => {
  function writeStore(file: string, value: unknown): void {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify(value), 'utf8')
  }

  const profile = (id: string, isPrimary: boolean) => ({
    id,
    name: `Mate ${id}`,
    job: 'Helper',
    instructions: '',
    isPrimary,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  })

  it('refuses a store with two primaries instead of picking one silently', async () => {
    const { service, file } = makeService()
    writeStore(file, {
      version: 1,
      teammates: [profile('mate-a', true), profile('mate-b', true)],
      facts: []
    })
    const before = readFileSync(file, 'utf8')
    await expect(service.primary()).rejects.toThrow(TeammateError)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('refuses a store with duplicate teammate ids or orphan facts', async () => {
    const dup = makeService()
    writeStore(dup.file, {
      version: 1,
      teammates: [profile('mate-a', true), profile('mate-a', false)],
      facts: []
    })
    await expect(dup.service.list()).rejects.toThrow(TeammateError)

    const orphan = makeService()
    writeStore(orphan.file, {
      version: 1,
      teammates: [profile('mate-a', true)],
      facts: [
        {
          id: 'fact-orphan',
          teammateId: 'ghost',
          kind: 'fact',
          text: 'Belongs to nobody',
          source: 'chat',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      ]
    })
    await expect(orphan.service.list()).rejects.toThrow(TeammateError)
  })
})

describe('lifecycle and hiring proposals', () => {
  it('walks proposed → preparing → ready → paused → ready, gating canAct and prompt context', async () => {
    const { service } = makeService()
    const proposed = await service.proposeTeammate({
      name: 'Wren',
      job: 'Research assistant',
      proposedBy: 'coordinator'
    })
    expect(proposed).toMatchObject({
      status: 'proposed',
      isPrimary: false,
      proposedBy: 'coordinator',
      proposalDecidedBy: null,
      reportsTo: null
    })
    await expect(service.canAct(proposed.id)).resolves.toBe(false)

    const preparing = await service.approveProposal(proposed.id, 'sam')
    expect(preparing).toMatchObject({ status: 'preparing', proposalDecidedBy: 'sam' })
    await expect(service.canAct(proposed.id)).resolves.toBe(false)

    const ready = await service.markReady(preparing.id)
    expect(ready.status).toBe('ready')
    await expect(service.canAct(ready.id)).resolves.toBe(true)
    await expect(service.setPrimary(ready.id)).resolves.toMatchObject({ isPrimary: true })
    await service.remember({ teammateId: ready.id, kind: 'fact', text: 'Likes short summaries' })
    expect(await service.renderPromptContext()).toContain('[Teammate: Wren')

    const paused = await service.pauseTeammate(ready.id)
    expect(paused.status).toBe('paused')
    await expect(service.canAct(ready.id)).resolves.toBe(false)
    // A paused primary cannot act, so it contributes no prompt context.
    expect(await service.renderPromptContext()).toBe('')
    // Its primary flag is retained while paused; resume restores context.
    expect(paused.isPrimary).toBe(true)

    const resumed = await service.resumeTeammate(ready.id)
    expect(resumed.status).toBe('ready')
    await expect(service.canAct(ready.id)).resolves.toBe(true)
    expect(await service.renderPromptContext()).toContain('[Teammate: Wren')
  })

  it('rejects a proposal into a terminal state that freezes configuration', async () => {
    const { service } = makeService()
    const proposed = await service.proposeTeammate({ name: 'Milo', job: 'Planner' })

    const rejected = await service.rejectProposal(proposed.id, 'sam', 'not needed')
    expect(rejected).toMatchObject({ status: 'rejected', proposalDecidedBy: 'sam' })
    await expect(service.canAct(proposed.id)).resolves.toBe(false)

    const revisions = await service.listRevisions(proposed.id)
    expect(revisions.at(-1)).toMatchObject({ author: 'sam', note: 'not needed' })
    expect(revisions.at(-1)!.changedFields).toContain('status')

    await expect(service.approveProposal(proposed.id, 'sam')).rejects.toBeInstanceOf(
      TeammateLifecycleError
    )
    await expect(service.rename(proposed.id, 'Milo the Second')).rejects.toBeInstanceOf(
      TeammateLifecycleError
    )
  })

  it('throws typed errors for illegal transitions and missing approvers', async () => {
    const { service } = makeService()
    const proposed = await service.proposeTeammate({ name: 'Wren', job: 'Research' })
    await expect(service.markReady(proposed.id)).rejects.toBeInstanceOf(TeammateLifecycleError)
    await expect(service.markReady(proposed.id)).rejects.toThrow(/Cannot mark ready/)
    await expect(service.pauseTeammate(proposed.id)).rejects.toThrow(/Cannot pause/)
    await expect(service.resumeTeammate(proposed.id)).rejects.toThrow(/Cannot resume/)
    await expect(service.approveProposal(proposed.id, '   ')).rejects.toThrow(/approver/)
    await expect(service.rejectProposal(proposed.id, '')).rejects.toThrow(/rejecter/)

    const ready = await service.create({ name: 'Milo', job: 'Planner' })
    await expect(service.approveProposal(ready.id, 'sam')).rejects.toBeInstanceOf(
      TeammateLifecycleError
    )
    await expect(service.resumeTeammate(ready.id)).rejects.toThrow(/Cannot resume/)
    await expect(service.rejectProposal(ready.id, 'sam')).rejects.toThrow(/Cannot reject/)

    const terminated = await service.terminateTeammate(ready.id)
    expect(terminated.status).toBe('terminated')
    await expect(service.pauseTeammate(ready.id)).rejects.toBeInstanceOf(TeammateLifecycleError)
    await expect(service.terminateTeammate(ready.id)).rejects.toThrow(/terminated/)
    await expect(service.rename(ready.id, 'Nobody')).rejects.toThrow(/can no longer be changed/)

    expect(teammateCanTransition('proposed', 'preparing')).toBe(true)
    expect(teammateCanTransition('proposed', 'ready')).toBe(false)
    expect(teammateCanTransition('terminated', 'ready')).toBe(false)
    expect(isTeammateReadyToAct({ status: 'ready' })).toBe(true)
    expect(isTeammateReadyToAct({ status: 'paused' })).toBe(false)
    expect(isTeammateReadyToAct(null)).toBe(false)
    await expect(service.canAct('teammate_missing')).resolves.toBe(false)
  })

  it('terminating a primary demotes it, and a directly created teammate stays ready', async () => {
    const { service } = makeService()
    const wren = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      isPrimary: true
    })
    // Direct creation keeps the historical ready-to-act behaviour.
    expect(wren.status).toBe('ready')
    await expect(service.canAct(wren.id)).resolves.toBe(true)

    const terminated = await service.terminateTeammate(wren.id)
    expect(terminated).toMatchObject({ status: 'terminated', isPrimary: false })
    await expect(service.primary()).resolves.toBeNull()
    await expect(service.canAct(wren.id)).resolves.toBe(false)
  })

  it('only a ready teammate may become primary; demotion is revisioned', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research', isPrimary: true })
    const proposed = await service.proposeTeammate({ name: 'Milo', job: 'Planner' })

    await expect(service.setPrimary(proposed.id)).rejects.toBeInstanceOf(TeammateLifecycleError)
    await service.approveProposal(proposed.id, 'sam')
    await expect(service.setPrimary(proposed.id)).rejects.toThrow(/ready/)

    await service.markReady(proposed.id)
    await service.setPrimary(proposed.id)
    await expect(service.get(wren.id)).resolves.toMatchObject({ isPrimary: false })
    const wrenRevisions = await service.listRevisions(wren.id)
    expect(wrenRevisions.at(-1)!.changedFields).toEqual(['isPrimary'])
  })

  it('loads a pre-lifecycle store as ready, and refuses unknown statuses and cycles', async () => {
    const { service, file } = makeService()
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        teammates: [
          {
            id: 'mate-a',
            name: 'Mate A',
            job: 'Helper',
            instructions: '',
            isPrimary: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z'
          }
        ],
        facts: []
      }),
      'utf8'
    )
    await expect(service.get('mate-a')).resolves.toMatchObject({
      status: 'ready',
      reportsTo: null,
      proposedBy: null,
      proposalDecidedBy: null
    })
    await expect(service.canAct('mate-a')).resolves.toBe(true)

    const bogus = makeService()
    mkdirSync(join(bogus.file, '..'), { recursive: true })
    writeFileSync(
      bogus.file,
      JSON.stringify({
        version: 1,
        teammates: [
          {
            id: 'mate-a',
            name: 'Mate A',
            job: 'Helper',
            instructions: '',
            isPrimary: false,
            status: 'bogus',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z'
          }
        ],
        facts: []
      }),
      'utf8'
    )
    await expect(bogus.service.list()).rejects.toThrow(TeammateError)

    const cyclic = makeService()
    mkdirSync(join(cyclic.file, '..'), { recursive: true })
    const entry = (id: string, reportsTo: string) => ({
      id,
      name: `Mate ${id}`,
      job: 'Helper',
      instructions: '',
      isPrimary: false,
      status: 'ready',
      reportsTo,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    writeFileSync(
      cyclic.file,
      JSON.stringify({
        version: 1,
        teammates: [entry('mate-a', 'mate-b'), entry('mate-b', 'mate-a')],
        facts: []
      }),
      'utf8'
    )
    await expect(cyclic.service.list()).rejects.toThrow(/cycle/)
  })
})

describe('organisation reporting', () => {
  it('sets, lists, and chains managers nearest-first', async () => {
    const { service } = makeService()
    const ada = await service.create({ name: 'Ada', job: 'Director' })
    const ben = await service.create({ name: 'Ben', job: 'Lead', reportsTo: ada.id })
    const cid = await service.create({ name: 'Cid', job: 'Maker' })
    await service.setReportsTo(cid.id, ben.id)

    expect(ben.reportsTo).toBe(ada.id)
    expect((await service.listReports(ada.id)).map((entry) => entry.id)).toEqual([ben.id])
    expect((await service.listReports(ben.id)).map((entry) => entry.id)).toEqual([cid.id])
    expect((await service.chainOfCommand(cid.id)).map((entry) => entry.name)).toEqual([
      'Ben',
      'Ada'
    ])
    expect(await service.chainOfCommand(ada.id)).toEqual([])

    const cleared = await service.setReportsTo(cid.id, null)
    expect(cleared.reportsTo).toBeNull()
    expect(await service.chainOfCommand(cid.id)).toEqual([])
  })

  it('refuses self-reports, unknown managers, and reporting cycles', async () => {
    const { service } = makeService()
    const ada = await service.create({ name: 'Ada', job: 'Director' })
    const ben = await service.create({ name: 'Ben', job: 'Lead', reportsTo: ada.id })
    const cid = await service.create({ name: 'Cid', job: 'Maker', reportsTo: ben.id })

    await expect(service.setReportsTo(ada.id, ada.id)).rejects.toThrow(/itself/)
    await expect(service.setReportsTo(ada.id, cid.id)).rejects.toThrow(/cycle/)
    await expect(service.setReportsTo(ada.id, 'teammate_missing')).rejects.toThrow(/No Teammate/)
    await expect(
      service.create({ name: 'Dee', job: 'Maker', reportsTo: 'teammate_missing' })
    ).rejects.toThrow(/manager/)
    await expect(service.listReports('teammate_missing')).rejects.toThrow(/No Teammate/)
    await expect(service.chainOfCommand('teammate_missing')).rejects.toThrow(/No Teammate/)

    // Failed attempts leave the chain untouched.
    expect((await service.chainOfCommand(cid.id)).map((entry) => entry.name)).toEqual([
      'Ben',
      'Ada'
    ])
  })

  it('clears a deleted manager from its reports, revisioned', async () => {
    const { service } = makeService()
    const ada = await service.create({ name: 'Ada', job: 'Director' })
    const ben = await service.create({ name: 'Ben', job: 'Lead', reportsTo: ada.id })

    await expect(service.deleteTeammate(ada.id)).resolves.toBe(true)
    await expect(service.get(ben.id)).resolves.toMatchObject({ reportsTo: null })
    const benRevisions = await service.listRevisions(ben.id)
    expect(benRevisions.at(-1)!.changedFields).toEqual(['reportsTo'])
    await expect(service.listRevisions(ada.id)).rejects.toThrow(/No Teammate/)
  })
})

describe('configuration revisions', () => {
  it('appends an immutable prior-config revision for every mutation', async () => {
    const { service, dir } = makeService()
    const wren = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      isPrimary: true,
      author: 'sam'
    })

    const baseline = await service.listRevisions(wren.id)
    expect(baseline).toHaveLength(1)
    expect(baseline[0]).toMatchObject({ seq: 1, author: 'sam', changedFields: ['created'] })
    expect(baseline[0]!.priorConfig).toMatchObject({ name: 'Wren', job: 'Research assistant' })

    await service.rename(wren.id, 'Wren the Second', 'alex')
    await service.setJob(wren.id, 'Planner', 'alex')

    const revisions = await service.listRevisions(wren.id)
    expect(revisions.map((revision) => revision.seq)).toEqual([1, 2, 3])
    expect(revisions[1]).toMatchObject({ author: 'alex', changedFields: ['name'] })
    expect(revisions[1]!.priorConfig.name).toBe('Wren')
    expect(revisions[2]).toMatchObject({ author: 'alex', changedFields: ['job'] })
    expect(revisions[2]!.priorConfig).toMatchObject({ name: 'Wren the Second', job: 'Research assistant' })

    // Returned revisions are copies: tampering cannot rewrite history.
    revisions[1]!.priorConfig.name = 'Hacked'
    revisions[1]!.changedFields.push('status')
    const relisted = await service.listRevisions(wren.id)
    expect(relisted[1]!.priorConfig.name).toBe('Wren')
    expect(relisted[1]!.changedFields).toEqual(['name'])

    const reopened = new TeammateService({ rootDir: dir })
    expect(await reopened.listRevisions(wren.id)).toHaveLength(3)
  })

  it('restores a prior configuration by minting a new revision, never rewriting', async () => {
    const { service } = makeService()
    const wren = await service.create({
      name: 'Wren',
      job: 'Research assistant',
      isPrimary: true
    })
    await service.rename(wren.id, 'Wren the Second', 'alex')
    await service.setJob(wren.id, 'Planner', 'alex')

    const restored = await service.restoreRevision(wren.id, 2, 'sam')
    // Revision 2's prior config predates both the rename and the rejob.
    expect(restored).toMatchObject({ name: 'Wren', job: 'Research assistant' })

    const revisions = await service.listRevisions(wren.id)
    expect(revisions.map((revision) => revision.seq)).toEqual([1, 2, 3, 4])
    expect(revisions[3]).toMatchObject({ author: 'sam' })
    expect(revisions[3]!.changedFields).toEqual(['name', 'job'])
    expect(revisions[3]!.priorConfig).toMatchObject({ name: 'Wren the Second', job: 'Planner' })
    expect(revisions[3]!.note).toContain('revision 2')
    // History before the restore is byte-identical in content.
    expect(revisions[1]!.priorConfig.name).toBe('Wren')
    expect(revisions[2]!.priorConfig.job).toBe('Research assistant')

    await expect(service.restoreRevision(wren.id, 99, 'sam')).rejects.toThrow(/No revision 99/)
    await expect(service.restoreRevision(wren.id, 0, 'sam')).rejects.toThrow(/Invalid revision/)
    await expect(service.restoreRevision(wren.id, 2, '  ')).rejects.toThrow(/author/)
    await expect(service.listRevisions('teammate_missing')).rejects.toThrow(/No Teammate/)
  })

  it('restoring a primary configuration demotes the current primary', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research', isPrimary: true })
    const milo = await service.create({ name: 'Milo', job: 'Planner' })
    await service.setPrimary(milo.id)

    const restored = await service.restoreRevision(wren.id, 1, 'sam')
    expect(restored.isPrimary).toBe(true)
    await expect(service.get(milo.id)).resolves.toMatchObject({ isPrimary: false })
    const miloRevisions = await service.listRevisions(milo.id)
    expect(miloRevisions.at(-1)!.changedFields).toEqual(['isPrimary'])
  })

  it('refuses restores that would cycle, resurrect primacy while not ready, or thaw a terminal teammate', async () => {
    const { service } = makeService()
    const ada = await service.create({ name: 'Ada', job: 'Director' })
    const ben = await service.create({ name: 'Ben', job: 'Lead', reportsTo: ada.id })
    await service.rename(ben.id, 'Ben the Second')
    const renameRevision = (await service.listRevisions(ben.id)).find((revision) =>
      revision.changedFields.includes('name')
    )!
    await service.setReportsTo(ben.id, null)
    await service.setReportsTo(ada.id, ben.id)
    // Ben's rename snapshot says Ben reported to Ada; restoring it now
    // would close the cycle Ada → Ben → Ada.
    await expect(service.restoreRevision(ben.id, renameRevision.seq, 'sam')).rejects.toThrow(
      /cycle/
    )
    await expect(service.get(ben.id)).resolves.toMatchObject({ reportsTo: null })

    const wren = await service.create({ name: 'Wren', job: 'Research', isPrimary: true })
    await service.pauseTeammate(wren.id)
    await expect(service.restoreRevision(wren.id, 1, 'sam')).rejects.toThrow(/ready/)

    const milo = await service.create({ name: 'Milo', job: 'Planner' })
    await service.terminateTeammate(milo.id)
    await expect(service.restoreRevision(milo.id, 1, 'sam')).rejects.toBeInstanceOf(
      TeammateLifecycleError
    )
  })
})

describe('workload counts', () => {
  it('derives per-teammate own-fact counts, excluding shared facts', async () => {
    const { service } = makeService()
    const wren = await service.create({ name: 'Wren', job: 'Research assistant', isPrimary: true })
    const milo = await service.create({ name: 'Milo', job: 'Planner' })
    await service.remember({ teammateId: wren.id, kind: 'preference', text: 'Prefers concise' })
    await service.remember({ teammateId: wren.id, kind: 'rule', text: 'Ask before sending' })
    await service.remember({ teammateId: null, kind: 'fact', text: 'Shared timezone' })
    await service.logWork(wren.id, 'First piece of work')
    const lastWork = await service.logWork(wren.id, 'Second piece of work')
    await service.remember({ teammateId: milo.id, kind: 'fact', text: 'Milo tracks the plan' })
    await service.logWork(milo.id, 'Planned the week')

    const wrenCounts = await service.workloadCounts(wren.id)
    expect(wrenCounts).toEqual([
      {
        teammateId: wren.id,
        totalFacts: 4,
        byKind: { preference: 1, rule: 1, fact: 0, worklog: 2 },
        latestWorklogAt: lastWork.createdAt
      }
    ])

    const all = await service.workloadCounts()
    expect(all.map((entry) => entry.teammateId)).toEqual([wren.id, milo.id])
    expect(all[1]).toMatchObject({ totalFacts: 2, byKind: { fact: 1, worklog: 1 } })

    await expect(service.workloadCounts('teammate_missing')).rejects.toThrow(/No Teammate/)
  })
})

describe('engine binding', () => {
  it('defaults to personal, stores an explicit engine, and refuses unknown ones', async () => {
    const { service } = makeService()
    const plain = await service.create({ name: 'Wren', job: 'Research' })
    expect(plain.engineId).toBe('personal')

    const work = await service.create({ name: 'Milo', job: 'Planner', engineId: 'work' })
    expect(work.engineId).toBe('work')

    await expect(
      service.create({ name: 'Bad', job: 'Helper', engineId: 'enterprise' as never })
    ).rejects.toBeInstanceOf(TeammateError)
  })

  it('keeps the engine through every mutation, including a revision restore', async () => {
    const { service } = makeService()
    const profile = await service.create({ name: 'Wren', job: 'Research', engineId: 'work' })
    const renamed = await service.rename(profile.id, 'Wren II')
    expect(renamed.engineId).toBe('work')
    const rejobbed = await service.setJob(profile.id, 'Analyst')
    expect(rejobbed.engineId).toBe('work')

    const revisions = await service.listRevisions(profile.id)
    const restored = await service.restoreRevision(profile.id, revisions[0].seq, 'admin')
    expect(restored.engineId).toBe('work')
    expect(restored.name).toBe('Wren')
  })

  it('treats a pre-engine record as personal and an unknown engine as corrupt', async () => {
    const legacy = makeService()
    mkdirSync(join(legacy.file, '..'), { recursive: true })
    writeFileSync(
      legacy.file,
      JSON.stringify({
        version: 1,
        teammates: [
          {
            id: 'mate_old',
            name: 'Old',
            job: 'Helper',
            instructions: '',
            isPrimary: false,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z'
          }
        ],
        facts: []
      }),
      'utf8'
    )
    expect((await legacy.service.list())[0].engineId).toBe('personal')

    const corrupt = makeService()
    mkdirSync(join(corrupt.file, '..'), { recursive: true })
    writeFileSync(
      corrupt.file,
      JSON.stringify({
        version: 1,
        teammates: [
          {
            id: 'mate_bad',
            name: 'Bad',
            job: 'Helper',
            instructions: '',
            isPrimary: false,
            engineId: 'enterprise',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z'
          }
        ],
        facts: []
      }),
      'utf8'
    )
    const before = readFileSync(corrupt.file, 'utf8')
    await expect(corrupt.service.list()).rejects.toThrow(/unknown engine/)
    expect(readFileSync(corrupt.file, 'utf8')).toBe(before)
  })
})

describe('engine-applied coworker fields', () => {
  it('stores description, model, toolbelt and approval posture and reloads them', async () => {
    const { service, dir } = makeService()
    const approvals = resolveEngine('work').approvals
    const created = await service.create({
      name: 'Wren',
      job: 'Research',
      description: '  Reads the web  ',
      engineId: 'work',
      model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      enabledTools: ['read_file', 'web_search'],
      approvals
    })
    expect(created).toMatchObject({
      description: 'Reads the web',
      model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      enabledTools: ['read_file', 'web_search'],
      approvals
    })

    const reopened = new TeammateService({ rootDir: dir })
    await expect(reopened.get(created.id)).resolves.toMatchObject({
      description: 'Reads the web',
      model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      enabledTools: ['read_file', 'web_search'],
      approvals
    })
  })

  it('defaults a pre-field record to its engine posture and no model', async () => {
    const legacy = makeService()
    mkdirSync(join(legacy.file, '..'), { recursive: true })
    writeFileSync(
      legacy.file,
      JSON.stringify({
        version: 1,
        teammates: [
          {
            id: 'mate_old_work',
            name: 'Old Work',
            job: 'Planner',
            instructions: '',
            isPrimary: false,
            engineId: 'work',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z'
          }
        ],
        facts: []
      }),
      'utf8'
    )
    const loaded = (await legacy.service.list())[0]
    expect(loaded).toMatchObject({
      description: '',
      model: null,
      approvals: resolveEngine('work').approvals
    })
    expect(loaded.enabledTools).toBeUndefined()
  })

  it('refuses an off-shape model, tool list or approval block as corrupt', async () => {
    const base = {
      id: 'mate_legacy',
      name: 'Legacy',
      job: 'Helper',
      instructions: '',
      isPrimary: false,
      engineId: 'work',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    for (const patch of [
      { model: { providerId: 'anthropic' } },
      { enabledTools: ['read_file', 42] },
      { approvals: { readOnly: 'sometimes' } }
    ]) {
      const stored = makeService()
      mkdirSync(join(stored.file, '..'), { recursive: true })
      writeFileSync(
        stored.file,
        JSON.stringify({ version: 1, teammates: [{ ...base, ...patch }], facts: [] }),
        'utf8'
      )
      const before = readFileSync(stored.file, 'utf8')
      await expect(stored.service.list()).rejects.toThrow(/corrupt or unreadable/)
      expect(readFileSync(stored.file, 'utf8')).toBe(before)
    }
  })

  it('updates description and model through revisions but never the engine', async () => {
    const { service } = makeService()
    const profile = await service.create({ name: 'Wren', job: 'Research', engineId: 'work' })
    const described = await service.setDescription(profile.id, '  Plans the week  ')
    expect(described).toMatchObject({ description: 'Plans the week', engineId: 'work' })

    const modeled = await service.setModel(profile.id, {
      providerId: 'openai',
      modelId: 'gpt-5'
    })
    expect(modeled).toMatchObject({
      model: { providerId: 'openai', modelId: 'gpt-5' },
      engineId: 'work'
    })

    await expect(
      service.setModel(profile.id, { providerId: '', modelId: 'x' })
    ).rejects.toBeInstanceOf(TeammateError)

    const revisions = await service.listRevisions(profile.id)
    expect(revisions.map((revision) => revision.changedFields)).toEqual([
      ['created'],
      ['description'],
      ['model']
    ])
  })

  it('refuses an engine change on an update patch with the typed error', async () => {
    const { service } = makeService()
    const profile = await service.create({ name: 'Wren', job: 'Research', engineId: 'work' })
    expect(() =>
      assertTeammatePatchEngineUnchanged(profile, { engineId: 'personal' })
    ).toThrow(EngineImmutableError)
    expect(() => assertTeammatePatchEngineUnchanged(profile, {})).not.toThrow()
    expect(() =>
      assertTeammatePatchEngineUnchanged(profile, { engineId: 'work' })
    ).not.toThrow()
  })
})

describe('avatar choices', () => {
  it('stores bounded avatar choices and reloads them', async () => {
    const { service, dir } = makeService()
    const created = await service.create({
      name: 'Wren',
      job: 'Research',
      avatarHue: 210,
      avatarGlyph: 'hexagon'
    })
    expect(created).toMatchObject({ avatarHue: 210, avatarGlyph: 'hexagon' })
    const reopened = new TeammateService({ rootDir: dir })
    await expect(reopened.get(created.id)).resolves.toMatchObject({
      avatarHue: 210,
      avatarGlyph: 'hexagon'
    })
  })

  it('seeds a pre-avatar record from its id, stably, instead of one shared default', async () => {
    const legacy = makeService()
    mkdirSync(join(legacy.file, '..'), { recursive: true })
    const base = {
      name: 'Old',
      job: 'Helper',
      instructions: '',
      isPrimary: false,
      engineId: 'personal',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    writeFileSync(
      legacy.file,
      JSON.stringify({
        version: 1,
        teammates: [
          { ...base, id: 'mate_old_a' },
          { ...base, id: 'mate_old_b' }
        ],
        facts: []
      }),
      'utf8'
    )
    const loaded = await legacy.service.list()
    for (const profile of loaded) {
      const seeded = defaultTeammateAvatar(profile.id)
      expect(profile.avatarHue).toBe(seeded.hue)
      expect(profile.avatarGlyph).toBe(seeded.glyph)
    }
    // the same id always seeds the same avatar across instances
    const reopened = new TeammateService({ rootDir: legacy.dir })
    expect((await reopened.get('mate_old_a'))?.avatarHue).toBe(loaded[0]!.avatarHue)
  })

  it('updates the avatar through revisions and refuses off-wheel values', async () => {
    const { service } = makeService()
    const profile = await service.create({ name: 'Wren', job: 'Research' })
    const recoloured = await service.setAvatar(profile.id, { hue: 330 })
    expect(recoloured.avatarHue).toBe(330)
    expect(recoloured.avatarGlyph).toBe(profile.avatarGlyph)
    const nextGlyph = profile.avatarGlyph === 'sun' ? 'hexagon' : 'sun'
    const shaped = await service.setAvatar(profile.id, { glyph: nextGlyph })
    expect(shaped).toMatchObject({ avatarHue: 330, avatarGlyph: nextGlyph })

    await expect(service.setAvatar(profile.id, { hue: 360 })).rejects.toBeInstanceOf(TeammateError)
    await expect(
      service.setAvatar(profile.id, { glyph: 'square' as never })
    ).rejects.toBeInstanceOf(TeammateError)

    const revisions = await service.listRevisions(profile.id)
    expect(revisions.map((revision) => revision.changedFields)).toEqual([
      ['created'],
      ['avatarHue'],
      ['avatarGlyph']
    ])
  })

  it('refuses an off-shape stored avatar as corrupt, leaving the file unchanged', async () => {
    const base = {
      id: 'mate_legacy',
      name: 'Legacy',
      job: 'Helper',
      instructions: '',
      isPrimary: false,
      engineId: 'work',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    for (const patch of [{ avatarHue: 400 }, { avatarGlyph: 'square' }]) {
      const stored = makeService()
      mkdirSync(join(stored.file, '..'), { recursive: true })
      writeFileSync(
        stored.file,
        JSON.stringify({ version: 1, teammates: [{ ...base, ...patch }], facts: [] }),
        'utf8'
      )
      const before = readFileSync(stored.file, 'utf8')
      await expect(stored.service.list()).rejects.toThrow(/corrupt or unreadable/)
      expect(readFileSync(stored.file, 'utf8')).toBe(before)
    }
  })
})
