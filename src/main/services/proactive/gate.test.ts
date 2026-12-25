import { describe, expect, it } from 'vitest'
import { LLM_CALLS_PER_CYCLE } from './budget'
import { RelevanceGate, fingerprintOf, severityRank, type Scorer } from './gate'
import { defaultState } from './persist'
import type { EngineState, InsightCandidate } from './types'

const NOW = Date.parse('2026-11-03T12:00:00.000Z')

function candidate(over: Partial<InsightCandidate> = {}): InsightCandidate {
  return {
    origin: 'workspace',
    title: 'No Test Script Defined',
    description: 'This folder has a package.json with no "test" script.',
    severity: 'warning',
    confidence: 0.8,
    suggestedAction: 'Add a test script.',
    sourceFile: 'package.json',
    workspacePath: 'D:/watched/folder',
    workspaceLabel: 'folder',
    evidence: [{ kind: 'scan', detail: 'seen while reading folder', ref: 'D:/watched/folder|package.json' }],
    triggerId: 'trg_1',
    triggerKind: 'heartbeat',
    ...over
  }
}

function stateAt(level: EngineState['level'], over: Partial<EngineState> = {}): EngineState {
  const state = defaultState(NOW)
  state.level = level
  state.cadenceMinutes = level === 'high' ? 15 : 30
  state.minSeverity = level === 'high' ? 'info' : 'suggestion'
  return { ...state, ...over }
}

