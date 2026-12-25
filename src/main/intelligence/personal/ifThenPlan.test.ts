import { describe, expect, it } from 'vitest'
import type { CapabilityContext } from '../capability'
import { ifThenPlanCapability } from './ifThenPlan'

const context: CapabilityContext = { mode: 'personal', requestText: 'help me turn a goal into an if-then plan', now: 1_700_000_000_000 }

const run = async (input: unknown) => ifThenPlanCapability.run(context, input)

const plansOf = (outcome: Awaited<ReturnType<typeof run>>) => outcome.outputs.plans as Array<{ id: string; trigger: string; action: string; statement: string; state: string }>

describe('feat-if-then-plan', () => {
  it('turns cue/action pairs into draft if-then statements', async () => {
    const outcome = await run({
      goal: 'exercise more',
      plans: [
        { trigger: 'when I finish my morning coffee', action: 'put on my walking shoes' },
        { id: 'gym', trigger: 'if it is Monday 18:00', action: 'go to the gym' },
      ],
    })

    expect(outcome.ok).toBe(true)
    expect(plansOf(outcome)).toMatchObject([
      { id: 'plan-1', trigger: 'I finish my morning coffee', statement: 'If I finish my morning coffee, then put on my walking shoes.', state: 'draft' },
      { id: 'gym', trigger: 'it is Monday 18:00', statement: 'If it is Monday 18:00, then go to the gym.', state: 'draft' },
    ])
    expect(outcome.outputs.counts).toEqual({ draft: 2, armed: 0, done: 0 })
  })

  it('rejects a plan without a cue - a plan is only an implementation intention with both parts', async () => {
    const outcome = await run({ goal: 'read more', plans: [{ trigger: '   ', action: 'read one page' }] })
    expect(outcome.ok).toBe(false)
    expect((outcome.outputs.errors as string[]).join(' ')).toContain('cue is required')
  })

  it('rejects a plan without an action, an identical cue and action, and duplicate ids', async () => {
    const noAction = await run({ goal: 'g', plans: [{ trigger: 'after lunch', action: ' ' }] })
    expect(noAction.ok).toBe(false)
    expect((noAction.outputs.errors as string[]).join(' ')).toContain('action is required')

    const identical = await run({ goal: 'g', plans: [{ trigger: 'walk', action: 'walk' }] })
    expect(identical.ok).toBe(false)
    expect((identical.outputs.errors as string[]).join(' ')).toContain('identical')

    const duplicate = await run({ goal: 'g', plans: [{ id: 'same', trigger: 'a', action: 'b' }, { id: 'same', trigger: 'c', action: 'd' }] })
    expect(duplicate.ok).toBe(false)
    expect((duplicate.outputs.errors as string[]).join(' ')).toContain('duplicate plan id')
  })

  it('walks the lifecycle draft -> armed -> done and refuses skips or reopening', async () => {
    const lifecycle = await run({
      goal: 'g',
      plans: [{ id: 'p1', trigger: 'after lunch', action: 'walk 10 minutes' }],
      commands: [
        { planId: 'p1', transition: 'arm' },
        { planId: 'p1', transition: 'complete' },
      ],
    })
    expect(lifecycle.ok).toBe(true)
    expect(lifecycle.outputs.counts).toEqual({ draft: 0, armed: 0, done: 1 })
    expect(lifecycle.outputs.appliedTransitions).toEqual([
      { planId: 'p1', from: 'draft', to: 'armed' },
      { planId: 'p1', from: 'armed', to: 'done' },
    ])

    const skipped = await run({ goal: 'g', plans: [{ id: 'p1', trigger: 't', action: 'a' }], commands: [{ planId: 'p1', transition: 'complete' }] })
    expect(skipped.ok).toBe(false)
    expect(skipped.outputs.refusedTransitions).toEqual([expect.objectContaining({ planId: 'p1', reason: expect.stringContaining('cannot complete') })])

    const reopened = await run({
      goal: 'g',
      plans: [{ id: 'p1', trigger: 't', action: 'a', state: 'done' }],
      commands: [{ planId: 'p1', transition: 'arm' }],
    })
    expect(reopened.ok).toBe(false)
    expect(reopened.outputs.refusedTransitions).toEqual([expect.objectContaining({ reason: expect.stringContaining('done') })])
  })

  it('refuses an unknown plan id and an empty goal', async () => {
    const unknown = await run({ goal: 'g', plans: [{ id: 'p1', trigger: 't', action: 'a' }], commands: [{ planId: 'nope', transition: 'arm' }] })
    expect(unknown.ok).toBe(false)
    expect(unknown.outputs.refusedTransitions).toEqual([expect.objectContaining({ planId: 'nope', reason: 'unknown plan id' })])

    const emptyGoal = await run({ goal: '  ', plans: [{ trigger: 't', action: 'a' }] })
    expect(emptyGoal.ok).toBe(false)
    expect((emptyGoal.outputs.errors as string[]).join(' ')).toContain('goal is required')
  })

  it('rejects malformed input', async () => {
    const notObject = await run('make a plan')
    expect(notObject.ok).toBe(false)

    const noPlans = await run({ goal: 'g', plans: [] })
    expect(noPlans.ok).toBe(false)

    const badTransition = await run({ goal: 'g', plans: [{ trigger: 't', action: 'a' }], commands: [{ planId: 'plan-1', transition: 'finish' }] })
    expect(badTransition.ok).toBe(false)
  })

  it('is deterministic', async () => {
    const input = { goal: 'g', plans: [{ trigger: 'after lunch', action: 'walk' }], commands: [{ planId: 'plan-1', transition: 'arm' }] }
    expect(await run(input)).toEqual(await run(input))
  })
})
