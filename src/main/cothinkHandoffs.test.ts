/**
 * Home handoff capsules. The two apps share a plain JSON folder, so the
 * reader is the whole trust boundary: a damaged capsule must be skipped, an
 * expired one must not surface, and continuing one must create a task under
 * SelfImpulse's own permission model — the capsule grants nothing.
 */
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => 'unused' } }))

import { consumeHandoff, launchCoThink, readHandoffs, taskInputForHandoff } from './cothinkHandoffs'

let root: string

function capsule(id: string, overrides: Record<string, unknown> = {}): void {
  writeFileSync(
    join(root, `${id}.json`),
    JSON.stringify({
      id,
      createdAt: '2026-11-15T10:00:00.000Z',
      title: `Handoff ${id}`,
      summary: 'Where the thinking left off.',
      surface: 'plan',
      selfimpulseMode: 'cowork',
      positions: ['explore', 'decide'],
      openQuestions: ['Which provider?'],
      runId: 'run-1',
      artifactIds: ['a-1'],
      expiresAt: null,
      ...overrides
    })
  )
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cothink-handoffs-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('readHandoffs', () => {
  it('returns nothing when the inbox does not exist yet', () => {
    expect(readHandoffs(join(root, 'missing'))).toEqual([])
  })

  it('reads a valid capsule with every field intact', () => {
    capsule('h-1')
    const handoffs = readHandoffs(root)
    expect(handoffs).toHaveLength(1)
    expect(handoffs[0]).toMatchObject({
      id: 'h-1',
      title: 'Handoff h-1',
      surface: 'plan',
      selfimpulseMode: 'cowork',
      positions: ['explore', 'decide'],
      openQuestions: ['Which provider?'],
      runId: 'run-1',
      artifactIds: ['a-1'],
      expiresAt: null
    })
  })

  it('skips damaged, oversized, and non-capsule files without losing the rest', () => {
    capsule('h-good')
    writeFileSync(join(root, 'broken.json'), '{not json')
    writeFileSync(join(root, 'huge.json'), 'x'.repeat(2_000_001))
    writeFileSync(join(root, 'note.txt'), 'not a capsule at all')
    expect(readHandoffs(root).map((entry) => entry.id)).toEqual(['h-good'])
  })

  it('hides an expired capsule but keeps an unexpired one', () => {
    capsule('h-old', { expiresAt: '2026-01-01T00:00:00.000Z' })
    capsule('h-live', { expiresAt: '2999-01-01T00:00:00.000Z' })
    expect(readHandoffs(root).map((entry) => entry.id)).toEqual(['h-live'])
  })

  it('sorts newest first and caps the inbox at 50', () => {
    for (let index = 0; index < 55; index += 1) {
      capsule(`h-${String(index).padStart(2, '0')}`, {
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
      })
    }
    const handoffs = readHandoffs(root)
    expect(handoffs).toHaveLength(50)
    expect(handoffs[0].id).toBe('h-54')
    expect(handoffs[49].id).toBe('h-05')
  })

  it('repairs a capsule that is missing optional fields instead of dropping it', () => {
    writeFileSync(
      join(root, 'minimal.json'),
      JSON.stringify({ id: 'h-min', title: 'Minimal', summary: 'Still usable.' })
    )
    const handoffs = readHandoffs(root)
    expect(handoffs).toHaveLength(1)
    expect(handoffs[0].surface).toBe('conversation')
    expect(handoffs[0].selfimpulseMode).toBe('chat')
    expect(handoffs[0].positions).toEqual([])
  })

  it('rejects a capsule with no id, title, or summary', () => {
    writeFileSync(join(root, 'empty.json'), JSON.stringify({ id: '', title: '', summary: '' }))
    expect(readHandoffs(root)).toEqual([])
  })
})

describe('taskInputForHandoff', () => {
  it('creates a manual-mode chat task with no folders and no inherited permissions', () => {
    capsule('h-1')
    const handoff = readHandoffs(root)[0]
    const input = taskInputForHandoff(handoff)
    expect(input).toMatchObject({
      title: 'Handoff h-1',
      mode: 'chat',
      permissionMode: 'manual',
      folders: []
    })
    expect(input.objective).toContain('Where the thinking left off.')
    expect(input.objective).toContain('- Which provider?')
    expect(input.objective).toContain('Artifacts referenced: a-1')
    expect(input.objective).toContain('the handoff grants nothing')
  })
})

describe('consumeHandoff', () => {
  it('renames the matching capsule so it leaves the inbox', () => {
    capsule('h-1')
    capsule('h-2')
    expect(consumeHandoff('h-1', root)).toBe(true)
    expect(readHandoffs(root).map((entry) => entry.id)).toEqual(['h-2'])
    expect(existsSync(join(root, 'h-1.json.consumed'))).toBe(true)
  })

  it('is idempotent and reports false for an unknown id', () => {
    capsule('h-1')
    expect(consumeHandoff('h-1', root)).toBe(true)
    expect(consumeHandoff('h-1', root)).toBe(true)
    expect(consumeHandoff('h-none', root)).toBe(false)
    expect(readdirSync(root).filter((name) => name.endsWith('.json'))).toEqual([])
  })
})

describe('launchCoThink', () => {
  it('spawns the configured executable and reports success', () => {
    vi.stubEnv('SELFIMPULSE_COTHINK_EXE', process.execPath)
    vi.stubEnv('SELFIMPULSE_COTHINK_APP', root)
    try {
      const result = launchCoThink()
      expect(result.launched).toBe(true)
      expect(result.error).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reports a launch failure instead of throwing', () => {
    vi.stubEnv('SELFIMPULSE_COTHINK_EXE', join(root, 'no-such-exe.exe'))
    vi.stubEnv('SELFIMPULSE_COTHINK_APP', root)
    try {
      const result = launchCoThink()
      expect(result.launched).toBe(false)
      expect(result.error).not.toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
