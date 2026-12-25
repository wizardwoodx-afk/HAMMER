/**
 * SelfImpulse — the sandbox module public API.
 *
 * Capability-secure tool isolation in four cooperating layers:
 *
 * 1. `wasm-parser` / `wasm-validator` — the real WebAssembly binary gate;
 *    a module is only ever admitted to the microVM with a clean report.
 * 2. `capabilities` — the pure grant algebra (decisions, unions,
 *    attenuations) every other layer consults.
 * 3. `microvm` — ephemeral worker-thread execution under wall-clock, CPU
 *    and memory ceilings, with the whitelisted task registry as the only
 *    way code enters a worker.
 * 4. `proxy` — the out-of-band credential broker: capability without
 *    possession.
 *
 * `createSandboxServices` is the composition helper the Electron root uses:
 * it wires a pool over the core task registry, persists the bounded run
 * ledger through `AtomicJsonFile`, and returns everything the sovereign IPC
 * layer needs. The credential source is a required port — the vault (not
 * this module) owns real secrets.
 */

import { join } from 'node:path'
import { AtomicJsonFile } from '../sovereign-support'
import { zSandboxRun, type SandboxRun } from '@shared/sovereign'
import { checkCapability, attenuateGrants, mergeGrants, normalizeGrants } from './capabilities'
import { validateWasmFile, validateWasmModule, type ValidationOutcome } from './wasm-validator'
import { CORE_TASKS, MicroVm, type MicroVmLimits, type MicroVmStats, type SandboxTask } from './microvm'
import { CredentialProxy, type CredentialSource, type ProxyAuditEvent, type ProxyCredentialMaterial } from './proxy'

/** How many recent runs the persisted ledger keeps (bounded ring). */
export const RUN_LEDGER_BOUND = 200

export { parseWasmModule } from './wasm-parser'
export type { ParsedWasmModule } from './wasm-parser'
export { validateWasmModule, validateWasmFile } from './wasm-validator'
export type { ValidationOutcome } from './wasm-validator'
export {
  attenuateGrants,
  checkCapability,
  domainCovers,
  isValidDomain,
  isPathWithin,
  mergeGrants,
  normalizeGrants
} from './capabilities'
export type { CapabilityDecision, CapabilityRequest, FsGrant, NormalizedGrants } from './capabilities'
export { CORE_TASKS, MicroVm, nowMicros } from './microvm'
export type { MicroVmLimits, MicroVmStats, SandboxTask } from './microvm'
export {
  CredentialProxy,
  DEFAULT_PROXY_QUOTA,
  DEFAULT_PROXY_TTL_MS
} from './proxy'
export type {
  CredentialSource,
  ProxyAuditEvent,
  ProxyCredentialMaterial,
  CredentialProxyOptions,
  ProxyGrant
} from './proxy'

/** The wasm validation gate of the composed sandbox. */
export interface SandboxWasmGate {
  /** Validates in-memory bytes. */
  validate(bytes: Uint8Array): ValidationOutcome
  /** Validates a module file on disk. */
  validateFile(path: string): Promise<ValidationOutcome>
}

/** The capability algebra, namespaced for IPC exposure. */
export interface SandboxCapabilityService {
  normalize(grants: Parameters<typeof normalizeGrants>[0]): ReturnType<typeof normalizeGrants>
  check(
    grants: Parameters<typeof checkCapability>[0],
    request: Parameters<typeof checkCapability>[1]
  ): ReturnType<typeof checkCapability>
  merge(a: Parameters<typeof mergeGrants>[0], b: Parameters<typeof mergeGrants>[1]): ReturnType<typeof mergeGrants>
  attenuate(
    a: Parameters<typeof attenuateGrants>[0],
    b: Parameters<typeof attenuateGrants>[1]
  ): ReturnType<typeof attenuateGrants>
}

/** Everything the sandbox surface exposes, assembled. */
export interface SandboxServices {
  wasm: SandboxWasmGate
  capabilities: SandboxCapabilityService
  microvm: MicroVm
  proxy: CredentialProxy
  /** The bounded, persisted run ledger (most recent runs). */
  runs(): Promise<SandboxRun[]>
  /** Terminates workers and flushes the run ledger. */
  shutdown(): Promise<void>
}

/** Options for the composed sandbox. */
export interface SandboxServicesOptions {
  /** The vault port that fetches real credentials for the proxy. */
  credentialSource: CredentialSource
  /** Extra tasks to register alongside the core registry. */
  tasks?: Record<string, SandboxTask>
  /** Pool ceilings; defaults fit analysis workloads. */
  limits?: Partial<MicroVmLimits>
  /** Maximum concurrent workers (default 4). */
  maxWorkers?: number
}

/**
 * Assembles the sandbox: the wasm gate, the capability algebra, a microVM
 * pool over the core task registry, the credential proxy and the persisted
 * run ledger.
 */
export function createSandboxServices(
  storeDir: string,
  opts: SandboxServicesOptions
): SandboxServices {
  if (typeof storeDir !== 'string' || storeDir.length === 0) {
    throw new Error('createSandboxServices: storeDir must be a non-empty path')
  }
  if (opts === null || typeof opts !== 'object' || typeof opts.credentialSource?.fetch !== 'function') {
    throw new Error('createSandboxServices: a CredentialSource port is required (the vault owns real secrets)')
  }
  const limits: MicroVmLimits = {
    cpuSeconds: opts.limits?.cpuSeconds ?? 60,
    memoryMb: opts.limits?.memoryMb ?? 1024,
    timeoutMs: opts.limits?.timeoutMs ?? 30_000
  }
  const runLedger = new AtomicJsonFile<SandboxRun[]>(
    join(storeDir, 'sandbox-runs.json'),
    (raw: unknown): SandboxRun[] => {
      const parsed = zSandboxRun.array().safeParse(raw)
      if (!parsed.success) {
        throw new Error(`sandbox run ledger failed validation: ${parsed.error.issues[0]?.message ?? 'unknown'}`)
      }
      return parsed.data
    },
    (): SandboxRun[] => []
  )
  const tasks: Record<string, SandboxTask> = { ...CORE_TASKS, ...opts.tasks }
  let flushing: Promise<void> = Promise.resolve()
  const microvm = new MicroVm({
    limits,
    tasks,
    maxWorkers: opts.maxWorkers,
    onRun: (run: SandboxRun): void => {
      // Serialize ledger writes behind the previous flush.
      flushing = flushing.then(async () => {
        const current = await runLedger.read()
        const next = [...current, run]
        if (next.length > RUN_LEDGER_BOUND) next.splice(0, next.length - RUN_LEDGER_BOUND)
        await runLedger.write(next)
      })
      flushing.catch(() => undefined)
    }
  })
  const proxy = new CredentialProxy({
    storeDir,
    source: opts.credentialSource
  })
  return {
    wasm: {
      validate: validateWasmModule,
      validateFile: validateWasmFile
    },
    capabilities: {
      normalize: normalizeGrants,
      check: checkCapability,
      merge: mergeGrants,
      attenuate: attenuateGrants
    },
    microvm,
    proxy,
    async runs(): Promise<SandboxRun[]> {
      return [...(await runLedger.read())]
    },
    async shutdown(): Promise<void> {
      await microvm.shutdown()
      await flushing
    }
  }
}
