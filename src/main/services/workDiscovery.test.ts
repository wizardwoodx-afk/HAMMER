import { describe, it, expect, vi, beforeEach } from 'vitest'
import { WorkDiscoveryService } from './workDiscovery'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../store', () => ({
  store: {
    createTask: vi.fn().mockResolvedValue({ id: 'task_new_from_approval' })
  }
}))

vi.mock('./contextSpine/spineEngine', () => ({
  contextSpineService: {
    getStats: vi.fn().mockReturnValue({ totalIndexed: 10 }),
    search: vi.fn().mockResolvedValue([{ path: 'src/main/index.ts', score: 0.95 }])
  }
}))

describe('WorkDiscoveryService', () => {
  let service: WorkDiscoveryService

  beforeEach(() => {
    service = new WorkDiscoveryService()
  })

  it('proposes and lists decision-ready work cards', () => {
    const card = service.proposeCard({
      title: 'Harden Egress Gateways',
      summary: 'Add timeout handlers on outgoing requests',
      urgency: 'high',
      cognitiveBandwidth: 'Deep Work',
      evidence: ['src/main/egressGuard.ts:42'],
      suggestedPlan: ['Add timeout', 'Write unit test']
    })

    expect(card.id).toBeDefined()
    expect(card.status).toBe('pending')

    const list = service.listCards()
    expect(list.length).toBe(1)
    expect(list[0].title).toBe('Harden Egress Gateways')
  })

  it('processes human approval by generating a cowork task', async () => {
    const card = service.proposeCard({
      title: 'Fix edge case in parser',
      summary: 'Ensure null checks',
      evidence: ['src/parser.ts:15'],
      suggestedPlan: ['Check nulls']
    })

    const approved = await service.decide(card.id, 'approved')
    expect(approved.status).toBe('approved')
    expect(approved.taskId).toBe('task_new_from_approval')
  })

  it('rejects arbitrary, ungranted, and symlink escape scan roots', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'work-discovery-security-'))
    const granted = join(root, 'granted')
    const outside = join(root, 'outside')
    await fs.mkdir(granted)
    await fs.mkdir(outside)
    await fs.writeFile(join(outside, 'secret.ts'), '// TODO outside secret')
    await expect(service.scanWorkspace(outside, [granted])).rejects.toThrow(/outside|granted/i)
    await expect(service.scanWorkspace(join(root, 'missing'), [granted])).rejects.toThrow()
    try {
      await fs.symlink(outside, join(granted, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
      await expect(service.scanWorkspace(join(granted, 'link'), [granted])).rejects.toThrow(/outside|granted/i)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('never reads a symlinked file that points outside the granted workspace', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'work-discovery-symlink-'))
    const granted = join(root, 'granted')
    const outside = join(root, 'outside')
    await fs.mkdir(granted)
    await fs.mkdir(outside)
    await fs.writeFile(join(outside, 'secret.ts'), '// TODO outside secret')
    try {
      try {
        await fs.symlink(join(outside, 'secret.ts'), join(granted, 'escape.ts'), 'file')
      } catch {
        /* Windows without developer mode cannot create file symlinks. */
        return
      }
      const cards = await service.scanWorkspace(granted, [granted])
      expect(cards.some((card) => card.evidence.some((line) => line.includes('outside secret')))).toBe(false)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('allows dismissing a card', async () => {
    const card = service.proposeCard({
      title: 'Optional cosmetic refactor',
      summary: 'Rename variable',
      evidence: ['src/ui.tsx:10'],
      suggestedPlan: ['Rename']
    })

    const dismissed = await service.decide(card.id, 'dismissed')
    expect(dismissed.status).toBe('dismissed')
    expect(dismissed.taskId).toBeUndefined()
  })
})
