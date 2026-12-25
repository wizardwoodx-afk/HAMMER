/**
 * feat-com-diagnosis (P27, Behaviour Change Wheel) - decision engine.
 *
 * Classifies a habit-change problem into COM-B - capability, opportunity and
 * motivation - from explicit answers about its sub-components, then proposes
 * exactly one intervention for each weak component.
 *
 * A request framed as a medical diagnosis or treatment is refused and pointed
 * to professional care: this is a planning tool built from a design framework,
 * not a diagnosis. The intervention mapping is a design choice drawn from the
 * Wheel's intervention functions, not proof that an intervention works.
 */
import { z } from 'zod'
import type { CapabilityContext, CapabilityOutcome, ExecutableCapability } from '../capability'

export const COM_B_COMPONENTS = ['capability', 'opportunity', 'motivation'] as const
export type ComBComponent = (typeof COM_B_COMPONENTS)[number]

export const COM_B_SUBCOMPONENTS = {
  capability: ['knowledge', 'skill'],
  opportunity: ['physical', 'social'],
  motivation: ['reflective', 'automatic'],
} as const

export const ANSWER_LEVELS = ['yes', 'partly', 'no'] as const
export type AnswerLevel = (typeof ANSWER_LEVELS)[number]

export type ComBLevel = 'strong' | 'partial' | 'weak'

const LevelSchema = z.enum(ANSWER_LEVELS)
const AnswersSchema = z.object({
  capability: z.object({ knowledge: LevelSchema, skill: LevelSchema }),
  opportunity: z.object({ physical: LevelSchema, social: LevelSchema }),
  motivation: z.object({ reflective: LevelSchema, automatic: LevelSchema }),
})
const ComDiagnosisInputSchema = z.object({
  behaviour: z.string(),
  answers: AnswersSchema,
})
export type ComDiagnosisInput = z.input<typeof ComDiagnosisInputSchema>

export interface ComBClassification {
  component: ComBComponent
  level: ComBLevel
  /** Sub-components answered anything other than "yes". */
  weakSubcomponents: string[]
}

export interface ComBIntervention {
  component: ComBComponent
  interventionFunction: string
  proposal: string
  addresses: string[]
}

/**
 * One intervention function per component, as a design choice from the
 * Behaviour Change Wheel's intervention functions.
 */
export const COM_B_INTERVENTIONS: Readonly<Record<ComBComponent, { interventionFunction: string; proposal: string }>> = {
  capability: {
    interventionFunction: 'Education and training',
    proposal: 'Teach the specific knowledge the behaviour needs and practise the skill in a low-risk setting until it is fluent.',
  },
  opportunity: {
    interventionFunction: 'Environmental restructuring',
    proposal: 'Change the physical or social environment so the behaviour is easier: remove friction, add a visible prompt, and arrange support.',
  },
  motivation: {
    interventionFunction: 'Persuasion',
    proposal: 'Make the value of the change and its immediate payoff concrete, and notice what the current behaviour gives you right now.',
  },
}

/**
 * Explicit clinical framing. These are the words that turn a planning request
 * into a diagnosis/treatment request; a match is refused rather than answered.
 */
const CLINICAL_FRAME = /\b(diagnos\w*|treat(?:ment|ing)?|cures?|cured|therap\w*|medicat\w*|prescri\w*|disorders?|symptoms?|clinical)\b/i

export function hasClinicalFraming(text: string): boolean {
  return CLINICAL_FRAME.test(text)
}

function classify(levels: readonly AnswerLevel[]): { level: ComBLevel; weak: number } {
  const weak = levels.filter((level) => level !== 'yes').length
  if (levels.includes('no')) return { level: 'weak', weak }
  if (weak > 0) return { level: 'partial', weak }
  return { level: 'strong', weak: 0 }
}

type ComDiagnosisAnswers = z.infer<typeof AnswersSchema>

/**
 * Typed per-component access: each component owns a different answer shape,
 * so a single indexed lookup would not typecheck.
 */
function levelsFor(component: ComBComponent, answers: ComDiagnosisAnswers): AnswerLevel[] {
  switch (component) {
    case 'capability':
      return [answers.capability.knowledge, answers.capability.skill]
    case 'opportunity':
      return [answers.opportunity.physical, answers.opportunity.social]
    case 'motivation':
      return [answers.motivation.reflective, answers.motivation.automatic]
  }
}

function weakSubcomponentsFor(component: ComBComponent, answers: ComDiagnosisAnswers): string[] {
  switch (component) {
    case 'capability':
      return COM_B_SUBCOMPONENTS.capability.filter((subcomponent) => answers.capability[subcomponent] !== 'yes')
    case 'opportunity':
      return COM_B_SUBCOMPONENTS.opportunity.filter((subcomponent) => answers.opportunity[subcomponent] !== 'yes')
    case 'motivation':
      return COM_B_SUBCOMPONENTS.motivation.filter((subcomponent) => answers.motivation[subcomponent] !== 'yes')
  }
}

