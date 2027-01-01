/**
 * Human takeover handoff contract: the state machine (idle -> requested ->
 * taken -> released/expired), single active handoff per scope, fail-closed
 * agent blocking while requested/taken (and after a taken window expires,
 * until an explicit release), read-only exemption, and the wiring into the
 * kinetic actuator, the cowork kernel, the intervention approver, and the
 * computer agent tools. Deterministic via an injected clock.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../backend/computer', () => ({
  click: vi.fn(async () => ({ ok: true })),
  focusWindow: vi.fn(async () => ({ ok: true })),
  hotkey: vi.fn(async () => ({ ok: true })),
  screenshot: vi.fn(async () => ({ ok: true, file: '/nonexistent/screen.png', screen: '1920x1080' })),
  scroll: vi.fn(async () => ({ ok: true })),
  type: vi.fn(async () => ({ ok: true })),
  windows: vi.fn(async () => [])
}))

vi.mock('../agent/vision', () => ({
  lookAtImage: vi.fn(async () => 'a desktop')
}))

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ComputerHandoff,
  ComputerHandoffError,
  DEFAULT_HANDOFF_SCOPE,
  computerHandoff
} from './computerHandoff'
import { KineticActuator } from '../cowork/kineticActuator'
import { CoworkKernel } from '../cowork/coworkKernel'
import { coworkInterventionApprover } from '../cowork/interventionApprover'
import type { InputExecutor, ScreenPoint } from '../rook/winInput'

const MINUTE = 60_000

function makeHandoff(startIso = '2026-01-01T00:00:00.000Z') {
  let nowMs = Date.parse(startIso)
  const handoff = new ComputerHandoff({ now: () => new Date(nowMs) })
  return {
    handoff,
    advance(ms: number): void {
      nowMs += ms
    }
  }
}

/** Executor stub: records calls, touches no real pointer. */
function fakeExecutor() {
  const calls: string[] = []
  const executor: InputExecutor = {
    getCursorPosition: async (): Promise<ScreenPoint> => {
      calls.push('getCursorPosition')
      return { x: 0, y: 0 }
    },
    moveMouse: async () => {
      calls.push('moveMouse')
    },
    movePath: async () => {
      calls.push('movePath')
    },
    clickAt: async () => {
      calls.push('clickAt')
    },
    mouseDown: async () => {
      calls.push('mouseDown')
    },
    mouseUp: async () => {
      calls.push('mouseUp')
    },
    dragPath: async () => {
      calls.push('dragPath')
    },
    typeText: async () => {
      calls.push('typeText')
    },
    hotkey: async () => {
      calls.push('hotkey')
    },
    scroll: async () => {
      calls.push('scroll')
    }
  }
  return { executor, calls }
}

