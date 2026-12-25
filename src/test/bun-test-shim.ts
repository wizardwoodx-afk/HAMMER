/**
 * Compatibility layer for the UI suites, which were authored against
 * `bun:test`. The product suite runs on Vitest, so those imports are aliased
 * here instead of forcing a second runner over the same tree.
 *
 * The mappings cover the Bun/Jest surface those files actually use:
 * `mock()` -> `vi.fn()`, `mock.module()` -> `vi.doMock()` (the suites call it
 * before a dynamic `await import`, which is exactly doMock's contract),
 * `spyOn`/`setSystemTime` -> their `vi` equivalents, and the `jest` namespace
 * -> `vi` (same timers and spy methods).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from 'vitest'
import type { Mock } from 'vitest'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, test }
export type { Mock }

/**
 * Bun resolves a `mock.module` path against the file that called it. Vitest
 * resolves the mocked id against the file that called `vi.doMock` — here, this
 * shim — so a relative path mocks a module nobody imports and the mock
 * silently does nothing. The caller is recovered from the stack and the path
 * resolved against its directory, which is Bun's behaviour.
 */
const SHIM_DIR = dirname(fileURLToPath(import.meta.url))

/** Re-express an absolute target as a specifier relative to this shim. */
function rebaseFromShim(absolute: string): string {
  const rel = relative(SHIM_DIR, absolute).replace(/\\/g, '/')
  return rel.startsWith('.') ? rel : `./${rel}`
}

function callerDirectory(): string {
  const shimPath = fileURLToPath(import.meta.url)
  for (const frame of new Error().stack?.split('\n') ?? []) {
    // Take everything before the trailing `:line:col`. A single regex that
    // excluded `:` from the path broke on `file:///D:/…`, because the drive
    // letter's colon sits inside the URL — so every frame was rejected and
    // this fell through to process.cwd(), making every relative mock.module
    // path resolve against the repo root and mock nothing.
    const cleaned = frame.trim().replace(/^at\s+/, '').replace(/^\(/, '').replace(/\)$/, '')
    const match = cleaned.match(/^(.*):(\d+):(\d+)$/)
    if (!match) continue
    const raw = match[1]
    const path = raw.startsWith('file://') ? fileURLToPath(raw) : raw
    if (!/^[A-Za-z]:[\\/]|^\//.test(path)) continue
    if (path === shimPath || path.includes('/node_modules/') || path.includes('\\node_modules\\')) continue
    return dirname(path)
  }
  return process.cwd()
}

export const mock = Object.assign(
  <T extends (...args: never[]) => unknown>(impl?: T) => vi.fn(impl as T),
  {
    /**
     * Bun's `mock.module` patches a module for every later import, including
     * modules already evaluated. Vitest's `vi.doMock` only affects imports that
     * happen after it AND only when the module is not already in the registry,
     * so the suites' `mock.module(...)` followed by `await import(...)` got the
     * real module back — the test then ran real React hooks outside a component
     * and failed with "Invalid hook call" instead of exercising the mock.
     * Clearing the registry restores Bun's observable behaviour.
     */
    module: (path: string, factory: () => unknown) => {
      vi.resetModules()
      // `vi.doMock` resolves a relative specifier against the module that
      // CALLS it — this shim — and applies Vite's resolver (extension lookup,
      // index files). An absolute, extension-less id does not match the module
      // record at all, so the mock registered against nothing and every
      // `mock.module` in the UI suites was silently a no-op. Rebase the
      // caller's path onto this file and hand back a relative specifier.
      const id = path.startsWith('.')
        ? rebaseFromShim(resolve(callerDirectory(), path))
        : path
      vi.doMock(id, factory)
    },
    restore: () => vi.restoreAllMocks(),
  },
)

export const spyOn = vi.spyOn
export const setSystemTime = vi.setSystemTime
export const jest = vi

/** Bun's expect has a few string matchers Vitest names differently. */
expect.extend({
  toStartWith(received: unknown, prefix: string) {
    const pass = typeof received === 'string' && received.startsWith(prefix)
    return {
      pass,
      message: () => `expected ${JSON.stringify(received)} ${pass ? 'not ' : ''}to start with ${JSON.stringify(prefix)}`,
    }
  },
})

export default mock
