/**
 * testSupport.ts - TEST SUPPORT ONLY (never exported from the barrel).
 *
 * Deterministic fakes shared by the embodied test suites: an in-memory
 * FsPort, a fixed clock and a recording actuator.
 */

import type {
  ActionSinkPort,
  EmbodiedClock,
  FsPort,
  ParsedCommandLine,
} from './contracts'

export interface MemoryFs extends FsPort {
  readonly files: Map<string, string>
}

/** In-memory FsPort - same contract as the real fs port, no disk. */
export function memoryFs(): MemoryFs {
  const files = new Map<string, string>()
  return {
    files,
    async mkdir() {
      // Directories are implicit in the path keys.
    },
    async readFileUtf8(path) {
      const data = files.get(path)
      if (data === undefined) throw new Error(`ENOENT: ${path}`)
      return data
    },
    async writeFileUtf8(path, data) {
      files.set(path, data)
    },
    async appendFileUtf8(path, data) {
      files.set(path, (files.get(path) ?? '') + data)
    },
    async rename(from, to) {
      const data = files.get(from)
      if (data === undefined) throw new Error(`ENOENT: ${from}`)
      files.delete(from)
      files.set(to, data)
    },
    async unlink(path) {
      files.delete(path)
    },
    async exists(path) {
      return files.has(path)
    },
  }
}

/** A clock that never moves unless the test moves it. */
export function manualClock(start = 1_000): EmbodiedClock & { set(at: number): void } {
  let at = start
  return {
    now: () => at,
    set(next: number) {
      at = next
    },
  }
}

/** An actuator that records every dispatched line. */
export class RecordingSink implements ActionSinkPort {
  readonly calls: ParsedCommandLine[] = []
  observed = true
  ok = true
  error: string | undefined

  async execute(cmd: ParsedCommandLine): Promise<{ ok: boolean; observed: boolean; error?: string }> {
    this.calls.push(cmd)
    return this.error !== undefined
      ? { ok: this.ok, observed: this.observed, error: this.error }
      : { ok: this.ok, observed: this.observed }
  }
}

/** A deferred promise the test resolves by hand. */
export function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
