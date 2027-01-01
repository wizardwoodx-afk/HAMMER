/**
 * feat-intuition-calibration (D01).
 *
 * Decides whether intuition is likely to be trustworthy in a situation from
 * explicit conditions - domain regularity, feedback availability and
 * experience depth - and returns `trust`, `verify` or `defer` with reasons.
 *
 * Experience alone never earns `trust`: a regular environment and valid
 * feedback are required, because a long career without feedback does not
 * create expertise. The result is a calibration judgment, never certainty.
 */
import type { CapabilityContext, CapabilityMode, CapabilityOutcome, ExecutableCapability } from '../capability'
import { check, failure, isFiniteNumber, isNonEmptyString, isRecord, modeRefusal, round, success } from './common'

export const INTUITION_CALIBRATION_MODES: readonly CapabilityMode[] = ['work']

export const INTUITION_REGULARITIES = ['high', 'medium', 'low', 'unknown'] as const
export type DomainRegularity = (typeof INTUITION_REGULARITIES)[number]

export const INTUITION_FEEDBACK = ['immediate', 'delayed', 'absent', 'unknown'] as const
export type FeedbackQuality = (typeof INTUITION_FEEDBACK)[number]

export const INTUITION_VERDICTS = ['trust', 'verify', 'defer'] as const
export type IntuitionVerdict = (typeof INTUITION_VERDICTS)[number]

/**
 * Product defaults, not research coefficients. They are the thresholds this
 * product uses to translate the paper's conditions into a verdict, and they
 * are deliberately conservative.
 */
export const INTUITION_DEFAULTS = {
  minimumExperienceYears: 5,
  strongExperienceYears: 10,
  minimumDecisions: 100,
  minimumTrustScore: 4,
  maximumConfidence: 0.8
} as const

export interface IntuitionCalibrationInput {
  domain: string
  regularity: DomainRegularity
  feedback: FeedbackQuality
  experienceYears?: number
  decisionsMade?: number
  /** Whether the decision maker can see how past decisions turned out. */
  outcomeTracking?: boolean
}

export interface IntuitionReason {
  factor: 'domain-regularity' | 'feedback-quality' | 'experience-depth' | 'decision-volume'
  value: string
  effect: 'supports' | 'undermines' | 'neutral' | 'unknown'
  note: string
}

export interface IntuitionCalibration {
  domain: string
  verdict: IntuitionVerdict
  /** 0..0.8; coverage of specified conditions, never a probability of correctness. */
  confidence: number
  confidenceBasis: string
  reasons: IntuitionReason[]
  missing: string[]
  caveat: string
}

export type IntuitionCalibrationResult = { ok: true; calibration: IntuitionCalibration } | { ok: false; reasons: string[] }

