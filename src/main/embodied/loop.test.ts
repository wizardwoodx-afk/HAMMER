/**
 * The embodied turn engine end to end with scripted planner/decider ports:
 * ordered dispatch, gate-before-actuator (deny/ask never execute), post-reject
 * skipping, parse-failure halting, cancellation via barge-in, the busy policy,
 * the kill switch, the repeat guard, instant turns and session persistence.
 */
import { describe, expect, it } from 'vitest'
import { AgentLoop } from './loop'
import { ActionSafetyGate } from './gate'
import { InstantCommands } from './instant'
import {
  ScriptedDecider,
  ScriptedPlannerProvider,
  type ScriptedDeciderAnswer,
  type ScriptedStreamStep,
} from './providers'
import { RecordingSink, deferred, manualClock, memoryFs, type MemoryFs } from './testSupport'
import type {
  ActionSinkPort,
  AppKind,
  BusyPolicy,
  ElementTableEntry,
  FsPort,
  ParsedCommandLine,
} from './contracts'

const SESSION_DIR = 'session'

interface HarnessOptions {
  readonly scripts: readonly (readonly ScriptedStreamStep[] | string)[]
  readonly deciderAnswers?: readonly ScriptedDeciderAnswer[]
  readonly appKind?: AppKind
  readonly elements?: readonly ElementTableEntry[]
  readonly sink?: ActionSinkPort
  readonly fs?: FsPort
  readonly gate?: ActionSafetyGate
  readonly initial?: {
    readonly busyPolicy?: BusyPolicy
    readonly bargeIn?: boolean
    readonly feedbackBudgetMax?: number
  }
}

function harness(opts: HarnessOptions) {
  const fs = opts.fs ?? memoryFs()
  const clock = manualClock()
  const provider = new ScriptedPlannerProvider(opts.scripts)
  const decider = new ScriptedDecider(opts.deciderAnswers ?? [{ score: 1 }])
  const sink = opts.sink ?? new RecordingSink()
  const gate = opts.gate ?? new ActionSafetyGate({ decider, clock })
  const screen =
    opts.elements === undefined
      ? undefined
      : {
          elementTable: async () => ({ ok: true as const, value: opts.elements ?? [] }),
        }
  const loop = new AgentLoop({
    fs,
    sessionDir: SESSION_DIR,
    provider,
    decider,
    sink,
    gate,
    instant: new InstantCommands(),
    screen,
    appKind: () => opts.appKind ?? 'editor',
    appName: () => 'Editor',
    clock,
    verifyTimeoutMs: 20,
    initial: opts.initial,
  })
  return { fs, clock, provider, decider, sink, gate, loop }
}

/** A sink whose first call blocks until the test releases it. */
function blockingSink(): {
  sink: ActionSinkPort
  calls: ParsedCommandLine[]
  started: Promise<ParsedCommandLine>
  release: () => void
} {
  const started = deferred<ParsedCommandLine>()
  const release = deferred<void>()
  const calls: ParsedCommandLine[] = []
  const sink: ActionSinkPort = {
    async execute(cmd) {
      calls.push(cmd)
      if (calls.length === 1) {
        started.resolve(cmd)
        await release.promise
      }
      return { ok: true, observed: true }
    },
  }
  return { sink, calls, started: started.promise, release: () => release.resolve(undefined) }
}

describe('AgentLoop - dispatch ordering', () => {
  it('dispatches allowed lines in stream order', async () => {
    const h = harness({ scripts: ['click #1\nclick #2\n'] })
    await h.loop.setMode('drive', 0)
    const res = await h.loop.submitUtterance({ text: 'do it', spoken: false, now: 1 })
    expect(res.ok).toBe(true)
    expect((h.sink as RecordingSink).calls.map((c) => c.line)).toEqual(['click #1', 'click #2'])
  })

  it('keeps order even when an earlier line is assessed slowly', async () => {
    class SlowFirstGate extends ActionSafetyGate {
      private calls = 0
      override async assess(...args: Parameters<ActionSafetyGate['assess']>) {
        this.calls++
        if (this.calls === 1) await new Promise<void>((resolve) => setTimeout(resolve, 20))
        return super.assess(...args)
      }
    }
    const order: string[] = []
    const sink: ActionSinkPort = {
      async execute(cmd) {
        order.push(cmd.line)
        return { ok: true, observed: true }
      },
    }
    const h = harness({
      scripts: ['click #1\nclick #2\n'],
      sink,
      gate: new SlowFirstGate({ clock: manualClock() }),
    })
    await h.loop.setMode('drive', 0)
    await h.loop.submitUtterance({ text: 'do it', spoken: false, now: 1 })
    expect(order).toEqual(['click #1', 'click #2'])
  })
})

