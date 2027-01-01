import { describe, expect, it } from 'vitest'
import { OWASP_AGENTIC_2026, REASON_OWASP_MAP, owaspTagsFor, owaspTagsForReasons } from './owasp'
import { SHIELD_REASONS } from './types'
import { aggregateVerdict } from './verdict'

describe('OWASP agentic-2026 mapping', () => {
  it('names all ten agentic risks with their 2026 ids', () => {
    const entries = Object.entries(OWASP_AGENTIC_2026)
    expect(entries).toHaveLength(10)
    for (const [id, name] of entries) {
      expect(name.startsWith(`${id}:2026-`), name).toBe(true)
    }
  })

  it('maps every shield reason to at least one known risk, without duplicates', () => {
    const known = new Set(Object.values(OWASP_AGENTIC_2026))
    for (const reason of SHIELD_REASONS) {
      const ids = REASON_OWASP_MAP[reason]
      expect(ids.length, reason).toBeGreaterThan(0)
      expect(new Set(ids).size, reason).toBe(ids.length)
      for (const id of ids) expect(known.has(OWASP_AGENTIC_2026[id]), `${reason} -> ${id}`).toBe(true)
    }
  })

  it('maps exfiltration to sensitive-data exposure and prompt extraction to data exposure', () => {
    expect(owaspTagsFor('exfiltration')).toContain(OWASP_AGENTIC_2026.AA05)
    expect(owaspTagsFor('prompt-extraction')).toContain(OWASP_AGENTIC_2026.AA05)
    expect(owaspTagsFor('tool-call-manipulation')).toContain(OWASP_AGENTIC_2026.AA02)
  })

  it('aggregates tags across reasons, order-preserving and deduped', () => {
    expect(owaspTagsForReasons(['instruction-override', 'hidden-unicode'])).toEqual([
      OWASP_AGENTIC_2026.AA04
    ])
    expect(owaspTagsForReasons(['tool-call-manipulation', 'exfiltration'])).toEqual([
      OWASP_AGENTIC_2026.AA02,
      OWASP_AGENTIC_2026.AA03,
      OWASP_AGENTIC_2026.AA05,
      OWASP_AGENTIC_2026.AA08
    ])
  })

  it('carries the aggregation on a verdict', () => {
    const verdict = aggregateVerdict([
      {
        reason: 'exfiltration',
        rule: 'test',
        severity: 'critical',
        weight: 40,
        span: { start: 0, end: 1 },
        note: 'test'
      }
    ])
    expect(verdict.owasp).toEqual([OWASP_AGENTIC_2026.AA05, OWASP_AGENTIC_2026.AA08])
  })
})
