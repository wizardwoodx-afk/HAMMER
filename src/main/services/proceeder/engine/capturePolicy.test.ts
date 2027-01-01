import { describe, expect, it } from 'vitest'
import {
  ProceedError,
  type ActuatorPort,
  type DesktopElement,
  type DesktopWindow,
  type ScreenFrame
} from '@shared/proceeder/core'
import { FrameDiffer } from './frameDiffer'
import { FrameLedger, MemoryFrameLedgerSink } from './frameLedger'
import {
  CapturePolicy,
  DEFAULT_EXCLUDED_TITLES,
  applyPrivacyToService,
  isSensitiveTextInput,
  maskRectsForTextInputs,
  recordAndDecide,
  wrapActuatorWithPolicy,
  type MaskRect,
  type SensitivityVerdict
} from './capturePolicy'

function windowOf(title: string): DesktopWindow {
  return { title, pid: 42, x: 0, y: 0, w: 800, h: 600 }
}

function makeFrame(id = 'frame-1'): ScreenFrame {
  const png = new Uint8Array(1024).fill(11)
  return { id, width: 800, height: 600, png, hash: FrameDiffer.hashFrame(png, 800, 600), takenAt: 1000 }
}

interface FakeActuator extends ActuatorPort {
  screenshotOpts: unknown[]
  clickCalls: Array<[number, number, unknown]>
  screenshotCalls: number
}

function fakeActuator(opts?: { windows?: DesktopWindow[]; frame?: ScreenFrame }): FakeActuator {
  const fake: FakeActuator = {
    screenshotOpts: [],
    clickCalls: [],
    screenshotCalls: 0,
    screenshot(...args: unknown[]): Promise<ScreenFrame> {
      fake.screenshotCalls++
      fake.screenshotOpts.push(args[0])
      return Promise.resolve(opts?.frame ?? makeFrame())
    },
    windows: () => Promise.resolve(opts?.windows ?? [windowOf('Notepad')]),
    focusWindow: () => Promise.resolve(),
    click: (x, y, clickOpts) => {
      fake.clickCalls.push([x, y, clickOpts])
      return Promise.resolve()
    },
    type: () => Promise.resolve(),
    hotkey: () => Promise.resolve(),
    scroll: () => Promise.resolve(),
    drag: () => Promise.resolve(),
    movePointer: () => Promise.resolve(),
    invokeByName: (name) => Promise.resolve(name === 'Save'),
    elements: () =>
      Promise.resolve([
        {
          ref: 'e0',
          title: 'Password',
          role: 'Edit',
          automationId: 'pwd',
          controlType: 'Edit',
          bounds: { x: 1, y: 2, w: 100, h: 20 },
          enabled: true,
          offscreen: false
        }
      ]),
    invokeByRef: (ref) => Promise.resolve(ref === 'e0'),
    fillByRef: (ref, text) => Promise.resolve(ref === 'e1' && text.length > 0)
  }
  return fake
}

describe('CapturePolicy defaults', () => {
  it('exports the default excluded titles', () => {
    expect([...DEFAULT_EXCLUDED_TITLES]).toEqual([
      'password manager',
      'keepass',
      '1password',
      'bitwarden',
      'lastpass',
      'bank'
    ])
  })

  it('captures with no foreground information', async () => {
    const policy = new CapturePolicy()
    await expect(policy.decide({})).resolves.toEqual({ action: 'capture', maskRects: [] })
    await expect(policy.decide({ foregroundTitle: 'Notepad - notes.txt' })).resolves.toEqual({
      action: 'capture',
      maskRects: []
    })
  })

  it('excludes default titles case-insensitively (substring)', async () => {
    const policy = new CapturePolicy()
    for (const title of ['KeePassXC', 'My BANK account', 'Bitwarden Vault', '1Password', 'LastPass', 'Password Manager 2']) {
      const decision = await policy.decide({ foregroundTitle: title })
      expect(decision.action, title).toBe('exclude')
      if (decision.action === 'exclude') expect(decision.reason).toContain('foreground title matched')
    }
  })
})

