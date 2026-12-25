/**
 * Company Bootstrap contract: the roster is instantiated in org order
 * through scripted ports (hire -> responsibilities -> watches -> department
 * goals -> cadence -> completion), a second run refuses a finished company,
 * a crash mid-run resumes from the checkpointed assignment map instead of
 * re-hiring finished seats, dismantle retires leaves-first and clears the
 * state, and a corrupt state document is refused, never reset.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  COMPANY_CHARTER,
  DEPARTMENTS,
  charterDigest
} from './companyCharter'
import { COMPANY_ROSTER } from './companyRoster'
import {
  CompanyBootstrapStateFile,
  CompanyBootstrapper,
  type CompanyBootstrapPorts
} from './companyBootstrap'

const dirs: string[] = []

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-company-bootstrap-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Shared {
  hired: Set<string>
  log: string[]
  hireCount: number
  goalCount: number
  failResponsibilityAtHire?: number
}

function makePorts(shared: Shared = { hired: new Set(), log: [], hireCount: 0, goalCount: 0 }): {
  ports: CompanyBootstrapPorts
  shared: Shared
} {
  const ports: CompanyBootstrapPorts = {
    hire: async (input) => {
      shared.hireCount += 1
      const coworkerId = `cwk_${String(shared.hireCount).padStart(4, '0')}`
      shared.hired.add(coworkerId)
      shared.log.push(`hire:${input.title}`)
      return { coworkerId }
    },
    isHired: async (coworkerId) => shared.hired.has(coworkerId),
    retire: async (coworkerId) => {
      shared.hired.delete(coworkerId)
      shared.log.push(`retire:${coworkerId}`)
    },
    addResponsibility: async (_coworkerId, responsibility) => {
      if (
        shared.failResponsibilityAtHire !== undefined &&
        shared.hireCount >= shared.failResponsibilityAtHire
      ) {
        shared.failResponsibilityAtHire = undefined
        throw new Error('responsibility install exploded')
      }
      shared.log.push(`responsibility:${responsibility.area}`)
    },
    addWatch: async (_coworkerId, watch) => {
      shared.log.push(`watch:${watch.label}`)
    },
    createGoal: async (input) => {
      shared.goalCount += 1
      shared.log.push(`goal:${input.title.slice(0, 24)}`)
      return `goal_${shared.goalCount}`
    },
    installCadence: async (input) => {
      shared.log.push(`cadence:${Object.keys(input.assignments).length}`)
    },
    onBootstrapComplete: async (summary) => {
      shared.log.push(`complete:${summary.seatCount}`)
    }
  }
  return { ports, shared }
}

function makeBootstrapper(
  dir: string,
  ports: CompanyBootstrapPorts,
  stateFile = new CompanyBootstrapStateFile(join(dir, 'company.json'))
): { boot: CompanyBootstrapper; stateFile: CompanyBootstrapStateFile } {
  return { boot: new CompanyBootstrapper({ stateFile, ports }), stateFile }
}

describe('CompanyBootstrapper', () => {
  it('hires the whole company in org order, manager before report', async () => {
    const dir = freshDir()
    const { ports, shared } = makePorts()
    const { boot } = makeBootstrapper(dir, ports)
    const assignments = await boot.bootstrap()
    expect(Object.keys(assignments)).toHaveLength(COMPANY_ROSTER.length)
    // The CEO is hired first, and every manager was assigned before the
    // first seat that reports to it.
    expect(shared.log[0]).toMatch(/^hire:Chief Executive Officer/)
    for (const position of COMPANY_ROSTER) {
      if (position.reportsTo === null) continue
      const managerHire = shared.log.indexOf(
        `hire:${COMPANY_ROSTER.find((entry) => entry.slug === position.reportsTo)!.title}`
      )
      const ownHire = shared.log.indexOf(`hire:${position.title}`)
      expect(managerHire, position.slug).toBeGreaterThanOrEqual(0)
      expect(ownHire, position.slug).toBeGreaterThan(managerHire)
    }
    // Responsibilities, watches, goals, cadence and the completion hook all ran.
    expect(shared.log.some((line) => line.startsWith('responsibility:'))).toBe(true)
    expect(shared.log.some((line) => line.startsWith('watch:'))).toBe(true)
    expect(shared.log.filter((line) => line.startsWith('goal:'))).toHaveLength(DEPARTMENTS.length)
    expect(shared.log).toContain(`cadence:${COMPANY_ROSTER.length}`)
    expect(shared.log.at(-1)).toBe(`complete:${COMPANY_ROSTER.length}`)
  })

  it('records the assignments, charter digest and department goals', async () => {
    const dir = freshDir()
    const { ports } = makePorts()
    const { boot, stateFile } = makeBootstrapper(dir, ports)
    await boot.bootstrap()
    expect(await boot.isBootstrapped()).toBe(true)
    const state = await stateFile.read()
    expect(state.bootstrappedAt).not.toBeNull()
    expect(state.charterDigest).toBe(charterDigest(COMPANY_CHARTER))
    expect(Object.keys(state.departmentGoalIds)).toHaveLength(DEPARTMENTS.length)
  })

  it('refuses a second bootstrap of a finished company', async () => {
    const dir = freshDir()
    const { ports } = makePorts()
    const { boot } = makeBootstrapper(dir, ports)
    await boot.bootstrap()
    await expect(boot.bootstrap()).rejects.toMatchObject({ code: 'BOOTSTRAP_CONFLICT' })
  })

  it('resumes from the checkpointed assignment map after a crash', async () => {
    const dir = freshDir()
    const shared: Shared = { hired: new Set(), log: [], hireCount: 0, goalCount: 0, failResponsibilityAtHire: 11 }
    const first = makeBootstrapper(dir, makePorts(shared).ports)
    await expect(first.boot.bootstrap()).rejects.toThrowError(/responsibility install exploded/)
    const partial = await first.stateFile.read()
    // The 10-seat checkpoint landed; the company does not look finished.
    expect(Object.keys(partial.positionAssignments)).toHaveLength(10)
    expect(partial.bootstrappedAt).toBeNull()

    const second = makeBootstrapper(dir, makePorts(shared).ports)
    const assignments = await second.boot.bootstrap()
    expect(Object.keys(assignments)).toHaveLength(COMPANY_ROSTER.length)
    // The 10 checkpointed seats were verified, not re-hired: 11 hires in the
    // failed run + 43 in the resumed one.
    expect(shared.hireCount).toBe(11 + (COMPANY_ROSTER.length - 10))
    expect((await second.stateFile.read()).bootstrappedAt).not.toBeNull()
  })

  it('dismantles leaves-first and allows a fresh bootstrap afterwards', async () => {
    const dir = freshDir()
    const { ports, shared } = makePorts()
    const { boot, stateFile } = makeBootstrapper(dir, ports)
    const assignments = await boot.bootstrap()
    shared.log.length = 0
    const { retired } = await boot.dismantle()
    expect(retired).toBe(COMPANY_ROSTER.length)
    // Retire order is the reverse of hire order: reports before managers.
    const retiredSlugs = shared.log
      .filter((line) => line.startsWith('retire:'))
      .map((line) => Object.entries(assignments).find(([, id]) => line === `retire:${id}`)?.[0])
    expect(retiredSlugs).toEqual([...COMPANY_ROSTER].reverse().map((position) => position.slug))
    expect(await boot.isBootstrapped()).toBe(false)
    expect((await stateFile.read()).positionAssignments).toEqual({})
    // A dismantled company can be bootstrapped again.
    const again = await boot.bootstrap()
    expect(Object.keys(again)).toHaveLength(COMPANY_ROSTER.length)
  })

  it('refuses to dismantle a company that was never bootstrapped', async () => {
    const dir = freshDir()
    const { ports } = makePorts()
    const { boot } = makeBootstrapper(dir, ports)
    await expect(boot.dismantle()).rejects.toMatchObject({ code: 'BOOTSTRAP_NOT_STARTED' })
  })

  it('resolves positions to their live coworkers and back', async () => {
    const dir = freshDir()
    const { ports } = makePorts()
    const { boot } = makeBootstrapper(dir, ports)
    await boot.bootstrap()
    const ceoId = await boot.coworkerForSlug('ceo')
    expect((await boot.positionForCoworker(ceoId)).slug).toBe('ceo')
    await expect(boot.coworkerForSlug('does-not-exist')).rejects.toMatchObject({
      code: 'POSITION_NOT_FOUND'
    })
    await expect(boot.positionForCoworker('cwk_nobody')).rejects.toMatchObject({
      code: 'POSITION_NOT_FOUND'
    })
  })

  it('refuses a roster with a dangling manager before hiring anyone', async () => {
    const dir = freshDir()
    const { ports, shared } = makePorts()
    const brokenRoster = [
      { ...COMPANY_ROSTER[0]! },
      { ...COMPANY_ROSTER[1]!, slug: 'orphan-seat', title: 'Orphan Seat', reportsTo: 'no-such-manager' }
    ]
    const boot = new CompanyBootstrapper({
      stateFile: new CompanyBootstrapStateFile(join(dir, 'company.json')),
      ports,
      roster: brokenRoster
    })
    await expect(boot.bootstrap()).rejects.toMatchObject({ code: 'ROSTER_INVALID' })
    expect(shared.hireCount).toBe(0)
  })
})

describe('CompanyBootstrapStateFile', () => {
  it('seeds an empty document when the file is missing', async () => {
    const dir = freshDir()
    const state = await new CompanyBootstrapStateFile(join(dir, 'company.json')).read()
    expect(state.bootstrappedAt).toBeNull()
    expect(state.positionAssignments).toEqual({})
  })

  it('refuses a corrupt document and leaves it byte-for-byte unchanged', async () => {
    const dir = freshDir()
    const path = join(dir, 'company.json')
    const corrupt = '{ not json'
    writeFileSync(path, corrupt)
    await expect(new CompanyBootstrapStateFile(path).read()).rejects.toMatchObject({
      code: 'STORAGE_CORRUPT'
    })
    expect(readFileSync(path, 'utf8')).toBe(corrupt)
  })

  it('tolerates unknown extra fields', async () => {
    const dir = freshDir()
    const path = join(dir, 'company.json')
    writeFileSync(
      path,
      JSON.stringify({
        templateId: 'selfimpulse-company-v1',
        bootstrappedAt: null,
        positionAssignments: {},
        charterDigest: 'none',
        departmentGoalIds: {},
        futureField: 1
      })
    )
    const state = await new CompanyBootstrapStateFile(path).read()
    expect(state.templateId).toBe('selfimpulse-company-v1')
  })
})
