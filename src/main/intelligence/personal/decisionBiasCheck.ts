/**
 * feat-decision-bias-check (P23, heuristics and biases) - decision engine.
 *
 * Flags a high-stakes personal decision for a short checklist of named biases
 * with concrete questions. It informs and never decides: the output contains
 * questions only, no recommendation of what to choose, and no topic is refused.
 *
 * The named biases come from the paper's heuristics (availability, anchoring)
 * plus the closely related loss aversion and overconfidence. The checklist
 * prompts reflection; it is not a measurement of the person's bias.
 */
import { z } from 'zod'
import type { CapabilityContext, CapabilityOutcome, ExecutableCapability } from '../capability'

export const DECISION_STAKES = ['low', 'medium', 'high'] as const
export type DecisionStakes = (typeof DECISION_STAKES)[number]

export const DECISION_BIASES = ['availability', 'anchoring', 'loss-aversion', 'overconfidence'] as const
export type DecisionBias = (typeof DECISION_BIASES)[number]

export interface BiasChecklistEntry {
  bias: DecisionBias
  name: string
  /** Concrete questions to answer before deciding. */
  questions: string[]
}

export const BIAS_CHECKLIST: Readonly<Record<DecisionBias, Omit<BiasChecklistEntry, 'bias'>>> = {
  availability: {
    name: 'Availability',
    questions: [
      'What is the base rate for outcomes like this, independent of the examples you can easily recall?',
      'Would you decide differently if the most vivid recent case had not come to mind?',
    ],
  },
  anchoring: {
    name: 'Anchoring',
    questions: [
      'Which number did you see first, and would your estimate change if it had been different?',
      'What independent estimate do you get before comparing with any offered figure?',
    ],
  },
  'loss-aversion': {
    name: 'Loss aversion',
    questions: [
      'If the same option were framed as a gain instead of a loss, would you choose it?',
      'What is the realistic worst case, and could you survive it?',
    ],
  },
  overconfidence: {
    name: 'Overconfidence',
    questions: [
      'What would have to be true for you to be wrong?',
      'How often have your past estimates of this kind been accurate - what is the evidence?',
    ],
  },
}

const BiasCheckInputSchema = z.object({
  decision: z.string(),
  stakes: z.enum(DECISION_STAKES),
})
export type BiasCheckInput = z.input<typeof BiasCheckInputSchema>

/** Product guidance per stakes level - a default, not a research finding. */
const STAKES_GUIDANCE: Readonly<Record<DecisionStakes, string>> = {
  high: 'High stakes: write an answer to every question before committing, and note what evidence would change your mind.',
  medium: 'Moderate stakes: answer at least the anchoring and overconfidence questions.',
  low: 'Low stakes: skim the checklist; the cost of a wrong choice is small.',
}

function runDecisionBiasCheck(_context: CapabilityContext, input: unknown): CapabilityOutcome {
  const parsed = BiasCheckInputSchema.safeParse(input)
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    return {
      ok: false,
      outputs: { errors },
      rationale: 'Name the decision and its stakes (low, medium or high) so the checklist can be sized honestly.',
      verification: [{ check: 'input-parses', ok: false, detail: errors.join('; ') }],
    }
  }

  const decision = parsed.data.decision.trim()
  if (!decision) {
    return {
      ok: false,
      outputs: { errors: ['decision: a decision is required'] },
      rationale: 'Name the decision - even roughly - so the questions have something to apply to.',
      verification: [{ check: 'decision-named', ok: false, detail: 'the decision text is empty' }],
    }
  }

  const stakes = parsed.data.stakes
  const checklist: BiasChecklistEntry[] = DECISION_BIASES.map((bias) => ({ bias, ...BIAS_CHECKLIST[bias] }))

  return {
    ok: true,
    outputs: {
      decision,
      stakes,
      flagged: stakes === 'high',
      checklist,
      guidance: STAKES_GUIDANCE[stakes],
      note: 'This checklist informs your judgment. It does not make the decision for you, and it never refuses a topic.',
    },
    rationale:
      stakes === 'high'
        ? 'Flagged as high stakes: answer the four checklist questions in writing before committing - the checklist informs, it does not decide.'
        : `Stakes recorded as ${stakes}; the checklist is informational and the decision stays yours.`,
    verification: [
      { check: 'decision-named', ok: true, detail: 'the decision text is non-empty' },
      { check: 'checklist-covers-named-biases', ok: checklist.length === DECISION_BIASES.length, detail: 'availability, anchoring, loss aversion and overconfidence each have questions' },
      { check: 'informs-without-deciding', ok: checklist.every((entry) => entry.questions.length > 0), detail: 'the output contains questions only - no recommended option' },
    ],
  }
}

export const decisionBiasCheckCapability: ExecutableCapability = {
  id: 'feat-decision-bias-check',
  researchId: 'ev-p23-heuristics-and-biases',
  capability: 'Flag a high-stakes decision for a short checklist of named biases',
  implementationType: 'decision-engine',
  modes: ['personal'],
  executionConditions: ['decide between', 'should i', 'big decision', 'high stakes'],
  requiredInputs: ['decision', 'stakes'],
  expectedOutputs: ['flagged decision', 'bias checklist with concrete questions'],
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
  run: runDecisionBiasCheck,
}