describe('CapturePolicy pattern config', () => {
  it('custom title patterns replace the defaults', async () => {
    const policy = new CapturePolicy({ excludeTitlePatterns: ['vault'] })
    expect(policy.excludedTitlePatterns).toEqual(['vault'])
    await expect(policy.decide({ foregroundTitle: 'My Bank' })).resolves.toMatchObject({ action: 'capture' })
    await expect(policy.decide({ foregroundTitle: 'Secret Vault' })).resolves.toMatchObject({ action: 'exclude' })
  })

  it('empty title patterns disable title exclusion', async () => {
    const policy = new CapturePolicy({ excludeTitlePatterns: [] })
    await expect(policy.decide({ foregroundTitle: 'KeePassXC' })).resolves.toMatchObject({ action: 'capture' })
  })

  it('treats patterns as case-insensitive regexes (anchors work)', async () => {
    const policy = new CapturePolicy({ excludeTitlePatterns: ['^secret\\s+notes$'] })
    await expect(policy.decide({ foregroundTitle: 'SECRET NOTES' })).resolves.toMatchObject({ action: 'exclude' })
    await expect(policy.decide({ foregroundTitle: 'my secret notes app' })).resolves.toMatchObject({
      action: 'capture'
    })
  })

  it('excludes by process name case-insensitively', async () => {
    const policy = new CapturePolicy({ excludeTitlePatterns: [], excludeProcessNames: ['keepass'] })
    const excluded = await policy.decide({ processName: 'KeePassXC.EXE', foregroundTitle: 'Untitled' })
    expect(excluded).toMatchObject({ action: 'exclude' })
    if (excluded.action === 'exclude') expect(excluded.reason).toContain('process name matched')
    await expect(policy.decide({ processName: 'notepad.exe' })).resolves.toMatchObject({ action: 'capture' })
  })

  it('throws privacy/bad-config eagerly on an invalid title regex', () => {
    expect(() => new CapturePolicy({ excludeTitlePatterns: ['[invalid'] })).toThrowError(ProceedError)
    try {
      new CapturePolicy({ excludeTitlePatterns: ['[invalid'] })
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ code: 'privacy/bad-config' })
      expect((error as Error).message).toContain('[invalid')
    }
  })

  it('throws privacy/bad-config eagerly on an invalid process regex and on empty patterns', () => {
    expect(() => new CapturePolicy({ excludeProcessNames: ['(unclosed'] })).toThrowError(
      expect.objectContaining({ code: 'privacy/bad-config' })
    )
    expect(() => new CapturePolicy({ excludeTitlePatterns: [''] })).toThrowError(
      expect.objectContaining({ code: 'privacy/bad-config' })
    )
    expect(() => new CapturePolicy({ excludeTitlePatterns: ['   '] })).toThrowError(
      expect.objectContaining({ code: 'privacy/bad-config' })
    )
  })
})

