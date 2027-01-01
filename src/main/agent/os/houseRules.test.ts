import { afterEach, describe, expect, it } from 'vitest'
import { evaluateHouseRule, setHouseRuleMemory } from './houseRules'

/* Round 20 house rules over the existing T0–T4 tiers: reading is free,
   commands and sending stop to ask, spending needs two people — and a
   person's override can only ever add scrutiny, never remove it. */

afterEach(() => {
  for (const vault of ['personal', 'work'] as const) {
    for (const tool of ['read_file', 'run_command', 'pay_invoice']) {
      setHouseRuleMemory(vault, tool, null)
    }
  }
})

describe('house rules', () => {
  it('lets reads and reversible writes run on their own', () => {
    const read = evaluateHouseRule({
      vault: 'personal', tool: 'read_file', sideEffect: 'read', risk: 'low', approval: 'never'
    })
    expect(read).toMatchObject({ tier: 'T0', verdict: 'allow', approvers: 0 })

    const write = evaluateHouseRule({
      vault: 'work', tool: 'write_file', sideEffect: 'write', risk: 'low', approval: 'policy'
    })
    expect(write).toMatchObject({ tier: 'T1', verdict: 'allow' })
  })

  it('makes commands, sending and spending stop for a person', () => {
    const shell = evaluateHouseRule({
      vault: 'work', tool: 'run_command', sideEffect: 'execute', risk: 'medium', approval: 'policy'
    })
    expect(shell).toMatchObject({ tier: 'T3', verdict: 'ask', approvers: 1 })

    const send = evaluateHouseRule({
      vault: 'personal', tool: 'send_message', sideEffect: 'network', risk: 'medium',
      approval: 'policy', irreversible: 'send'
    })
    expect(send).toMatchObject({ tier: 'T3', verdict: 'ask' })

    const spend = evaluateHouseRule({
      vault: 'work', tool: 'pay_invoice', sideEffect: 'network', risk: 'high',
      approval: 'always', irreversible: 'spend'
    })
    expect(spend).toMatchObject({ tier: 'T4', verdict: 'ask', approvers: 2 })
  })

  it('an override can only add scrutiny', () => {
    setHouseRuleMemory('personal', 'read_file', 'ask')
    expect(
      evaluateHouseRule({ vault: 'personal', tool: 'read_file', sideEffect: 'read', risk: 'low' }).verdict
    ).toBe('ask')

    setHouseRuleMemory('personal', 'read_file', 'deny')
    expect(
      evaluateHouseRule({ vault: 'personal', tool: 'read_file', sideEffect: 'read', risk: 'low' }).verdict
    ).toBe('deny')

    /* The other mind is untouched by Home's rule. */
    expect(
      evaluateHouseRule({ vault: 'work', tool: 'read_file', sideEffect: 'read', risk: 'low' }).verdict
    ).toBe('allow')
  })

  it('says what it decided in plain words', () => {
    const decision = evaluateHouseRule({
      vault: 'work', tool: 'pay_invoice', sideEffect: 'network', risk: 'high',
      approval: 'always', irreversible: 'spend'
    })
    expect(decision.reason).toContain('pay_invoice')
    expect(decision.label.toLowerCase()).toContain('financial')
  })
})