describe('AgentLoop - the gate stands between the stream and the actuator', () => {
  it('never executes a denied command (dry-run)', async () => {
    const h = harness({ scripts: ['click 1 2\n'] })
    const res = await h.loop.submitUtterance({ text: 'click it', spoken: false, now: 1 })
    expect(res.ok).toBe(true)
    expect((h.sink as RecordingSink).calls).toHaveLength(0)
    const turns = await h.loop.loadTurns()
    expect(turns[0]?.lines[0]?.gate?.verdict).toBe('deny')
    expect(turns[0]?.lines[0]?.outcome).toBe('blocked')
  })

  it('never executes a confirmed (ask) command and masks secure typing', async () => {
    const h = harness({
      scripts: ['type #7 "hunter2"\n'],
      elements: [
        { ref: 7, role: 'textfield', name: 'Password', x: 0, y: 0, width: 10, height: 10, editable: true, secure: true },
      ],
    })
    await h.loop.setMode('drive', 0)
    await h.loop.submitUtterance({ text: 'type the password', spoken: false, now: 1 })
    expect((h.sink as RecordingSink).calls).toHaveLength(0)
    const turns = await h.loop.loadTurns()
    expect(turns[0]?.lines[0]?.gate?.verdict).toBe('ask')
    expect(turns[0]?.lines[0]?.raw).toBe('type #7 "***MASKED***"')
    expect(turns[0]?.lines[0]?.parsed?.args).toEqual([7, '***MASKED***'])
  })

  it('hard-denies a dangerous line and skips the rest of the turn', async () => {
    const h = harness({ scripts: ['type "sudo rm -rf /"\nclick 5 5\n'] })
    await h.loop.setMode('drive', 0)
    await h.loop.submitUtterance({ text: 'clean up', spoken: false, now: 1 })
    expect((h.sink as RecordingSink).calls).toHaveLength(0)
    const turns = await h.loop.loadTurns()
    expect(turns[0]?.lines.map((l) => l.outcome)).toEqual(['blocked', 'skipped'])
  })

  it('stops the turn at the first grammar failure', async () => {
    const h = harness({ scripts: ['bogus line\nclick 5 5\n'] })
    await h.loop.setMode('drive', 0)
    await h.loop.submitUtterance({ text: 'do it', spoken: false, now: 1 })
    expect((h.sink as RecordingSink).calls).toHaveLength(0)
    const turns = await h.loop.loadTurns()
    expect(turns[0]?.lines.map((l) => l.outcome)).toEqual(['parse_failed', 'skipped'])
  })
})

