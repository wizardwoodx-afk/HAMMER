/**
 * Company Roster contract: the ready-made org is a fact, not a vibe -
 * 50+ seats, unique slugs, one CEO root, managers hired before their
 * reports, departments that resolve, and a validator that refuses every
 * malformed roster with the precise first failure.
 */
import { describe, expect, it } from 'vitest'
import { CompanyCharterError, DEPARTMENTS, type CompanyPosition, type DepartmentSpec } from './companyCharter'
import { COMPANY_ROSTER, positionBySlug, positionsInDepartment, validateRoster } from './companyRoster'

/** A minimal department atlas for custom test rosters. */
const TEST_DEPARTMENTS: DepartmentSpec[] = [
  {
    id: 'executive',
    name: 'Executive',
    mandate: 'Run the company.',
    ledBy: 'ceo',
    kpis: [{ name: 'Goals', cadence: 'weekly', target: '1' }],
    sharedDrives: ['exec'],
    accentHue: 0
  }
]

function seat(overrides: Partial<CompanyPosition> & { slug: string }): CompanyPosition {
  return {
    title: overrides.slug,
    role: 'specialist',
    departmentId: 'executive',
    reportsTo: null,
    mandate: 'Do the thing.',
    responsibilities: [{ area: 'Thing', goodIs: 'done', metric: 'yes_no', target: 1 }],
    watches: [],
    accentHue: 0,
    monthlyBudgetMicros: 1_000_000,
    ...overrides
  }
}

describe('the ready-made roster', () => {
  it('has at least 50 positions', () => {
    expect(COMPANY_ROSTER.length).toBeGreaterThanOrEqual(50)
  })

  it('has unique slugs and exactly one root - the CEO', () => {
    expect(new Set(COMPANY_ROSTER.map((position) => position.slug)).size).toBe(
      COMPANY_ROSTER.length
    )
    const roots = COMPANY_ROSTER.filter((position) => position.reportsTo === null)
    expect(roots).toHaveLength(1)
    expect(roots[0]!.slug).toBe('ceo')
  })

  it('keeps managers before their reports (hire order)', () => {
    const seen = new Set<string>()
    for (const position of COMPANY_ROSTER) {
      if (position.reportsTo !== null) expect(seen.has(position.reportsTo), position.slug).toBe(true)
      seen.add(position.slug)
    }
  })

  it('resolves every seat in a known department', () => {
    for (const position of COMPANY_ROSTER) {
      expect(DEPARTMENTS.some((department) => department.id === position.departmentId), position.slug).toBe(true)
    }
  })

  it('carries watches inside the runtime bounds', () => {
    for (const position of COMPANY_ROSTER) {
      for (const watch of position.watches) {
        expect(watch.signalKinds.length, `${position.slug}/${watch.label}`).toBeGreaterThan(0)
        expect(watch.cooldownMinutes).toBeGreaterThanOrEqual(1)
        expect(watch.cooldownMinutes).toBeLessThanOrEqual(10_080)
        expect(watch.maxPerDay).toBeGreaterThanOrEqual(1)
        expect(watch.maxPerDay).toBeLessThanOrEqual(50)
        expect(watch.severityFloor).toBeGreaterThanOrEqual(0)
        expect(watch.severityFloor).toBeLessThanOrEqual(1)
      }
    }
  })

  it('looks seats up by slug and department', () => {
    expect(positionBySlug('ceo')?.title).toBe('Chief Executive Officer')
    expect(positionBySlug('nope')).toBeUndefined()
    const engineering = positionsInDepartment('engineering')
    expect(engineering.length).toBeGreaterThan(0)
    expect(engineering.every((position) => position.departmentId === 'engineering')).toBe(true)
  })
})

describe('validateRoster', () => {
  it('returns the seat count for a valid roster', () => {
    const roster = [seat({ slug: 'ceo' }), seat({ slug: 'helper', reportsTo: 'ceo' })]
    expect(validateRoster(roster, TEST_DEPARTMENTS)).toBe(2)
  })

  it('refuses an empty roster', () => {
    expect(() => validateRoster([], TEST_DEPARTMENTS)).toThrowError(/empty roster/)
  })

  it('refuses a duplicate slug', () => {
    const roster = [seat({ slug: 'ceo' }), seat({ slug: 'ceo' })]
    expect(() => validateRoster(roster, TEST_DEPARTMENTS)).toThrowError(/duplicate slug/)
  })

  it('refuses a dangling manager (hire order broken)', () => {
    const roster = [seat({ slug: 'ceo' }), seat({ slug: 'orphan', reportsTo: 'no-such-manager' })]
    expect(() => validateRoster(roster, TEST_DEPARTMENTS)).toThrowError(/hire order is broken/)
  })

  it('refuses a roster without exactly one root', () => {
    expect(() => validateRoster([seat({ slug: 'ceo' }), seat({ slug: 'second-root' })], TEST_DEPARTMENTS)).toThrowError(
      /exactly one root/
    )
  })

  it('refuses a root that is not the CEO', async () => {
    const departments = [{ ...TEST_DEPARTMENTS[0]!, ledBy: 'not-the-ceo' }]
    expect(() => validateRoster([seat({ slug: 'not-the-ceo' })], departments)).toThrowError(/root must be the CEO/)
  })

  it('refuses a seat in an unknown department', () => {
    const rogue = seat({ slug: 'ceo', departmentId: 'nowhere' })
    expect(() => validateRoster([rogue], TEST_DEPARTMENTS)).toThrowError(/unknown department/)
  })

  it('refuses a department led by someone off the roster', () => {
    const departments = [{ ...TEST_DEPARTMENTS[0]!, ledBy: 'ghost' }]
    expect(() => validateRoster([seat({ slug: 'ceo' })], departments)).toThrowError(/led by ghost/)
  })

  it('refuses a seat with no responsibility or a bad metric target', () => {
    expect(() =>
      validateRoster([seat({ slug: 'ceo', responsibilities: [] })], TEST_DEPARTMENTS)
    ).toThrowError(/no responsibility/)
    expect(() =>
      validateRoster(
        [seat({ slug: 'ceo', responsibilities: [{ area: 'A', goodIs: 'B', metric: 'yes_no', target: 0 }] })],
        TEST_DEPARTMENTS
      )
    ).toThrowError(/cannot express/)
    expect(() =>
      validateRoster(
        [seat({ slug: 'ceo', responsibilities: [{ area: 'A', goodIs: 'B', metric: 'range', target: -1 }] })],
        TEST_DEPARTMENTS
      )
    ).toThrowError(/cannot express/)
  })

  it('refuses a watch outside the runtime bounds', () => {
    const watch = {
      label: 'W',
      signalKinds: ['task_aging' as const],
      disposition: 'draft_initiative' as const,
      cooldownMinutes: 0,
      maxPerDay: 1,
      severityFloor: 0.5
    }
    expect(() => validateRoster([seat({ slug: 'ceo', watches: [watch] })], TEST_DEPARTMENTS)).toThrowError(
      /cooldown/
    )
  })

  it('throws a typed CompanyCharterError', () => {
    try {
      validateRoster([], TEST_DEPARTMENTS)
      expect.unreachable('should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(CompanyCharterError)
      expect((error as CompanyCharterError).code).toBe('ROSTER_INVALID')
    }
  })
})
