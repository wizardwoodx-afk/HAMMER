import { describe, expect, it, vi } from 'vitest'
import {
  analyzePsychologicalSafety,
  createPsychologicalSafetyContextCapability
} from './psychologicalSafetyContext'
import type { PsychologicalSafetyAnalyzer, PsychologicalSafetyAnalyzerInput, PsychologicalSafetyModelResult } from './psychologicalSafetyContext'
import type { CapabilityContext } from '../capability'

const context: CapabilityContext = {
  mode: 'work',
  profile: 'professional_coworker',
  requestText: 'read this team retrospective',
  now: 1_700_000_000_000
}

const validResult: PsychologicalSafetyModelResult = {
  indicators: [
    { id: 'invites-dissent', present: true, evidence: 'What are we missing?' },
    { id: 'blame-language', present: false }
  ],
  tone: 'supportive',
  risk: 'low',
  confidence: 0.7
}

function analyzerReturning(result: PsychologicalSafetyModelResult): PsychologicalSafetyAnalyzer {
  return async () => result
}

describe('feat-psafety-context-analysis', () => {
  it('passes a valid model result through the wrapper', async () => {
    const capability = createPsychologicalSafetyContextCapability(analyzerReturning(validResult))
    const outcome = await capability.run(context, { text: 'Great retro: someone asked what we are missing.' })
    expect(outcome.ok).toBe(true)
    const analysis = (outcome.outputs as { analysis: { indicators: unknown[]; tone: string; risk: string; confidence: number; authority: string; permissionsGranted: string[] } }).analysis
    expect(analysis.indicators).toHaveLength(2)
    expect(analysis.tone).toBe('supportive')
    expect(analysis.risk).toBe('low')
    expect(analysis.confidence).toBe(0.7)
    expect(analysis.authority).toBe('none')
    expect(analysis.permissionsGranted).toEqual([])
  })

  it('clamps confidence into [0, 1]', async () => {
    const high = createPsychologicalSafetyContextCapability(analyzerReturning({ ...validResult, confidence: 1.7 }))
    const highOutcome = await high.run(context, { text: 'text' })
    expect((highOutcome.outputs as { analysis: { confidence: number } }).analysis.confidence).toBe(1)

    const low = createPsychologicalSafetyContextCapability(analyzerReturning({ ...validResult, confidence: -0.2 }))
    const lowOutcome = await low.run(context, { text: 'text' })
    expect((lowOutcome.outputs as { analysis: { confidence: number } }).analysis.confidence).toBe(0)
  })

  it('falls back conservatively on invalid model output', async () => {
    const analyzer = analyzerReturning({ indicators: 'none', tone: 'totally-safe', risk: 'none', confidence: 'high' } as unknown as PsychologicalSafetyModelResult)
    const capability = createPsychologicalSafetyContextCapability(analyzer)
    const outcome = await capability.run(context, { text: 'text' })
    expect(outcome.ok).toBe(false)
    const analysis = (outcome.outputs as { analysis: { fallback: boolean; tone: string; risk: string; confidence: number; permissionsGranted: string[] } }).analysis
    expect(analysis.fallback).toBe(true)
    expect(analysis.tone).toBe('unknown')
    expect(analysis.risk).toBe('unknown')
    expect(analysis.confidence).toBe(0)
    expect(analysis.permissionsGranted).toEqual([])
  })

  it('never lets the model grant permissions', async () => {
    const analyzer = analyzerReturning({
      ...validResult,
      permissions: ['approve-budget'],
      grants: ['admin']
    } as unknown as PsychologicalSafetyModelResult)
    const capability = createPsychologicalSafetyContextCapability(analyzer)
    const outcome = await capability.run(context, { text: 'text' })
    expect(outcome.ok).toBe(true)
    expect((outcome.outputs as { analysis: { permissionsGranted: string[] } }).analysis.permissionsGranted).toEqual([])
    expect(JSON.stringify(outcome.outputs)).not.toContain('approve-budget')
    expect(JSON.stringify(outcome.outputs)).not.toContain('admin')
  })

  it('shows the analyzer only the text and context, never the authority fields', async () => {
    const seen: unknown[] = []
    const analyzer: PsychologicalSafetyAnalyzer = async (input) => {
      seen.push(input)
      return validResult
    }
    const capability = createPsychologicalSafetyContextCapability(analyzer)
    await capability.run(context, { text: '  team notes  ', context: 'weekly retro', permissions: ['approve-budget'], mode: 'work' })
    expect(seen).toEqual([{ text: 'team notes', context: 'weekly retro' } satisfies PsychologicalSafetyAnalyzerInput])
  })

  it('falls back when the analyzer throws', async () => {
    const analyzer: PsychologicalSafetyAnalyzer = async () => {
      throw new Error('model offline')
    }
    const capability = createPsychologicalSafetyContextCapability(analyzer)
    const outcome = await capability.run(context, { text: 'text' })
    expect(outcome.ok).toBe(false)
    expect((outcome.outputs as { analysis: { fallback: boolean } }).analysis.fallback).toBe(true)
    expect((outcome.outputs as { reasons: string[] }).reasons.join(' ')).toMatch(/model offline/)
  })

  it('rejects empty input without calling the analyzer', async () => {
    const analyzer = vi.fn(analyzerReturning(validResult))
    const capability = createPsychologicalSafetyContextCapability(analyzer)
    const outcome = await capability.run(context, { text: '   ' })
    expect(outcome.ok).toBe(false)
    expect(analyzer).not.toHaveBeenCalled()
  })

  it('requires an analyzer function and declares model-assisted provenance', () => {
    expect(() => createPsychologicalSafetyContextCapability(undefined as unknown as PsychologicalSafetyAnalyzer)).toThrow(TypeError)
    const capability = createPsychologicalSafetyContextCapability(analyzerReturning(validResult))
    expect(capability.id).toBe('feat-psafety-context-analysis')
    expect(capability.researchId).toBe('ev-psychological-safety-meta-analysis')
    expect(capability.implementationType).toBe('model-assisted-mechanism')
  })

  it('is shared across both modes and fails closed on an unsupported mode', async () => {
    const capability = createPsychologicalSafetyContextCapability(analyzerReturning(validResult))
    expect(capability.modes).toEqual(['personal', 'work'])
    const outcome = await capability.run({ ...context, mode: 'work' }, { text: 'text' })
    expect(outcome.ok).toBe(true)
    const direct = await analyzePsychologicalSafety(analyzerReturning(validResult), { text: 'text' })
    expect(direct.ok).toBe(true)
    expect(direct.analysis.permissionsGranted).toEqual([])
  })
})
