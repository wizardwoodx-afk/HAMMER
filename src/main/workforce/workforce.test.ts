import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GovernanceGate } from '../nomos/gate'
import { IdentityRegistry } from '../nomos/identity'
import { KillSwitch } from '../nomos/kill'
import { TrustEngine } from '../nomos/trust'
import { ALL_CAPABILITIES } from '../nomos/types'
import { ReceiptService } from '../sphragis/service'
import { ephemeralSigner } from '../sphragis/signer'
import type { GovernedDeps } from '../agent/governed'
import { WorkforceService } from './service'

/** A gate with the production identities (local owner, Captain holding every
 *  capability) and an ephemeral receipt chain — the same injection pattern as
 *  governed.test.ts, so no production singleton or Electron is touched. */
function governed(dir: string): GovernedDeps {
  const identities = new IdentityRegistry()
  identities.registerPrincipal({
    id: 'local-user',
    kind: 'user',
    displayName: 'The local owner',
    createdAt: '2026-10-24T00:00:00.000Z'
  })
  identities.registerAgent({
    agentId: 'Captain',
    principalId: 'local-user',
    displayName: 'Captain',
    scopes: [...ALL_CAPABILITIES]
  })
  return {
    gate: new GovernanceGate({ identities, trust: new TrustEngine(), kill: new KillSwitch() }),
    receipts: new ReceiptService({ signer: ephemeralSigner(), file: join(dir, 'receipts.jsonl') })
  }
}