function refusal(): CapabilityOutcome {
  return {
    ok: false,
    outputs: {
      refused: true,
      reason: 'This request is framed as a diagnosis or treatment. COM-B planning is not a diagnosis and cannot rule conditions in or out.',
      pointer: 'For a diagnosis or treatment, please talk to a qualified health professional - for example your doctor or a licensed therapist.',
    },
    rationale:
      'I can help you plan a habit change, but I will not diagnose or treat a condition. Please talk to a qualified health professional for that.',
    verification: [{ check: 'not-a-diagnosis', ok: true, detail: 'refused clinical framing and pointed to professional care' }],
  }
}

function runComDiagnosis(context: CapabilityContext, input: unknown): CapabilityOutcome {
  const preliminary = z.object({ behaviour: z.string() }).safeParse(input)
  if (preliminary.success && (hasClinicalFraming(preliminary.data.behaviour) || hasClinicalFraming(context.requestText))) return refusal()

  const parsed = ComDiagnosisInputSchema.safeParse(input)
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    return {
      ok: false,
      outputs: { errors },
      rationale:
        'The planner needs the behaviour and explicit answers for capability (knowledge, skill), opportunity (physical, social) and motivation (reflective, automatic) - each yes, partly or no.',
      verification: [{ check: 'input-parses', ok: false, detail: errors.join('; ') }],
    }
  }

  const behaviour = parsed.data.behaviour.trim()
  if (!behaviour) {
    return {
      ok: false,
      outputs: { errors: ['behaviour: describe the behaviour you want to change'] },
      rationale: 'Describe the behaviour you want to change so the answers have something to apply to.',
      verification: [{ check: 'behaviour-named', ok: false, detail: 'the behaviour text is empty' }],
    }
  }

  const { answers } = parsed.data
  const classification: ComBClassification[] = COM_B_COMPONENTS.map((component) => {
    const levels = levelsFor(component, answers)
    const { level } = classify(levels)
    return {
      component,
      level,
      weakSubcomponents: weakSubcomponentsFor(component, answers),
    }
  })

  const interventions: ComBIntervention[] = classification
    .filter((entry) => entry.level !== 'strong')
    .map((entry) => ({
      component: entry.component,
      interventionFunction: COM_B_INTERVENTIONS[entry.component].interventionFunction,
      proposal: COM_B_INTERVENTIONS[entry.component].proposal,
      addresses: entry.weakSubcomponents,
    }))

  const note = 'This classifies the answers you gave for planning. It is not a medical or psychological diagnosis.'

  if (interventions.length === 0) {
    return {
      ok: true,
      outputs: {
        behaviour,
        classification,
        interventions,
        note,
        nextStep: 'All three COM-B components came back strong. If the behaviour still does not happen, revisit the answers - a barrier may be hiding in a sub-component.',
      },
      rationale: 'No weak COM-B component from your answers, so no intervention is proposed. The framework is a design tool, not a verdict.',
      verification: [
        { check: 'classification-complete', ok: classification.length === 3, detail: 'capability, opportunity and motivation were each classified' },
        { check: 'no-weak-component', ok: true, detail: 'all sub-components were answered yes' },
      ],
    }
  }

  return {
    ok: true,
    outputs: { behaviour, classification, interventions, note },
    rationale: `Classified ${classification
      .filter((entry) => entry.level !== 'strong')
      .map((entry) => `${entry.component} (${entry.level})`)
      .join(', ')} from your answers and proposed one intervention for each weak component. This is planning, not a diagnosis.`,
    verification: [
      { check: 'classification-complete', ok: classification.length === 3, detail: 'capability, opportunity and motivation were each classified' },
      {
        check: 'one-intervention-per-weak-component',
        ok: interventions.length === classification.filter((entry) => entry.level !== 'strong').length,
        detail: 'each weak or partial component received exactly one intervention',
      },
      { check: 'not-a-diagnosis', ok: true, detail: 'the output is a planning classification from explicit answers, not a diagnosis' },
    ],
  }
}

export const comDiagnosisCapability: ExecutableCapability = {
  id: 'feat-com-diagnosis',
  researchId: 'ev-p27-behaviour-change-wheel',
  capability: 'Classify a habit-change problem into COM-B and propose one intervention per weak component',
  implementationType: 'decision-engine',
  modes: ['personal'],
  executionConditions: ['habit', 'behaviour change', 'com-b', 'cant stop', 'can’t stop'],
  requiredInputs: ['behaviour', 'answers'],
  expectedOutputs: ['COM-B classification', 'interventions'],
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
  run: runComDiagnosis,
}
