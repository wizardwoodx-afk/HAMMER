/**
 * C008 — the central bounded retry policy.
 *
 * These tests pin the two properties the scattered hand-rolled loops lacked:
 * every retry is bounded, and an unrecognised failure is terminal. The
 * classifier is exercised directly because call sites pass provider SDK errors
 * that arrive as plain `Error` objects with only a status or code.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_RETRY_POLICY,
  abortableSleep,
  isClientTimeout,
  isTransientError,
  isTransientFailure,
  isTransientMessage,
  normalizeRetryPolicy,
  retry,
  retryDelayMs
} from './retry'

const httpError = (status: number): Error & { status: number } =>
  Object.assign(new Error(`HTTP ${status}`), { status })

const codedError = (code: string): Error & { code: string } =>
  Object.assign(new Error(`${code}: failure`), { code })

describe('retry (C008)', () => {
  it('returns the first success without waiting', async () => {
    const sleep = vi.fn(async () => {})
    const operation = vi.fn(async () => 'ok')

    await expect(retry(operation, { sleep })).resolves.toBe('ok')
    expect(operation).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('retries a transient failure and then succeeds', async () => {
    const sleep = vi.fn(async () => {})
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce('recovered')

    await expect(retry(operation, { sleep, jitter: 0 })).resolves.toBe('recovered')
    expect(operation).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledTimes(1)
  })

  it('gives up after the bounded number of attempts and rethrows the last error', async () => {
    const operation = vi.fn(async () => {
      throw httpError(503)
    })

    await expect(
      retry(operation, { attempts: 3, initialDelayMs: 1, sleep: async () => {}, jitter: 0 })
    ).rejects.toThrow('HTTP 503')
    expect(operation).toHaveBeenCalledTimes(3)
  })

  it('never retries a terminal failure, even with attempts left', async () => {
    const operation = vi.fn(async () => {
      throw httpError(401)
    })

    await expect(retry(operation, { attempts: 5, sleep: async () => {} })).rejects.toThrow(
      'HTTP 401'
    )
    expect(operation).toHaveBeenCalledTimes(1)
  })

  it('does not retry an abort even when the caller classifies it as retryable', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const operation = vi.fn(async () => {
      throw abort
    })

    await expect(
      retry(operation, { attempts: 5, retryOn: () => true, sleep: async () => {} })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(operation).toHaveBeenCalledTimes(1)
  })

  it('does not start the operation when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const operation = vi.fn(async () => 'never')

    await expect(retry(operation, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(operation).not.toHaveBeenCalled()
  })

  it('wakes an in-flight backoff on abort instead of waiting it out', async () => {
    const controller = new AbortController()
    const operation = vi.fn(async () => {
      throw httpError(503)
    })

    setTimeout(() => controller.abort(), 10)
    const started = Date.now()
    await expect(
      retry(operation, {
        attempts: 5,
        initialDelayMs: 5_000,
        jitter: 0,
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(operation).toHaveBeenCalledTimes(1)
  })

  it('reports each retry with its attempt number and delay', async () => {
    const seen: Array<{ attempt: number; delayMs: number }> = []
    const operation = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(httpError(500))
      .mockRejectedValueOnce(httpError(502))
      .mockResolvedValueOnce('ok')

    await retry(operation, {
      initialDelayMs: 100,
      maxDelayMs: 10_000,
      multiplier: 2,
      jitter: 0,
      sleep: async () => {},
      onRetry: ({ attempt, delayMs }) => seen.push({ attempt, delayMs })
    })

    expect(seen).toEqual([
      { attempt: 1, delayMs: 100 },
      { attempt: 2, delayMs: 200 }
    ])
  })

  it('passes the attempt number to the operation so it can vary its work', async () => {
    const operation = vi.fn(async (attempt: number) => {
      if (attempt < 3) throw httpError(503)
      return attempt
    })

    await expect(
      retry(operation, { attempts: 5, jitter: 0, sleep: async () => {} })
    ).resolves.toBe(3)
    expect(operation.mock.calls.map((call) => call[0])).toEqual([1, 2, 3])
  })
})

describe('retry policy bounds (C008)', () => {
  it('clamps a hostile policy instead of trusting it', () => {
    const policy = normalizeRetryPolicy({
      attempts: 9_999,
      initialDelayMs: -50,
      maxDelayMs: 1,
      multiplier: 999,
      jitter: 42
    })
    expect(policy.attempts).toBe(10)
    expect(policy.initialDelayMs).toBe(0)
    expect(policy.maxDelayMs).toBe(1)
    expect(policy.multiplier).toBe(10)
    expect(policy.jitter).toBe(1)
  })

  it('keeps the delay ceiling at or above the initial delay', () => {
    const policy = normalizeRetryPolicy({ initialDelayMs: 5_000, maxDelayMs: 10 })
    expect(policy.maxDelayMs).toBe(5_000)
  })

  it('uses the documented defaults', () => {
    expect(DEFAULT_RETRY_POLICY.attempts).toBe(3)
    expect(DEFAULT_RETRY_POLICY.maxDelayMs).toBeLessThanOrEqual(2_000)
  })

  it('grows the delay exponentially and caps it', () => {
    const policy = { initialDelayMs: 100, maxDelayMs: 1_000, multiplier: 2, jitter: 0 }
    expect(retryDelayMs(1, policy)).toBe(100)
    expect(retryDelayMs(2, policy)).toBe(200)
    expect(retryDelayMs(3, policy)).toBe(400)
    expect(retryDelayMs(4, policy)).toBe(800)
    expect(retryDelayMs(5, policy)).toBe(1_000)
    expect(retryDelayMs(50, policy)).toBe(1_000)
  })

  it('keeps jittered delays inside the cap', () => {
    const policy = { initialDelayMs: 100, maxDelayMs: 1_000, multiplier: 2, jitter: 0.5 }
    for (let index = 0; index < 200; index += 1) {
      const delay = retryDelayMs(10, policy)
      expect(delay).toBeGreaterThanOrEqual(500)
      expect(delay).toBeLessThanOrEqual(1_000)
    }
  })
})

describe('transient classification (C008)', () => {
  it('retries network codes and transient HTTP statuses', () => {
    for (const code of ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'EBUSY']) {
      expect(isTransientError(codedError(code)), code).toBe(true)
    }
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      expect(isTransientError(httpError(status)), String(status)).toBe(true)
    }
  })

  it('treats an unrecognised error as terminal', () => {
    expect(isTransientError(new Error('something odd'))).toBe(false)
    expect(isTransientError('503 string only')).toBe(false)
    expect(isTransientError(undefined)).toBe(false)
  })

  it('does not retry an authentication or validation failure', () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(isTransientError(httpError(status)), String(status)).toBe(false)
    }
  })

  it('follows the cause chain and honours an explicit terminal marker', () => {
    const wrapped = new Error('request failed', { cause: codedError('ECONNRESET') })
    expect(isTransientError(wrapped)).toBe(true)

    const terminal = Object.assign(new Error('wrapped'), {
      cause: Object.assign(new Error('inner'), { retryable: false, code: 'ECONNRESET' })
    })
    expect(isTransientError(terminal)).toBe(false)

    const explicit = Object.assign(new Error('told to retry'), { retryable: true })
    expect(isTransientError(explicit)).toBe(true)
  })

  it('recognises provider messages that carry no structured status', () => {
    expect(isTransientMessage('HTTP 429 Too Many Requests: rate limit')).toBe(true)
    expect(isTransientMessage('fetch failed: connection reset by peer')).toBe(true)
    expect(isTransientMessage('socket hang up')).toBe(true)
    expect(isTransientMessage('403 this key may not use that model')).toBe(false)
    expect(isTransientFailure(new Error('503 service temporarily unavailable'))).toBe(true)
  })
})

describe('client-side ceilings (C008)', () => {
  it('recognises the shape AbortSignal.timeout produces through fetch', () => {
    expect(isClientTimeout(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe(
      true
    )
    // The message is enough when a wrapper dropped the name.
    expect(isClientTimeout(new Error('The operation was aborted due to timeout'))).toBe(true)
  })

  it('does not swallow a real transient fault', () => {
    expect(isClientTimeout(new Error('HTTP 504 gateway timeout'))).toBe(false)
    expect(isClientTimeout(new Error('fetch failed: connection reset'))).toBe(false)
  })
})

describe('abortableSleep (C008)', () => {
  it('resolves after the delay', async () => {
    const started = Date.now()
    await abortableSleep(5)
    expect(Date.now() - started).toBeGreaterThanOrEqual(1)
  })

  it('rejects immediately when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(abortableSleep(1_000, controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    })
  })
})