describe('CapturePolicy sensitivity port', () => {
  it('block verdict -> block-sensitive (async port)', async () => {
    const policy = new CapturePolicy({
      sensitivity: async ({ title }): Promise<SensitivityVerdict> =>
        title?.toLowerCase().includes('medical') ? 'block' : 'allow'
    })
    const decision = await policy.decide({ foregroundTitle: 'Medical Portal', providerRef: 'openai:gpt-5' })
    expect(decision).toMatchObject({ action: 'block-sensitive' })
    if (decision.action === 'block-sensitive') expect(decision.reason).toContain('sensitivity port')
  })

  it('local-only verdict -> capture pinned to local-only even with a providerRef', async () => {
    const policy = new CapturePolicy({ sensitivity: async (): Promise<SensitivityVerdict> => 'local-only' })
    await expect(
      policy.decide({ foregroundTitle: 'Notes', providerRef: 'openai:gpt-5' })
    ).resolves.toEqual({ action: 'capture', maskRects: [], destination: 'local-only' })
  })

  it('allow is passed through to the pattern checks (allow never overrides an excluded title)', async () => {
    const policy = new CapturePolicy({ sensitivity: async (): Promise<SensitivityVerdict> => 'allow' })
    await expect(policy.decide({ foregroundTitle: 'My Bank' })).resolves.toMatchObject({ action: 'exclude' })
    await expect(policy.decide({ foregroundTitle: 'Notepad', providerRef: 'demo:scripted' })).resolves.toEqual({
      action: 'capture',
      maskRects: [],
      destination: 'demo:scripted'
    })
  })

  it('accepts a synchronous sensitivity port', async () => {
    const policy = new CapturePolicy({ sensitivity: () => 'allow' })
    await expect(policy.decide({ foregroundTitle: 'Notepad' })).resolves.toMatchObject({ action: 'capture' })
  })

  it('folds a throwing sensitivity port into fail-closed block-sensitive', async () => {
    const policy = new CapturePolicy({
      sensitivity: async () => {
        throw new Error('classifier offline')
      }
    })
    const decision = await policy.decide({ foregroundTitle: 'Notepad' })
    expect(decision).toMatchObject({ action: 'block-sensitive' })
    if (decision.action === 'block-sensitive') expect(decision.reason).toContain('classifier offline')
  })

  it('receives {title, providerRef} metadata and no title text is required to match patterns', async () => {
    const seen: Array<{ title?: string; providerRef?: string }> = []
    const policy = new CapturePolicy({
      sensitivity: (meta) => {
        seen.push(meta)
        return 'allow'
      }
    })
    await policy.decide({ foregroundTitle: 'Notepad', providerRef: 'local:llama3.1' })
    expect(seen).toEqual([{ title: 'Notepad', providerRef: 'local:llama3.1' }])
  })
})

describe('CapturePolicy windowsOf fallback', () => {
  it('uses the first window title when decide() has no foregroundTitle', async () => {
    const policy = new CapturePolicy({}, { windowsOf: async () => [windowOf('Bitwarden'), windowOf('Notepad')] })
    await expect(policy.decide({})).resolves.toMatchObject({ action: 'exclude' })
    await expect(policy.decide({ foregroundTitle: 'Notepad' })).resolves.toMatchObject({ action: 'capture' })
  })

  it('fails closed (block-sensitive) when windowsOf throws', async () => {
    const policy = new CapturePolicy(
      {},
      {
        windowsOf: async () => {
          throw new Error('no desktop')
        }
      }
    )
    const decision = await policy.decide({})
    expect(decision.action).toBe('block-sensitive')
  })
})

