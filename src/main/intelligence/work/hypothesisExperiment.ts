/**
 * feat-hypothesis-experiment (B08).
 *
 * Turns a business belief into a falsifiable hypothesis, a minimal test, a
 * success metric and a pre-committed adopt/iterate/drop rule. It refuses a
 * belief that no observation could count against, and every field carries an
 * epistemic label (`evidence`, `assumption`, `forecast`) so an estimate is
 * never presented as a guaranteed outcome.
 *
 * `evidence`   - the value comes from a fact or number the owner supplied.
 * `assumption` - a design choice or inference the planner made.
 * `forecast`   - a predicted future value, never a promise.
 */
import type { CapabilityContext, CapabilityMode, CapabilityOutcome, ExecutableCapability } from '../capability'
import { check, failure, isFiniteNumber, isNonEmptyString, isRecord, modeRefusal, success } from './common'

export const HYPOTHESIS_EXPERIMENT_MODES: readonly CapabilityMode[] = ['work']

export type FieldBasis = 'evidence' | 'assumption' | 'forecast'

export interface LabelledField<T> {
  value: T
  basis: FieldBasis
  note: string
}

export type Direction = 'higher' | 'lower' | 'change'

export interface HypothesisExperimentPlan {
  hypothesis: LabelledField<string>
  prediction: LabelledField<string>
  minimalTest: LabelledField<string>
  successMetric: LabelledField<{
    name: string
    baseline: number | null
    successThreshold: number | null
    failureThreshold: number | null
  }>
  decisionRule: LabelledField<{ adopt: string; iterate: string; drop: string; rule: string }>
  direction: Direction
  falsifiability: { falsifiable: boolean; reasons: string[] }
  warnings: string[]
  outcomeGuarantee: 'none'
}

export type HypothesisExperimentResult =
  | { ok: true; plan: HypothesisExperimentPlan }
  | { ok: false; reasons: string[] }

/* ── Deterministic text checks ─────────────────────────────────────────── */

/** Nouns that name something observable. No `g` flag: `.test` stays stateless. */
const OUTCOME_TERMS =
  /\b(revenue|sales|conversion|churn|retention|margin|profit|cost|expense|burn|runway|cash|pipeline|leads?|bookings?|orders?|tickets?|cycle time|turnaround|hours?|days?|weeks?|error rate|defects?|nps|satisfaction|response rate|open rate|click[- ]?through|refunds?|invoices?|inventory|receivables?|payables?|headcount|time to hire|offer acceptance|absenteeism|utilization|sign-?ups?|activations?|downloads?|traffic|engagement)\b/i

const PREDICTION_TERMS =
  /\b(will|would|should|expect(s|ed)?|predict|increase|decrease|improve|reduce|grow|raise|lower|cut|lift|boost|reach|double|halve|save|convert|retain|drop|shorten|more|less|higher|at least|at most|within)\b/i

const LOWER_TERMS = /\b(reduce|reduces|lower|lowers|cut|cuts|decrease|decreases|save|saves|drop|drops|shorten|shortens|fewer|cheaper)\b/i
const HIGHER_TERMS = /\b(increase|increases|raise|raises|grow|grows|improve|improves|lift|lifts|boost|boosts|double|doubles|expand|expands|convert|converts|retain|retains|more|higher)\b/i

