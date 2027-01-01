/**
 * Behavior of batch resume: approvals may only move the batch forward. An
 * already executed UI step is never executed again, and an empty approval set
 * is a no-op at the recorded pause point.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as nodeFs from 'node:fs'
import * as nodeOs from 'node:os'
import * as nodePath from 'node:path'
import type { A11ySnapshot, A11yStep } from '@shared/sovereign'
import { A11yManager } from './manager'
import type { BridgeActionPort, BridgeAdapter, BridgeSession } from './manager'

class RecordingPort implements BridgeActionPort {
  readonly bridge = 'dom' as const
  readonly calls: string[] = []

  async click(ref: string): Promise<void> {
    this.calls.push(`click:${ref}`)
  }
  async focus(ref: string): Promise<void> {
    this.calls.push(`focus:${ref}`)
  }
  async set_value(ref: string, text: string): Promise<void> {
    this.calls.push(`set_value:${ref}:${text}`)
  }
  async select(ref: string): Promise<void> {
    this.calls.push(`select:${ref}`)
  }
  async toggle(ref: string): Promise<void> {
    this.calls.push(`toggle:${ref}`)
  }
  async scroll(ref: string): Promise<void> {
    this.calls.push(`scroll:${ref}`)
  }
  async activate(ref: string): Promise<void> {
    this.calls.push(`activate:${ref}`)
  }
}

class FakeAdapter implements BridgeAdapter {
  readonly bridge = 'dom' as const
  constructor(private readonly port: RecordingPort) {}

  async capture(_target: string): Promise<BridgeSession> {
    const snapshot: A11ySnapshot = {
      id: 'a11_test',
      bridge: 'dom',
      target: 'test-page',
      at: new Date().toISOString(),
      elements: [],
      captureMs: 0,
      visionAssisted: false
    }
    return { snapshot, actions: this.port }
  }
}

function step(ref: string, consequence: A11yStep['consequence'] = 'read_only'): A11yStep {
  return { elementRef: ref, action: 'click', text: null, background: false, consequence }
}

let dir: string
let port: RecordingPort
let manager: A11yManager

beforeEach(() => {
  dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'si-a11y-'))
  port = new RecordingPort()
  manager = new A11yManager({ adapters: [new FakeAdapter(port)], storeDir: dir })
})

afterEach(() => {
  nodeFs.rmSync(dir, { recursive: true, force: true })
})

describe('A11yManager.resumeBatch', () => {
  it('does nothing with an empty cleared set and never restarts at step 0', async () => {
    const steps = [step('e0'), step('e1', 'irreversible'), step('e2')]
    const first = await manager.executeBatch(steps, null, 'dom')
    expect(first.kind).toBe('paused')
    if (first.kind !== 'paused') return
    expect(port.calls).toEqual(['click:e0'])

    const noop = await manager.resumeBatch(first.paused.batch, [], 'dom')
    expect(noop.kind).toBe('paused')
    if (noop.kind === 'paused') expect(noop.paused.pausedAt).toBe(1)
    // The already executed step 0 must not run again.
    expect(port.calls).toEqual(['click:e0'])
  })

  it('runs the remaining steps exactly once across repeated resumes', async () => {
    const steps = [step('e0'), step('e1', 'irreversible'), step('e2')]
    const first = await manager.executeBatch(steps, null, 'dom')
    expect(first.kind).toBe('paused')
    if (first.kind !== 'paused') return
    const batch = first.paused.batch

    const resumed = await manager.resumeBatch(batch, [1], 'dom')
    expect(resumed.kind).toBe('completed')
    expect(port.calls).toEqual(['click:e0', 'click:e1', 'click:e2'])

    // Same approval again: progress already covers the batch, nothing replays.
    const again = await manager.resumeBatch(batch, [1], 'dom')
    expect(again.kind).toBe('completed')
    expect(port.calls).toEqual(['click:e0', 'click:e1', 'click:e2'])
  })

  it('does not rewind to an earlier cleared pause after a later one', async () => {
    const steps = [step('e0'), step('e1', 'irreversible'), step('e2'), step('e3'), step('e4', 'irreversible'), step('e5')]
    const first = await manager.executeBatch(steps, null, 'dom')
    expect(first.kind).toBe('paused')
    if (first.kind !== 'paused') return
    expect(first.paused.pausedAt).toBe(1)
    expect(port.calls).toEqual(['click:e0'])

    const second = await manager.resumeBatch(first.paused.batch, [1], 'dom')
    expect(second.kind).toBe('paused')
    if (second.kind !== 'paused') return
    expect(second.paused.pausedAt).toBe(4)
    expect(port.calls).toEqual(['click:e0', 'click:e1', 'click:e2', 'click:e3'])

    // The caller's accumulated approvals still contain the old pause (1);
    // resuming must start at progress 4, not replay 1..3.
    const third = await manager.resumeBatch(second.paused.batch, [1, 4], 'dom')
    expect(third.kind).toBe('completed')
    expect(port.calls).toEqual(['click:e0', 'click:e1', 'click:e2', 'click:e3', 'click:e4', 'click:e5'])
  })
})
