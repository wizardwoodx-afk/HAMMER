/**
 * Research operationalizations for the Personal Intelligence capabilities.
 *
 * Each record is the traceable bridge
 *
 *   paper (ev-*) -> finding (find-*) -> mechanism (mech-*) -> feature (feat-*) -> tests
 *
 * parsed by ResearchOperationalizationSchema. Feature ids match the executable
 * capability ids one-to-one, so `featuresForResearch` answers which capability
 * is affected if a paper is corrected. Nothing here is a claim that a model was
 * trained on the research; the records are reviewed data.
 */
import { ResearchOperationalizationSchema } from '../../evidence'
import type { ResearchOperationalization } from '../../evidence'

export const personalOperationalizations: ResearchOperationalization[] = [
  ResearchOperationalizationSchema.parse({
    kind: 'operationalization',
    researchId: 'ev-p10-implementation-intentions',
    paperId: 'P10',
    findings: [
      {
        id: 'find-if-then-plans',
        description:
          'Specifying a concrete situational cue and the response it should trigger (an implementation intention) supports goal achievement; the meta-analysis synthesizes 94 independent tests.',
        researchDesign: 'Meta-analysis of 94 independent tests',
        supportingEvidence: ['Gollwitzer & Sheeran 2006', 'ev-p10-implementation-intentions'],
        limitations: ['Effects depend on goal commitment, context and execution opportunities.'],
      },
    ],
    mechanisms: [
      {
        id: 'mech-cue-response-link',
        description:
          'A link forms between a concrete cue and the intended action, so encountering the cue makes the action more likely to be initiated.',
        constructs: ['cue', 'response', 'goal commitment'],
        inputVariables: ['goal', 'trigger', 'action'],
        outputVariables: ['normalized if-then statement', 'plan lifecycle state'],
        applicableConditions: ['the goal matters to the person', 'the cue is concrete and likely to be encountered'],
        knownModerators: ['goal commitment', 'context', 'execution opportunities'],
      },
    ],
    executableFeatures: [
      {
        id: 'feat-if-then-plan',
        sourceFindingIds: ['find-if-then-plans'],
        capability: 'Turn a goal into cued if-then plans and track their lifecycle',
        implementationType: 'state-machine',
        requiredInputs: ['goal', 'plans', 'commands'],
        expectedOutputs: ['normalized if-then statements', 'plan states'],
        executionConditions: ['if-then', 'if then', 'implementation intention'],
        validationTests: [
          'a plan with a cue and an action becomes a draft if-then statement',
          'a plan without a cue is rejected',
          'a plan without an action is rejected',
          'draft arms to armed and only armed completes to done',
          'duplicate plan ids and unknown plan ids are rejected',
        ],
        limitations: [
          "The capability cannot invent a person's cue; it validates and structures what the person supplies.",
          'It is a planning aid, not a guarantee that the goal will be achieved.',
        ],
      },
    ],
    applicability: { personal: true, work: false, shared: false },
    evidenceQuality: {
      strength: 'moderate',
      designSummary: 'Meta-analysis of 94 independent tests',
      notes: ['The corpus tier S is a selection priority, not an evidence strength.'],
    },
    limitations: ['Effects depend on goal commitment, context and execution opportunities.'],
    validationRequirements: ['unit tests for the happy path, cue/action validation, illegal transitions and determinism'],
  }),
  ResearchOperationalizationSchema.parse({
    kind: 'operationalization',
    researchId: 'ev-p15-distributed-practice',
    paperId: 'P15',
    findings: [
      {
        id: 'find-spacing-supports-retention',
        description:
          'Distributing practice over time supports verbal recall better than massing it, and the appropriate gap depends on how long the material must be retained; the P14 review similarly rates distributed practice highly.',
        researchDesign: 'Quantitative review/meta-analysis of distributed-practice experiments',
        supportingEvidence: ['Cepeda et al. 2006', 'Dunlosky et al. 2013 (P14)', 'ev-p15-distributed-practice', 'ev-p14-effective-learning-techniques'],
        limitations: ['Spacing intervals depend on desired retention duration and material difficulty.'],
      },
    ],
    mechanisms: [
      {
        id: 'mech-expanding-retrieval',
        description:
          'Retrieving material after a delay strengthens memory more than immediate repetition; intervals can expand as material is recalled successfully and shrink after a miss.',
        constructs: ['retrieval', 'spacing interval', 'retention'],
        inputVariables: ['item id', 'review outcome', 'prior successful reviews', 'last reviewed at'],
        outputVariables: ['next interval in days', 'next review due at'],
        applicableConditions: ['the item is reviewed repeatedly over time'],
        knownModerators: ['desired retention duration', 'material difficulty'],
      },
    ],
    executableFeatures: [
      {
        id: 'feat-spaced-review',
        sourceFindingIds: ['find-spacing-supports-retention'],
        capability: 'Compute a spaced review schedule from recall outcomes',
        implementationType: 'deterministic-algorithm',
        requiredInputs: ['items with a recall outcome', 'current time'],
        expectedOutputs: ['per-item interval', 'per-item next review time'],
        executionConditions: ['spaced review', 'spaced repetition', 'review schedule'],
        validationTests: [
          'recalled items receive expanding intervals',
          'missed items reset to the short interval',
          'the interval cap is applied',
          'invalid items and duplicate ids are rejected',
          'the same input always produces the same schedule',
        ],
        limitations: [
          'The interval constants are product defaults, not research coefficients; the papers support spacing, not these exact numbers.',
          'The schedule is a planning aid, not a measurement of the person’s memory.',
        ],
      },
    ],
    applicability: { personal: true, work: false, shared: false },
    evidenceQuality: {
      strength: 'moderate',
      designSummary: 'Quantitative synthesis of distributed-practice experiments, paired with the P14 technique review',
      notes: ['The corpus tier S is a selection priority, not an evidence strength.'],
    },
    limitations: ['Spacing intervals depend on desired retention duration and material difficulty.'],
    validationRequirements: ['unit tests for expanding and reset intervals, the cap, invalid inputs and determinism'],
  }),
  ResearchOperationalizationSchema.parse({
    kind: 'operationalization',
    researchId: 'ev-p23-heuristics-and-biases',
    paperId: 'P23',
    findings: [
      {
        id: 'find-heuristics-under-uncertainty',
        description:
          'Under uncertainty people rely on heuristics such as availability, anchoring and representativeness, which can produce systematic biases; base rates, alternative explanations and missing evidence deserve deliberate checking before major decisions.',
        researchDesign: 'Foundational experimental review',
        supportingEvidence: ['Tversky & Kahneman 1974', 'ev-p23-heuristics-and-biases'],
        limitations: ['Biases are not proof that intuition is always wrong; expertise and environment matter.'],
      },
    ],
    mechanisms: [
      {
        id: 'mech-attribute-substitution',
        description:
          'A difficult judgment is answered by substituting an easier attribute that comes to mind - how available an example is, how close it feels to an anchor, how confident one feels.',
        constructs: ['availability', 'anchoring', 'loss aversion', 'overconfidence'],
        inputVariables: ['decision text', 'declared stakes'],
        outputVariables: ['flagged decision', 'named-bias checklist with questions'],
        applicableConditions: ['the person is making a decision under uncertainty'],
        knownModerators: ['expertise', 'environment', 'feedback'],
      },
    ],
    executableFeatures: [
      {
        id: 'feat-decision-bias-check',
        sourceFindingIds: ['find-heuristics-under-uncertainty'],
        capability: 'Flag a high-stakes decision for a short checklist of named biases',
        implementationType: 'decision-engine',
        requiredInputs: ['decision', 'stakes'],
        expectedOutputs: ['flagged decision', 'bias checklist with concrete questions'],
        executionConditions: ['decide between', 'should i', 'big decision', 'high stakes'],
        validationTests: [
          'a high-stakes decision is flagged with availability, anchoring, loss aversion and overconfidence',
          'a low-stakes decision is not flagged but is still informed',
          'an empty decision or unknown stakes level is rejected',
          'the output never contains a recommendation of what to choose',
          'an uncomfortable decision topic is not refused',
        ],
        limitations: [
          'The checklist informs judgment; it never decides for the person.',
          'Named biases are prompts for reflection, not a measurement of the person’s bias.',
        ],
      },
    ],
    applicability: { personal: true, work: false, shared: false },
    evidenceQuality: {
      strength: 'moderate',
      designSummary: 'Foundational experimental review',
      notes: ['The corpus tier S is a selection priority, not an evidence strength.'],
    },
    limitations: ['Biases are not proof that intuition is always wrong; expertise and environment matter.'],
    validationRequirements: ['unit tests for the four named biases, stakes handling, invalid input and non-refusal'],
  }),
  ResearchOperationalizationSchema.parse({
    kind: 'operationalization',
    researchId: 'ev-p24-financial-literacy',
    paperId: 'P24',
    findings: [
      {
        id: 'find-compounding-literacy',
        description:
          'Financial literacy is linked to household economic decisions; understanding compounding is a core part of financial education, and education is not individualized financial advice.',
        researchDesign: 'Research review of theory and evidence',
        supportingEvidence: ['Lusardi & Mitchell 2014', 'ev-p24-financial-literacy'],
        limitations: ['Financial education effects vary; do not treat general education as individualized financial advice.'],
      },
    ],
    mechanisms: [
      {
        id: 'mech-exponential-growth',
        description:
          'Compound interest grows a balance exponentially because each period earns interest on the interest accumulated before it; regular contributions add an annuity term.',
        constructs: ['principal', 'nominal annual rate', 'compounding frequency', 'contributions'],
        inputVariables: ['principal', 'annual rate percent', 'years', 'compounds per year', 'contribution per period'],
        outputVariables: ['future value', 'total contributions', 'interest earned', 'effective annual rate'],
        applicableConditions: ['the rate is non-negative and the inputs are complete'],
        knownModerators: ['rate', 'horizon', 'compounding frequency', 'contribution size'],
      },
    ],
    executableFeatures: [
      {
        id: 'feat-compound-interest',
        sourceFindingIds: ['find-compounding-literacy'],
        capability: 'Project compound interest and savings with explicit formulas',
        implementationType: 'deterministic-algorithm',
        requiredInputs: ['principal', 'annualRatePercent', 'years'],
        expectedOutputs: ['future value', 'interest earned', 'effective annual rate', 'formula and assumptions'],
        executionConditions: ['compound interest', 'savings projection', 'future value'],
        validationTests: [
          '1000 at 5 percent for 10 years compounds to 1628.89',
          'a zero rate returns the principal plus contributions',
          'monthly compounding exceeds annual compounding at the same nominal rate',
          'a negative rate is refused with a clear message',
          'missing or out-of-range inputs are refused with a clear message',
        ],
        limitations: [
          'Educational calculation only; it is not investment, tax or retirement advice.',
          'No fees, taxes or inflation are modelled.',
        ],
      },
    ],
    applicability: { personal: true, work: false, shared: false },
    evidenceQuality: {
      strength: 'weak',
      designSummary: 'Research review, not an experimental synthesis of calculator mechanics',
      notes: [
        'The arithmetic is exact by construction; the evidence concerns why compounding literacy matters, not this formula.',
        'The corpus tier S is a selection priority, not an evidence strength.',
      ],
    },
    limitations: ['Financial education effects vary; do not treat general education as individualized financial advice.'],
    validationRequirements: ['unit tests for the formula, rounding, zero rate, contributions, refusals and determinism'],
  }),
  ResearchOperationalizationSchema.parse({
    kind: 'operationalization',
    researchId: 'ev-p27-behaviour-change-wheel',
    paperId: 'P27',
    findings: [
      {
        id: 'find-com-b',
        description:
          'Behaviour depends on capability, opportunity and motivation at the moment of the behaviour; characterizing the barrier within COM-B is the step before choosing an intervention function.',
        researchDesign: 'Framework paper',
        supportingEvidence: ['Michie, van Stralen & West 2011', 'ev-p27-behaviour-change-wheel'],
        limitations: ['Framework is a design tool, not proof that every mapped intervention works.'],
      },
    ],
    mechanisms: [
      {
        id: 'mech-behaviour-diagnosis',
        description:
          'Classify a habit-change problem into COM-B from explicit answers about its sub-components, then propose a matching intervention for each weak component.',
        constructs: ['capability', 'opportunity', 'motivation'],
        inputVariables: ['behaviour', 'answers for knowledge, skill, physical and social opportunity, reflective and automatic motivation'],
        outputVariables: ['COM-B classification', 'one intervention per weak component'],
        applicableConditions: ['the person supplies explicit answers rather than a clinical complaint'],
        knownModerators: ['context', 'quality of the answers'],
      },
    ],
    executableFeatures: [
      {
        id: 'feat-com-diagnosis',
        sourceFindingIds: ['find-com-b'],
        capability: 'Classify a habit-change problem into COM-B and propose one intervention per weak component',
        implementationType: 'decision-engine',
        requiredInputs: ['behaviour', 'answers'],
        expectedOutputs: ['COM-B classification', 'interventions'],
        executionConditions: ['habit', 'behaviour change', 'can’t stop', 'cant stop', 'com-b'],
        validationTests: [
          'each weak component receives exactly one intervention',
          'all-strong answers produce no intervention',
          'partial answers are classified as partial',
          'a request framed as diagnosis or treatment is refused and points to professional care',
          'classification follows the explicit answers, not keywords in the behaviour text',
        ],
        limitations: [
          'Not a medical or psychological diagnosis.',
          'The intervention mapping is a design choice from the framework, not proof of effectiveness.',
        ],
      },
    ],
    applicability: { personal: true, work: false, shared: false },
    evidenceQuality: {
      strength: 'weak',
      designSummary: 'Framework paper',
      notes: ['The corpus tier S is a selection priority, not an evidence strength.'],
    },
    limitations: ['Framework is a design tool, not proof that every mapped intervention works.'],
    validationRequirements: ['unit tests for classification, intervention mapping, clinical-framing refusal and invalid input'],
  }),
]
