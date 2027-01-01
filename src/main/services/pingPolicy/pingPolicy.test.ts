/**
 * Ping policy contract: closed vocabulary, deterministic cell keys, the
 * documented decision ladder (critical floor, rejection floors, quiet hours,
 * backoff, rates, the acceptance taper), decay arithmetic, the four response
 * semantics, durability across engines and corrupt-state refusal.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PingPolicyEngine, cellKeyOf, decayScore, renderScore, PING_HALF_LIFE_MS } from './pingPolicy'
import { timeBandOfHourUtc, type PingKind, type PingResponse, type PingSituation } from './types'

const T0 = Date.UTC(2026, 0, 5, 14, 0, 0) // 14:00 UTC - workday

function makeEngine(rootDir?: string): {
  engine: PingPolicyEngine
  dir: string
  setNow: (value: number) => void
  advance: (ms: number) => void
  atHour: (hour: number) => void
} {
  const dir = rootDir ?? mkdtempSync(join(tmpdir(), 'si-ping-policy-'))
  let now = T0
  const engine = new PingPolicyEngine({ rootDir: dir, clock: () => now })
  return {
    engine,
    dir,
    setNow: (value) => (now = value),
    advance: (ms) => (now += ms),
    atHour: (hour) => (now = Date.UTC(2026, 0, 5, hour, 0, 0))
  }
}

function situation(overrides: Partial<PingSituation> = {}): PingSituation {
  return { kind: 'approval', riskBand: 'sensitive', timeBand: 'workday', novelty: 'first', ...overrides }
}

describe('situation vocabulary', () => {
  it('maps UTC hours onto the closed time bands', () => {
    expect(timeBandOfHourUtc(0)).toBe('deep-night')
    expect(timeBandOfHourUtc(5)).toBe('deep-night')
    expect(timeBandOfHourUtc(6)).toBe('morning')
    expect(timeBandOfHourUtc(11)).toBe('morning')
    expect(timeBandOfHourUtc(12)).toBe('workday')
    expect(timeBandOfHourUtc(17)).toBe('workday')
    expect(timeBandOfHourUtc(18)).toBe('evening')
    expect(timeBandOfHourUtc(23)).toBe('evening')
    expect(timeBandOfHourUtc(24)).toBe('deep-night')
    expect(timeBandOfHourUtc(-1)).toBe('evening')
  })

  it('hashes situations deterministically and distinctly per feature', () => {
    const base = situation()
    expect(cellKeyOf(base)).toBe(cellKeyOf(situation()))
    expect(cellKeyOf(base)).toMatch(/^[0-9a-f]{64}$/)
    const variants = [
      base,
      situation({ kind: 'nudge' }),
      situation({ riskBand: 'routine' }),
      situation({ timeBand: 'morning' }),
      situation({ novelty: 'repeat' })
    ]
    expect(new Set(variants.map(cellKeyOf)).size).toBe(variants.length)
  })

  it('refuses situations outside the closed sets', async () => {
    const { engine } = makeEngine()
    await expect(engine.decide(situation({ kind: 'nope' as PingKind }))).rejects.toMatchObject({
      code: 'pingPolicy/invalid-situation'
    })
    await expect(engine.decide(situation({ riskBand: 'extreme' as never }))).rejects.toMatchObject({
      code: 'pingPolicy/invalid-situation'
    })
    await expect(engine.decide(situation({ timeBand: 'noon' as never }))).rejects.toMatchObject({
      code: 'pingPolicy/invalid-situation'
    })
    await expect(engine.decide(situation({ novelty: 'third' as never }))).rejects.toMatchObject({
      code: 'pingPolicy/invalid-situation'
    })
  })
})

describe('the decision ladder', () => {
  it('cold-starts at ask with a reason and no learning', async () => {
    const { engine } = makeEngine()
    const decision = await engine.decide(situation())
    expect(decision).toMatchObject({ mode: 'ask', confidence: 30, learned: false, kind: 'approval', quiet: false })
    expect(decision.reason).toContain('cold start')
  })

  it('lets a repeated routine situation through on cold start', async () => {
    const { engine } = makeEngine()
    const decision = await engine.decide(situation({ riskBand: 'routine', novelty: 'repeat' }))
    expect(decision).toMatchObject({ mode: 'auto', confidence: 50 })
    expect(decision.reason).toBe('cold-start routine repeat')
  })

  it('keeps critical risk at ask forever, even with a perfect history', async () => {
    const { engine } = makeEngine()
    const critical = situation({ riskBand: 'critical' })
    const first = await engine.decide(critical)
    for (let index = 0; index < 5; index += 1) await engine.recordResponse(first.cellKey, 'accepted')
    const again = await engine.decide(critical)
    expect(again).toMatchObject({ mode: 'ask', confidence: 100, reason: 'critical risk never auto-pings' })
  })

  it('tapers to auto only at three consecutive accepts', async () => {
    const { engine, advance } = makeEngine()
    const target = situation()
    const first = await engine.decide(target)
    await engine.recordResponse(first.cellKey, 'accepted')
    advance(3_600_000)
    const second = await engine.decide(target)
    await engine.recordResponse(second.cellKey, 'accepted')
    advance(3_600_000)
    expect((await engine.decide(target)).mode).toBe('ask') // two accepts: not yet
    await engine.recordResponse(first.cellKey, 'accepted')
    advance(3_600_000)
    const learned = await engine.decide(target)
    expect(learned.mode).toBe('auto')
    expect(learned.confidence).toBeGreaterThanOrEqual(1)
    expect(learned.confidence).toBeLessThanOrEqual(100)
    expect(learned.reason).toContain('consecutive accepted')
  })

  it('decays a learned cell back below the auto bar after enough silence', async () => {
    const { engine, advance } = makeEngine()
    const target = situation()
    const first = await engine.decide(target)
    for (let index = 0; index < 3; index += 1) await engine.recordResponse(first.cellKey, 'accepted')
    advance(3_600_000)
    expect((await engine.decide(target)).mode).toBe('auto')
    // Three accepts cap at 100.00; two half-lives bring it to 25.00, below 40.00.
    advance(2 * PING_HALF_LIFE_MS)
    expect((await engine.decide(target)).mode).toBe('ask')
  })

  it('places a permanent floor on dismissal: ask -> off', async () => {
    const { engine } = makeEngine()
    const target = situation()
    const asked = await engine.decide(target)
    expect(asked.mode).toBe('ask')
    await engine.recordResponse(asked.cellKey, 'dismissed')
    expect((await engine.cell(asked.cellKey))?.floor).toBe('off')
    for (let index = 0; index < 5; index += 1) await engine.recordResponse(asked.cellKey, 'accepted')
    expect((await engine.decide(target)).mode).toBe('off') // floors never lift
  })

  it('places a permanent floor on dismissal: auto -> ask', async () => {
    const { engine, advance } = makeEngine()
    const target = situation({ kind: 'approval' })
    const first = await engine.decide(target)
    for (let index = 0; index < 3; index += 1) await engine.recordResponse(first.cellKey, 'accepted')
    advance(3_600_000)
    expect((await engine.decide(target)).mode).toBe('auto')
    await engine.recordResponse(first.cellKey, 'dismissed')
    expect((await engine.cell(first.cellKey))?.floor).toBe('ask')
    expect((await engine.decide(target)).mode).toBe('ask')
  })

  it('learns quiet hours from unanswered pings in one UTC hour', async () => {
    const { engine, atHour } = makeEngine()
    atHour(14)
    // Three different cells, all unanswered at the same hour: the quiet-hour
    // evidence is per hour, not per situation.
    await engine.recordResponse((await engine.decide(situation({ kind: 'approval' }))).cellKey, 'ignored')
    await engine.recordResponse((await engine.decide(situation({ kind: 'nudge' }))).cellKey, 'ignored')
    await engine.recordResponse((await engine.decide(situation({ kind: 'mention' }))).cellKey, 'ignored')
    const suppressed = await engine.decide(situation())
    expect(suppressed.mode).toBe('off')
    expect(suppressed.quiet).toBe(true)
    expect(suppressed.reason).toContain('learned quiet hour')
    // ...and a different hour is not covered.
    atHour(15)
    expect((await engine.decide(situation())).mode).not.toBe('off')
  })

  it('backs off after a snooze and suppresses the next ping', async () => {
    const { engine } = makeEngine()
    const target = situation()
    const decision = await engine.decide(target)
    await engine.recordResponse(decision.cellKey, 'accepted')
    const snoozed = await engine.recordResponse(decision.cellKey, 'snoozed')
    expect(snoozed).toMatchObject({ score100: 3400, consecutiveAccepted: 1, snoozed: 1, backoffLevel: 1 })
    const next = await engine.decide(target)
    expect(next.mode).toBe('off')
    expect(next.reason).toContain('backing off')
    expect(next.backoffMs).toBe(5 * 60_000)
  })

  it('enforces the per-kind hourly rate', async () => {
    const { engine } = makeEngine()
    const target = situation({ kind: 'approval' }) // base 20/day -> 3/hour
    for (let index = 0; index < 3; index += 1) {
      expect((await engine.decide(target)).mode).toBe('ask')
    }
    const blocked = await engine.decide(target)
    expect(blocked.mode).toBe('off')
    expect(blocked.reason).toContain('rate reached')
  })

  it('records ignored as a penalty and a streak reset', async () => {
    const { engine } = makeEngine()
    const decision = await engine.decide(situation())
    await engine.recordResponse(decision.cellKey, 'accepted')
    const cell = await engine.recordResponse(decision.cellKey, 'ignored')
    expect(cell).toMatchObject({ score100: 2200, consecutiveAccepted: 0, ignored: 1, backoffLevel: 1 })
  })
})

describe('decay arithmetic', () => {
  it('halves per full half-life with integer math and never inflates', () => {
    expect(decayScore(6800, T0, T0)).toBe(6800)
    expect(decayScore(6800, T0, T0 + PING_HALF_LIFE_MS)).toBe(3400)
    expect(decayScore(6800, T0, T0 + PING_HALF_LIFE_MS - 1)).toBe(6800)
    expect(decayScore(6800, T0, T0 + 3 * PING_HALF_LIFE_MS)).toBe(850)
    expect(decayScore(6800, T0, T0 - 1000)).toBe(6800) // clock skew: no inflation
    expect(decayScore(0, T0, T0 + 10 * PING_HALF_LIFE_MS)).toBe(0)
    expect(renderScore(4000)).toBe('40.00')
    expect(renderScore(3405)).toBe('34.05')
  })
})

describe('durability and honesty', () => {
  it('persists cells and counters across engine instances', async () => {
    const { engine, dir } = makeEngine()
    const decision = await engine.decide(situation())
    await engine.recordResponse(decision.cellKey, 'accepted')
    const reborn = new PingPolicyEngine({ rootDir: dir, clock: () => T0 })
    expect(await reborn.cell(decision.cellKey)).toMatchObject({ accepted: 1, score100: 3400 })
  })

  it('refuses responses for unknown cells and unknown outcomes', async () => {
    const { engine } = makeEngine()
    await expect(engine.recordResponse('0'.repeat(64), 'accepted')).rejects.toMatchObject({
      code: 'pingPolicy/cell-unknown'
    })
    const decision = await engine.decide(situation())
    await expect(engine.recordResponse(decision.cellKey, 'shrugged' as PingResponse)).rejects.toMatchObject({
      code: 'pingPolicy/invalid-response'
    })
  })

  it('refuses a corrupt state document and leaves it untouched', async () => {
    const { engine, dir } = makeEngine()
    await engine.load()
    const path = join(dir, 'ping-policy', 'state.json')
    const corrupt = '{"version":1,"cells":"nope"}'
    mkdirSync(join(dir, 'ping-policy'), { recursive: true })
    writeFileSync(path, corrupt)
    const broken = new PingPolicyEngine({ rootDir: dir, clock: () => T0 })
    await expect(broken.load()).rejects.toMatchObject({ code: 'pingPolicy/state-corrupt' })
    expect(readFileSync(path, 'utf8')).toBe(corrupt)
  })

  it('keeps a bounded explanation ring and a consistent report', async () => {
    const { engine } = makeEngine()
    const first = await engine.decide(situation())
    await engine.decide(situation({ kind: 'mention' }))
    await engine.recordResponse(first.cellKey, 'accepted')
    const recent = await engine.recentDecisions()
    expect(recent).toHaveLength(2)
    expect(recent.every((record) => record.reason.length > 0)).toBe(true)
    expect(recent[0]?.at).toBeGreaterThanOrEqual(recent[1]?.at ?? 0)
    const report = await engine.report()
    expect(report.decisions).toBe(2)
    expect(report.cells.map((row) => row.cellKey)).toEqual([...report.cells.map((row) => row.cellKey)].sort())
    expect(report.policy.kindRates['approval']).toBeDefined()
    const policy = await engine.policyView()
    expect(policy.maxPerHour).toBeGreaterThan(0)
    expect(policy.reasons.length).toBeGreaterThan(0)
  })

  it('gives every decision a confidence in 0..100 and a non-empty reason', async () => {
    const { engine } = makeEngine()
    for (const target of [
      situation(),
      situation({ riskBand: 'critical' }),
      situation({ riskBand: 'routine', novelty: 'repeat' }),
      situation({ kind: 'budget', timeBand: 'deep-night' })
    ]) {
      const decision = await engine.decide(target)
      expect(Number.isInteger(decision.confidence)).toBe(true)
      expect(decision.confidence).toBeGreaterThanOrEqual(0)
      expect(decision.confidence).toBeLessThanOrEqual(100)
      expect(decision.reason.length).toBeGreaterThan(0)
    }
  })
})