describe('proactive RelevanceGate', () => {
  it('rejects everything while the level is off', async () => {
    const gate = new RelevanceGate()
    const verdict = await gate.evaluate({ candidate: candidate(), known: [], state: stateAt('off'), cycleLlmCalls: 0 })
    expect(verdict.verdict).toBe('reject')
  })

  it('never re-raises a fingerprint the person already dismissed or acted', async () => {
    const gate = new RelevanceGate()
    const fp = fingerprintOf('D:/watched/folder', 'No Test Script Defined', 'warning', 'package.json')
    const verdict = await gate.evaluate({
      candidate: candidate(),
      known: [{ fingerprint: fp, status: 'dismissed' }],
      state: stateAt('balanced'),
      cycleLlmCalls: 0
    })
    expect(verdict.verdict).toBe('reject')
    if (verdict.verdict === 'reject') expect(verdict.reason).toMatch(/already decided/i)
  })

  it('drops findings quieter than the level\'s severity floor', async () => {
    const gate = new RelevanceGate()
    const quiet = candidate({ title: 'Unlinked notes', severity: 'info', description: 'loose notes' })
    const verdict = await gate.evaluate({ candidate: quiet, known: [], state: stateAt('balanced'), cycleLlmCalls: 0 })
    expect(verdict.verdict).toBe('reject')
    const atHigh = await gate.evaluate({ candidate: quiet, known: [], state: stateAt('high'), cycleLlmCalls: 0 })
    expect(atHigh.verdict).toBe('accept')
  })

  it('rejects weak evidence under the confidence floor', async () => {
    const gate = new RelevanceGate()
    const verdict = await gate.evaluate({
      candidate: candidate({ confidence: 0.2, severity: 'suggestion' }),
      known: [],
      state: stateAt('balanced'),
      cycleLlmCalls: 0
    })
    expect(verdict.verdict).toBe('reject')
  })

  it('a clearly strong finding is accepted by rules alone — no LLM spend', async () => {
    const gate = new RelevanceGate()
    let scorerCalls = 0
    const scorer: Scorer = async () => {
      scorerCalls += 1
      return 0.9
    }
    gate.setScorer(scorer)
    const verdict = await gate.evaluate({ candidate: candidate(), known: [], state: stateAt('balanced'), cycleLlmCalls: 0 })
    expect(verdict.verdict).toBe('accept')
    expect(verdict.verdict === 'accept' && verdict.usedLlm).toBe(false)
    expect(scorerCalls).toBe(0)
  })

  it('a borderline finding is blended with the cheap LLM read when one exists', async () => {
    const gate = new RelevanceGate()
    gate.setScorer(async () => 0.95)
    // suggestion @ 0.5 confidence @ 0.85 trust: rule score ~0.47 — under the
    // balanced bar on its own, comfortably over it once blended with 0.95.
    const discounted = stateAt('balanced', { weights: { workspace: 0.85 } })
    const borderline = candidate({ title: 'Missing docs', severity: 'suggestion', confidence: 0.5, sourceFile: undefined, description: 'nothing written down' })
    const verdict = await gate.evaluate({ candidate: borderline, known: [], state: discounted, cycleLlmCalls: 0 })
    expect(verdict.verdict).toBe('accept')
    if (verdict.verdict === 'accept') {
      expect(verdict.usedLlm).toBe(true)
      expect(verdict.score).toBeGreaterThan(0.5)
    }
  })

  it('a missing or failing scorer is "no opinion", never a veto and never a pass', async () => {
    const gate = new RelevanceGate()
    const discounted = stateAt('balanced', { weights: { workspace: 0.85 } })
    const borderline = candidate({ title: 'Missing docs', severity: 'suggestion', confidence: 0.5, sourceFile: undefined, description: 'nothing written down' })
    gate.setScorer(async () => null)
    const nullVerdict = await gate.evaluate({ candidate: borderline, known: [], state: discounted, cycleLlmCalls: 0 })
    expect(nullVerdict.verdict).toBe('reject') // rule score below the bar, no opinion: stays rejected
    gate.setScorer(async () => {
      throw new Error('provider down')
    })
    const throwVerdict = await gate.evaluate({ candidate: borderline, known: [], state: discounted, cycleLlmCalls: 0 })
    expect(throwVerdict.verdict).toBe('reject')
    const strong = await gate.evaluate({ candidate: candidate(), known: [], state: stateAt('balanced'), cycleLlmCalls: 0 })
    expect(strong.verdict).toBe('accept') // a warning stands on rules alone even when the scorer throws
  })

  it('stops calling the scorer once the per-cycle token budget is spent', async () => {
    const gate = new RelevanceGate()
    let scorerCalls = 0
    gate.setScorer(async () => {
      scorerCalls += 1
      return 0.95
    })
    const discounted = stateAt('balanced', { weights: { workspace: 0.85 } })
    const borderline = candidate({ title: 'Missing docs', severity: 'suggestion', confidence: 0.5, sourceFile: undefined, description: 'nothing written down' })
    const verdict = await gate.evaluate({ candidate: borderline, known: [], state: discounted, cycleLlmCalls: LLM_CALLS_PER_CYCLE })
    expect(scorerCalls).toBe(0)
    expect(verdict.verdict).toBe('reject') // under the bar on rules alone and no calls left: noise dies here
  })

  it('learned weights sink an origin the person keeps dismissing', async () => {
    const gate = new RelevanceGate()
    const discounted = stateAt('balanced', { weights: { workspace: 0.2 } })
    const verdict = await gate.evaluate({
      candidate: candidate({ title: 'Missing docs', severity: 'suggestion', confidence: 0.5, sourceFile: undefined, description: 'nothing' }),
      known: [],
      state: discounted,
      cycleLlmCalls: LLM_CALLS_PER_CYCLE
    })
    expect(verdict.verdict).toBe('reject')
    const sameCandidateFullTrust = await gate.evaluate({
      candidate: candidate({ title: 'Missing docs', severity: 'suggestion', confidence: 0.5, sourceFile: undefined, description: 'nothing' }),
      known: [],
      state: stateAt('balanced'),
      cycleLlmCalls: LLM_CALLS_PER_CYCLE
    })
    expect(sameCandidateFullTrust.verdict).toBe('accept')
  })

  it('fingerprints are stable across descriptions/counts but change with the finding', () => {
    const a = fingerprintOf('D:/Watched/Folder/', 'No Test Script Defined', 'warning', 'package.json')
    const b = fingerprintOf('d:/watched/folder', 'no test script defined', 'warning', 'package.json')
    expect(a).toBe(b)
    expect(a.startsWith('fp_')).toBe(true)
    const c = fingerprintOf('D:/watched/folder', 'A different finding', 'warning', undefined)
    expect(c).not.toBe(a)
    expect(severityRank('warning')).toBeGreaterThan(severityRank('suggestion'))
  })
})
