/**
 * Trigger runtime: loads the workspace manifest, opens the durable
 * trigger engine and admits deliveries.
 *
 * It never starts an agent run. Admitting an event only queues it; running a
 * queued event needs a runtime port and the governor, which is a later slice.
 * The IPC surface therefore reports the engine's real admission result rather
 * than claiming that something ran.
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  TriggerManifestLoader,
  TriggerStore,
  TriggerEngine,
  triggerDirectory,
  triggerWorkspaceDirectory,
  type TriggerAdmissionResult,
  type TriggerDelivery
} from './index'
import { ephemeralSubagentManager } from '../agent/subagents/ephemeral'
import type { EphemeralSubagentRun, EphemeralTriggerKind, SubagentStaffRole } from '@shared/types'
import type { EngineId } from '@shared/engines'

const TENANT_ID = 'local'
const WORKSPACE_ID = 'default'
const MANIFEST_FILE = 'company.yaml'

let loader: TriggerManifestLoader | null = null
let engine: TriggerEngine | null = null
let initialized = false
let initError: string | null = null

export interface TriggerRuntimeStatus {
  initialized: boolean
  /** True only when a manifest was loaded and the trigger engine is open. */
  configured: boolean
  directory: string
  manifestFile: string
  revision: number | null
  error: string | null
}

/** The workspace manifest this runtime reads. */
export function triggerManifestPath(): string {
  return join(triggerDirectory(), MANIFEST_FILE)
}

export async function initTriggerRuntime(): Promise<TriggerRuntimeStatus> {
  mkdirSync(triggerDirectory(), { recursive: true })
  const file = triggerManifestPath()
  initialized = true
  initError = null
  if (!existsSync(file)) {
    loader = null
    engine = null
    return getTriggerRuntimeStatus()
  }
  try {
    loader = loader ?? new TriggerManifestLoader({ file })
    await loader.load()
    const store = new TriggerStore({
      rootDir: triggerWorkspaceDirectory(TENANT_ID, WORKSPACE_ID),
      tenantId: TENANT_ID,
      workspaceId: WORKSPACE_ID
    })
    engine = await TriggerEngine.open({
      store,
      manifest: () => {
        const revision = loader?.revision()
        if (!revision) throw new Error('The trigger manifest is not loaded.')
        return revision
      }
    })
  } catch (error) {
    initError = error instanceof Error ? error.message : String(error)
    engine = null
  }
  return getTriggerRuntimeStatus()
}

/** Re-read the manifest after it changed; a failed reload keeps the old one. */
export async function reloadTriggerRuntime(): Promise<TriggerRuntimeStatus> {
  if (!loader) return initTriggerRuntime()
  try {
    await loader.reload()
  } catch (error) {
    initError = error instanceof Error ? error.message : String(error)
  }
  return getTriggerRuntimeStatus()
}

export function getTriggerRuntimeStatus(): TriggerRuntimeStatus {
  const revision = loader?.revision() ?? null
  return {
    initialized,
    configured: engine !== null,
    directory: triggerDirectory(),
    manifestFile: triggerManifestPath(),
    revision: revision?.revision ?? null,
    error: initError
  }
}

/**
 * Admit one delivery through the real engine.
 *
 * The result is the engine's own: an admitted event is queued, a refused one
 * carries the reason. Nothing here leases or acks the event, because no runtime
 * consumes it yet - acking without running would mark work done that never ran.
 */
export async function admitTriggerDelivery(
  delivery: TriggerDelivery
): Promise<TriggerAdmissionResult> {
  if (!engine) {
    throw new Error(
      'The trigger runtime is not configured: add company.yaml to the triggers workspace first.'
    )
  }
  return engine.admit(delivery)
}

function mapDeliveryKindToEphemeral(kind: TriggerDelivery['kind']): EphemeralTriggerKind {
  switch (kind) {
    case 'schedule':
      return 'schedule'
    case 'webhook':
    case 'connector':
      return 'webhook'
    case 'app':
    case 'change_request':
      return 'file'
  }
}

/**
 * Admit a delivery through TriggerEngine and, ONLY when admitted, spawn an
 * isolated, least-privilege ephemeral sub-agent bounded by TTL and engine policy.
 * Refused deliveries fail closed and never spawn a sub-agent.
 */
export async function admitAndSpawnEphemeral(
  delivery: TriggerDelivery,
  options: {
    engineId: EngineId
    instruction: string
    role?: SubagentStaffRole
    parentTaskId?: string
    parentCoworkerId?: string
    ttlMs?: number
  }
): Promise<{ admission: TriggerAdmissionResult; run: EphemeralSubagentRun | null }> {
  const admission = await admitTriggerDelivery(delivery)
  if (!admission.admitted) {
    return { admission, run: null }
  }
  const run = await ephemeralSubagentManager.trigger(
    {
      triggerKind: mapDeliveryKindToEphemeral(delivery.kind),
      triggerSource: delivery.triggerId,
      instruction: options.instruction,
      role: options.role,
      engineId: options.engineId,
      parentTaskId: options.parentTaskId,
      parentCoworkerId: options.parentCoworkerId,
      ttlMs: options.ttlMs
    },
    { parentEngineId: options.engineId }
  )
  return { admission, run }
}
