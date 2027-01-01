import { describe, expect, it } from 'vitest'
import type {
  ActuatorPort,
  BlockerPort,
  ConfirmerPort,
  ConfirmRequest,
  DeciderPort,
  DesktopElement,
  DesktopWindow,
  PlannerProvider,
  PlannerRequest,
  ProceedEvent,
  ProceedRunRequest,
  ScreenFrame,
} from '@shared/proceeder/core'
import { FrameDiffer } from './frameDiffer'
import { MemoryJournalSink, ProceedJournal } from './journal'
import { ProceederEngine } from './proceederEngine'

/* ------------------------------------------------------------------ */
/* Fakes                                                               */
/* ------------------------------------------------------------------ */

function makeFrame(id: string, png: Uint8Array): ScreenFrame {
  return {
    id,
    width: 800,
    height: 600,
    png,
    hash: FrameDiffer.hashFrame(png, 800, 600),
    takenAt: 1000,
  }
}

class FakeActuator implements ActuatorPort {
  clicks: Array<{ x: number; y: number; button?: string; count?: number }> = []
  types: string[] = []
  hotkeys: string[][] = []
  scrolls: Array<{ direction: string; amount: number }> = []
  drags: Array<[number, number, number, number]> = []
  moves: Array<[number, number]> = []
  focuses: string[] = []
  invokeCalls: string[] = []
  invokeByRefCalls: string[] = []
  fillByRefCalls: Array<{ ref: string; text: string }> = []
  invokeByRefResult = true
  fillByRefResult = true
  screenshotCount = 0
  /** Bytes returned by every screenshot unless `frameQueue` is set. */
  png: Uint8Array = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
  frameQueue: Uint8Array[] = []
  pointer: { x: number; y: number } | null = { x: 7, y: 8 }
  invokeResult = false
  onClick: (() => void) | null = null
  failScreenshot = false

  screenshot(): Promise<ScreenFrame> {
    if (this.failScreenshot) return Promise.reject(new Error('camera gone'))
    this.screenshotCount++
    const png = this.frameQueue.length > 0 ? (this.frameQueue.shift() as Uint8Array) : this.png
    return Promise.resolve(makeFrame(`frame-${this.screenshotCount}`, png))
  }
  windows(): Promise<DesktopWindow[]> {
    return Promise.resolve([])
  }
  focusWindow(title: string): Promise<void> {
    this.focuses.push(title)
    return Promise.resolve()
  }
  click(x: number, y: number, opts?: { button?: 'left' | 'right'; count?: number }): Promise<void> {
    this.clicks.push({ x, y, button: opts?.button, count: opts?.count })
    this.onClick?.()
    return Promise.resolve()
  }
  type(text: string): Promise<void> {
    this.types.push(text)
    return Promise.resolve()
  }
  hotkey(keys: string[]): Promise<void> {
    this.hotkeys.push([...keys])
    return Promise.resolve()
  }
  scroll(direction: 'up' | 'down' | 'left' | 'right', amount: number): Promise<void> {
    this.scrolls.push({ direction, amount })
    return Promise.resolve()
  }
  drag(x1: number, y1: number, x2: number, y2: number): Promise<void> {
    this.drags.push([x1, y1, x2, y2])
    return Promise.resolve()
  }
  movePointer(x: number, y: number): Promise<void> {
    this.moves.push([x, y])
    return Promise.resolve()
  }
  pointerPosition(): Promise<{ x: number; y: number } | null> {
    return Promise.resolve(this.pointer)
  }
  invokeByName(name: string): Promise<boolean> {
    this.invokeCalls.push(name)
    return Promise.resolve(this.invokeResult)
  }
  invokeByRef(ref: string): Promise<boolean> {
    this.invokeByRefCalls.push(ref)
    return Promise.resolve(this.invokeByRefResult)
  }
  elements(): Promise<DesktopElement[]> {
    const mk = (ref: string, title: string): DesktopElement => ({
      ref,
      title,
      role: 'button',
      automationId: '',
      controlType: 'Button',
      bounds: { x: 10, y: 10, w: 80, h: 24 },
      enabled: true,
      offscreen: false
    })
    return Promise.resolve([mk('e5', 'Back'), mk('e6', 'Forward'), mk('e7', 'Save')])
  }
  fillByRef(ref: string, text: string): Promise<boolean> {
    this.fillByRefCalls.push({ ref, text })
    return Promise.resolve(this.fillByRefResult)
  }
  get effectCount(): number {
    return (
      this.clicks.length +
      this.types.length +
      this.hotkeys.length +
      this.scrolls.length +
      this.drags.length +
      this.moves.length +
      this.focuses.length +
      this.invokeByRefCalls.length +
      this.fillByRefCalls.length
    )
  }
}