describe('maskRectsForTextInputs', () => {
  it('returns rects only for password/secret-looking elements with usable bounds', () => {
    const rects = maskRectsForTextInputs([
      { controlType: 'Edit', name: 'Password', bounds: { x: 10, y: 20, w: 200, h: 24 } },
      { controlType: 'Edit', name: 'OTP code', bounds: { x: 10, y: 50, width: 80, height: 24 } },
      { controlType: 'Edit', name: 'Enter PIN', bounds: { x: 10, y: 80, w: 60, h: 24 } },
      { controlType: 'Edit', name: 'PINCode', bounds: { x: 10, y: 110, w: 60, h: 24 } },
      { controlType: 'Edit', name: 'Card number', bounds: { x: 10, y: 140, w: 220, h: 24 } },
      { controlType: 'Password', name: '', bounds: { x: 10, y: 170, w: 200, h: 24 } },
      { controlType: 'Edit', name: 'Secret question', bounds: { x: 10, y: 200, w: 200, h: 24 } },
      { controlType: 'Edit', name: 'Search', bounds: { x: 10, y: 230, w: 200, h: 24 } },
      { controlType: 'Edit', name: 'Shipping address', bounds: { x: 10, y: 260, w: 200, h: 24 } },
      { controlType: 'Button', name: 'Spin', bounds: { x: 10, y: 290, w: 40, h: 24 } },
      { controlType: 'Edit', name: 'Password with no bounds' },
      { controlType: 'Edit', name: 'Password zero size', bounds: { x: 0, y: 0, w: 0, h: 24 } }
    ])
    expect(rects).toEqual<Array<MaskRect>>([
      { x: 10, y: 20, w: 200, h: 24 },
      { x: 10, y: 50, w: 80, h: 24 },
      { x: 10, y: 80, w: 60, h: 24 },
      { x: 10, y: 110, w: 60, h: 24 },
      { x: 10, y: 140, w: 220, h: 24 },
      { x: 10, y: 170, w: 200, h: 24 },
      { x: 10, y: 200, w: 200, h: 24 }
    ])
  })

  it('isSensitiveTextInput guards pin false positives', () => {
    expect(isSensitiveTextInput({ name: 'Shipping address' })).toBe(false)
    expect(isSensitiveTextInput({ name: 'Spin button' })).toBe(false)
    expect(isSensitiveTextInput({ name: 'User PIN' })).toBe(true)
    expect(isSensitiveTextInput({ controlType: 'Edit', name: 'passcode' })).toBe(true)
    expect(isSensitiveTextInput({ controlType: 'Edit', name: 'Username' })).toBe(false)
  })

  it('accepts core DesktopElement-shaped elements (title alias for name)', () => {
    const elements: DesktopElement[] = [
      {
        ref: 'e0',
        title: 'Password',
        role: 'Edit',
        automationId: 'pwd',
        controlType: 'Edit',
        bounds: { x: 3, y: 4, w: 120, h: 22 },
        enabled: true,
        offscreen: false
      },
      {
        ref: 'e1',
        title: 'Search',
        role: 'Edit',
        automationId: 'search',
        controlType: 'Edit',
        bounds: { x: 3, y: 40, w: 120, h: 22 },
        enabled: true,
        offscreen: false
      }
    ]
    const rects = maskRectsForTextInputs(elements)
    expect(rects).toEqual([{ x: 3, y: 4, w: 120, h: 22 }])
  })

  it('returns [] for no elements', () => {
    expect(maskRectsForTextInputs([])).toEqual([])
  })
})

