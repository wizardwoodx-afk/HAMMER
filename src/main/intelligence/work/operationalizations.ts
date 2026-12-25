/**
 * Research operationalization records for the Work Intelligence capabilities.
 *
 *   paper -> findings (find-*) -> mechanisms (mech-*) -> features (feat-*) -> tests
 *
 * Each feature id matches an executable capability in this subtree, so a
 * corrected or superseded paper can be traced to the code it influenced.
 * Descriptions are derived from the corpus row (title, theme, scope and
 * caution) and have NOT been checked against the full text; the records are
 * candidates for human review, not approved principles.
 */
import { ResearchOperationalizationSchema } from '../../evidence/operationalization'
import type { ResearchOperationalization } from '../../evidence/operationalization'

export const hypothesisExperimentOperationalization = ResearchOperationalizationSchema.parse({
  kind: 'operationalization',
  researchId: 'ev-scientific-entrepreneurial-decision-making',
  paperId: 'B08',
  findings: [
    {
      id: 'find-testable-entrepreneurial-hypotheses',
      description:
        'Entrepreneurial decisions can be treated as testable hypotheses: state a prediction, run a minimal test, and pre-commit the evidence threshold and the pivot condition. The randomized trial studied this scientific approach against intuition-based training in Italian startups.',
      researchDesign: 'Randomized controlled trial with 116 Italian startups followed for approximately one year',
      supportingEvidence: ['Corpus row B08 (title, research theme, scope and suggested agent use)'],
      limitations: ['The trial effect is not extracted in this repository, so no claim is made about how much the approach improved outcomes.']
    }
  ],
  mechanisms: [
    {
      id: 'mech-belief-to-test',
      description:
        'Convert a stated business belief into a falsifiable hypothesis, a minimal test, a success metric and an adopt/iterate/drop rule, keeping the epistemic status of every field explicit.',
      constructs: ['falsifiability', 'prediction', 'minimal test', 'success metric', 'decision rule', 'epistemic label'],
      inputVariables: ['business belief', 'metric', 'baseline', 'success threshold', 'failure threshold', 'test design', 'timeframe'],
      outputVariables: ['hypothesis', 'prediction', 'minimal test', 'success metric', 'decision rule'],
      applicableConditions: ['A belief is stated and a decision depends on it', 'The outcome can be observed within a bounded test window'],
      knownModerators: ['Whether thresholds are set before the test', 'Quality of the measurement', 'How representative the test sample is']
    }
  ],
  executableFeatures: [
    {
      id: 'feat-hypothesis-experiment',
      sourceFindingIds: ['find-testable-entrepreneurial-hypotheses'],
      capability:
        'Turn a business belief into a falsifiable hypothesis, minimal test, success metric and adopt/iterate/drop decision rule, refusing unfalsifiable claims and labelling each field evidence, assumption or forecast.',
      implementationType: 'workflow-orchestration',
      requiredInputs: ['belief'],
      expectedOutputs: ['hypothesis', 'prediction', 'minimalTest', 'successMetric', 'decisionRule'],
      executionConditions: ['hypothesis', 'experiment', 'test a belief', 'validate an assumption', 'pivot', 'will this work'],
      validationTests: [
        'A falsifiable belief with thresholds yields a plan whose prediction is labelled forecast.',
        'An unfalsifiable belief is refused with the reasons it cannot be tested.',
        'Missing thresholds leave the decision rule explicitly blocked rather than inventing numbers.'
      ],
      limitations: ['The plan is only as good as the metric and thresholds the owner supplies', 'A positive test supports but never proves the belief']
    }
  ],
  applicability: { personal: false, work: true, shared: false },
  evidenceQuality: {
    strength: 'weak',
    designSummary: 'Single randomized controlled trial in a specific startup population and country.',
    notes: ['The workbook tier S is a selection priority, not evidence strength.', 'No effect size has been extracted from the paper in this repository.']
  },
  limitations: ['Finding descriptions are derived from the corpus row and have not been checked against the full text.'],
  validationRequirements: [
    'Capability tests cover the happy path, edge cases, invalid input and the finding mechanism (unfalsifiable beliefs are refused).',
    'Human review before any principle or policy is derived from this record.'
  ]
})