class FakeConfirmer implements ConfirmerPort {
  result = true
  calls: ConfirmRequest[] = []
  confirm(req: ConfirmRequest): Promise<boolean> {
    this.calls.push(req)
    return Promise.resolve(this.result)
  }
}

class FakeBlocker implements BlockerPort {
  reason: string | null = null
  blockReason(): string | null {
    return this.reason
  }
}

class FakeDecider implements DeciderPort {
  result: boolean | ((question: string) => boolean) = true
  calls: string[] = []
  throws = false
  judge(question: string): Promise<boolean> {
    this.calls.push(question)
    if (this.throws) return Promise.reject(new Error('decider unavailable'))
    const value = typeof this.result === 'function' ? this.result(question) : this.result
    return Promise.resolve(value)
  }
}

/** A planner whose plan() yields one scripted chunk list per turn. */
function scriptedPlanner(turns: string[][]): {
  plannerFor: (ref: string) => PlannerProvider
  requests: PlannerRequest[]
} {
  const requests: PlannerRequest[] = []
  let turnIndex = 0
  const plannerFor = (): PlannerProvider => ({
    id: 'fake:scripted',
    async *plan(req: PlannerRequest): AsyncIterable<string> {
      requests.push(req)
      const chunks = turns[Math.min(turnIndex++, turns.length - 1)] ?? []
      for (const chunk of chunks) yield chunk
    },
  })
  return { plannerFor, requests }
}

function setup(opts?: {
  actuator?: FakeActuator
  confirmer?: FakeConfirmer
  blocker?: FakeBlocker
  decider?: FakeDecider
  journal?: ProceedJournal
  onEvent?: (e: ProceedEvent) => void
}) {
  const actuator = opts?.actuator ?? new FakeActuator()
  const confirmer = opts?.confirmer ?? new FakeConfirmer()
  const blocker = opts?.blocker ?? new FakeBlocker()
  const events: ProceedEvent[] = []
  const engine = new ProceederEngine({
    actuator,
    plannerFor: () => {
      throw new Error('plannerFor not configured in setup')
    },
    confirmer,
    blocker,
    ...(opts?.decider ? { decider: opts.decider } : {}),
    ...(opts?.journal ? { journal: opts.journal } : {}),
    onEvent: opts?.onEvent ?? ((e) => events.push(e)),
    now: () => 4242,
  })
  return { actuator, confirmer, blocker, events, engine }
}

function engineWithPlanner(
  plannerFor: (ref: string) => PlannerProvider,
  opts?: Parameters<typeof setup>[0],
): ReturnType<typeof setup> {
  const ctx = setup(opts)
  const engine = new ProceederEngine({
    actuator: ctx.actuator,
    plannerFor,
    confirmer: ctx.confirmer,
    blocker: ctx.blocker,
    ...(opts?.decider ? { decider: opts.decider } : {}),
    ...(opts?.journal ? { journal: opts.journal } : {}),
    onEvent: opts?.onEvent ?? ((e) => ctx.events.push(e)),
    now: () => 4242,
  })
  return { ...ctx, engine }
}

const baseReq = (overrides: Partial<ProceedRunRequest> = {}): ProceedRunRequest => ({
  task: 'click the thing',
  planner: 'fake:scripted',
  mode: 'drive',
  ...overrides,
})

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

