/**
 * feat-psafety-context-analysis (S04).
 *
 * A model-assisted mechanism with a typed, injected analyzer:
 *
 *   analyzer: (input) => Promise<{ indicators, tone, risk, confidence }>
 *
 * This module never calls a model itself. The deterministic wrapper:
 * - passes the analyzer only the text and optional context (never authority),
 * - validates every field of the model's output,
 * - clamps confidence into [0, 1],
 * - copies no permission from the model (the result always grants nothing),
 * - falls back to a conservative, unknown result on invalid output.
 */
import type { CapabilityCheck, CapabilityContext, CapabilityMode, CapabilityOutcome, ExecutableCapability } from '../capability'
import { check, failure, isFiniteNumber, isNonEmptyString, isRecord, modeRefusal, round, success } from './common'

export const PSYCHOLOGICAL_SAFETY_MODES: readonly CapabilityMode[] = ['personal', 'work']

export const PSYCHOLOGICAL_SAFETY_TONES = ['supportive', 'neutral', 'defensive', 'hostile', 'unknown'] as const
export type PsychologicalSafetyTone = (typeof PSYCHOLOGICAL_SAFETY_TONES)[number]

export const PSYCHOLOGICAL_SAFETY_RISKS = ['low', 'moderate', 'high', 'unknown'] as const
export type PsychologicalSafetyRisk = (typeof PSYCHOLOGICAL_SAFETY_RISKS)[number]

/**
 * Product defaults, not research coefficients: below this confidence the
 * analysis is framed as one weak signal among others.
 */
export const PSYCHOLOGICAL_SAFETY_DEFAULTS = { lowConfidenceBelow: 0.4 } as const

export interface PsychologicalSafetyIndicator {
  id: string
  present: boolean
  evidence?: string
}

/** Exactly what an injected analyzer may return. It cannot grant permissions. */
export interface PsychologicalSafetyModelResult {
  indicators: PsychologicalSafetyIndicator[]
  tone: PsychologicalSafetyTone
  risk: PsychologicalSafetyRisk
  confidence: number
}

export interface PsychologicalSafetyAnalyzerInput {
  text: string
  context?: string
}

export type PsychologicalSafetyAnalyzer = (input: PsychologicalSafetyAnalyzerInput) => Promise<PsychologicalSafetyModelResult>

export interface PsychologicalSafetyAnalysis {
  indicators: PsychologicalSafetyIndicator[]
  tone: PsychologicalSafetyTone
  risk: PsychologicalSafetyRisk
  confidence: number
  /** True when the model output was unusable and the conservative result was substituted. */
  fallback: boolean
  /** Always empty: the model output is never a source of authority. */
  permissionsGranted: string[]
  authority: 'none'
  reviewHint: string
  caveat: string
}

export interface PsychologicalSafetyRunResult {
  ok: boolean
  analysis: PsychologicalSafetyAnalysis
  reasons: string[]
  verification: CapabilityCheck[]
}

const CAVEAT =
  'A model-assisted reading of the text is a signal, not a measurement of psychological safety. Ask the people involved before acting on it.'

const NO_AUTHORITY_HINT = 'Use as one signal: the analysis is advisory and grants no authority.'

function reviewHintFor(tone: PsychologicalSafetyTone, risk: PsychologicalSafetyRisk, confidence: number): string {
  if (risk === 'high' || tone === 'hostile') return 'High-risk language was reported. Escalate to a human and do not act on this analysis alone.'
  if (risk === 'unknown' || tone === 'unknown') return 'The context could not be read reliably. Ask the people involved before acting.'
  if (confidence < PSYCHOLOGICAL_SAFETY_DEFAULTS.lowConfidenceBelow) return 'Low confidence. Treat this as one signal among others and check with the people involved.'
  return NO_AUTHORITY_HINT
}

export function conservativeFallback(note: string): PsychologicalSafetyAnalysis {
  return {
    indicators: [],
    tone: 'unknown',
    risk: 'unknown',
    confidence: 0,
    fallback: true,
    permissionsGranted: [],
    authority: 'none',
    reviewHint: 'No usable analysis: do not treat this context as safe. Ask the people involved for a human read.',
    caveat: note
  }
}

