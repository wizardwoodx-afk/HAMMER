import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TeachDrafts, crystalliseTeach, redactTeachValue, validateTeach, type TeachEvent } from './teachBack'

const DEMO: TeachEvent[] = [
  { kind: 'navigate', url: 'https://example.com/invoices' },
  { kind: 'click', target: 'the March invoice row' },
  { kind: 'decision', note: 'only file it if the total matches the sheet' },
  { kind: 'type', target: 'the filing note', value: 'March utilities, paid' },
  { kind: 'press', target: 'Enter to file' },
]

describe('Teach-Back at Home (round twenty-six)', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'teach-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('crystallises a demonstration into an intent skill, not coordinates', () => {
    const draft = crystalliseTeach({ name: 'File the invoice', intent: 'the user files a monthly invoice', events: DEMO, mind: 'personal' })
    expect(draft.description).toContain('Use when')
    expect(draft.body).toContain('Click the March invoice row.')
    expect(draft.body).toContain('only file it if the total matches')
    expect(draft.validated).toBe(false)
    expect(draft.mind).toBe('personal')
  })

  it('redacts credential-shaped typed values at the door', () => {
    expect(redactTeachValue('4111 1111 1111 1111')).toContain('redacted')
    const draft = crystalliseTeach({
      name: 'Portal login',
      intent: 'the user signs in',
      events: [{ kind: 'type', target: 'password field', value: 'my password is sunflower42' }],
      mind: 'work',
    })
    expect(draft.body).not.toContain('sunflower42')
  })

  it('validation demands steps, a why, targets, and clean values', () => {
    expect(validateTeach(DEMO).ok).toBe(true)
    const silent = validateTeach([{ kind: 'click', target: 'a button' }])
    expect(silent.ok).toBe(false)
    expect(silent.checks.find((c) => c.label.includes('why'))!.pass).toBe(false)
    const leaky = validateTeach([...DEMO, { kind: 'type', target: 'pin', value: 'card 4111 1111 1111 1111' }])
    expect(leaky.checks.find((c) => c.label.includes('secrets'))!.pass).toBe(false)
  })

  it('drafts rest on the shelf, validate, and drop', () => {
    const shelf = new TeachDrafts(dir)
    const draft = crystalliseTeach({ name: 'File it', intent: 'filing happens', events: DEMO, mind: 'shared' })
    shelf.save(draft)
    expect(shelf.list()).toHaveLength(1)
    expect(shelf.markValidated(draft.id)?.validated).toBe(true)
    expect(shelf.drop(draft.id)).toBe(true)
    expect(shelf.list()).toHaveLength(0)
  })
})
