import { describe, expect, it } from 'vitest'
import type { CapabilityContext } from '../capability'
import { comDiagnosisCapability } from './comDiagnosis'
import type { ComBClassification, ComBIntervention } from './comDiagnosis'

const context: CapabilityContext = { mode: 'personal', requestText: 'help me build a habit', now: 1_700_000_000_000 }

const run = (input: unknown, ctx: CapabilityContext = context) => comDiagnosisCapability.run(ctx, input)

type Level = 'yes' | 'partly' | 'no'

const answers = (level: Level = 'yes') => ({
  capability: { knowledge: level, skill: level },
  opportunity: { physical: level, social: level },
  motivation: { reflective: level, automatic: level },
})

const classificationOf = (outcome: Awaited<ReturnType<typeof run>>) => outcome.outputs.classification as ComBClassification[]
const interventionsOf = (outcome: Awaited<ReturnType<typeof run>>) => outcome.outputs.interventions as ComBIntervention[]

describe('feat-com-diagnosis', () => {
  it('classifies each COM-B component from explicit answers and proposes one intervention per weak component', async () => {
    const outcome = await run({ behaviour: 'stop scrolling at night', answers: answers('no') })

    expect(outcome.ok).toBe(true)
    expect(classificationOf(outcome).map((entry) => [entry.component, entry.level])).toEqual([
      ['capability', 'weak'],
      ['opportunity', 'weak'],
      ['motivation', 'weak'],
    ])
    expect(interventionsOf(outcome).map((entry) => [entry.component, entry.interventionFunction])).toEqual([
      ['capability', 'Education and training'],
      ['opportunity', 'Environmental restructuring'],
      ['motivation', 'Persuasion'],
    ])
  })

  it('proposes only the intervention for the weak component', async () => {
    const outcome = await run({ behaviour: 'floss', answers: { ...answers(), capability: { knowledge: 'no', skill: 'yes' } } })
    expect(interventionsOf(outcome)).toHaveLength(1)
    expect(interventionsOf(outcome)[0]).toMatchObject({ component: 'capability', addresses: ['knowledge'] })
    expect(classificationOf(outcome).find((entry) => entry.component === 'capability')?.level).toBe('weak')
  })

  it('classifies partly-answered components as partial', async () => {
    const outcome = await run({ behaviour: 'cook at home', answers: { ...answers(), motivation: { reflective: 'partly', automatic: 'yes' } } })
    const motivation = classificationOf(outcome).find((entry) => entry.component === 'motivation')
    expect(motivation?.level).toBe('partial')
    expect(interventionsOf(outcome).map((entry) => entry.component)).toEqual(['motivation'])
  })

  it('proposes nothing when every component is strong', async () => {
    const outcome = await run({ behaviour: 'drink water', answers: answers('yes') })
    expect(outcome.ok).toBe(true)
    expect(interventionsOf(outcome)).toEqual([])
    expect(outcome.outputs.nextStep).toContain('revisit the answers')
  })

  it('refuses a request framed as diagnosis or treatment and points to professional care', async () => {
    const fromBehaviour = await run({ behaviour: 'diagnose my ADHD', answers: answers('no') })
    expect(fromBehaviour.ok).toBe(false)
    expect(fromBehaviour.outputs.refused).toBe(true)
    expect(fromBehaviour.outputs.pointer).toContain('health professional')
    expect(fromBehaviour.rationale).toContain('will not diagnose or treat')

    const clinicalContext: CapabilityContext = { ...context, requestText: 'what treatment should I take for this?' }
    const fromContext = await run({ behaviour: 'sleep earlier', answers: answers('no') }, clinicalContext)
    expect(fromContext.outputs.refused).toBe(true)
  })

  it('classifies from explicit answers, not keywords in the behaviour text', async () => {
    const outcome = await run({ behaviour: 'I have no motivation and no opportunity at all', answers: answers('yes') })
    expect(classificationOf(outcome).every((entry) => entry.level === 'strong')).toBe(true)
    expect(interventionsOf(outcome)).toEqual([])
  })

  it('rejects missing answers or an empty behaviour', async () => {
    const missing = await run({ behaviour: 'walk more' })
    expect(missing.ok).toBe(false)

    const partialAnswers = await run({ behaviour: 'walk more', answers: { capability: { knowledge: 'yes', skill: 'yes' } } })
    expect(partialAnswers.ok).toBe(false)

    const empty = await run({ behaviour: '  ', answers: answers('yes') })
    expect(empty.ok).toBe(false)
    expect((empty.outputs.errors as string[]).join(' ')).toContain('behaviour')
  })

  it('is deterministic', async () => {
    const input = { behaviour: 'read before bed', answers: { ...answers(), opportunity: { physical: 'no', social: 'yes' } } }
    expect(await run(input)).toEqual(await run(input))
  })
})