export const structuredInterviewOperationalization = ResearchOperationalizationSchema.parse({
  kind: 'operationalization',
  researchId: 'ev-personnel-selection-validity',
  paperId: 'H02',
  findings: [
    {
      id: 'find-selection-validity-needs-recorrection',
      description:
        'Validity estimates for personnel-selection methods depend on how range restriction is corrected; older meta-analytic rankings should be re-derived rather than treated as fixed constants, and predictive validity must be examined together with adverse impact.',
      researchDesign: 'Reanalysis of prior validity meta-analyses',
      supportingEvidence: ['Corpus row H02 (title, research theme and suggested agent use)'],
      limitations: ['The corpus cautions that job analysis and local validation are still required and fairness must be audited in the actual hiring context.']
    }
  ],
  mechanisms: [
    {
      id: 'mech-structured-scoring-uncertainty',
      description:
        'Aggregate anchored 1-5 ratings across competencies with explicit weights, and expose how uncertain the aggregate is from the number of rated answers.',
      constructs: ['structured interview', 'anchored rating scale', 'competency weight', 'score uncertainty', 'evidence coverage'],
      inputVariables: ['fixed questions', 'anchored 1-5 ratings', 'per-competency weights'],
      outputVariables: ['overall score', '95% range', 'confidence label', 'warnings'],
      applicableConditions: ['Questions, anchors and weights are fixed before the interview', 'A human makes the final personnel decision'],
      knownModerators: ['Number of rated answers', 'Spread of ratings', 'Whether every competency was assessed']
    }
  ],
  executableFeatures: [
    {
      id: 'feat-structured-interview-score',
      sourceFindingIds: ['find-selection-validity-needs-recorrection'],
      capability:
        'Score a structured interview with anchored 1-5 ratings and per-competency weights, report a calibrated score with an explicit uncertainty range, and never recommend hiring or rejecting.',
      implementationType: 'deterministic-algorithm',
      requiredInputs: ['questions with anchored 1-5 ratings', 'competencyWeights'],
      expectedOutputs: ['overall score', 'uncertainty range', 'confidence label', 'warnings'],
      executionConditions: ['interview', 'candidate', 'hiring', 'structured interview', 'score answers', 'competency'],
      validationTests: [
        'A fully rated interview produces the weighted mean and a 0-100 rescale.',
        'A single rated answer produces the full-scale range and very-low confidence.',
        'Invalid ratings, anchors or weights are refused with reasons.',
        'The output contains no hiring recommendation and warns that one interview is weak evidence.'
      ],
      limitations: ['A score is evidence for a human decision, not a prediction of job performance', 'The uncertainty range uses a normal approximation']
    }
  ],
  applicability: { personal: false, work: true, shared: false },
  evidenceQuality: {
    strength: 'moderate',
    designSummary: 'Reanalysis of meta-analytic selection-validity evidence; the corpus cautions that local validation and fairness auditing are still required.',
    notes: ['The workbook tier S is a selection priority, not evidence strength.', 'No validity coefficient has been extracted from the paper in this repository.']
  },
  limitations: ['Finding descriptions are derived from the corpus row and have not been checked against the full text.'],
  validationRequirements: [
    'Capability tests cover the happy path, edge cases, invalid input and the finding mechanism (a hollow interview is low confidence).',
    'A fairness review of any interview design before it is used with candidates.'
  ]
})

