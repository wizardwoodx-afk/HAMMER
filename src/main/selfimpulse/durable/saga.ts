import type { DurableContext } from './context'

/**
 * SelfImpulse Durable Saga Runner.
 *
 * Executes multi-step workflows with explicit compensating rollback handlers.
 * If a forward step fails, completed compensations run in reverse order and
 * any partial-compensation errors are recorded explicitly rather than hidden.
 */

export interface SagaStep<T = unknown> {
  name: string
  execute: () => Promise<T>
  compensate?: (result: T) => Promise<void>
}

export interface SagaResult {
  ok: boolean
  completedSteps: string[]
  compensatedSteps: string[]
  compensationErrors: Array<{ step: string; error: string }>
  error?: string
}

export class DurableSaga {
  private readonly steps: SagaStep<unknown>[] = []

  addStep<T>(step: SagaStep<T>): this {
    this.steps.push(step as SagaStep<unknown>)
    return this
  }

  async run(ctx?: DurableContext): Promise<SagaResult> {
    const completed: Array<{ step: SagaStep<unknown>; result: unknown }> = []
    const compensatedSteps: string[] = []
    const compensationErrors: Array<{ step: string; error: string }> = []

    try {
      for (const step of this.steps) {
        const result = ctx
          ? await ctx.run(`saga:fwd:${step.name}`, step.execute)
          : await step.execute()
        completed.push({ step, result })
      }
      return {
        ok: true,
        completedSteps: completed.map((c) => c.step.name),
        compensatedSteps,
        compensationErrors
      }
    } catch (caught) {
      const error = caught instanceof Error ? caught.message : String(caught)
      for (let i = completed.length - 1; i >= 0; i -= 1) {
        const { step, result } = completed[i]
        if (!step.compensate) continue
        try {
          if (ctx) {
            await ctx.run(`saga:comp:${step.name}`, () => step.compensate!(result))
          } else {
            await step.compensate(result)
          }
          compensatedSteps.push(step.name)
        } catch (compErr) {
          compensationErrors.push({
            step: step.name,
            error: compErr instanceof Error ? compErr.message : String(compErr)
          })
        }
      }
      return {
        ok: false,
        completedSteps: completed.map((c) => c.step.name),
        compensatedSteps,
        compensationErrors,
        error
      }
    }
  }
}
