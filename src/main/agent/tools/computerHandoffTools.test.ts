/**
 * The agent-facing computer_handoff door: the agent may request a takeover
 * and cancel its own unanswered request, but it can never declare that a
 * person took control nor release a person's hold. The shared singleton is
 * used (as the tool does) and cleaned up after each case.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { computerHandoff } from '../../services/computerHandoff'
import { computerHandoffTool } from './computerHandoffTools'

const ctx = {} as never

describe('computer_handoff tool governance', () => {
  afterEach(() => {
    try {
      computerHandoff.release({ reason: 'test cleanup' })
    } catch {
      /* nothing active */
    }
  })

  it('never lets the agent declare a takeover', async () => {
    computerHandoff.request({ reason: 'sign-in needs the person' })
    const result = await computerHandoffTool.execute({ action: 'take' }, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/person can take control/i)
    expect(computerHandoff.status().state).toBe('requested')
  })

  it("never lets the agent release a person's hold", async () => {
    computerHandoff.request({ reason: 'sign-in needs the person' })
    computerHandoff.take({ actor: 'person', by: 'operator' })
    const result = await computerHandoffTool.execute(
      { action: 'release', reason: 'the agent thinks it is done' },
      ctx
    )
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/only the person/i)
    expect(computerHandoff.status().state).toBe('taken')
  })

  it('still lets the agent cancel its own unanswered request', async () => {
    computerHandoff.request({ reason: 'asked by mistake' })
    const result = await computerHandoffTool.execute(
      { action: 'release', reason: 'not needed after all' },
      ctx
    )
    expect(result.isError).toBeUndefined()
    expect(result.content).toMatch(/released/i)
    expect(computerHandoff.status().state).toBe('idle')
  })
})