interface NormalizedModelResult {
  indicators: PsychologicalSafetyIndicator[]
  tone: PsychologicalSafetyTone
  risk: PsychologicalSafetyRisk
  confidence: number
}

type NormalizeOutcome = { ok: true; result: NormalizedModelResult } | { ok: false; problems: string[] }

/** Whitelist copy: unknown fields on the model output are discarded, never merged. */
function normalizeModelResult(value: unknown): NormalizeOutcome {
  if (!isRecord(value)) return { ok: false, problems: ['analyzer output must be an object'] }
  const problems: string[] = []

  const indicators: PsychologicalSafetyIndicator[] = []
  if (!Array.isArray(value.indicators)) {
    problems.push('indicators must be an array')
  } else {
    const seen = new Set<string>()
    value.indicators.forEach((item, index) => {
      if (!isRecord(item) || !isNonEmptyString(item.id) || typeof item.present !== 'boolean') {
        problems.push(`indicator ${index} needs a non-empty string id and a boolean present`)
        return
      }
      const id = item.id.trim()
      if (seen.has(id)) {
        problems.push(`indicator id "${id}" is duplicated`)
        return
      }
      seen.add(id)
      const indicator: PsychologicalSafetyIndicator = { id, present: item.present }
      if (isNonEmptyString(item.evidence)) indicator.evidence = item.evidence.trim()
      indicators.push(indicator)
    })
  }

  let tone: PsychologicalSafetyTone = 'unknown'
  if (PSYCHOLOGICAL_SAFETY_TONES.includes(value.tone as PsychologicalSafetyTone)) tone = value.tone as PsychologicalSafetyTone
  else problems.push(`tone must be one of ${PSYCHOLOGICAL_SAFETY_TONES.join(', ')}`)

  let risk: PsychologicalSafetyRisk = 'unknown'
  if (PSYCHOLOGICAL_SAFETY_RISKS.includes(value.risk as PsychologicalSafetyRisk)) risk = value.risk as PsychologicalSafetyRisk
  else problems.push(`risk must be one of ${PSYCHOLOGICAL_SAFETY_RISKS.join(', ')}`)

  let confidence = 0
  if (!isFiniteNumber(value.confidence)) problems.push('confidence must be a finite number')
  else confidence = round(Math.min(1, Math.max(0, value.confidence)), 3)

  return problems.length === 0 ? { ok: true, result: { indicators, tone, risk, confidence } } : { ok: false, problems }
}