describe('wrapActuatorWithPolicy', () => {
  it('throws privacy/excluded on an excluded foreground and never calls the underlying screenshot', async () => {
    const fake = fakeActuator()
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy(), {
      foregroundTitle: async () => 'KeePassXC - Vault'
    })
    await expect(wrapped.screenshot()).rejects.toMatchObject({ code: 'privacy/excluded' })
    await expect(wrapped.screenshot()).rejects.toBeInstanceOf(ProceedError)
    expect(fake.screenshotCalls).toBe(0)
  })

  it('falls back to windows()[0] as foreground when no foregroundTitle dep is given', async () => {
    const fake = fakeActuator({ windows: [windowOf('My Bank - Sign in'), windowOf('Notepad')] })
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy())
    await expect(wrapped.screenshot()).rejects.toMatchObject({ code: 'privacy/excluded' })
    expect(fake.screenshotCalls).toBe(0)
  })

  it('throws privacy/excluded for a block-sensitive verdict', async () => {
    const fake = fakeActuator()
    const policy = new CapturePolicy({ sensitivity: async (): Promise<SensitivityVerdict> => 'block' })
    const wrapped = wrapActuatorWithPolicy(fake, policy, { foregroundTitle: 'Notepad' })
    await expect(wrapped.screenshot()).rejects.toMatchObject({ code: 'privacy/excluded' })
    expect(fake.screenshotCalls).toBe(0)
  })

  it('passes maskRects through to the underlying screenshot on capture', async () => {
    const fake = fakeActuator()
    const masks: MaskRect[] = [{ x: 1, y: 2, w: 3, h: 4 }]
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy(), {
      foregroundTitle: 'Notepad',
      maskRects: masks
    })
    const frame = await wrapped.screenshot()
    expect(frame.id).toBe('frame-1')
    expect(fake.screenshotCalls).toBe(1)
    expect(fake.screenshotOpts).toEqual([{ maskRects: masks }])
  })

  it('derives mask rects from elements via maskRectsForTextInputs', async () => {
    const fake = fakeActuator()
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy(), {
      foregroundTitle: 'Login',
      elements: [
        { controlType: 'Edit', name: 'Username', bounds: { x: 0, y: 0, w: 100, h: 20 } },
        { controlType: 'Edit', name: 'Password', bounds: { x: 0, y: 30, w: 100, h: 20 } }
      ]
    })
    await wrapped.screenshot()
    expect(fake.screenshotOpts).toEqual([{ maskRects: [{ x: 0, y: 30, w: 100, h: 20 }] }])
  })

  it('passes all other methods through (incl optional invokeByName)', async () => {
    const fake = fakeActuator()
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy(), { foregroundTitle: 'Notepad' })
    await wrapped.click(5, 6, { button: 'right', count: 2 })
    expect(fake.clickCalls).toEqual([[5, 6, { button: 'right', count: 2 }]])
    await expect(wrapped.windows()).resolves.toEqual([windowOf('Notepad')])
    await expect(wrapped.invokeByName?.('Save')).resolves.toBe(true)
    await expect(wrapped.invokeByName?.('Nope')).resolves.toBe(false)
    await expect(wrapped.elements?.()).resolves.toMatchObject([{ ref: 'e0', title: 'Password' }])
    await expect(wrapped.invokeByRef?.('e0')).resolves.toBe(true)
    await expect(wrapped.fillByRef?.('e1', 'typed')).resolves.toBe(true)
    expect(wrapped.pointerPosition).toBeUndefined()
  })

  it('fails closed with privacy/unavailable when the foreground cannot be determined', async () => {
    const fake = fakeActuator()
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy(), {
      foregroundTitle: async () => {
        throw new Error('uia down')
      }
    })
    await expect(wrapped.screenshot()).rejects.toMatchObject({ code: 'privacy/unavailable' })
    expect(fake.screenshotCalls).toBe(0)
  })

  it('records exactly one ledger frame entry per successful capture (no title stored)', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    const frame = makeFrame('audited-1')
    const fake = fakeActuator({ frame })
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy(), ledger, {
      foregroundTitle: 'Notepad - secret diary title',
      providerRef: 'demo:scripted',
      maskRects: [{ x: 1, y: 1, w: 10, h: 10 }]
    })
    await wrapped.screenshot()
    expect(ledger.length).toBe(1)
    expect(ledger.entries()[0]).toMatchObject({
      frameHash: FrameDiffer.hashFrame(frame.png, frame.width, frame.height),
      width: 800,
      height: 600,
      bytes: frame.png.byteLength,
      destination: 'demo:scripted',
      decision: 'capture',
      titlePresent: true,
      frameId: 'audited-1',
      maskCount: 1
    })
    expect(ledger.verify()).toBe(true)
    expect(sink.lines.join('\n')).not.toContain('secret diary title')
    expect(sink.lines.join('\n')).not.toContain('Notepad')
  })

  it('records a decision-only ledger entry when a capture is denied', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    const fake = fakeActuator()
    const wrapped = wrapActuatorWithPolicy(fake, new CapturePolicy(), ledger, {
      foregroundTitle: 'Bitwarden Vault'
    })
    await expect(wrapped.screenshot()).rejects.toMatchObject({ code: 'privacy/excluded' })
    expect(fake.screenshotCalls).toBe(0)
    expect(ledger.length).toBe(1)
    expect(ledger.entries()[0]).toMatchObject({
      frameHash: '',
      bytes: 0,
      destination: 'local-only',
      decision: 'exclude',
      titlePresent: true
    })
    expect(ledger.verify()).toBe(true)
  })

  it('pins local-only destinations in the ledger when sensitivity says local-only', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    const fake = fakeActuator()
    const policy = new CapturePolicy({ sensitivity: async (): Promise<SensitivityVerdict> => 'local-only' })
    const wrapped = wrapActuatorWithPolicy(fake, policy, ledger, {
      foregroundTitle: 'Notes',
      providerRef: 'openai:gpt-5'
    })
    await wrapped.screenshot()
    expect(ledger.entries()[0]?.destination).toBe('local-only')
  })
})