export const psychologicalSafetyOperationalization = ResearchOperationalizationSchema.parse({
  kind: 'operationalization',
  researchId: 'ev-psychological-safety-meta-analysis',
  paperId: 'S04',
  findings: [
    {
      id: 'find-psafety-team-context',
      description:
        'Psychological safety is a team-context construct with antecedents and outcomes, synthesized across 136 independent samples. It is not the absence of standards or accountability.',
      researchDesign: 'Meta-analytic review and extension',
      supportingEvidence: ['Corpus row S04 (title, research theme, scope and caution)'],
      limitations: ['Specific effect sizes are not extracted in this repository.']
    }
  ],
  mechanisms: [
    {
      id: 'mech-psafety-context-indicators',
      description:
        'Read a communication context for psychological-safety indicators (voice, dissent, blame, humiliation, blocker disclosure), summarize tone and risk, and keep the result advisory with no authority.',
      constructs: ['voice', 'dissent', 'blame', 'humiliation', 'blocker disclosure', 'tone', 'risk'],
      inputVariables: ['text', 'optional context'],
      outputVariables: ['indicators', 'tone', 'risk', 'confidence'],
      applicableConditions: ['A team or interpersonal communication excerpt is available', 'A human can check the reading with the people involved'],
      knownModerators: ['Text length and context', 'Analyzer quality', 'Cultural and language differences']
    }
  ],
  executableFeatures: [
    {
      id: 'feat-psafety-context-analysis',
      sourceFindingIds: ['find-psafety-team-context'],
      capability:
        'Analyze a communication context for psychological-safety indicators through an injected analyzer, validate and clamp the output, and keep the result advisory with no authority.',
      implementationType: 'model-assisted-mechanism',
      requiredInputs: ['text'],
      expectedOutputs: ['indicators', 'tone', 'risk', 'confidence'],
      executionConditions: ['psychological safety', 'speak up', 'dissent', 'retrospective', 'blocker', 'team conflict', 'meeting tone'],
      validationTests: [
        'A valid analyzer result is passed through with confidence clamped to [0, 1].',
        'Invalid analyzer output falls back to a conservative unknown result.',
        'An analyzer that returns extra permission fields cannot grant anything.',
        'An analyzer that throws produces the conservative fallback.'
      ],
      limitations: ['The analysis is only as good as the injected analyzer and the text supplied', 'Indicators are signals, not a measurement of psychological safety']
    }
  ],
  applicability: { personal: true, work: true, shared: true },
  evidenceQuality: {
    strength: 'moderate',
    designSummary: 'Large meta-analysis across 136 independent samples; the corpus cautions that psychological safety is not the absence of standards.',
    notes: ['The workbook tier S is a selection priority, not evidence strength.', 'No effect size has been extracted from the paper in this repository.']
  },
  limitations: ['Finding descriptions are derived from the corpus row and have not been checked against the full text.'],
  validationRequirements: [
    'Capability tests cover the happy path, edge cases, invalid input and the finding mechanism (invalid model output cannot claim safety or grant permission).',
    'Human review before any principle or policy is derived from this record.'
  ]
})

export const intuitionCalibrationOperationalization = ResearchOperationalizationSchema.parse({
  kind: 'operationalization',
  researchId: 'ev-intuitive-expertise-conditions',
  paperId: 'D01',
  findings: [
    {
      id: 'find-intuition-requires-valid-conditions',
      description:
        'Intuition is more likely to be trustworthy when the environment has stable regularities and the decision maker receives valid feedback. Experience alone does not establish expertise.',
      researchDesign: 'Theoretical synthesis comparing heuristics-and-biases and naturalistic decision-making traditions',
      supportingEvidence: ['Corpus row D01 (title, research theme and caution)'],
      limitations: ['A theoretical synthesis, not new empirical data; the corpus cautions that not all intuition is bias and not all experience creates expertise.']
    }
  ],
  mechanisms: [
    {
      id: 'mech-intuition-trust-calibration',
      description: 'Map explicit situational conditions (regularity, feedback, experience, decision volume) onto a trust/verify/defer verdict with reasons.',
      constructs: ['domain regularity', 'feedback validity', 'experience depth', 'decision volume', 'calibration verdict'],
      inputVariables: ['domain', 'regularity', 'feedback', 'experienceYears', 'decisionsMade', 'outcomeTracking'],
      outputVariables: ['verdict', 'confidence', 'reasons', 'missing'],
      applicableConditions: ['A person asks whether to trust an intuitive judgment', 'The situation can be described in terms of regularity and feedback'],
      knownModerators: ['Honesty of the self-reported conditions', 'Whether feedback is actually informative']
    }
  ],
  executableFeatures: [
    {
      id: 'feat-intuition-calibration',
      sourceFindingIds: ['find-intuition-requires-valid-conditions'],
      capability:
        'Decide whether intuition is likely trustworthy from domain regularity, feedback availability and experience depth, returning trust, verify or defer with reasons and no claim of certainty.',
      implementationType: 'decision-engine',
      requiredInputs: ['domain', 'regularity', 'feedback'],
      expectedOutputs: ['verdict', 'reasons', 'confidence'],
      executionConditions: ['intuition', 'gut feeling', 'expert judgment', 'trust my judgment', 'calibration', 'should i trust'],
      validationTests: [
        'A regular domain with immediate feedback and deep experience returns trust.',
        'Low regularity or absent feedback returns defer even with long experience.',
        'Unknown conditions return verify and list what is missing.',
        'Confidence never exceeds the documented cap.'
      ],
      limitations: ['Depends on honest regularity and feedback assessments', 'Advises about intuition in general, not the correctness of one call']
    }
  ],
  applicability: { personal: false, work: true, shared: false },
  evidenceQuality: {
    strength: 'weak',
    designSummary: 'Theoretical synthesis, no new data; the corpus cautions about transferring it mechanically.',
    notes: ['The workbook tier S is a selection priority, not evidence strength.', 'No empirical effect size exists to extract.']
  },
  limitations: ['Finding descriptions are derived from the corpus row and have not been checked against the full text.'],
  validationRequirements: [
    'Capability tests cover the happy path, edge cases, invalid input and the finding mechanism (experience without feedback never yields trust).',
    'Human review before any principle or policy is derived from this record.'
  ]
})

