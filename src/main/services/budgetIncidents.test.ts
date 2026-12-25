/**
 * Budget Incidents contract: a warning incident at the warn threshold and a
 * hard-stop incident at 100%, deduped per scope + window + threshold while
 * open, the hard-stop superseding an open warning, the pause hook firing
 * exactly once per created hard incident, and resolve-with-raise flows that
 * close the incident and apply the new limit through the Wake Queue ledger.
 * Tmp-dir backed; one shared clock drives both ledgers.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveEngine } from '@shared/engines'
import { WakeQueue } from './wakeQueue'
import { BudgetIncidentService, BudgetIncidentsError, taskSpendScope, type BudgetLedgerPort } from './budgetIncidents'

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0)

function makeService(opts?: {
  onHardStop?: (incident: { id: string }) => void
  onResolve?: (incident: { id: string }) => void
  warnThresholdPct?: number
  withPort?: boolean
}) {
  const dir = mkdtempSync(join(tmpdir(), 'si-budget-incidents-'))
  let nowMs = T0
  const now = () => nowMs
  const ledger = new WakeQueue({ rootDir: dir, now })
  const serviceOpts: ConstructorParameters<typeof BudgetIncidentService>[0] = { rootDir: dir, now }
  if (opts?.withPort !== false) serviceOpts.wakeQueue = ledger as BudgetLedgerPort
  if (opts?.onHardStop) serviceOpts.onHardStop = opts.onHardStop as never
  if (opts?.onResolve) serviceOpts.onResolve = opts.onResolve as never
  if (opts?.warnThresholdPct !== undefined) serviceOpts.warnThresholdPct = opts.warnThresholdPct
  const service = new BudgetIncidentService(serviceOpts)
  return {
    dir,
    ledger,
    service,
    now,
    setNow(ms: number) {
      nowMs = ms
    }
  }
}

describe('warning incidents', () => {
  it('creates one warning incident at exactly the default 80% threshold and dedupes repeats', () => {
    const { ledger, service } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)

    expect(service.evaluate('agent', 'agent-1').incident).toBeNull()
    ledger.recordSpend('agent', 'agent-1', 79)
    expect(service.evaluate('agent', 'agent-1')).toMatchObject({ created: false, incident: null })

    ledger.recordSpend('agent', 'agent-1', 1)
    const first = service.evaluate('agent', 'agent-1')
    expect(first.created).toBe(true)
    expect(first.incident).toMatchObject({
      scopeKind: 'agent',
      scopeId: 'agent-1',
      threshold: 'warning',
      window: '2026-12',
      limitUsd: 100,
      observedUsd: 80,
      pct: 80,
      source: 'recorded',
      status: 'open',
      resolvedAt: null,
      resolution: null
    })

    // More spend still below the hard stop: the open warning is returned
    // unchanged (dedupe), never stacked and never silently rewritten.
    ledger.recordSpend('agent', 'agent-1', 5)
    const again = service.evaluate('agent', 'agent-1')
    expect(again.created).toBe(false)
    expect(again.incident?.id).toBe(first.incident?.id)
    expect(again.incident?.observedUsd).toBe(80)
    expect(service.openIncidents()).toHaveLength(1)
  })

  it('honours a custom warn threshold', () => {
    const { ledger, service } = makeService({ warnThresholdPct: 70 })
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 69)
    expect(service.evaluate('agent', 'agent-1').incident).toBeNull()
    ledger.recordSpend('agent', 'agent-1', 1)
    expect(service.evaluate('agent', 'agent-1').incident?.threshold).toBe('warning')
  })

  it('creates nothing for an unlimited scope', () => {
    const { ledger, service } = makeService()
    ledger.recordSpend('project', 'project-1', 500)
    expect(service.evaluate('project', 'project-1')).toMatchObject({ created: false, incident: null })
    expect(service.openIncidents()).toEqual([])
  })

  it('rejects an out-of-range warn threshold at construction', () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-budget-incidents-'))
    expect(() => new BudgetIncidentService({ rootDir: dir, warnThresholdPct: 0 })).toThrow(BudgetIncidentsError)
    expect(() => new BudgetIncidentService({ rootDir: dir, warnThresholdPct: 100 })).toThrow(BudgetIncidentsError)
    expect(() => new BudgetIncidentService({ rootDir: dir, warnThresholdPct: Number.NaN })).toThrow(BudgetIncidentsError)
  })
})

describe('hard-stop incidents and the pause hook', () => {
  it('supersedes an open warning, fires the pause hook once, and dedupes repeats', () => {
    const onHardStop = vi.fn()
    const { ledger, service } = makeService({ onHardStop })
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 85)
    const warning = service.evaluate('agent', 'agent-1').incident!
    expect(onHardStop).not.toHaveBeenCalled()

    ledger.recordSpend('agent', 'agent-1', 15)
    const hard = service.evaluate('agent', 'agent-1')
    expect(hard.created).toBe(true)
    expect(hard.incident).toMatchObject({
      threshold: 'hard-stop',
      observedUsd: 100,
      pct: 100,
      status: 'open'
    })
    expect(onHardStop).toHaveBeenCalledTimes(1)
    expect(onHardStop.mock.calls[0]![0]).toMatchObject({ id: hard.incident?.id, threshold: 'hard-stop' })

    // The open warning was superseded by the hard stop, with the reason kept.
    const superseded = service.getIncident(warning.id)
    expect(superseded).toMatchObject({ status: 'resolved', resolution: { approver: 'budget-service', supersededBy: 'hard-stop' } })
    expect(service.openIncidents()).toEqual([hard.incident])

    const again = service.evaluate('agent', 'agent-1')
    expect(again.created).toBe(false)
    expect(again.incident?.id).toBe(hard.incident?.id)
    expect(onHardStop).toHaveBeenCalledTimes(1)
  })

  it('creates a hard-stop incident for a zero limit with any spend', () => {
    const onHardStop = vi.fn()
    const { ledger, service } = makeService({ onHardStop })
    ledger.setBudget('agent', 'agent-1', 0)
    expect(service.evaluate('agent', 'agent-1').incident).toBeNull()
    ledger.recordSpend('agent', 'agent-1', 5)
    const hard = service.evaluate('agent', 'agent-1')
    expect(hard.incident).toMatchObject({ threshold: 'hard-stop', limitUsd: 0, observedUsd: 5 })
    expect(onHardStop).toHaveBeenCalledTimes(1)
  })

  it('keeps the incident durable when the pause hook throws', () => {
    const { ledger, service } = makeService({
      onHardStop: () => {
        throw new Error('pause wiring broke')
      }
    })
    ledger.setBudget('agent', 'agent-1', 10)
    ledger.recordSpend('agent', 'agent-1', 10)
    expect(() => service.evaluate('agent', 'agent-1')).toThrow(BudgetIncidentsError)
    // The record landed before the hook ran: the failure is loud, the
    // evidence is not lost, and a retry sees the already-open incident.
    expect(service.openIncidents()).toHaveLength(1)
    expect(service.openIncidents()[0]?.threshold).toBe('hard-stop')
    expect(service.evaluate('agent', 'agent-1').created).toBe(false)
  })

  it('hands the pause hook a copy it cannot rewrite', () => {
    const seen: string[] = []
    const { ledger, service } = makeService({
      onHardStop: (incident) => {
        seen.push(incident.id)
        ;(incident as { status: string }).status = 'resolved'
      }
    })
    ledger.setBudget('agent', 'agent-1', 10)
    ledger.recordSpend('agent', 'agent-1', 10)
    service.evaluate('agent', 'agent-1')
    expect(seen).toHaveLength(1)
    expect(service.openIncidents()[0]?.status).toBe('open')
  })
})

describe('projected spend', () => {
  it('creates a projected warning incident that recorded spend then dedupes against', () => {
    const { ledger, service } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 70)

    const projected = service.evaluateProjection('agent', 'agent-1', 15)
    expect(projected.created).toBe(true)
    expect(projected.incident).toMatchObject({
      threshold: 'warning',
      source: 'projected',
      observedUsd: 85,
      projectedUsd: 85
    })
    // Projection recorded no spend in the ledger.
    expect(ledger.assessment('agent', 'agent-1').spentUsd).toBe(70)

    ledger.recordSpend('agent', 'agent-1', 15)
    const recorded = service.evaluate('agent', 'agent-1')
    expect(recorded.created).toBe(false)
    expect(recorded.incident?.id).toBe(projected.incident?.id)
    expect(service.openIncidents()).toHaveLength(1)
  })

  it('marks a projected hard-stop incident as projected so the caller can tell it from recorded spend', () => {
    const onHardStop = vi.fn()
    const { ledger, service } = makeService({ onHardStop })
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 90)
    const projected = service.evaluateProjection('agent', 'agent-1', 10)
    expect(projected.incident).toMatchObject({ threshold: 'hard-stop', source: 'projected', projectedUsd: 100 })
    expect(onHardStop).toHaveBeenCalledTimes(1)
    expect(onHardStop.mock.calls[0]![0]).toMatchObject({ source: 'projected' })
    expect(ledger.isPaused('agent', 'agent-1')).toBe(false)
  })

  it('does not create a warning on top of an already-open hard-stop incident', () => {
    const { ledger, service } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 100)
    const hard = service.evaluate('agent', 'agent-1').incident!
    // The limit is raised by hand to a level still in warning territory;
    // evaluating again must not stack a warning next to the open hard stop.
    ledger.setBudget('agent', 'agent-1', 120)
    const again = service.evaluate('agent', 'agent-1')
    expect(again.created).toBe(false)
    expect(again.incident?.id).toBe(hard.id)
    expect(service.openIncidents()).toHaveLength(1)
  })
})

describe('resolveIncident', () => {
  it('resolves without a raise, records the approver, and refuses a second resolve', () => {
    const onResolve = vi.fn()
    const { ledger, service } = makeService({ onResolve })
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 100)
    const hard = service.evaluate('agent', 'agent-1').incident!

    const resolved = service.resolveIncident(hard.id, { approver: 'owner-1' })
    expect(resolved).toMatchObject({
      id: hard.id,
      status: 'resolved',
      resolution: { approver: 'owner-1', previousLimitUsd: 100 }
    })
    expect(resolved.resolvedAt).not.toBeNull()
    expect(resolved.resolution?.raisedLimitUsd).toBeUndefined()
    expect(onResolve).toHaveBeenCalledTimes(1)
    expect(service.openIncidents()).toEqual([])
    // The ledger limit is untouched: resuming work stays the caller's job.
    expect(ledger.assessment('agent', 'agent-1').limitUsd).toBe(100)

    expect(() => service.resolveIncident(hard.id, { approver: 'owner-1' })).toThrow(BudgetIncidentsError)
    expect(() => service.resolveIncident('binc_missing', { approver: 'owner-1' })).toThrow(BudgetIncidentsError)
    expect(() => service.resolveIncident(hard.id, { approver: '  ' })).toThrow(BudgetIncidentsError)
  })

  it('applies a raise through the ledger before closing the incident', () => {
    const { ledger, service } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 100)
    const hard = service.evaluate('agent', 'agent-1').incident!

    // A raise that does not exceed current spend would still hard-stop.
    expect(() => service.resolveIncident(hard.id, { approver: 'owner-1', raiseLimitUsd: 100 })).toThrow(BudgetIncidentsError)
    expect(service.getIncident(hard.id)?.status).toBe('open')
    expect(ledger.assessment('agent', 'agent-1').limitUsd).toBe(100)

    const resolved = service.resolveIncident(hard.id, { approver: 'owner-1', raiseLimitUsd: 150 })
    expect(resolved.resolution).toMatchObject({ approver: 'owner-1', previousLimitUsd: 100, raisedLimitUsd: 150 })
    expect(ledger.assessment('agent', 'agent-1')).toMatchObject({ limitUsd: 150, state: 'ok' })
    expect(ledger.isPaused('agent', 'agent-1')).toBe(false)
  })

  it('lets a fresh warning open after a hard stop is resolved into warning territory', () => {
    const { ledger, service } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 100)
    const hard = service.evaluate('agent', 'agent-1').incident!
    service.resolveIncident(hard.id, { approver: 'owner-1', raiseLimitUsd: 120 })
    const warning = service.evaluate('agent', 'agent-1')
    expect(warning.created).toBe(true)
    expect(warning.incident?.threshold).toBe('warning')
    expect(service.openIncidents()).toHaveLength(1)
  })

  it('refuses a raise with no ledger port instead of recording a phantom raise', () => {
    const { dir, ledger, service, now } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 100)
    const hard = service.evaluate('agent', 'agent-1').incident!

    const portless = new BudgetIncidentService({ rootDir: dir, now })
    expect(() => portless.resolveIncident(hard.id, { approver: 'owner-1', raiseLimitUsd: 150 })).toThrow(BudgetIncidentsError)
    expect(portless.getIncident(hard.id)?.status).toBe('open')
  })

  it('rejects invalid raise amounts', () => {
    const { ledger, service } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 90)
    const warning = service.evaluate('agent', 'agent-1').incident!
    expect(() => service.resolveIncident(warning.id, { approver: 'owner-1', raiseLimitUsd: -1 })).toThrow(BudgetIncidentsError)
    expect(() => service.resolveIncident(warning.id, { approver: 'owner-1', raiseLimitUsd: Number.NaN })).toThrow(BudgetIncidentsError)
    expect(service.getIncident(warning.id)?.status).toBe('open')
  })
})

describe('persistence', () => {
  it('round-trips incidents across instances and hands out copies', () => {
    const { dir, ledger, service, now } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 85)
    const warning = service.evaluate('agent', 'agent-1').incident!

    const reopened = new BudgetIncidentService({
      rootDir: dir,
      now,
      wakeQueue: ledger as BudgetLedgerPort
    })
    const seen = reopened.getIncident(warning.id)
    expect(seen).toMatchObject({ id: warning.id, threshold: 'warning', observedUsd: 85 })

    seen!.status = 'resolved'
    expect(reopened.getIncident(warning.id)?.status).toBe('open')
    expect(reopened.openIncidents()).toHaveLength(1)
  })

  it('keys dedupe by window: a new month opens a new incident', () => {
    const { ledger, service, setNow } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 90)
    const december = service.evaluate('agent', 'agent-1').incident!

    setNow(Date.UTC(2027, 0, 2, 12, 0, 0))
    ledger.recordSpend('agent', 'agent-1', 85)
    const january = service.evaluate('agent', 'agent-1')
    expect(january.created).toBe(true)
    expect(january.incident?.window).toBe('2027-01')
    expect(january.incident?.id).not.toBe(december.id)
    expect(service.openIncidents()).toHaveLength(2)
  })

  it('refuses a corrupt incidents file loudly and leaves it unchanged', () => {
    const { dir, ledger, service } = makeService()
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 90)
    service.evaluate('agent', 'agent-1')

    const file = join(dir, 'budget-incidents.json')
    writeFileSync(file, '{not json', 'utf8')
    const reopened = new BudgetIncidentService({
      rootDir: dir,
      wakeQueue: ledger as BudgetLedgerPort
    })
    expect(() => reopened.openIncidents()).toThrow(BudgetIncidentsError)
    expect(() => reopened.evaluate('agent', 'agent-1')).toThrow(BudgetIncidentsError)
    expect(readFileSync(file, 'utf8')).toBe('{not json')
  })

  it('does not apply an incident in memory when the file cannot be saved', async () => {
    const onHardStop = vi.fn()
    const { dir, ledger, service } = makeService({ onHardStop })
    ledger.setBudget('agent', 'agent-1', 100)
    ledger.recordSpend('agent', 'agent-1', 100)
    // Load first (missing file = empty), then block the incidents path with
    // a directory so the atomic rename must fail.
    expect(service.openIncidents()).toEqual([])
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'budget-incidents.json'), { recursive: true })

    expect(() => service.evaluate('agent', 'agent-1')).toThrow(BudgetIncidentsError)
    expect(service.openIncidents()).toEqual([])
    expect(onHardStop).not.toHaveBeenCalled()
  })

  it('requires a ledger port to evaluate', () => {
    const { dir } = makeService()
    const portless = new BudgetIncidentService({ rootDir: dir })
    expect(() => portless.evaluate('agent', 'agent-1')).toThrow(BudgetIncidentsError)
    expect(() => portless.evaluateProjection('agent', 'agent-1', 1)).toThrow(BudgetIncidentsError)
    expect(() => portless.evaluateEngineTask('work', 'task-1')).toThrow(BudgetIncidentsError)
  })
})

describe('engine spend caps', () => {
  const workCap = resolveEngine('work').limits.maxSpendPerTaskUsd!
  const personalCap = resolveEngine('personal').limits.maxSpendPerTaskUsd!

  it('names a per-task scope: one task is one ledger project', () => {
    expect(taskSpendScope('task-1')).toEqual({ scopeKind: 'project', scopeId: 'task-1' })
    expect(() => taskSpendScope('  ')).toThrow(BudgetIncidentsError)
  })

  it('seeds the Work cap into the ledger and warns at 80%', () => {
    const { ledger, service } = makeService()
    // Spend may land before the engine seeds the scope; the seed then applies
    // the declared cap and the same assessment judges it.
    ledger.recordSpend('project', 'task-1', workCap * 0.8)
    const evaluated = service.evaluateEngineTask('work', 'task-1')
    expect(evaluated.engineId).toBe('work')
    expect(evaluated.engineLimitUsd).toBe(workCap)
    expect(evaluated.effectiveLimitUsd).toBe(workCap)
    expect(evaluated.gate.action).toBe('warn')
    expect(evaluated.gate.state).toBe('warning')
    if (evaluated.gate.action === 'warn') expect(evaluated.gate.pct).toBeCloseTo(80)
    expect(evaluated.incident?.threshold).toBe('warning')
    expect(ledger.assessment('project', 'task-1').limitUsd).toBe(workCap)
  })

  it('pauses at 100% with a typed reason and keeps one incident', () => {
    const onHardStop = vi.fn()
    const { ledger, service } = makeService({ onHardStop })
    ledger.recordSpend('project', 'task-1', workCap)
    const evaluated = service.evaluateEngineTask('work', 'task-1')
    expect(evaluated.gate).toMatchObject({ action: 'pause', state: 'paused', code: 'spend/hard-stop' })
    expect(evaluated.gate.reason).toMatch(/hard stop/)
    expect(evaluated.incident?.threshold).toBe('hard-stop')
    expect(onHardStop).toHaveBeenCalledTimes(1)
    expect(ledger.isPaused('project', 'task-1')).toBe(true)

    // A second evaluation reuses the open incident (same ledger, no duplicate).
    const again = service.evaluateEngineTask('work', 'task-1')
    expect(again.created).toBe(false)
    expect(again.incident?.id).toBe(evaluated.incident?.id)
    expect(service.openIncidents()).toHaveLength(1)
    expect(onHardStop).toHaveBeenCalledTimes(1)
  })

  it('keeps Personal at its own 50 USD cap', () => {
    const { ledger, service } = makeService()
    expect(personalCap).toBe(50)
    ledger.recordSpend('project', 'task-p', personalCap / 2)
    const evaluated = service.evaluateEngineTask('personal', 'task-p')
    expect(evaluated.effectiveLimitUsd).toBe(50)
    expect(evaluated.gate.action).toBe('allow')
    expect(ledger.assessment('project', 'task-p').limitUsd).toBe(50)
  })

  it('never overwrites an operator-raised budget with the engine default', () => {
    const { ledger, service } = makeService()
    ledger.setBudget('project', 'task-1', workCap * 5)
    const evaluated = service.evaluateEngineTask('work', 'task-1')
    expect(evaluated.engineLimitUsd).toBe(workCap)
    expect(evaluated.effectiveLimitUsd).toBe(workCap * 5)
    expect(evaluated.gate.action).toBe('allow')
  })

  it('refuses to evaluate an engine cap on a ledger that cannot seed budgets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-budget-incidents-'))
    const port = {
      assessment: () => ({
        scopeKind: 'project' as const,
        scopeId: 'task-1',
        spentUsd: 0,
        estimatedUsd: 0,
        unpricedCount: 0,
        limitUsd: null,
        pct: null,
        state: 'unlimited' as const
      }),
      projectedAssessment: () => {
        throw new Error('not used')
      },
      setBudget: () => undefined
    }
    const service = new BudgetIncidentService({ rootDir: dir, wakeQueue: port })
    expect(() => service.evaluateEngineTask('work', 'task-1')).toThrow(/ensureBudget/)
  })
})
