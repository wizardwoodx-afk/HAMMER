import { describe, expect, it } from 'vitest'
import { PromptCacheOptimizer } from '../memory/cacheOptimizer'
import { LoopHookRegistry } from './loopHooks'
import { BudgetGuard } from '../../company/budgetGuard'

describe('PromptCacheOptimizer', () => {
  it('detects cache hits on identical prefix segments', () => {
    const opt = new PromptCacheOptimizer()
    const first = opt.registerPrefix('sys', ['system prompt', 'tool schema'])
    const second = opt.registerPrefix('sys', ['system prompt', 'tool schema'])
    expect(first.cacheHit).toBe(false)
    expect(second.cacheHit).toBe(true)
    expect(first.hash).toBe(second.hash)
  })
})

describe('LoopHookRegistry', () => {
  it('allows hooks to gate tool execution', async () => {
    const reg = new LoopHookRegistry()
    reg.register('guard', {
      beforeTool: (ctx) =>
        ctx.toolName === 'dangerous_tool' ? { allow: false, reason: 'blocked' } : { allow: true }
    })
    const blocked = await reg.runBeforeTool({
      runId: 'r1',
      threadId: 't1',
      toolName: 'dangerous_tool',
      args: {}
    })
    expect(blocked.allow).toBe(false)
    expect(blocked.reason).toBe('blocked')
  })
})

describe('BudgetGuard', () => {
  it('warns at threshold and blocks when maxTokens is exceeded', () => {
    const guard = new BudgetGuard()
    guard.setPolicy({ id: 'agent-1', maxTokens: 1000, warnAtPercent: 80 })
    guard.recordUsage('agent-1', 850)
    const warnCheck = guard.check('agent-1', 50)
    expect(warnCheck.allowed).toBe(true)
    expect(warnCheck.warning).toBe(true)

    const overCheck = guard.check('agent-1', 200)
    expect(overCheck.allowed).toBe(false)
    expect(overCheck.reason).toContain('Budget exceeded')
  })
})
