/**
 * Run-scoped budgets on the process-wide Cowork kernel.
 *
 * The kernel is a singleton the cowork tools share, so its step cap and
 * blast-radius budget must bound ONE run: left to accumulate over the app's
 * lifetime, every later task inherits the earlier consumption and eventually
 * every call is refused.
 */
import { describe, expect, it } from 'vitest'
import { CoworkKernel } from './coworkKernel'

describe('CoworkKernel run scope', () => {
  it('resets the step cap for a new run instead of refusing forever', async () => {
    const kernel = new CoworkKernel({ sessionId: 'run-scope', maxAutonomousSteps: 2 })
    kernel.beginRun('task-a')
    await kernel.executeStep('cognitive', 'plan', { i: 1 })
    await kernel.executeStep('cognitive', 'plan', { i: 2 })
    await expect(kernel.executeStep('cognitive', 'plan', { i: 3 })).rejects.toThrow(
      /max autonomous steps/i
    )

    /* The same run keeps its count: the cap is not defeated by re-entry. */
    kernel.beginRun('task-a')
    await expect(kernel.executeStep('cognitive', 'plan', { i: 4 })).rejects.toThrow(
      /max autonomous steps/i
    )

    /* A new run starts from zero. */
    kernel.beginRun('task-b')
    const next = await kernel.executeStep('cognitive', 'plan', { i: 5 })
    expect(next.error).toBeUndefined()
  })

  it('resets the blast-radius budget when a run starts', () => {
    const kernel = new CoworkKernel({ sessionId: 'blast-scope' })
    kernel.beginRun('task-a')
    kernel.enterprise.blastRadius.recordConsumption(600_000, 10, 500, 500)
    expect(kernel.enterprise.blastRadius.getBudgetStatus().escalationLevel).toBe('quarantined')

    kernel.beginRun('task-b')
    const budget = kernel.enterprise.blastRadius.getBudgetStatus()
    expect(budget.currentTokens).toBe(0)
    expect(budget.currentSpendDollars).toBe(0)
    expect(budget.currentWrites).toBe(0)
    expect(budget.currentNetworkCalls).toBe(0)
    expect(budget.escalationLevel).toBe('normal')
  })
})
