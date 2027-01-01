/**
 * feat-structured-interview-score (H02).
 *
 * Scores a structured interview deterministically: fixed questions with
 * anchored 1-5 scales, a rating per answer, per-competency weights, and an
 * overall score with an explicit uncertainty range derived from the number of
 * rated answers. It only scores. It never recommends hiring or rejecting, and
 * it always warns that a single interview is weak evidence.
 */
import type { CapabilityContext, CapabilityMode, CapabilityOutcome, ExecutableCapability } from '../capability'
import { check, failure, isFiniteNumber, isNonEmptyString, isRecord, modeRefusal, round, success } from './common'

export const STRUCTURED_INTERVIEW_MODES: readonly CapabilityMode[] = ['work']

export const INTERVIEW_SCALE = { min: 1, max: 5 } as const

/**
 * Product defaults, not research coefficients. They decide when the score is
 * allowed to call itself moderately confident; a single interview can never
 * reach `moderate`, let alone `high`.
 */
export const INTERVIEW_CONFIDENCE_DEFAULTS = {
  minimumRatedAnswersForLow: 3,
  minimumRatedAnswersForModerate: 6,
  maximumRangeWidthForModerate: 1
} as const

export interface StructuredInterviewQuestion {
  id: string
  competency: string
  prompt: string
  /** Exactly five anchored descriptions, for ratings 1..5. */
  anchors: string[]
  /** 1..5 when the answer was rated; omitted when it was not. */
  rating?: number
}

export interface StructuredInterviewInput {
  role?: string
  questions: StructuredInterviewQuestion[]
  competencyWeights: Record<string, number>
}

export type InterviewConfidence = 'very-low' | 'low' | 'moderate'

export interface StructuredInterviewScore {
  role: string | null
  overall: number
  overall100: number
  uncertainty: {
    ratedAnswers: number
    standardDeviation: number | null
    standardError: number | null
    margin95: number | null
    range95: [number, number]
    range95_100: [number, number]
    basis: string
  }
  competencies: Array<{ competency: string; weight: number; normalizedWeight: number; score: number; ratedAnswers: number }>
  coverage: { rated: number; total: number; ratio: number }
  confidence: InterviewConfidence
  warnings: string[]
  /** The capability has no authority over the hiring decision. */
  decisionAuthority: 'human'
  /** Deliberately null: a score is evidence, not a decision. */
  decision: null
}

export type StructuredInterviewResult = { ok: true; score: StructuredInterviewScore } | { ok: false; reasons: string[] }

const SINGLE_INTERVIEW_WARNING =
  'A single structured interview is weak evidence: combine it with work samples, job-knowledge tests and other structured assessments before any personnel decision.'

function confidenceFor(ratedAnswers: number, rangeWidth: number): InterviewConfidence {
  if (ratedAnswers < INTERVIEW_CONFIDENCE_DEFAULTS.minimumRatedAnswersForLow) return 'very-low'
  if (ratedAnswers >= INTERVIEW_CONFIDENCE_DEFAULTS.minimumRatedAnswersForModerate && rangeWidth <= INTERVIEW_CONFIDENCE_DEFAULTS.maximumRangeWidthForModerate) {
    return 'moderate'
  }
  return 'low'
}

