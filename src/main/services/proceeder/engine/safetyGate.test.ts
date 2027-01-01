import { describe, expect, it } from 'vitest'
import type { ProceedCommand } from '@shared/proceeder/core'
import { SafetyGate, classifyCommand } from './safetyGate'

const type = (text: string): ProceedCommand => ({ kind: 'type', text })
const hotkey = (...keys: string[]): ProceedCommand => ({ kind: 'hotkey', keys })
const click = (x = 10, y = 20): ProceedCommand => ({ kind: 'click', x, y, button: 'left', count: 1 })

describe('SafetyGate payments', () => {
  it('blocks payment keywords in TYPE text with kind pay / capability payments', () => {
    for (const text of [
      'pay the invoice via stripe',
      'enter IBAN DE89370400440532013000',
      'proceed to checkout',
      'update billing subscription',
      'purchase this now, spend money',
    ]) {
      const res = new SafetyGate().classifyCommand(type(text))
      expect(res.action).toBe('block')
      expect(res.kind).toBe('pay')
      expect(res.capability).toBe('payments')
    }
  })

  it('blocks effectful commands in a payments task even with benign TYPE text', () => {
    const gate = new SafetyGate()
    expect(gate.classifyCommand(type('hello'), 'buy the subscription')).toMatchObject({
      action: 'block', kind: 'pay', capability: 'payments',
    })
    expect(new SafetyGate().classifyCommand(click(), 'go to checkout')).toMatchObject({
      action: 'block', kind: 'pay',
    })
  })

  it('payment summaries never leak the typed secret material', () => {
    const secret = 'DE89370400440532013000'
    const res = new SafetyGate().classifyCommand(type(`pay IBAN ${secret}`))
    expect(res.summary).not.toContain(secret)
    expect(res.summary).toContain('chars')
  })
})

describe('SafetyGate credentials', () => {
  it('asks credential for password/otp/secret/api-key material in TYPE', () => {
    for (const text of [
      'my password is hunter2',
      'enter the otp code',
      'this is a secret value',
      'set api key to abc',
      'card 4111 is a credit card',
      'ssn on file',
    ]) {
      const res = new SafetyGate().classifyCommand(type(text))
      expect(res.action).toBe('ask')
      expect(res.kind).toBe('credential')
      expect(res.capability).toBe('credentials')
      expect(res.summary).not.toContain(text)
    }
  })

  it('asks credential for sk- tokens and long secret-looking tokens', () => {
    expect(new SafetyGate().classifyCommand(type('use sk-proj-abcdefgh12345678 here'))).toMatchObject({
      action: 'ask', kind: 'credential',
    })
    const longToken = 'Ab3' + 'x9'.repeat(20) // 43-char mixed token
    expect(new SafetyGate().classifyCommand(type(`token ${longToken}`))).toMatchObject({
      action: 'ask', kind: 'credential',
    })
  })

  it('asks password (kind password) for TYPE after a FOCUS on a password window', () => {
    const gate = new SafetyGate()
    expect(gate.classifyCommand({ kind: 'focus', title: 'Sign in - Password Manager' })).toMatchObject({
      action: 'allow', capability: 'read',
    })
    const res = gate.classifyCommand(type('hunter2'))
    expect(res.action).toBe('ask')
    expect(res.kind).toBe('password')
    expect(res.capability).toBe('credentials')
    expect(res.summary).not.toContain('hunter2')
  })

  it('resetFocus clears the password-field memory', () => {
    const gate = new SafetyGate()
    gate.classifyCommand({ kind: 'focus', title: 'Password vault' })
    gate.resetFocus()
    expect(gate.classifyCommand(type('ordinary text'))).toMatchObject({ action: 'allow' })
  })
})

describe('SafetyGate send / delete', () => {
  it('asks send for send/submit/post/email keywords in TYPE', () => {
    for (const text of ['send this reply', 'submit the form', 'post an update', 'write an email to bob']) {
      expect(new SafetyGate().classifyCommand(type(text))).toMatchObject({
        action: 'ask', kind: 'send', capability: 'send',
      })
    }
  })

  it('asks send for ctrl+enter and ctrl+s hotkeys', () => {
    expect(new SafetyGate().classifyCommand(hotkey('ctrl', 'enter'))).toMatchObject({
      action: 'ask', kind: 'send', capability: 'send',
    })
    expect(new SafetyGate().classifyCommand(hotkey('ctrl', 's'))).toMatchObject({
      action: 'ask', kind: 'send', capability: 'send',
    })
  })

  it('asks delete for delete keywords and shift+delete', () => {
    for (const text of ['delete the file', 'remove this entry', 'trash everything', 'erase the disk']) {
      expect(new SafetyGate().classifyCommand(type(text))).toMatchObject({
        action: 'ask', kind: 'delete', capability: 'delete',
      })
    }
    expect(new SafetyGate().classifyCommand(hotkey('shift', 'delete'))).toMatchObject({
      action: 'ask', kind: 'delete', capability: 'delete',
    })
  })
})

describe('SafetyGate allows', () => {
  it('allows Enter/Return hotkey alone', () => {
    expect(new SafetyGate().classifyCommand(hotkey('enter'))).toMatchObject({
      action: 'allow', capability: 'desktop-input',
    })
    expect(new SafetyGate().classifyCommand(hotkey('return'))).toMatchObject({ action: 'allow' })
  })

  it('allows ordinary desktop input and reads', () => {
    const gate = new SafetyGate()
    expect(gate.classifyCommand(click())).toMatchObject({ action: 'allow', capability: 'desktop-input' })
    expect(gate.classifyCommand(type('hello world'))).toMatchObject({
      action: 'allow', capability: 'desktop-input',
    })
    expect(gate.classifyCommand(hotkey('ctrl', 'c'))).toMatchObject({ action: 'allow' })
    expect(gate.classifyCommand({ kind: 'screenshot' })).toMatchObject({
      action: 'allow', capability: 'read',
    })
    expect(gate.classifyCommand({ kind: 'move', x: 1, y: 2 })).toMatchObject({
      action: 'allow', capability: 'read',
    })
    expect(gate.classifyCommand({ kind: 'ask', question: 'done?' })).toMatchObject({
      action: 'allow', capability: 'read',
    })
    expect(gate.classifyCommand({ kind: 'scroll', direction: 'down', amount: 3 })).toMatchObject({
      action: 'allow', capability: 'desktop-input',
    })
  })

  it('stateless helper and static entry point agree with the instance method', () => {
    expect(classifyCommand(type('hello'))).toMatchObject({ action: 'allow' })
    expect(SafetyGate.classifyCommand(type('please send it'))).toMatchObject({
      action: 'ask', kind: 'send',
    })
    expect(new SafetyGate().classify(type('delete it'))).toMatchObject({
      action: 'ask', kind: 'delete',
    })
  })
})