describe('ComputerHandoff state machine', () => {
  it('starts idle and unblocked on the default desktop scope', () => {
    const { handoff } = makeHandoff()
    const status = handoff.status()
    expect(status.scope).toBe(DEFAULT_HANDOFF_SCOPE)
    expect(status.state).toBe('idle')
    expect(status.blocked).toBe(false)
    expect(status.blockReason).toBeNull()
    expect(() => handoff.assertAgentMayAct()).not.toThrow()
  })

  it('request blocks the agent, records the reason, and refuses a second active request', () => {
    const { handoff } = makeHandoff()
    const rec = handoff.request({ reason: 'Sign-in needs a person: passkey prompt' })
    expect(rec.state).toBe('requested')
    expect(rec.reason).toContain('passkey')
    expect(handoff.status().state).toBe('requested')
    expect(handoff.blockReason()).toMatch(/person/i)
    expect(() => handoff.assertAgentMayAct()).toThrow(ComputerHandoffError)
    expect(() => handoff.request({ reason: 'another one' })).toThrow(/already active/i)
  })

  it('requires a non-empty reason and a positive ttl', () => {
    const { handoff } = makeHandoff()
    expect(() => handoff.request({ reason: '   ' })).toThrow(ComputerHandoffError)
    expect(() => handoff.request({ reason: 'x', ttlMs: 0 })).toThrow(ComputerHandoffError)
    expect(() => handoff.request({ reason: 'x', ttlMs: -5 })).toThrow(ComputerHandoffError)
  })

  it('take only works from requested; release returns to idle and keeps an audited history', () => {
    const { handoff, advance } = makeHandoff()
    expect(() => handoff.take()).toThrow(/no pending/i)
    handoff.request({ reason: 'CAPTCHA on the login page' })
    advance(MINUTE)
    const taken = handoff.take({ by: 'operator' })
    expect(taken.state).toBe('taken')
    expect(taken.takenBy).toBe('operator')
    expect(() => handoff.take()).toThrow(/already/i)
    advance(MINUTE)
    const released = handoff.release({ reason: 'signed in, handing back' })
    expect(released?.state).toBe('released')
    const status = handoff.status()
    expect(status.state).toBe('idle')
    expect(status.blocked).toBe(false)
    const [done] = handoff.list()
    expect(done.state).toBe('released')
    expect(done.events.map((e) => e.event)).toEqual(['requested', 'taken', 'released'])
    expect(done.events[0].reason).toContain('CAPTCHA')
    expect(done.events[2].reason).toContain('handing back')
    for (const evt of done.events) expect(evt.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('release with nothing active is a no-op null, not an error', () => {
    const { handoff } = makeHandoff()
    expect(handoff.release()).toBeNull()
    expect(handoff.status().state).toBe('idle')
  })

  it('an unanswered request expires back to idle (pruned) after the ttl', () => {
    const { handoff, advance } = makeHandoff()
    handoff.request({ reason: 'waiting for a person', ttlMs: 5 * MINUTE })
    advance(5 * MINUTE + 1)
    const status = handoff.status()
    expect(status.state).toBe('idle')
    expect(status.blocked).toBe(false)
    const [done] = handoff.list()
    expect(done.state).toBe('expired')
    expect(done.events.map((e) => e.event)).toEqual(['requested', 'expired'])
    // A fresh request is allowed immediately after pruning.
    expect(handoff.request({ reason: 'try again' }).state).toBe('requested')
  })

  it('uses a 10 minute default window and a taken window expiry stays blocked until release', () => {
    const { handoff, advance } = makeHandoff()
    handoff.request({ reason: 'human judgment call' })
    handoff.take()
    advance(10 * MINUTE - 1)
    expect(handoff.status().state).toBe('taken')
    advance(2) // past the 10-minute taken window
    const expired = handoff.status()
    expect(expired.state).toBe('expired')
    // Fail-closed choice (documented in the service): the clock alone never
    // hands the keyboard back mid-task; an explicit release is required.
    expect(expired.blocked).toBe(true)
    expect(() => handoff.assertAgentMayAct()).toThrow(/control/i)
    expect(() => handoff.request({ reason: 'overlap' })).toThrow(/already active/i)
    const released = handoff.release({ reason: 'person stepped away, freeing the desktop' })
    expect(released?.state).toBe('released')
    expect(handoff.status().state).toBe('idle')
    expect(handoff.status().blocked).toBe(false)
  })

  it('keeps scopes independent: one scope blocked does not block another', () => {
    const { handoff } = makeHandoff()
    handoff.request({ scope: 'session-a', reason: 'sign-in' })
    expect(handoff.status('session-a').blocked).toBe(true)
    expect(handoff.status('session-b').blocked).toBe(false)
    expect(handoff.status().blocked).toBe(false)
    handoff.take({ scope: 'session-a' })
    expect(handoff.status('session-a').state).toBe('taken')
    expect(handoff.list('session-a')).toHaveLength(1)
    expect(handoff.list('session-b')).toHaveLength(0)
  })
})

describe('takeover origin: the agent never asserts or clears a person', () => {
  it('refuses an agent-origin take: only the person can declare control taken', () => {
    const { handoff } = makeHandoff()
    handoff.request({ reason: 'sign-in needs a passkey' })
    expect(() => handoff.take({ actor: 'agent' })).toThrow(/person can take control/i)
    expect(handoff.status().state).toBe('requested')
    expect(handoff.take({ actor: 'person', by: 'operator' }).state).toBe('taken')
  })

  it('refuses an agent-origin release while a person holds the desktop', () => {
    const { handoff } = makeHandoff()
    handoff.request({ reason: 'sign-in needs a passkey' })
    handoff.take({ actor: 'person' })
    expect(() => handoff.release({ actor: 'agent' })).toThrow(/only the person/i)
    expect(handoff.status().state).toBe('taken')
    expect(handoff.release({ actor: 'person' })?.state).toBe('released')
    expect(handoff.status().state).toBe('idle')
  })

  it('refuses an agent-origin release of an expired taken window too', () => {
    const { handoff, advance } = makeHandoff()
    handoff.request({ reason: 'sign-in needs a passkey' })
    handoff.take({ actor: 'person' })
    advance(11 * MINUTE)
    expect(handoff.status().state).toBe('expired')
    expect(() => handoff.release({ actor: 'agent' })).toThrow(/only the person/i)
    expect(handoff.status().blocked).toBe(true)
    expect(handoff.release({ actor: 'person', reason: 'person stepped away' })?.state).toBe(
      'released'
    )
  })

  it('lets the agent cancel its own unanswered request', () => {
    const { handoff } = makeHandoff()
    handoff.request({ reason: 'asked by mistake' })
    const released = handoff.release({ actor: 'agent', reason: 'no longer needed' })
    expect(released?.state).toBe('released')
    expect(handoff.status().state).toBe('idle')
  })
})

describe('kinetic actuator takeover gate', () => {
  it('refuses every dispatch while a person holds the desktop, and acts again after release', async () => {
    const { handoff } = makeHandoff()
    const { executor, calls } = fakeExecutor()
    const actuator = new KineticActuator(undefined, executor, handoff)
    handoff.request({ reason: 'passkey prompt' })
    handoff.take()
    const refused = await actuator.dispatchKineticEvent({
      kind: 'click',
      coordinates: { x: 10, y: 10, normalized: false }
    })
    expect(refused.success).toBe(false)
    expect(refused.error).toMatch(/person/i)
    expect(calls).toEqual([])
    handoff.release({ reason: 'done signing in' })
    const allowed = await actuator.dispatchKineticEvent({ kind: 'type_text', textPayload: 'hello' })
    expect(allowed.success).toBe(true)
    expect(calls).toContain('typeText')
  })
})

describe('cowork kernel takeover gate', () => {
  it('returns an awaiting_human error for kinetic steps under takeover, and leaves reasoning alone', async () => {
    const { handoff } = makeHandoff()
    const kernel = new CoworkKernel({ sessionId: 'cowork-test', handoff })
    handoff.request({ scope: 'cowork-test', reason: 'login wall' })
    handoff.take({ scope: 'cowork-test' })
    const step = await kernel.executeStep('kinetic', 'click', { kind: 'click' })
    expect(step.error).toMatch(/person.*control|human.*control/i)
    expect(kernel.getStatus()).toBe('awaiting_human')
    const reasoning = await kernel.executeStep('cognitive', 'think', {})
    expect(reasoning.error).toBeUndefined()
  })
})

describe('intervention approver takeover gate', () => {
  afterEach(() => {
    computerHandoff.release({ reason: 'test cleanup' })
  })

  it('refuses to wave a step through while a person holds the desktop, even in auto mode', async () => {
    computerHandoff.request({ reason: 'sign-in needs the person' })
    computerHandoff.take()
    const verdict = await coworkInterventionApprover({
      requestId: 'req-test',
      sessionId: 'session-1',
      timestamp: 0,
      reason: 'needs approval',
      component: {
        id: 'c1',
        componentType: 'approval_dialog',
        title: 't',
        description: 'd',
        props: { actionName: 'click' }
      },
      resolved: false,
      permissionMode: 'auto'
    })
    expect(verdict).toMatchObject({ approved: false })
    if (typeof verdict === 'object') expect(verdict.reason).toMatch(/control/i)
  })
})

describe('computer agent tools takeover gate', () => {
  afterEach(() => {
    computerHandoff.release({ reason: 'test cleanup' })
  })

  it('refuses click and type while taken, without touching the desktop primitives', async () => {
    const { computerClickTool, computerTypeTool } = await import('../agent/tools/computer')
    const backend = await import('../backend/computer')
    computerHandoff.request({ reason: 'password entry' })
    computerHandoff.take()
    const click = await computerClickTool.execute({ x: 5, y: 5 }, {} as never)
    expect(click.isError).toBe(true)
    expect(click.content).toMatch(/person has control|human/i)
    const typed = await computerTypeTool.execute({ text: 'secret-typed-by-agent' }, {} as never)
    expect(typed.isError).toBe(true)
    expect(backend.click).not.toHaveBeenCalled()
    expect(backend.type).not.toHaveBeenCalled()
  })

  it('still captures a read-only screenshot during takeover', async () => {
    const { computerScreenshotTool } = await import('../agent/tools/computer')
    const dir = mkdtempSync(join(tmpdir(), 'handoff-shot-'))
    const shotFile = join(dir, 'shot.png')
    writeFileSync(shotFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const backend = await import('../backend/computer')
    vi.mocked(backend.screenshot).mockResolvedValue({
      ok: true,
      file: shotFile,
      bytes: 4,
      screen: '1920x1080',
      data: ''
    } as never)
    computerHandoff.request({ reason: 'watching the sign-in' })
    computerHandoff.take()
    const ctx = {
      workspace: dir,
      addArtifact: async () => ({ relPath: 'computer/screen.png' })
    }
    const result = await computerScreenshotTool.execute({}, ctx as never)
    expect(result.isError).toBeUndefined()
    expect(result.content).toMatch(/Captured the desktop/)
    expect(result.content).toMatch(/person/i)
  })
})
