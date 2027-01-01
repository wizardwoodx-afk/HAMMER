import { describe, expect, it } from 'vitest'
import {
  RepeatedFailureTracker,
  classifyError,
  computeRetryDelayMs
} from './errorEngine'

describe('harness errorEngine', () => {
  it('classifies transient, permission, bad_input, environment, and tool_bug errors', () => {
    expect(classifyError(new Error('429 rate limit exceeded'), 'web.search').category).toBe('transient')
    expect(classifyError(new Error('EACCES: permission denied'), 'file.write').category).toBe('permission')
    expect(classifyError(new Error('400 schema validation failed'), 'mcp.call').category).toBe('bad_input')
    expect(classifyError(new Error('ENOENT: no such file'), 'file.read').category).toBe('environment')
    expect(classifyError(new TypeError('Cannot read properties of undefined'), 'parse').category).toBe('tool_bug')
  })

  it('applies exponential backoff ONLY to transient errors', () => {
    expect(computeRetryDelayMs('transient', 0)).toBe(250)
    expect(computeRetryDelayMs('transient', 2)).toBe(1000)
    expect(computeRetryDelayMs('permission', 0)).toBeNull()
    expect(computeRetryDelayMs('bad_input', 0)).toBeNull()
    expect(computeRetryDelayMs('logic', 1)).toBeNull()
  })

  it('detects stuck loops and escalates to user after N identical failures', () => {
    const tracker = new RepeatedFailureTracker(2, 3)

    const r1 = tracker.record(new Error('ETIMEDOUT contacting host'), 'web.fetch')
    expect(r1.action).toBe('retry')

    const r2 = tracker.record(new Error('ETIMEDOUT contacting host'), 'web.fetch')
    expect(r2.action).toBe('retry')

    const r3 = tracker.record(new Error('ETIMEDOUT contacting host'), 'web.fetch')
    expect(r3.action).toBe('escalate_to_user')
    expect(r3.occurrences).toBe(3)
  })

  it('never retries permission failures', () => {
    const tracker = new RepeatedFailureTracker()
    const res = tracker.record(new Error('403 forbidden'), 'shell.exec')
    expect(res.action).toBe('change_strategy')
  })
})