describe('recordAndDecide', () => {
  it('decides and records a frame ledger entry when a frame is supplied', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    const policy = new CapturePolicy()
    const frame = makeFrame('rd-1')
    const decision = await recordAndDecide(policy, ledger, {
      foregroundTitle: 'Notepad',
      providerRef: 'demo:scripted',
      frame
    })
    expect(decision).toMatchObject({ action: 'capture' })
    expect(ledger.length).toBe(1)
    expect(ledger.entries()[0]).toMatchObject({
      frameHash: FrameDiffer.hashFrame(frame.png, frame.width, frame.height),
      destination: 'demo:scripted',
      decision: 'capture',
      frameId: 'rd-1'
    })
    expect(ledger.verify()).toBe(true)
  })

  it('returns (does not throw) an exclude decision and records a decision-only entry', async () => {
    const ledger = new FrameLedger()
    const policy = new CapturePolicy()
    const decision = await recordAndDecide(policy, ledger, { foregroundTitle: 'LastPass' })
    expect(decision.action).toBe('exclude')
    expect(ledger.entries()[0]).toMatchObject({ frameHash: '', decision: 'exclude', bytes: 0 })
    expect(ledger.verify()).toBe(true)
  })

  it('works with no ledger (pure decide passthrough, masks merged)', async () => {
    const policy = new CapturePolicy()
    const decision = await recordAndDecide(policy, undefined, {
      foregroundTitle: 'Notepad',
      maskRects: [{ x: 0, y: 0, w: 5, h: 5 }]
    })
    expect(decision).toEqual({ action: 'capture', maskRects: [{ x: 0, y: 0, w: 5, h: 5 }] })
  })
})

describe('applyPrivacyToService', () => {
  it('wraps the holder actuator in place and returns the policy', async () => {
    const fake = fakeActuator()
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    const holder: { actuator: ActuatorPort } = { actuator: fake }
    const { actuator, policy } = applyPrivacyToService(holder, {
      config: { excludeTitlePatterns: ['vault'] },
      ledger,
      foregroundTitle: async () => 'Secret Vault'
    })
    expect(holder.actuator).toBe(actuator)
    expect(policy).toBeInstanceOf(CapturePolicy)
    expect(policy.excludedTitlePatterns).toEqual(['vault'])
    await expect(actuator.screenshot()).rejects.toMatchObject({ code: 'privacy/excluded' })
    expect(fake.screenshotCalls).toBe(0)
    expect(ledger.entries()[0]?.decision).toBe('exclude')
  })

  it('honours a pre-built policy over config', async () => {
    const fake = fakeActuator()
    const holder: { actuator: ActuatorPort } = { actuator: fake }
    const policy = new CapturePolicy({
      excludeTitlePatterns: [],
      sensitivity: async (): Promise<SensitivityVerdict> => 'block'
    })
    const { policy: returned } = applyPrivacyToService(holder, {
      policy,
      config: { excludeTitlePatterns: ['vault'] },
      foregroundTitle: 'Anything'
    })
    expect(returned).toBe(policy)
    await expect(holder.actuator.screenshot()).rejects.toMatchObject({ code: 'privacy/excluded' })
  })
})