export function scoreStructuredInterview(input: unknown): StructuredInterviewResult {
  if (!isRecord(input)) return { ok: false, reasons: ['input must be an object'] }

  const rawQuestions = input.questions
  if (!Array.isArray(rawQuestions)) return { ok: false, reasons: ['questions must be an array'] }
  if (rawQuestions.length === 0) return { ok: false, reasons: ['questions must not be empty'] }

  const rawWeights = input.competencyWeights
  if (!isRecord(rawWeights)) return { ok: false, reasons: ['competencyWeights must be an object mapping competency to a positive weight'] }

  const reasons: string[] = []
  if (input.role !== undefined && typeof input.role !== 'string') reasons.push('role must be a string when supplied')

  const weights: Record<string, number> = {}
  for (const [competency, weight] of Object.entries(rawWeights)) {
    if (!isNonEmptyString(competency)) reasons.push('competency weight keys must be non-empty')
    else if (!isFiniteNumber(weight) || weight <= 0) reasons.push(`competency weight for "${competency}" must be a positive finite number`)
    else weights[competency] = weight
  }

  const rated: Array<{ id: string; competency: string; rating: number }> = []
  const seenIds = new Set<string>()

  rawQuestions.forEach((raw, index) => {
    if (!isRecord(raw)) {
      reasons.push(`question ${index} must be an object`)
      return
    }
    const id = isNonEmptyString(raw.id) ? raw.id.trim() : null
    const competency = isNonEmptyString(raw.competency) ? raw.competency.trim() : null
    const prompt = isNonEmptyString(raw.prompt) ? raw.prompt.trim() : null
    const anchors = raw.anchors

    if (!id) reasons.push(`question ${index} needs a non-empty id`)
    else if (seenIds.has(id)) reasons.push(`question id "${id}" is duplicated`)
    else seenIds.add(id)

    if (!competency) reasons.push(`question "${id ?? index}" needs a non-empty competency`)
    if (!prompt) reasons.push(`question "${id ?? index}" needs a non-empty prompt`)
    if (!Array.isArray(anchors) || anchors.length !== 5 || anchors.some((anchor) => !isNonEmptyString(anchor))) {
      reasons.push(`question "${id ?? index}" must have exactly five non-empty anchors (1-5)`)
    }

    if (raw.rating === undefined) return
    if (!isFiniteNumber(raw.rating) || !Number.isInteger(raw.rating) || raw.rating < INTERVIEW_SCALE.min || raw.rating > INTERVIEW_SCALE.max) {
      reasons.push(`question "${id ?? index}" rating must be an integer from ${INTERVIEW_SCALE.min} to ${INTERVIEW_SCALE.max}`)
      return
    }
    if (id && competency) rated.push({ id, competency, rating: raw.rating })
  })

  for (const answer of rated) {
    if (weights[answer.competency] === undefined) {
      reasons.push(`competency "${answer.competency}" has rated answers but no positive weight`)
    }
  }

  if (reasons.length > 0) return { ok: false, reasons: [...new Set(reasons)] }
  if (rated.length === 0) return { ok: false, reasons: ['no rated answers: nothing to score'] }

  const groups = new Map<string, number[]>()
  for (const answer of rated) {
    const ratings = groups.get(answer.competency) ?? []
    ratings.push(answer.rating)
    groups.set(answer.competency, ratings)
  }

  const competencies = [...groups.keys()]
  const totalWeight = competencies.reduce((sum, competency) => sum + weights[competency], 0)
  const entries = competencies.map((competency) => {
    const ratings = groups.get(competency) ?? []
    const mean = ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length
    const weight = weights[competency]
    return { competency, weight, normalizedWeight: weight / totalWeight, score: mean, ratedAnswers: ratings.length }
  })

  const overall = entries.reduce((sum, entry) => sum + entry.score * entry.normalizedWeight, 0)

  const values = rated.map((answer) => answer.rating)
  const n = values.length
  const simpleMean = values.reduce((sum, value) => sum + value, 0) / n
  const standardDeviation = n > 1 ? Math.sqrt(values.reduce((sum, value) => sum + (value - simpleMean) ** 2, 0) / (n - 1)) : null
  const standardError = standardDeviation === null ? null : standardDeviation / Math.sqrt(n)
  // 1.96 is the standard normal-approximation coefficient for a 95% interval.
  const margin95 = standardError === null ? null : 1.96 * standardError
  const low = margin95 === null ? INTERVIEW_SCALE.min : Math.max(INTERVIEW_SCALE.min, overall - margin95)
  const high = margin95 === null ? INTERVIEW_SCALE.max : Math.min(INTERVIEW_SCALE.max, overall + margin95)
  const rangeWidth = high - low

  const toHundred = (value: number): number => round(((value - INTERVIEW_SCALE.min) / (INTERVIEW_SCALE.max - INTERVIEW_SCALE.min)) * 100, 1)

  const warnings = [SINGLE_INTERVIEW_WARNING]
  if (n < INTERVIEW_CONFIDENCE_DEFAULTS.minimumRatedAnswersForLow) {
    warnings.push(`Only ${n} rated answer(s): the uncertainty range is the whole scale until more answers are rated.`)
  }
  if (n < INTERVIEW_CONFIDENCE_DEFAULTS.minimumRatedAnswersForModerate) {
    warnings.push('The normal-approximation range is optimistic with this few answers; treat it as a lower bound on uncertainty.')
  }
  if (n < rawQuestions.length) warnings.push(`${rawQuestions.length - n} question(s) were not rated and are excluded from the score.`)
  if (entries.length === 1) warnings.push('Only one competency contributed to the overall score.')
  if (rangeWidth > 2) warnings.push('The 95% range spans more than two scale points, so the score does not distinguish candidates well.')

  return {
    ok: true,
    score: {
      role: isNonEmptyString(input.role) ? input.role.trim() : null,
      overall: round(overall, 2),
      overall100: toHundred(overall),
      uncertainty: {
        ratedAnswers: n,
        standardDeviation: standardDeviation === null ? null : round(standardDeviation, 3),
        standardError: standardError === null ? null : round(standardError, 3),
        margin95: margin95 === null ? null : round(margin95, 3),
        range95: [round(low, 2), round(high, 2)],
        range95_100: [toHundred(low), toHundred(high)],
        basis:
          'Sample standard deviation of the rated answers divided by sqrt(n), with a 1.96 normal-approximation margin; with fewer than two answers the range is the full 1-5 scale.'
      },
      competencies: entries.map((entry) => ({
        ...entry,
        normalizedWeight: round(entry.normalizedWeight, 3),
        score: round(entry.score, 2)
      })),
      coverage: { rated: n, total: rawQuestions.length, ratio: round(n / rawQuestions.length, 2) },
      confidence: confidenceFor(n, rangeWidth),
      warnings,
      decisionAuthority: 'human',
      decision: null
    }
  }
}