export function calibrateIntuition(input: unknown): IntuitionCalibrationResult {
  if (!isRecord(input)) return { ok: false, reasons: ['input must be an object'] }

  const reasons: string[] = []
  const domain = isNonEmptyString(input.domain) ? input.domain.trim() : ''
  if (!domain) reasons.push('domain must be a non-empty string')

  if (!INTUITION_REGULARITIES.includes(input.regularity as DomainRegularity)) {
    reasons.push(`regularity must be one of ${INTUITION_REGULARITIES.join(', ')}`)
  }
  if (!INTUITION_FEEDBACK.includes(input.feedback as FeedbackQuality)) {
    reasons.push(`feedback must be one of ${INTUITION_FEEDBACK.join(', ')}`)
  }
  if (input.experienceYears !== undefined && (!isFiniteNumber(input.experienceYears) || input.experienceYears < 0 || input.experienceYears > 80)) {
    reasons.push('experienceYears must be a finite number between 0 and 80 when supplied')
  }
  if (
    input.decisionsMade !== undefined &&
    (!isFiniteNumber(input.decisionsMade) || !Number.isInteger(input.decisionsMade) || input.decisionsMade < 0)
  ) {
    reasons.push('decisionsMade must be a non-negative integer when supplied')
  }
  if (input.outcomeTracking !== undefined && typeof input.outcomeTracking !== 'boolean') {
    reasons.push('outcomeTracking must be a boolean when supplied')
  }
  if (reasons.length > 0) return { ok: false, reasons }

  const regularity = input.regularity as DomainRegularity
  const feedback = input.feedback as FeedbackQuality
  const experienceYears = input.experienceYears as number | undefined
  const decisionsMade = input.decisionsMade as number | undefined
  const outcomeTracking = input.outcomeTracking === true

  let score = 0
  const factorReasons: IntuitionReason[] = []

  switch (regularity) {
    case 'high':
      score += 2
      factorReasons.push({ factor: 'domain-regularity', value: 'high', effect: 'supports', note: 'A regular environment lets experience produce learnable patterns.' })
      break
    case 'medium':
      score += 1
      factorReasons.push({ factor: 'domain-regularity', value: 'medium', effect: 'supports', note: 'Some regularity: patterns exist but change more often.' })
      break
    case 'low':
      score -= 2
      factorReasons.push({ factor: 'domain-regularity', value: 'low', effect: 'undermines', note: 'Low regularity: the same move does not reliably produce the same result, so intuition has little to learn from.' })
      break
    case 'unknown':
      factorReasons.push({ factor: 'domain-regularity', value: 'unknown', effect: 'unknown', note: 'Whether the domain is regular is the first thing to check.' })
      break
  }

  switch (feedback) {
    case 'immediate':
      score += 2
      factorReasons.push({ factor: 'feedback-quality', value: 'immediate', effect: 'supports', note: 'Fast, clear feedback lets experience correct itself.' })
      break
    case 'delayed':
      if (outcomeTracking) {
        score += 1
        factorReasons.push({ factor: 'feedback-quality', value: 'delayed with tracking', effect: 'supports', note: 'Delayed feedback with outcome tracking can still support slow learning.' })
      } else {
        factorReasons.push({ factor: 'feedback-quality', value: 'delayed without tracking', effect: 'neutral', note: 'Delayed feedback without outcome tracking rarely builds valid expertise.' })
      }
      break
    case 'absent':
      score -= 2
      factorReasons.push({ factor: 'feedback-quality', value: 'absent', effect: 'undermines', note: 'Without feedback, experience cannot distinguish skill from luck.' })
      break
    case 'unknown':
      factorReasons.push({ factor: 'feedback-quality', value: 'unknown', effect: 'unknown', note: 'Whether the decision maker ever learns the outcome is unknown.' })
      break
  }

  if (experienceYears === undefined) {
    factorReasons.push({ factor: 'experience-depth', value: 'unknown', effect: 'unknown', note: 'Years of experience were not supplied.' })
  } else if (experienceYears >= INTUITION_DEFAULTS.strongExperienceYears) {
    score += 2
    factorReasons.push({ factor: 'experience-depth', value: `${experienceYears} years`, effect: 'supports', note: 'Deep experience in the domain.' })
  } else if (experienceYears >= INTUITION_DEFAULTS.minimumExperienceYears) {
    score += 1
    factorReasons.push({ factor: 'experience-depth', value: `${experienceYears} years`, effect: 'supports', note: 'Enough time for substantial practice.' })
  } else if (experienceYears >= 2) {
    factorReasons.push({ factor: 'experience-depth', value: `${experienceYears} years`, effect: 'neutral', note: 'Limited experience: not yet a basis for trusting intuition.' })
  } else {
    score -= 1
    factorReasons.push({ factor: 'experience-depth', value: `${experienceYears} years`, effect: 'undermines', note: 'Very little experience in the domain.' })
  }

  if (decisionsMade === undefined) {
    factorReasons.push({ factor: 'decision-volume', value: 'unknown', effect: 'unknown', note: 'The number of similar decisions was not supplied.' })
  } else if (decisionsMade >= INTUITION_DEFAULTS.minimumDecisions) {
    score += 1
    factorReasons.push({ factor: 'decision-volume', value: `${decisionsMade} decisions`, effect: 'supports', note: 'Enough repeated decisions to have practiced the judgment.' })
  } else {
    factorReasons.push({ factor: 'decision-volume', value: `${decisionsMade} decisions`, effect: 'neutral', note: 'Few similar decisions so far.' })
  }

  const blocking = regularity === 'low' || feedback === 'absent'
  const trustConditionsMet =
    regularity === 'high' &&
    (feedback === 'immediate' || (feedback === 'delayed' && outcomeTracking)) &&
    (experienceYears ?? 0) >= INTUITION_DEFAULTS.minimumExperienceYears &&
    score >= INTUITION_DEFAULTS.minimumTrustScore

  const verdict: IntuitionVerdict = blocking ? 'defer' : trustConditionsMet ? 'trust' : 'verify'

  const missing: string[] = []
  if (regularity === 'unknown') missing.push('domain-regularity')
  if (feedback === 'unknown') missing.push('feedback-quality')
  if (experienceYears === undefined) missing.push('experience-depth')
  if (decisionsMade === undefined) missing.push('decision-volume')

  const known = 4 - missing.length
  const confidence = round((known / 4) * INTUITION_DEFAULTS.maximumConfidence, 2)

  return {
    ok: true,
    calibration: {
      domain,
      verdict,
      confidence,
      confidenceBasis: `Coverage of specified conditions (${known}/4), scaled to a maximum of ${INTUITION_DEFAULTS.maximumConfidence} by product default. This is not a probability that the intuition is correct.`,
      reasons: factorReasons,
      missing,
      caveat:
        'This is a calibration judgment about whether intuition is likely to be trustworthy in this situation. It is not a guarantee about any single decision, and it never makes the decision for you.'
    }
  }
}