/** Claims that exclude every disconfirming observation by construction. */
const ABSOLUTE_FAILURE = /\b(cannot fail|can't fail|no matter what|infallible|impossible to (fail|lose))\b/i

/** Overconfident wording: allowed, but never rendered as a promise. */
const GUARANTEE_TERMS = /\b(guaranteed?|sure thing|risk-?free|will definitely)\b/i

const VALUE_JUDGMENT = /^\s*(we|our|this|it|the [a-z]+) (is|are|will be) (great|amazing|the best|better|excellent|awesome|strong|world-class|competitive)\b/i

export function assessFalsifiability(belief: string, metric?: string): { falsifiable: boolean; reasons: string[] } {
  const reasons: string[] = []
  const hasOutcome = Boolean(metric) || OUTCOME_TERMS.test(belief)
  if (!hasOutcome) reasons.push('No observable outcome is named: add a metric that can move (revenue, conversion, cycle time, ...).')
  if (ABSOLUTE_FAILURE.test(belief)) reasons.push('The claim rules out failure, so no observation could count against it.')
  const predictive = PREDICTION_TERMS.test(belief) || /\d/.test(belief)
  if (!predictive) reasons.push('The belief states no prediction or comparison that could fail.')
  if (VALUE_JUDGMENT.test(belief) && !PREDICTION_TERMS.test(belief)) {
    reasons.push('A value judgment ("is great/better/best") is not an observation; state what would change and how it would be measured.')
  }
  return { falsifiable: reasons.length === 0, reasons }
}

function inferDirection(text: string): { direction: Direction; ambiguous: boolean } {
  const lower = LOWER_TERMS.test(text)
  const higher = HIGHER_TERMS.test(text)
  if (lower && higher) return { direction: 'change', ambiguous: true }
  if (lower) return { direction: 'lower', ambiguous: false }
  if (higher) return { direction: 'higher', ambiguous: false }
  return { direction: 'change', ambiguous: false }
}

function inferMetric(belief: string): string {
  const match = belief.match(OUTCOME_TERMS)
  return match ? match[0].toLowerCase() : 'the stated outcome'
}

/* ── The planner ───────────────────────────────────────────────────────── */

export function buildExperimentPlan(input: unknown): HypothesisExperimentResult {
  if (!isRecord(input) || !isNonEmptyString(input.belief)) {
    return { ok: false, reasons: ['belief must be a non-empty string'] }
  }
  const belief = input.belief.trim()

  if (input.metric !== undefined && !isNonEmptyString(input.metric)) {
    return { ok: false, reasons: ['metric must be a non-empty string when supplied'] }
  }
  const metric = isNonEmptyString(input.metric) ? input.metric.trim() : undefined

  if (input.test !== undefined && !isNonEmptyString(input.test)) {
    return { ok: false, reasons: ['test must be a non-empty string when supplied'] }
  }
  const test = isNonEmptyString(input.test) ? input.test.trim() : undefined

  const numeric = { baseline: input.baseline, successThreshold: input.successThreshold, failureThreshold: input.failureThreshold }
  for (const [key, value] of Object.entries(numeric)) {
    if (value !== undefined && !isFiniteNumber(value)) return { ok: false, reasons: [`${key} must be a finite number when supplied`] }
  }
  const baseline = numeric.baseline as number | undefined
  const successThreshold = numeric.successThreshold as number | undefined
  const failureThreshold = numeric.failureThreshold as number | undefined

  if (input.timeframeDays !== undefined && (!isFiniteNumber(input.timeframeDays) || !Number.isInteger(input.timeframeDays) || input.timeframeDays <= 0)) {
    return { ok: false, reasons: ['timeframeDays must be a positive integer when supplied'] }
  }
  const timeframeDays = input.timeframeDays as number | undefined

  const falsifiability = assessFalsifiability(belief, metric)
  if (!falsifiability.falsifiable) return { ok: false, reasons: falsifiability.reasons }

  const { direction, ambiguous } = inferDirection(belief)
  if (successThreshold !== undefined && failureThreshold !== undefined) {
    if (direction === 'change') {
      return { ok: false, reasons: ['the better direction is ambiguous: say whether a higher or lower value is better before setting two thresholds'] }
    }
    if (direction === 'lower' && !(successThreshold < failureThreshold)) {
      return { ok: false, reasons: ['when lower is better, successThreshold must be below failureThreshold'] }
    }
    if (direction === 'higher' && !(successThreshold > failureThreshold)) {
      return { ok: false, reasons: ['when higher is better, successThreshold must be above failureThreshold'] }
    }
  }

  const metricName = metric ?? inferMetric(belief)
  const window = timeframeDays !== undefined ? `${timeframeDays} days` : 'the agreed test window'
  const directionWord = direction === 'lower' ? 'fall' : direction === 'higher' ? 'rise' : 'change'
  const comparator =
    direction === 'lower' ? 'lower is better' : direction === 'higher' ? 'higher is better' : 'the better direction must be defined'

  const warnings: string[] = []
  if (ambiguous) warnings.push('Both an increase and a decrease are named; confirm which direction counts as success.')
  if (GUARANTEE_TERMS.test(belief)) warnings.push('Guarantee wording was detected. The plan records it as a forecast, never as a promise.')
  if (baseline === undefined) warnings.push('No baseline was supplied, so the prediction cannot say how far the metric must move from where it is.')
  if (successThreshold === undefined || failureThreshold === undefined) {
    warnings.push('At least one threshold is missing. The decision rule stays blocked rather than inventing a number.')
  }
  if (timeframeDays === undefined) warnings.push('No test window was supplied; set one before running the test.')
  if (baseline !== undefined && successThreshold !== undefined && direction !== 'change') {
    const alreadyThere = direction === 'higher' ? baseline >= successThreshold : baseline <= successThreshold
    if (alreadyThere) warnings.push('The baseline already meets the success threshold; choose a metric or threshold that can still move.')
  }

  const hypothesis: LabelledField<string> = {
    value: `${belief} Measured as ${metricName} (${comparator}).`,
    basis: 'assumption',
    note: 'A hypothesis is a bet that can fail; it is not a promise.'
  }

  const baselineText = baseline !== undefined ? String(baseline) : 'its current level'
  const predictionValue =
    successThreshold !== undefined
      ? `${metricName} will ${directionWord} from ${baselineText} to ${direction === 'lower' ? 'at or below' : 'at or above'} ${successThreshold} within ${window}.`
      : `${metricName} will ${directionWord} from ${baselineText} within ${window}; no numeric threshold was supplied, so this is directional only.`
  const prediction: LabelledField<string> = {
    value: predictionValue,
    basis: 'forecast',
    note: 'A forecast of what the test would show, not a guaranteed outcome.'
  }

  const minimalTest: LabelledField<string> = {
    value:
      test ??
      `Run the smallest change that isolates the belief: vary one lever, keep everything else fixed, and observe ${metricName} for ${window}.`,
    basis: 'assumption',
    note: test
      ? 'The test is the owner\'s design; whether it really isolates the belief is still an assumption.'
      : 'Default test shape (one lever, everything else fixed) because no test was supplied.'
  }

  const successMetric: LabelledField<HypothesisExperimentPlan['successMetric']['value']> = {
    value: {
      name: metricName,
      baseline: baseline ?? null,
      successThreshold: successThreshold ?? null,
      failureThreshold: failureThreshold ?? null
    },
    basis: metric !== undefined ? 'evidence' : 'assumption',
    note: metric !== undefined ? 'The metric was supplied by the owner.' : 'The metric was inferred from the belief text; confirm it measures the belief.'
  }

  let decision: HypothesisExperimentPlan['decisionRule']['value']
  if (successThreshold !== undefined && failureThreshold !== undefined) {
    const adopt = direction === 'lower' ? `${metricName} <= ${successThreshold}` : `${metricName} >= ${successThreshold}`
    const drop = direction === 'lower' ? `${metricName} >= ${failureThreshold}` : `${metricName} <= ${failureThreshold}`
    const iterate =
      direction === 'lower'
        ? `${successThreshold} < ${metricName} < ${failureThreshold}`
        : `${failureThreshold} < ${metricName} < ${successThreshold}`
    decision = {
      adopt,
      iterate,
      drop,
      rule: 'Adopt on the success side, drop on the failure side, iterate in between. Pre-commit the thresholds before the test and do not move them afterwards.'
    }
  } else {
    const missing = [successThreshold === undefined ? 'success' : null, failureThreshold === undefined ? 'failure' : null].filter(Boolean).join(' and ')
    decision = {
      adopt: `Not available: set the ${missing} threshold first.`,
      iterate: `Not available: set the ${missing} threshold first.`,
      drop: `Not available: set the ${missing} threshold first.`,
      rule: `The decision rule is blocked until the ${missing} threshold is pre-committed. No threshold is invented for you.`
    }
  }

  const decisionRule: LabelledField<typeof decision> = {
    value: decision,
    basis: 'assumption',
    note: 'A decision rule is a pre-commitment, not evidence; it only means something if it is fixed before the result.'
  }

  return {
    ok: true,
    plan: {
      hypothesis,
      prediction,
      minimalTest,
      successMetric,
      decisionRule,
      direction,
      falsifiability,
      warnings,
      outcomeGuarantee: 'none'
    }
  }
}

/* ── The capability ────────────────────────────────────────────────────── */

export const hypothesisExperimentCapability: ExecutableCapability = {
  id: 'feat-hypothesis-experiment',
  researchId: 'ev-scientific-entrepreneurial-decision-making',
  capability:
    'Turn a business belief into a falsifiable hypothesis, minimal test, success metric and adopt/iterate/drop decision rule, refusing unfalsifiable claims and labelling every field evidence, assumption or forecast.',
  implementationType: 'workflow-orchestration',
  modes: [...HYPOTHESIS_EXPERIMENT_MODES],
  executionConditions: ['hypothesis', 'experiment', 'test a belief', 'validate an assumption', 'pivot', 'will this work'],
  requiredInputs: ['belief'],
  expectedOutputs: ['hypothesis', 'prediction', 'minimalTest', 'successMetric', 'decisionRule'],
  validationTests: [
    'A falsifiable belief with thresholds yields a plan whose prediction is labelled forecast.',
    'An unfalsifiable belief is refused with the reasons it cannot be tested.',
    'Missing thresholds leave the decision rule explicitly blocked rather than inventing numbers.'
  ],
  limitations: [
    'The plan is only as good as the metric and thresholds the owner supplies.',
    'A positive test supports but never proves the belief.'
  ],
  run(context: CapabilityContext, input: unknown): CapabilityOutcome {
    const refusal = modeRefusal(HYPOTHESIS_EXPERIMENT_MODES, context)
    if (refusal) return failure(refusal, {}, [check('mode-supported', false, refusal)])

    const result = buildExperimentPlan(input)
    if (!result.ok) {
      return failure('The belief cannot be tested as stated.', { refused: true, reasons: result.reasons }, [
        check('claim-falsifiable', false, result.reasons.join(' '))
      ])
    }

    const plan = result.plan
    const fields = [plan.hypothesis, plan.prediction, plan.minimalTest, plan.successMetric, plan.decisionRule]
    const allLabelled = fields.every((field) => field.basis === 'evidence' || field.basis === 'assumption' || field.basis === 'forecast')
    const thresholdsReady = plan.successMetric.value.successThreshold !== null && plan.successMetric.value.failureThreshold !== null

    return success(
      {
        ...plan,
        createdAt: new Date(context.now).toISOString(),
        profile: context.profile ?? 'unspecified'
      },
      'The belief was converted into a testable plan. A passing test supports the belief; it never proves it.',
      [
        check('claim-falsifiable', true, 'An observable outcome and a prediction were identified.'),
        check('fields-labelled', allLabelled, 'Every field carries evidence, assumption or forecast.'),
        check('prediction-is-forecast', plan.prediction.basis === 'forecast', 'The predicted result is labelled forecast, not evidence.'),
        check('no-guaranteed-outcome', plan.outcomeGuarantee === 'none', 'No field asserts a guaranteed business outcome.'),
        check('thresholds-ready', thresholdsReady, thresholdsReady ? 'Both decision thresholds are set.' : 'The decision rule is blocked until thresholds are set.')
      ]
    )
  }
}