export const structuredInterviewScoreCapability: ExecutableCapability = {
  id: 'feat-structured-interview-score',
  researchId: 'ev-personnel-selection-validity',
  capability:
    'Score a structured interview with anchored 1-5 ratings and per-competency weights, reporting a calibrated score with an explicit uncertainty range; it never recommends hiring or rejecting.',
  implementationType: 'deterministic-algorithm',
  modes: [...STRUCTURED_INTERVIEW_MODES],
  executionConditions: ['interview', 'candidate', 'hiring', 'structured interview', 'score answers', 'competency'],
  requiredInputs: ['questions with anchored 1-5 ratings', 'competencyWeights'],
  expectedOutputs: ['overall score', 'uncertainty range', 'confidence label', 'warnings'],
  validationTests: [
    'A fully rated interview produces the weighted mean and a 0-100 rescale.',
    'A single rated answer produces the full-scale range and very-low confidence.',
    'Invalid ratings, anchors or weights are refused with reasons.',
    'A hollow interview (one answer) is low confidence and the output contains no hiring recommendation.'
  ],
  limitations: [
    'A score is evidence for a human decision, not a prediction of job performance.',
    'The uncertainty range uses a normal approximation that is optimistic for small numbers of answers.'
  ],
  run(context: CapabilityContext, input: unknown): CapabilityOutcome {
    const refusal = modeRefusal(STRUCTURED_INTERVIEW_MODES, context)
    if (refusal) return failure(refusal, {}, [check('mode-supported', false, refusal)])

    const result = scoreStructuredInterview(input)
    if (!result.ok) {
      return failure('The interview could not be scored.', { reasons: result.reasons }, [
        check('input-valid', false, result.reasons.join(' '))
      ])
    }

    const score = result.score
    return success(
      { score, profile: context.profile ?? 'unspecified' },
      'The interview was scored from the ratings supplied. The score is evidence only: no hiring or rejection decision is made or recommended.',
      [
        check('input-valid', true, 'Questions, anchors, ratings and weights were validated.'),
        check('uncertainty-explicit', score.uncertainty.ratedAnswers > 0, `${score.uncertainty.ratedAnswers} rated answer(s); 95% range ${score.uncertainty.range95.join(' to ')}.`),
        check(
          'confidence-calibrated',
          score.confidence !== 'moderate' || score.uncertainty.ratedAnswers >= INTERVIEW_CONFIDENCE_DEFAULTS.minimumRatedAnswersForModerate,
          `Confidence is ${score.confidence} from ${score.uncertainty.ratedAnswers} rated answer(s); a single interview never justifies high confidence.`
        ),
        check('no-hiring-decision', score.decision === null && score.decisionAuthority === 'human', 'The decision remains with the human.')
      ]
    )
  }
}