export const cashConversionOperationalization = ResearchOperationalizationSchema.parse({
  kind: 'operationalization',
  researchId: 'ev-working-capital-profitability',
  paperId: 'O03',
  findings: [
    {
      id: 'find-working-capital-tradeoffs',
      description:
        'Working-capital components (inventory, receivables, payables) and the cash conversion cycle are the levers a profitability review examines, and aggressive working-capital policies trade profitability against liquidity and counterparty risk.',
      researchDesign: 'Meta-analysis of 46 research articles',
      supportingEvidence: ['Corpus row O03 (title, research theme and caution)'],
      limitations: ['The direction and size of the effects are not extracted in this repository.']
    }
  ],
  mechanisms: [
    {
      id: 'mech-cash-conversion',
      description: 'Compute DIO, DSO and DPO from accounting amounts, combine them into the cash conversion cycle, and expose the exact cash effect of a one-day change in each component.',
      constructs: ['days inventory outstanding', 'days sales outstanding', 'days payable outstanding', 'cash conversion cycle', 'cash tied up'],
      inputVariables: ['inventory', 'receivables', 'payables', 'costOfGoodsSold', 'revenue', 'purchases', 'periodDays'],
      outputVariables: ['dioDays', 'dsoDays', 'dpoDays', 'cccDays', 'cashTiedUp', 'componentEffects'],
      applicableConditions: ['The accounting amounts are available and internally consistent', 'The user wants arithmetic, not a policy recommendation'],
      knownModerators: ['Accounting definitions', 'Seasonality', 'Whether purchases or COGS is the right DPO denominator']
    }
  ],
  executableFeatures: [
    {
      id: 'feat-cash-conversion-cycle',
      sourceFindingIds: ['find-working-capital-tradeoffs'],
      capability:
        'Compute the cash conversion cycle (DIO + DSO − DPO), the cash tied up in operations and the effect of a change in each component, with input validation and explicit formulas.',
      implementationType: 'deterministic-algorithm',
      requiredInputs: ['inventory', 'receivables', 'payables', 'costOfGoodsSold', 'revenue'],
      expectedOutputs: ['dioDays', 'dsoDays', 'dpoDays', 'cccDays', 'cashTiedUp', 'componentEffects'],
      executionConditions: ['cash conversion cycle', 'working capital', 'receivables', 'payables', 'inventory', 'dio', 'dso', 'dpo'],
      validationTests: [
        'Known inputs produce DIO + DSO − DPO and the cash tied up in operations.',
        'A one-day increase in DIO raises CCC by exactly one day.',
        'A negative CCC is reported with its interpretation, not as a recommendation.',
        'Negative amounts, zero denominators and non-finite numbers are refused.'
      ],
      limitations: ['Only as accurate as the accounting inputs', 'Does not estimate profitability or recommend a policy']
    }
  ],
  applicability: { personal: false, work: true, shared: false },
  evidenceQuality: {
    strength: 'moderate',
    designSummary: 'Meta-analysis of 46 articles; the corpus cautions about liquidity and counterparty risk in aggressive policies.',
    notes: ['The workbook tier S is a selection priority, not evidence strength.', 'No effect size has been extracted from the paper in this repository.']
  },
  limitations: ['Finding descriptions are derived from the corpus row and have not been checked against the full text.'],
  validationRequirements: [
    'Capability tests cover the happy path, edge cases, invalid input and the finding mechanism (a one-day DIO change moves CCC by exactly one day).',
    'Human review before any principle or policy is derived from this record.'
  ]
})

export const workOperationalizations: ResearchOperationalization[] = [
  hypothesisExperimentOperationalization,
  structuredInterviewOperationalization,
  psychologicalSafetyOperationalization,
  intuitionCalibrationOperationalization,
  cashConversionOperationalization
]
