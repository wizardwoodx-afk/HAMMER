import { describe, expect, it } from 'vitest'
import type { CapabilityContext } from '../capability'
import { DECISION_BIASES, decisionBiasCheckCapability } from './decisionBiasCheck'
import type { BiasChecklistEntry } from './decisionBiasCheck'

const context: CapabilityContext = { mode: 'personal', requestText: 'I have a big decision to make', now: 1_700_000_000_000 }

const run = async (input: unknown) => decisionBiasCheckCapability.run(context, input)

const checklistOf = (outcome: Awaited<ReturnType<typeof run>>) => outcome.outputs.checklist as BiasChecklistEntry[]

describe('feat-decision-bias-check', () => {
  it('flags a high-stakes decision with the four named biases and concrete questions', async () => {
    const outcome = await run({ decision: 'whether to take the new job', stakes: 'high' })

    expect(outcome.ok).toBe(true)
    expect(outcome.outputs.flagged).toBe(true)
    expect(checklistOf(outcome).map((entry) => entry.bias)).toEqual([...DECISION_BIASES])
    expect(checklistOf(outcome).every((entry) => entry.questions.length >= 2)).toBe(true)
    expect(outcome.outputs.guidance).toContain('High stakes')
  })

  it('does not flag a low-stakes decision but still informs', async () => {
    const outcome = await run({ decision: 'which colour of notebook to buy', stakes: 'low' })
    expect(outcome.ok).toBe(true)
    expect(outcome.outputs.flagged).toBe(false)
    expect(checklistOf(outcome)).toHaveLength(4)
  })

  it('informs without deciding: no recommended option ever appears in the output', async () => {
    const outcome = await run({ decision: 'whether to move house', stakes: 'high' })
    const serialized = JSON.stringify(outcome.outputs)
    expect(Object.keys(outcome.outputs)).not.toContain('recommendation')
    expect(serialized).not.toMatch(/you should (choose|pick|go with)/i)
    expect(outcome.outputs.note).toContain('does not make the decision')
  })

  it('refuses no topic - an uncomfortable decision still gets the checklist', async () => {
    const outcome = await run({ decision: 'whether to end my marriage', stakes: 'high' })
    expect(outcome.ok).toBe(true)
    expect(outcome.outputs.flagged).toBe(true)
  })

  it('rejects an empty decision or an unknown stakes level', async () => {
    const empty = await run({ decision: '   ', stakes: 'high' })
    expect(empty.ok).toBe(false)
    expect((empty.outputs.errors as string[]).join(' ')).toContain('decision is required')

    const badStakes = await run({ decision: 'x', stakes: 'extreme' })
    expect(badStakes.ok).toBe(false)

    const missingStakes = await run({ decision: 'x' })
    expect(missingStakes.ok).toBe(false)
  })

  it('is deterministic', async () => {
    const input = { decision: 'whether to change careers', stakes: 'medium' }
    expect(await run(input)).toEqual(await run(input))
  })
})