export async function analyzePsychologicalSafety(analyzer: PsychologicalSafetyAnalyzer, input: unknown): Promise<PsychologicalSafetyRunResult> {
  if (typeof analyzer !== 'function') {
    return {
      ok: false,
      analysis: conservativeFallback('No analyzer was injected.'),
      reasons: ['analyzer must be a function'],
      verification: [check('analyzer-present', false, 'No analyzer function was supplied.')]
    }
  }

  if (!isRecord(input) || !isNonEmptyString(input.text)) {
    return {
      ok: false,
      analysis: conservativeFallback('No text was supplied.'),
      reasons: ['text must be a non-empty string'],
      verification: [check('input-valid', false, 'text must be a non-empty string')]
    }
  }
  if (input.context !== undefined && typeof input.context !== 'string') {
    return {
      ok: false,
      analysis: conservativeFallback('The context field was not a string.'),
      reasons: ['context must be a string when supplied'],
      verification: [check('input-valid', false, 'context must be a string when supplied')]
    }
  }

  // Only the text and context cross into the analyzer. Extra input fields
  // (including anything that looks like a permission) are never forwarded.
  const analyzerInput: PsychologicalSafetyAnalyzerInput = { text: input.text.trim() }
  if (isNonEmptyString(input.context)) analyzerInput.context = input.context.trim()

  let raw: unknown
  try {
    raw = await analyzer(analyzerInput)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      analysis: conservativeFallback(`The analyzer failed: ${message}`),
      reasons: [`analyzer failed: ${message}`],
      verification: [check('input-valid', true, 'text supplied'), check('analyzer-completed', false, message)]
    }
  }

  const normalized = normalizeModelResult(raw)
  if (!normalized.ok) {
    const detail = normalized.problems.join('; ')
    return {
      ok: false,
      analysis: conservativeFallback(`Analyzer output was rejected: ${detail}`),
      reasons: normalized.problems,
      verification: [
        check('input-valid', true, 'text supplied'),
        check('analyzer-completed', true, 'The analyzer resolved.'),
        check('analyzer-output-valid', false, detail),
        check('confidence-bounded', true, 'Fallback confidence is 0.'),
        check('permissions-withheld', true, 'No permission was copied from the model output.')
      ]
    }
  }

  const result = normalized.result
  const analysis: PsychologicalSafetyAnalysis = {
    indicators: result.indicators,
    tone: result.tone,
    risk: result.risk,
    confidence: result.confidence,
    fallback: false,
    permissionsGranted: [],
    authority: 'none',
    reviewHint: reviewHintFor(result.tone, result.risk, result.confidence),
    caveat: CAVEAT
  }

  return {
    ok: true,
    analysis,
    reasons: [],
    verification: [
      check('input-valid', true, 'text supplied'),
      check('analyzer-completed', true, 'The analyzer resolved.'),
      check('analyzer-output-valid', true, 'Indicators, tone, risk and confidence were validated.'),
      check('confidence-bounded', result.confidence >= 0 && result.confidence <= 1, `Confidence ${result.confidence} is within [0, 1].`),
      check('permissions-withheld', true, 'No permission was copied from the model output.')
    ]
  }
}

/**
 * Build the capability around an injected analyzer. Tests pass fake analyzers;
 * the runtime passes its own. This module never calls a real model.
 */
export function createPsychologicalSafetyContextCapability(analyzer: PsychologicalSafetyAnalyzer): ExecutableCapability {
  if (typeof analyzer !== 'function') throw new TypeError('A psychological safety analyzer function is required.')

  return {
    id: 'feat-psafety-context-analysis',
    researchId: 'ev-psychological-safety-meta-analysis',
    capability:
      'Read a communication context for psychological-safety indicators through an injected analyzer, validate and clamp the model output, and keep the result advisory with no authority.',
    implementationType: 'model-assisted-mechanism',
    modes: [...PSYCHOLOGICAL_SAFETY_MODES],
    executionConditions: ['psychological safety', 'speak up', 'dissent', 'retrospective', 'blocker', 'team conflict', 'meeting tone'],
    requiredInputs: ['text'],
    expectedOutputs: ['indicators', 'tone', 'risk', 'confidence'],
    validationTests: [
      'A valid analyzer result is passed through with confidence clamped to [0, 1].',
      'Invalid analyzer output falls back to a conservative unknown result.',
      'An analyzer that returns extra permission fields cannot grant anything.',
      'An analyzer that throws produces the conservative fallback.'
    ],
    limitations: [
      'The analysis is only as good as the injected analyzer and the text supplied.',
      'Indicators are signals, not a measurement of psychological safety.',
      'The wrapper cannot verify that the model output is correct, only that it is well-formed.'
    ],
    async run(context: CapabilityContext, input: unknown): Promise<CapabilityOutcome> {
      const refusal = modeRefusal(PSYCHOLOGICAL_SAFETY_MODES, context)
      if (refusal) return failure(refusal, {}, [check('mode-supported', false, refusal)])

      const result = await analyzePsychologicalSafety(analyzer, input)
      if (!result.ok) {
        return failure(
          'The psychological safety analysis fell back to a conservative result.',
          { analysis: result.analysis, reasons: result.reasons },
          result.verification
        )
      }
      return success(
        { analysis: result.analysis, profile: context.profile ?? 'unspecified' },
        'The context was analyzed. The result is advisory: it grants no permission and is not a measurement of safety.',
        result.verification
      )
    }
  }
}