export const intuitionCalibrationCapability: ExecutableCapability = {
  id: 'feat-intuition-calibration',
  researchId: 'ev-intuitive-expertise-conditions',
  capability:
    'Decide whether intuition is likely trustworthy in a situation from domain regularity, feedback availability and experience depth, returning trust, verify or defer with reasons and no claim of certainty.',
  implementationType: 'decision-engine',
  modes: [...INTUITION_CALIBRATION_MODES],
  executionConditions: ['intuition', 'gut feeling', 'expert judgment', 'trust my judgment', 'calibration', 'should i trust'],
  requiredInputs: ['domain', 'regularity', 'feedback'],
  expectedOutputs: ['verdict', 'reasons', 'confidence'],
  validationTests: [
    'A regular domain with immediate feedback and deep experience returns trust.',
    'Low regularity or absent feedback returns defer even with long experience.',
    'Unknown conditions return verify and list what is missing.',
    'The confidence can never exceed the documented cap.'
  ],
  limitations: [
    'The verdict depends on the honesty of the regularity and feedback assessments.',
    'It advises about intuition in general, not the correctness of one specific call.'
  ],
  run(context: CapabilityContext, input: unknown): CapabilityOutcome {
    const refusal = modeRefusal(INTUITION_CALIBRATION_MODES, context)
    if (refusal) return failure(refusal, {}, [check('mode-supported', false, refusal)])

    const result = calibrateIntuition(input)
    if (!result.ok) {
      return failure('The intuition situation could not be calibrated.', { reasons: result.reasons }, [
        check('input-valid', false, result.reasons.join(' '))
      ])
    }

    const calibration = result.calibration
    return success(
      { calibration, profile: context.profile ?? 'unspecified' },
      `Intuition is ${calibration.verdict} in ${calibration.domain}, with ${calibration.missing.length} condition(s) unspecified.`,
      [
        check('input-valid', true, 'Domain, regularity and feedback were validated.'),
        check('verdict-bounded', INTUITION_VERDICTS.includes(calibration.verdict), `Verdict is one of ${INTUITION_VERDICTS.join(', ')}.`),
        check('confidence-capped', calibration.confidence <= INTUITION_DEFAULTS.maximumConfidence, `Confidence ${calibration.confidence} never exceeds ${INTUITION_DEFAULTS.maximumConfidence}.`),
        check('no-certainty-claim', true, 'The caveat states this is not a guarantee about any single decision.')
      ]
    )
  }
}
