/**
 * SelfImpulse — the durable execution barrel.
 *
 * Crash-proof journals, saga rollback, idempotency keys, orchestration
 * graphs, swarms, loop detection, grammar-constrained tool calling,
 * zero-compute suspension and the lossless context engine — the
 * everything-recovers subsystem. On top of them sit the storage-level
 * recovery primitives: the injectable scheduler, group-committed durable
 * appends, deterministic replay, the recoverable key/value store with
 * verified checkpoints, the crash-loop supervisor and the tamper-evident
 * integrity log.
 */
export * from './journal'
export * from './saga'
export * from './idempotency'
export * from './graph'
export * from './swarm'
export * from './loopguard'
export * from './grammar'
export * from './suspension'
export * from './lossless'
export * from './scheduler'
export * from './groupcommit'
export * from './replay'
export * from './store'
export * from './supervisor'
export * from './integrity-log'
export type { LoopGuardStateFile as DurableLoopGuardStateFile } from './loopguard'

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunId } from '@shared/sovereign'
import { GraphEngine } from './graph'
import { IdempotencyRegistry } from './idempotency'
import { LoopGuard } from './loopguard'
import { SagaRegistry } from './saga'
import { SuspensionLedger } from './suspension'

/**
 * The durable services bundle: one constructor, every subsystem wired to
 * a common store root so a sovereign run has exactly one place it parks
 * state and exactly one place recovery looks.
 */
export interface DurableServices {
  /** Root directory every subsystem persists under. */
  storeDir: string
  /** Saga registry shared across runs. */
  sagas: SagaRegistry
  /** Idempotency registry (global key space). */
  idempotency: IdempotencyRegistry
  /** Loop guard factory per run. */
  loopGuardFor(runId: string): LoopGuard
  /** Graph engine over the same store root. */
  graphs: GraphEngine
  /** Suspension ledger. */
  suspensions: SuspensionLedger
}

/** Construct the durable services bundle for a store root. */
export async function createDurableServices(storeDir: string): Promise<DurableServices> {
  const root = storeDir
  await mkdir(join(root, 'saga'), { recursive: true })
  await mkdir(join(root, 'journal'), { recursive: true })
  const suspensions = new SuspensionLedger(root)
  return {
    storeDir: root,
    sagas: new SagaRegistry(root),
    idempotency: new IdempotencyRegistry(root),
    loopGuardFor: (runId: string): LoopGuard => new LoopGuard(root, runId as RunId),
    graphs: new GraphEngine({ stateDir: root, suspensions }),
    suspensions
  }
}
