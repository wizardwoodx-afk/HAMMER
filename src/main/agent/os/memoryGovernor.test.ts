import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemoryGovernor, redactSecrets } from './memoryGovernor'

describe('Glass Memory governor (round twenty-six)', () => {
  let dir: string
  let gov: MemoryGovernor

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'glass-mem-'))
    gov = new MemoryGovernor(dir)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('remembers, lists by scope, and newest comes first', () => {
    const a = gov.remember({ scope: 'personal', text: 'Dad likes tea at four' })
    gov.remember({ scope: 'work', text: 'Standup moves to Tuesdays' })
    expect(gov.list('personal').map((r) => r.id)).toEqual([a.id])
    expect(gov.list()).toHaveLength(2)
    expect(gov.list()[0]!.text).toContain('Standup')
  })

  it('edits in place and keeps provenance', () => {
    const m = gov.remember({ scope: 'chat', text: 'draft words', provenance: 'This chat' })
    const edited = gov.edit(m.id, 'better words')
    expect(edited.text).toBe('better words')
    expect(edited.provenance).toBe('This chat')
  })

  it('forgets one memory and verifies the deletion on disk', () => {
    const m = gov.remember({ scope: 'work', text: 'secret project codename' })
    const result = gov.forget(m.id)
    expect(result).toEqual({ forgotten: true, verified: true })
    expect(gov.list()).toHaveLength(0)
    expect(gov.forget(m.id)).toEqual({ forgotten: false, verified: false })
  })

  it('expired memories never read back and are swept from storage', () => {
    gov.remember({ scope: 'personal', text: 'old news', expiresAt: '2000-01-01T00:00:00.000Z' })
    expect(gov.list()).toHaveLength(0)
    expect(gov.sweepExpired()).toBe(0) // already swept by the read
  })

  it('the Bridge redacts credential-shaped text before it crosses', () => {
    const m = gov.remember({ scope: 'personal', text: 'card 4111 1111 1111 1111 and password: hunter2 for the portal' })
    const preview = gov.previewCarry(m.id)
    expect(preview.changed).toBe(true)
    expect(preview.redactedText).not.toContain('4111')
    expect(preview.redactedText).not.toContain('hunter2')
    const copy = gov.carry(m.id, 'work')
    expect(copy.scope).toBe('work')
    expect(copy.carriedFrom?.scope).toBe('personal')
    expect(copy.text).not.toContain('hunter2')
    expect(() => gov.carry(m.id, 'personal')).toThrow(/already in that home/)
  })

  it('redactSecrets leaves ordinary words alone', () => {
    expect(redactSecrets('the pin board by the door')).toBe('the pin board by the door')
  })
})