describe('WorkforceService', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'si-workforce-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('spawns a specialist with a dedicated chamber and definable charter file', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    const spec = await svc.spawnSpecialist({
      shortName: 'Analyst',
      primaryJob: 'Summarize daily financial filings',
      standingNote: 'Cite line numbers only',
      role: 'specialist',
      compartment: 'work',
      engineId: 'work',
      modelBinding: { providerId: 'openai', modelId: 'gpt-4.1' },
      skills: ['research'],
      connectors: ['drive'],
      allotmentCents: 1000
    })

    expect(spec.slug).toBe('analyst')
    expect(spec.engineId).toBe('work')
    expect(existsSync(spec.chamberPath)).toBe(true)
    expect(existsSync(join(spec.chamberPath, 'files'))).toBe(true)
    expect(existsSync(join(dir, 'charters', 'analyst.json'))).toBe(true)
    /* the one-time Engine choice is durable with the charter */
    const charter = JSON.parse(readFileSync(join(dir, 'charters', 'analyst.json'), 'utf8')) as {
      engineId?: string
    }
    expect(charter.engineId).toBe('work')
  })

  it('decomposes a mission into dispatch board tasks and enforces allotment', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    const tasks = await svc.decomposeMission({
      goal: 'Prepare Q4 brief',
      compartment: 'work',
      budgetCents: 300,
      subtasks: [{ title: 'Gather metrics' }, { title: 'Draft summary' }]
    })
    expect(tasks).toHaveLength(2)
    expect(tasks[0].budgetCents).toBe(150)

    const updated = await svc.updateTaskState(tasks[0].id, 'active', 100)
    expect(updated.state).toBe('active')
    expect(updated.spentCents).toBe(100)

    await expect(svc.updateTaskState(tasks[0].id, 'done', 100)).rejects.toThrow(
      /Allotment exceeded/
    )
  })

  it('enforces per-compartment fail-closed kill switch', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    await svc.setCompartmentKillSwitch('work', true)

    await expect(
      svc.spawnSpecialist({
        shortName: 'Blocked',
        primaryJob: 'Should not spawn',
        compartment: 'work',
        standingNote: '',
        role: 'specialist',
        modelBinding: { providerId: 'local', modelId: 'default' },
        skills: [],
        connectors: [],
        allotmentCents: 100
      })
    ).rejects.toThrow(/Work compartment is paused/)

    // Personal compartment remains operational
    const personal = await svc.spawnSpecialist({
      shortName: 'Planner',
      primaryJob: 'Manage personal calendar',
      compartment: 'personal',
      standingNote: '',
      role: 'specialist',
      modelBinding: { providerId: 'local', modelId: 'default' },
      skills: [],
      connectors: [],
      allotmentCents: 100
    })
    expect(personal.compartment).toBe('personal')
  })

  it('relays handoffs and synthesizes a Morning Brief', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    const researcher = await svc.spawnSpecialist({
      shortName: 'Scout',
      primaryJob: 'Gather notes',
      compartment: 'work',
      standingNote: '',
      role: 'specialist',
      modelBinding: { providerId: 'local', modelId: 'default' },
      skills: [],
      connectors: [],
      allotmentCents: 200
    })
    const writer = await svc.spawnSpecialist({
      shortName: 'Scribe',
      primaryJob: 'Write the brief',
      compartment: 'work',
      standingNote: '',
      role: 'specialist',
      modelBinding: { providerId: 'local', modelId: 'default' },
      skills: [],
      connectors: [],
      allotmentCents: 200
    })

    const relay = await svc.relayHandoff({
      fromSpecialistId: researcher.id,
      toSpecialistId: writer.id,
      missionId: 'msn_1',
      summary: 'Focus on Q4 revenue deltas'
    })
    expect(relay.payloadDigest).toHaveLength(16)

    const brief = svc.generateMorningBrief([{ id: 'ins_1', title: '3 unread invoices' }])
    expect(brief.proactiveHighlights).toHaveLength(1)
    expect(brief.headline).toContain('Today across work & life')
  })

  it('refuses a relay that would carry work between the Personal and Work compartments', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    const work = await svc.spawnSpecialist({
      shortName: 'Analyst',
      primaryJob: 'Work matters',
      compartment: 'work',
      standingNote: '',
      role: 'specialist',
      modelBinding: { providerId: 'local', modelId: 'default' },
      skills: [],
      connectors: [],
      allotmentCents: 100
    })
    const personal = await svc.spawnSpecialist({
      shortName: 'Planner',
      primaryJob: 'Personal matters',
      compartment: 'personal',
      standingNote: '',
      role: 'specialist',
      modelBinding: { providerId: 'local', modelId: 'default' },
      skills: [],
      connectors: [],
      allotmentCents: 100
    })

    await expect(
      svc.relayHandoff({
        fromSpecialistId: work.id,
        toSpecialistId: personal.id,
        missionId: 'msn_1',
        summary: 'personal data heading into work'
      })
    ).rejects.toThrow(/cannot cross into the personal compartment/)
    await expect(
      svc.relayHandoff({
        fromSpecialistId: personal.id,
        toSpecialistId: work.id,
        missionId: 'msn_1',
        summary: 'personal data heading into work'
      })
    ).rejects.toThrow(/cannot cross into the work compartment/)
    /* Nothing crossed, so the board still holds no relay. */
    expect(svc.snapshot().relays).toHaveLength(0)
  })

  it('refuses corrupt state instead of silently resetting and overwriting it', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    const statePath = join(dir, 'workforce-state.json')
    const corrupt = '{ this is not json'
    writeFileSync(statePath, corrupt, 'utf8')

    expect(() => svc.snapshot()).toThrow(/not valid JSON/)
    await expect(
      svc.decomposeMission({ goal: 'Prepare Q4 brief', compartment: 'work', budgetCents: 100 })
    ).rejects.toThrow(/not valid JSON/)
    /* The file a person must repair is exactly as it was. */
    expect(readFileSync(statePath, 'utf8')).toBe(corrupt)
  })

  it('refuses schema-corrupt state and leaves the file intact', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    const statePath = join(dir, 'workforce-state.json')
    const corrupt = JSON.stringify({
      tasks: [{ id: 'not-a-task' }],
      relays: [],
      killState: { workPaused: 'yes' }
    })
    writeFileSync(statePath, corrupt, 'utf8')

    expect(() => svc.snapshot()).toThrow(/does not match the expected format/)
    expect(readFileSync(statePath, 'utf8')).toBe(corrupt)
  })

  it('stores the governed action id as each task receipt link', async () => {
    const svc = new WorkforceService(dir, governed(dir))
    const tasks = await svc.decomposeMission({
      goal: 'Prepare Q4 brief',
      compartment: 'work',
      budgetCents: 100
    })
    expect(tasks[0].receiptIds).toHaveLength(1)
    expect(tasks[0].receiptIds[0]).toMatch(/^act_/)

    const updated = await svc.updateTaskState(tasks[0].id, 'active')
    expect(updated.receiptIds).toHaveLength(2)
    expect(updated.receiptIds[1]).toMatch(/^act_/)
  })
})
