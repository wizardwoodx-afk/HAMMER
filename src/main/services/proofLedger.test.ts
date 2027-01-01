import { describe, expect, it } from 'vitest'
import type { Task, TaskProof } from '@shared/types'
import { standingOf } from './proofLedger'

const proof = (overall?: NonNullable<TaskProof['verification']>['overall'], journal: TaskProof['journal'] = { ok: true, records: 4 }): TaskProof => ({
  at: '2026-12-24T08:00:00Z',
  journal,
  ...(overall ? { verification: { id: 'v', goalId: 'g', goalTitle: 'Quote sent', overall, attempt: 1, verifiedAt: '', results: [] } } : {})
})
const stand = (task: Partial<Task>): string => standingOf({ status: 'done', ...task })

describe('what a finished job may claim', () => {
  it('calls a promise kept only when the outside check passed', () => {
    expect(stand({ proof: proof('pass') })).toBe('kept')
    expect(stand({ proof: proof() })).toBe('unchecked')
    expect(stand({})).toBe('unchecked')
    expect(stand({ proof: proof('inconclusive') })).toBe('unsure')
  })
  it('does not let a pass hide a broken record, or a clean record hide a miss', () => {
    expect(stand({ proof: proof('pass', { ok: false, records: 4, brokenAt: 2 }) })).toBe('broken')
    expect(stand({ proof: proof('fail') })).toBe('missed')
    expect(stand({ status: 'error', proof: proof() })).toBe('missed')
  })
})