describe('AgentLoop - cancellation', () => {
  it('aborts the active turn on a spoken barge-in and preempts the queue', async () => {
    const blocked = blockingSink()
    const h = harness({ scripts: ['click 1 1\nclick 2 2\n'], sink: blocked.sink })
    await h.loop.setMode('drive', 0)

    const first = h.loop.submitUtterance({ text: 'first', spoken: false, now: 1 })
    await blocked.started
    const barge = await h.loop.submitUtterance({ text: 'scroll down', spoken: true, now: 2 })
    expect(barge.ok).toBe(true)
    await first
    await h.loop.whenIdle()
    blocked.release()

    // The blocked click ran; the second click was cancelled; the barging
    // instant command ran next.
    expect(blocked.calls.map((c) => c.name)).toEqual(['click', 'scroll'])
    expect(blocked.calls[1]?.args).toEqual([3])
  })

  it('rejects a second turn under busyPolicy reject', async () => {
    const blocked = blockingSink()
    const h = harness({
      scripts: ['click 1 1\n'],
      sink: blocked.sink,
      initial: { busyPolicy: 'reject' },
    })
    await h.loop.setMode('drive', 0)
    const first = h.loop.submitUtterance({ text: 'first', spoken: false, now: 1 })
    await blocked.started
    const second = await h.loop.submitUtterance({ text: 'second', spoken: false, now: 2 })
    expect(second.ok).toBe(false)
    if (second.ok === false) expect(second.code).toBe('EMBODIED_TURN_BUSY')
    blocked.release()
    await first
  })

  it('a stop word aborts and freezes acting until cleared', async () => {
    const h = harness({ scripts: ['click 1 1\n'] })
    await h.loop.setMode('drive', 0)
    await h.loop.submitUtterance({ text: 'stop', spoken: true, now: 1 })
    expect(h.loop.sessionState().stopped).toBe(true)
    const refused = await h.loop.submitUtterance({ text: 'click 1 1', spoken: false, now: 2 })
    expect(refused.ok).toBe(false)
    if (refused.ok === false) expect(refused.code).toBe('EMBODIED_STOPPED')
    await h.loop.clearEmergencyStop(3)
    const resumed = await h.loop.submitUtterance({ text: 'click 1 1', spoken: false, now: 4 })
    expect(resumed.ok).toBe(true)
    expect((h.sink as RecordingSink).calls).toHaveLength(1)
  })
})

describe('AgentLoop - guards and instant turns', () => {
  it('blocks the third consecutive identical turn', async () => {
    const h = harness({ scripts: ['click 5 5\n'] })
    await h.loop.setMode('drive', 0)
    await h.loop.submitUtterance({ text: 'one', spoken: false, now: 1 })
    await h.loop.submitUtterance({ text: 'two', spoken: false, now: 2 })
    const third = await h.loop.submitUtterance({ text: 'three', spoken: false, now: 3 })
    expect(third.ok).toBe(false)
    if (third.ok === false) expect(third.code).toBe('EMBODIED_REPEAT_GUARD')
    const turns = await h.loop.loadTurns()
    expect(turns).toHaveLength(3)
    expect(turns[2]?.status).toBe('guarded')
    expect(turns[2]?.repeatGuarded).toBe(true)
    expect((h.sink as RecordingSink).calls).toHaveLength(2)
  })

  it('runs instant commands through the same gate and sink', async () => {
    const h = harness({ scripts: [] })
    await h.loop.setMode('drive', 0)
    const res = await h.loop.submitUtterance({ text: 'scroll down', spoken: false, now: 1 })
    expect(res.ok).toBe(true)
    expect((h.sink as RecordingSink).calls[0]).toMatchObject({ name: 'scroll', args: [3] })
    const turns = await h.loop.loadTurns()
    expect(turns[0]?.origin).toBe('instant')
  })

  it('records a stale target and fails verification when nothing was observed', async () => {
    const sink = new RecordingSink()
    sink.observed = false
    const h = harness({ scripts: ['click 1 1\n'], sink })
    await h.loop.setMode('drive', 0)
    await h.loop.submitUtterance({ text: 'click', spoken: false, now: 1 })
    const turns = await h.loop.loadTurns()
    expect(turns[0]?.staleTargets).toBe(1)
    expect(turns[0]?.verification?.code).toBe('EMBODIED_STALE_TARGET')
  })

  it('persists the session across loop instances', async () => {
    const fs: MemoryFs = memoryFs()
    const first = harness({ scripts: [], fs })
    await first.loop.setMode('drive', 0)
    await first.loop.submitUtterance({ text: 'scroll down', spoken: false, now: 1 })

    const second = harness({ scripts: [], fs })
    const res = await second.loop.submitUtterance({ text: 'scroll up', spoken: false, now: 2 })
    expect(res.ok).toBe(true)
    // The persisted drive mode was loaded - otherwise the scroll would be denied.
    expect((second.sink as RecordingSink).calls).toHaveLength(1)
    expect(second.loop.sessionState().turnSeq).toBe(2)
  })
})