describe('ProceederEngine streaming', () => {
  it('executes a command before the planner stream ends', async () => {
    const order: string[] = []
    const actuator = new FakeActuator()
    const baseClick = actuator.click.bind(actuator)
    actuator.click = (x, y, o) => {
      order.push('click')
      return baseClick(x, y, o)
    }
    const plannerFor = (): PlannerProvider => ({
      id: 'fake:slow',
      async *plan(): AsyncIterable<string> {
        yield 'CLICK 10 20\n'
        await new Promise((r) => setTimeout(r, 30))
        order.push('second-yield')
        yield 'DONE "streamed"\n'
      },
    })
    const { engine } = engineWithPlanner(plannerFor, { actuator })
    const result = await engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(result.summary).toBe('streamed')
    expect(order).toEqual(['click', 'second-yield'])
    expect(actuator.clicks).toHaveLength(1)
  })

  it('records skipped steps in dry-run and never actuates', async () => {
    const { plannerFor } = scriptedPlanner([['CLICK 5 6\nTYPE "hello"\nDONE "would do it"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq({ mode: undefined }))
    expect(result.ok).toBe(true)
    expect(result.mode).toBe('dry-run') // default mode
    expect(ctx.actuator.effectCount).toBe(0)
    expect(ctx.actuator.screenshotCount).toBe(1) // one initial frame only
    expect(result.steps.map((s) => s.outcome)).toEqual(['skipped', 'skipped', 'done'])
    expect(result.steps[0]?.detail).toContain('dry-run')
  })

  it('fails closed on a parse error without actuating', async () => {
    const { plannerFor } = scriptedPlanner([['CLICK 1 2\nBOGUS 9 9\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/parse/i)
    expect(ctx.actuator.clicks).toHaveLength(1) // executed before the bad line
    expect(result.steps).toHaveLength(1)
  })
})

describe('ProceederEngine gates', () => {
  it('blocker stops the run before any actuation', async () => {
    const blocker = new FakeBlocker()
    blocker.reason = 'human takeover'
    const { plannerFor } = scriptedPlanner([['CLICK 1 2\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { blocker })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toContain('human takeover')
    expect(ctx.actuator.effectCount).toBe(0)
    expect(result.steps[0]?.outcome).toBe('blocked')
    expect(ctx.engine.state).toBe('error')
  })

  it('payments are blocked by the safety gate without consulting the confirmer', async () => {
    const { plannerFor } = scriptedPlanner([['TYPE "pay via stripe IBAN DE123"\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toContain('payments')
    expect(ctx.actuator.types).toHaveLength(0)
    expect(ctx.confirmer.calls).toHaveLength(0)
    expect(result.steps[0]?.outcome).toBe('blocked')
  })

  it('confirm denial stops the run before actuation', async () => {
    const confirmer = new FakeConfirmer()
    confirmer.result = false
    const { plannerFor } = scriptedPlanner([['TYPE "my password is hunter2"\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { confirmer })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toMatch(/confirmation denied/i)
    expect(ctx.actuator.types).toHaveLength(0)
    expect(confirmer.calls).toHaveLength(1)
    expect(confirmer.calls[0]?.kind).toBe('credential')
    expect(ctx.events.some((e) => e.type === 'confirm' && e.approved === false)).toBe(true)
  })

  it('decider false after an action stops the run fail-closed', async () => {
    const decider = new FakeDecider()
    decider.result = false
    const { plannerFor } = scriptedPlanner([['CLICK 1 2\nCLICK 3 4\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { decider })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toMatch(/decider rejected/i)
    expect(ctx.actuator.clicks).toHaveLength(1) // second click never runs
    expect(decider.calls).toHaveLength(1)
  })

  it('decider throw stops the run fail-closed', async () => {
    const decider = new FakeDecider()
    decider.throws = true
    const { plannerFor } = scriptedPlanner([['CLICK 1 2\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { decider })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/decider failed/i)
    expect(ctx.actuator.clicks).toHaveLength(1)
  })

  it('Enter hotkey alone is allowed without confirmation', async () => {
    const { plannerFor } = scriptedPlanner([['PRESS enter\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(ctx.confirmer.calls).toHaveLength(0)
    expect(ctx.actuator.hotkeys).toEqual([['enter']])
  })
})

describe('ProceederEngine modes', () => {
  it('guide mode never actuates and emits highlights', async () => {
    const { plannerFor } = scriptedPlanner([['CLICK 42 43\nTYPE "hello"\nDONE "guided"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq({ mode: 'guide' }))
    expect(result.ok).toBe(true)
    expect(ctx.actuator.effectCount).toBe(0)
    const highlights = ctx.events.filter((e) => e.type === 'highlight')
    expect(highlights).toContainEqual({ type: 'highlight', x: 42, y: 43, label: 'click' })
    expect(highlights.some((e) => e.type === 'highlight' && e.label === 'type')).toBe(true)
    expect(result.steps.map((s) => s.outcome)).toEqual(['skipped', 'skipped', 'done'])
  })

  it('background click saves/restores pointer and focus and labels the step', async () => {
    const { plannerFor } = scriptedPlanner([['FOCUS "Notes"\nCLICK 50 60\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq({ mode: 'background' }))
    expect(result.ok).toBe(true)
    expect(ctx.actuator.clicks).toHaveLength(1)
    expect(ctx.actuator.moves).toContainEqual([7, 8]) // pointer restored
    expect(ctx.actuator.focuses).toEqual(['Notes', 'Notes']) // focus saved + restored
    const clickStep = result.steps.find((s) => s.label === 'click')
    expect(clickStep?.detail).toContain('background-pointer-restore')
  })

  it('does not claim a pointer restore when no pointer position was available', async () => {
    const actuator = new FakeActuator()
    actuator.pointer = null
    const { plannerFor } = scriptedPlanner([['CLICK 50 60\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { actuator })
    const result = await ctx.engine.run(baseReq({ mode: 'background' }))
    expect(result.ok).toBe(true)
    const clickStep = result.steps.find((s) => s.label === 'click')
    expect(clickStep?.detail).toContain('background-fallback')
    expect(clickStep?.detail).not.toContain('background-pointer-restore')
  })

  it('background click falls back to pointer when invokeByName finds nothing', async () => {
    const { plannerFor, requests } = scriptedPlanner([
      ['ASK "the Save button"\nCLICK 50 60\nDONE "x"\n'],
    ])
    const decider = new FakeDecider()
    // Approve the ASK ("the Save button") and the post-click continuation judge.
    decider.result = (q) => q.includes('Save button') || q.startsWith('Step ')
    const ctx = engineWithPlanner(plannerFor, { decider })
    const result = await ctx.engine.run(baseReq({ mode: 'background' }))
    expect(result.ok).toBe(true)
    expect(requests).toHaveLength(1)
    expect(ctx.actuator.invokeCalls).toEqual(['the Save button'])
    expect(ctx.actuator.clicks).toHaveLength(1) // fallback actually clicked
  })
})

describe('ProceederEngine frames', () => {
  it('does not resend an unchanged frame; the last sent frame is reused next turn', async () => {
    const { plannerFor, requests } = scriptedPlanner([
      ['CLICK 1 2\nSCREENSHOT\n'],
      ['DONE "turn two"\n'],
    ])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(requests).toHaveLength(2)
    expect(requests[1]?.frame?.id).toBe(requests[0]?.frame?.id)
    expect(result.framesSent).toBe(1)
    expect(result.framesSkipped).toBeGreaterThanOrEqual(2) // verification + SCREENSHOT captures
    expect(ctx.events.filter((e) => e.type === 'frame' && e.sent === false).length).toBeGreaterThanOrEqual(2)
  })

  it('maxFrames cap stops the run with a typed summary', async () => {
    const actuator = new FakeActuator()
    actuator.frameQueue = [
      new Uint8Array([1]),
      new Uint8Array([2]),
      new Uint8Array([3]),
      new Uint8Array([4]),
    ]
    const { plannerFor } = scriptedPlanner([['CLICK 1 2\nCLICK 3 4\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { actuator })
    const result = await ctx.engine.run(baseReq({ maxFrames: 2 }))
    expect(result.ok).toBe(false)
    expect(result.summary).toMatch(/maxFrames/)
    expect(result.framesSent).toBeLessThanOrEqual(2)
  })

  it('maxSteps cap stops the run with a typed summary', async () => {
    const { plannerFor } = scriptedPlanner([['CLICK 1 1\nCLICK 2 2\nCLICK 3 3\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq({ maxSteps: 2 }))
    expect(result.ok).toBe(false)
    expect(result.summary).toMatch(/maxSteps/)
    expect(result.steps).toHaveLength(2)
    expect(ctx.actuator.clicks).toHaveLength(2)
  })
})

describe('ProceederEngine ASK / DONE semantics', () => {
  it('ASK without a decider stops paused with the question as summary', async () => {
    const { plannerFor } = scriptedPlanner([['ASK "should I delete the draft?"\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toBe('should I delete the draft?')
    expect(ctx.engine.state).toBe('paused')
  })

  it('ASK approved by the decider continues to DONE', async () => {
    const decider = new FakeDecider()
    decider.result = (q) => q.includes('saved')
    const { plannerFor } = scriptedPlanner([['ASK "is this saved?"\nDONE "finished"\n']])
    const ctx = engineWithPlanner(plannerFor, { decider })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(result.summary).toBe('finished')
    expect(decider.calls).toEqual(['is this saved?'])
  })

  it('stream end without DONE finishes ok with a clear summary', async () => {
    const { plannerFor } = scriptedPlanner([['CLICK 1 2\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(result.summary).toMatch(/without DONE/)
    expect(ctx.engine.state).toBe('done')
  })
})

describe('ProceederEngine clickRef / fillRef (UIA grounding)', () => {
  it('clickRef happy path invokes by ref, never pixel-clicks, and verifies with a screenshot', async () => {
    const { plannerFor } = scriptedPlanner([['CLICK_REF e7\nDONE "clicked"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(result.summary).toBe('clicked')
    expect(ctx.actuator.invokeByRefCalls).toEqual(['e7'])
    expect(ctx.actuator.clicks).toHaveLength(0)
    expect(ctx.actuator.screenshotCount).toBeGreaterThanOrEqual(2) // initial + verification
    const step = result.steps[0]
    expect(step?.label).toBe('clickRef e7')
    expect(step?.outcome).toBe('done')
    expect(step?.detail).toContain('uia-invoke-ref')
    expect(step?.detail).toMatch(/verified-frame/)
  })

  it('enumerates UIA elements into the planner request each turn', async () => {
    const seen: string[][] = []
    const plannerFor = (): PlannerProvider => ({
      id: 'fake:elements-aware',
      async *plan(req: PlannerRequest): AsyncIterable<string> {
        const refs = (req.elements ?? []).map((e) => e.ref)
        seen.push(refs)
        const target = refs[1] ?? refs[0] ?? 'e0'
        yield `CLICK_REF ${target}\nDONE "clicked ${target}"\n`
      }
    })
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(seen[0]?.length).toBeGreaterThan(0)
    // The enumerated ref is the one invokeByRef resolves against.
    expect(ctx.actuator.invokeByRefCalls).toEqual([seen[0]![1] ?? seen[0]![0]])
  })

  it('fillRef happy path fills by ref via ValuePattern path, never TYPEs', async () => {
    const { plannerFor } = scriptedPlanner([['FILL_REF e3 "hello world"\nDONE "filled"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(ctx.actuator.fillByRefCalls).toEqual([{ ref: 'e3', text: 'hello world' }])
    expect(ctx.actuator.types).toHaveLength(0)
    const step = result.steps[0]
    expect(step?.label).toBe('fillRef e3')
    expect(step?.outcome).toBe('done')
    expect(step?.detail).toContain('uia-fill-ref')
  })

  it('blocker stops clickRef before any invoke', async () => {
    const blocker = new FakeBlocker()
    blocker.reason = 'human takeover'
    const { plannerFor } = scriptedPlanner([['CLICK_REF e7\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { blocker })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toContain('human takeover')
    expect(ctx.actuator.invokeByRefCalls).toHaveLength(0)
    expect(result.steps[0]?.outcome).toBe('blocked')
    expect(result.steps[0]?.label).toBe('clickRef e7')
  })

  it('fillRef with payments text is blocked by the safety gate like TYPE', async () => {
    const { plannerFor } = scriptedPlanner([['FILL_REF e3 "pay via stripe IBAN DE123"\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toContain('payments')
    expect(ctx.actuator.fillByRefCalls).toHaveLength(0)
    expect(ctx.confirmer.calls).toHaveLength(0)
    expect(result.steps[0]?.outcome).toBe('blocked')
  })

  it('fillRef credential text asks, then actuates; journal never contains the secret', async () => {
    const sink = new MemoryJournalSink()
    const journal = new ProceedJournal({ sink })
    const confirmer = new FakeConfirmer()
    confirmer.result = true
    const { plannerFor } = scriptedPlanner([
      ['FILL_REF e3 "my password is hunter2"\nDONE "filled"\n'],
    ])
    const ctx = engineWithPlanner(plannerFor, { confirmer, journal })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(ctx.actuator.fillByRefCalls).toEqual([{ ref: 'e3', text: 'my password is hunter2' }])
    expect(confirmer.calls).toHaveLength(1)
    expect(confirmer.calls[0]?.kind).toBe('credential')
    expect(journal.verify()).toBe(true)
    const persisted = sink.lines.join('\n')
    expect(persisted).not.toContain('hunter2')
    expect(persisted).toContain('FILL_REF e3')
  })

  it('unsupported actuator (no invokeByRef) fails clickRef honestly as actuator-failed with no pixel fallback', async () => {
    const actuator = new FakeActuator()
    ;(actuator as unknown as { invokeByRef?: unknown }).invokeByRef = undefined
    const { plannerFor } = scriptedPlanner([['CLICK_REF e7\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { actuator })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/actuator-failed.*invokeByRef/)
    expect(result.steps[0]?.outcome).toBe('error')
    expect(result.steps[0]?.detail).toBe('actuator-failed')
    expect(actuator.clicks).toHaveLength(0)
  })

  it('unsupported actuator (no fillByRef) fails fillRef honestly as actuator-failed', async () => {
    const actuator = new FakeActuator()
    ;(actuator as unknown as { fillByRef?: unknown }).fillByRef = undefined
    const { plannerFor } = scriptedPlanner([['FILL_REF e3 "hello"\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { actuator })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/actuator-failed.*fillByRef/)
    expect(result.steps[0]?.detail).toBe('actuator-failed')
    expect(actuator.types).toHaveLength(0)
  })

  it('invokeByRef returning false is actuator-failed, with no pixel-click fallback', async () => {
    const actuator = new FakeActuator()
    actuator.invokeByRefResult = false
    const { plannerFor } = scriptedPlanner([['CLICK_REF e7\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { actuator })
    const result = await ctx.engine.run(baseReq({ mode: 'background' }))
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/actuator-failed/)
    expect(actuator.invokeByRefCalls).toEqual(['e7'])
    expect(actuator.clicks).toHaveLength(0)
  })

  it('fillByRef returning false is actuator-failed, with no TYPE fallback', async () => {
    const actuator = new FakeActuator()
    actuator.fillByRefResult = false
    const { plannerFor } = scriptedPlanner([['FILL_REF e3 "hello"\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { actuator })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/actuator-failed/)
    expect(actuator.fillByRefCalls).toEqual([{ ref: 'e3', text: 'hello' }])
    expect(actuator.types).toHaveLength(0)
  })

  it('dry-run records clickRef/fillRef as skipped and never invokes', async () => {
    const { plannerFor } = scriptedPlanner([['CLICK_REF e7\nFILL_REF e3 "hi"\nDONE "would"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const result = await ctx.engine.run(baseReq({ mode: undefined }))
    expect(result.ok).toBe(true)
    expect(result.mode).toBe('dry-run')
    expect(ctx.actuator.invokeByRefCalls).toHaveLength(0)
    expect(ctx.actuator.fillByRefCalls).toHaveLength(0)
    expect(result.steps.map((s) => s.label)).toEqual(['clickRef e7', 'fillRef e3', 'done'])
    expect(result.steps.map((s) => s.outcome)).toEqual(['skipped', 'skipped', 'done'])
  })
})

describe('ProceederEngine stop + journal', () => {
  it('stop() is idempotent and prevents later commands', async () => {
    const actuator = new FakeActuator()
    const plannerFor = (): PlannerProvider => ({
      id: 'fake:two-step',
      async *plan(): AsyncIterable<string> {
        yield 'CLICK 1 2\n'
        await new Promise((r) => setTimeout(r, 20))
        yield 'TYPE "too late"\nDONE "x"\n'
      },
    })
    const ctx = engineWithPlanner(plannerFor, { actuator })
    actuator.onClick = () => {
      ctx.engine.stop('user pressed esc')
      ctx.engine.stop('second reason ignored')
    }
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toBe('Stopped: user pressed esc')
    expect(actuator.clicks).toHaveLength(1)
    expect(actuator.types).toHaveLength(0)
    expect(ctx.engine.state).toBe('idle')
    ctx.engine.stop() // no-op while idle, must not throw
  })

  it('an already-aborted signal stops the run before any capture or actuation', async () => {
    const { plannerFor, requests } = scriptedPlanner([['CLICK 1 2\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor)
    const controller = new AbortController()
    controller.abort()
    const result = await ctx.engine.run(baseReq({ signal: controller.signal }))
    expect(result.ok).toBe(false)
    expect(result.summary).toMatch(/^Stopped/)
    expect(ctx.actuator.screenshotCount).toBe(0)
    expect(ctx.actuator.clicks).toHaveLength(0)
    expect(requests).toHaveLength(0)
  })

  it('journal chain verifies after a run and never contains typed secrets', async () => {
    const sink = new MemoryJournalSink()
    const journal = new ProceedJournal({ sink })
    const confirmer = new FakeConfirmer()
    confirmer.result = true
    const { plannerFor } = scriptedPlanner([
      ['TYPE "my password is hunter2"\nDONE "typed the password"\n'],
    ])
    const ctx = engineWithPlanner(plannerFor, { confirmer, journal })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)
    expect(ctx.actuator.types).toEqual(['my password is hunter2'])
    expect(journal.verify()).toBe(true)
    const persisted = sink.lines.join('\n')
    expect(persisted).not.toContain('hunter2')
    const kinds = journal.entries().map((e) => e.kind)
    expect(kinds).toContain('run-start')
    expect(kinds).toContain('confirm')
    expect(kinds).toContain('run-end')
  })

  /* REGRESSION: the `command` event was emitted before classification, so it
     carried the raw TYPE text while the journal (classified) redacted it. */
  it('the command event carries the same redacted form as the journal', async () => {
    const sink = new MemoryJournalSink()
    const journal = new ProceedJournal({ sink })
    const confirmer = new FakeConfirmer()
    confirmer.result = true
    const { plannerFor } = scriptedPlanner([
      ['TYPE "my password is hunter2"\nDONE "typed the password"\n'],
    ])
    const ctx = engineWithPlanner(plannerFor, { confirmer, journal })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(true)

    const commandEvent = ctx.events.find((event) => event.type === 'command')
    expect(commandEvent).toBeDefined()
    expect(JSON.stringify(commandEvent)).not.toContain('hunter2')

    /* The event is exactly what the journal recorded for that step: one
       redacted form, not two implementations that can drift. */
    const stepEntry = journal
      .entries()
      .find((entry) => entry.kind === 'step' && entry.raw?.startsWith('TYPE'))
    expect(stepEntry).toBeDefined()
    expect(commandEvent).toMatchObject({ raw: stepEntry?.raw, command: stepEntry?.command })
  })

  it('a second concurrent run is rejected without disturbing the first', async () => {
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const plannerFor = (): PlannerProvider => ({
      id: 'fake:slow',
      async *plan(): AsyncIterable<string> {
        yield 'CLICK 1 2\n'
        await gate
        yield 'DONE "first"\n'
      },
    })
    const ctx = engineWithPlanner(plannerFor)
    const first = ctx.engine.run(baseReq())
    const second = await ctx.engine.run(baseReq())
    expect(second.ok).toBe(false)
    expect(second.summary).toMatch(/already in progress/)
    ;(release as unknown as () => void)()
    const firstResult = await first
    expect(firstResult.ok).toBe(true)
  })

  it('initial screenshot failure fails closed in drive mode', async () => {
    const actuator = new FakeActuator()
    actuator.failScreenshot = true
    const { plannerFor } = scriptedPlanner([['CLICK 1 2\nDONE "x"\n']])
    const ctx = engineWithPlanner(plannerFor, { actuator })
    const result = await ctx.engine.run(baseReq())
    expect(result.ok).toBe(false)
    expect(result.summary).toMatch(/initial screenshot/i)
    expect(ctx.actuator.clicks).toHaveLength(0)
    expect(ctx.engine.state).toBe('error')
  })
})
