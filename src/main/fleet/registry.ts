/**
 * SelfImpulse — the fleet node registry.
 *
 * Enrollment, heartbeats and presence for the enterprise fleet: every
 * desktop instance that joins a self-hosted control plane appears here,
 * with platform/version metadata and liveness driven by heartbeat TTLs.
 * The registry is the single source of truth the control-plane server
 * serves and the fleet dashboard renders.
 */
import { SelfImpulseError, isId, newId, stableStringify } from '../sovereign-support/contracts'
import type { FleetNode } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'
import { nowIso } from '../sovereign-support/fs-utils'

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

interface RegistryDoc {
  nodes: FleetNode[]
  /** Enrollment secrets (shared auth keys), keyed by node id — never exposed. */
  secrets: Record<string, string>
}

/** How long after the last heartbeat a node stays online. */
export const FLEET_HEARTBEAT_TTL_MS = 90_000

const EMPTY_DOC: RegistryDoc = { nodes: [], secrets: {} }

/** Compute liveness from the last heartbeat against a wall clock. */
export function isOnline(lastSeenAt: string, nowMs: number): boolean {
  const seen = Date.parse(lastSeenAt)
  if (Number.isNaN(seen)) return false
  return nowMs - seen <= FLEET_HEARTBEAT_TTL_MS
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/** Enrollment input for one node. */
export interface EnrollInput {
  label: string
  platform: NodeJS.Platform
  version: string
  activeAgents?: number
  runsToday?: number
}

/** The enrollment result: the node record plus its enrollment secret. */
export interface Enrollment {
  node: FleetNode
  /** The node's shared secret for control-plane auth (shown once). */
  secret: string
}

/**
 * The node registry. All mutations are serialized through the atomic
 * file's promise chain; reads are validated at the storage boundary.
 */
export class FleetRegistry {
  private readonly file: AtomicJsonFile<RegistryDoc>

  constructor(storeDir: string) {
    this.file = new AtomicJsonFile<RegistryDoc>(
      `${storeDir}/fleet/registry.json`,
      (raw: unknown): RegistryDoc => {
        if (
          typeof raw !== 'object' ||
          raw === null ||
          !Array.isArray((raw as RegistryDoc).nodes) ||
          typeof (raw as RegistryDoc).secrets !== 'object' ||
          (raw as RegistryDoc).secrets === null
        ) {
          throw new SelfImpulseError('INVALID_INPUT', 'fleet registry state is malformed')
        }
        return raw as RegistryDoc
      },
      (): RegistryDoc => ({ nodes: [], secrets: {} })
    )
  }

  /** Enroll a new node with a fresh identity + enrollment secret. */
  async enroll(input: EnrollInput, nowMs: number = Date.now()): Promise<Enrollment> {
    if (typeof input.label !== 'string' || input.label.trim().length === 0 || input.label.length > 120) {
      throw new SelfImpulseError('INVALID_INPUT', 'fleet enrollment label must be 1..120 characters')
    }
    if (!['darwin', 'win32', 'linux'].includes(input.platform)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `fleet enrollment platform must be darwin|win32|linux (got ${input.platform})`
      )
    }
    if (typeof input.version !== 'string' || input.version.length === 0 || input.version.length > 32) {
      throw new SelfImpulseError('INVALID_INPUT', 'fleet enrollment version must be 1..32 characters')
    }
    const at = nowIso()
    const node: FleetNode = {
      id: newId('fln'),
      label: input.label.trim(),
      platform: input.platform as FleetNode['platform'],
      version: input.version,
      enrolledAt: at,
      lastSeenAt: at,
      online: true,
      activeAgents: Math.max(0, Math.floor(input.activeAgents ?? 0)),
      runsToday: Math.max(0, Math.floor(input.runsToday ?? 0))
    }
    const secret = newId('fln', 24)
    await this.file.mutate((current: RegistryDoc): RegistryDoc => {
      const dupe = current.nodes.some((n) => n.label === node.label && n.platform === node.platform && n.online)
      if (dupe) {
        throw new SelfImpulseError(
          'CONFLICT',
          `a live node with label '${node.label}' on ${node.platform} is already enrolled`
        )
      }
      return {
        nodes: [...current.nodes, node],
        secrets: { ...current.secrets, [node.id]: secret }
      }
    })
    return { node, secret }
  }

  /** Record a heartbeat; refreshes liveness and counters. */
  async heartbeat(
    nodeId: string,
    counters: { activeAgents?: number; runsToday?: number },
    nowMs: number = Date.now()
  ): Promise<FleetNode> {
    this.assertNodeId(nodeId)
    let updated: FleetNode | null = null
    await this.file.mutate((current: RegistryDoc): RegistryDoc => {
      const idx = current.nodes.findIndex((n) => n.id === nodeId)
      if (idx < 0) {
        throw new SelfImpulseError('NOT_FOUND', `fleet node ${nodeId} is not enrolled`)
      }
      const prev = current.nodes[idx]
      const next: FleetNode = {
        ...prev,
        lastSeenAt: nowIso(),
        online: true,
        activeAgents:
          counters.activeAgents !== undefined ? Math.max(0, Math.floor(counters.activeAgents)) : prev.activeAgents,
        runsToday: counters.runsToday !== undefined ? Math.max(0, Math.floor(counters.runsToday)) : prev.runsToday
      }
      updated = next
      const nodes = [...current.nodes]
      nodes[idx] = next
      // Refresh liveness of every other node against the same clock.
      const refreshed = nodes.map((n) => (n.id === nodeId ? n : { ...n, online: isOnline(n.lastSeenAt, nowMs) }))
      return { nodes: refreshed, secrets: current.secrets }
    })
    if (updated === null) {
      throw new SelfImpulseError('STORAGE_WRITE_FAILED', 'fleet heartbeat produced no record')
    }
    return updated
  }

  /** A node leaving the fleet voluntarily. */
  async leave(nodeId: string): Promise<void> {
    this.assertNodeId(nodeId)
    await this.file.mutate((current: RegistryDoc): RegistryDoc => {
      if (!current.nodes.some((n) => n.id === nodeId)) {
        throw new SelfImpulseError('NOT_FOUND', `fleet node ${nodeId} is not enrolled`)
      }
      const secrets = { ...current.secrets }
      delete secrets[nodeId]
      return { nodes: current.nodes.filter((n) => n.id !== nodeId), secrets }
    })
  }

  /** All nodes with refreshed liveness. */
  async list(nowMs: number = Date.now()): Promise<FleetNode[]> {
    const doc = await this.file.read()
    return doc.nodes.map((n) => ({ ...n, online: isOnline(n.lastSeenAt, nowMs) }))
  }

  /** One node or NOT_FOUND. */
  async get(nodeId: string, nowMs: number = Date.now()): Promise<FleetNode> {
    this.assertNodeId(nodeId)
    const doc = await this.file.read()
    const node = doc.nodes.find((n) => n.id === nodeId)
    if (node === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `fleet node ${nodeId} is not enrolled`)
    }
    return { ...node, online: isOnline(node.lastSeenAt, nowMs) }
  }

  /** Verify an auth binding (node id + shared secret). */
  async verifySecret(nodeId: string, secret: string): Promise<boolean> {
    if (typeof secret !== 'string' || secret.length === 0) return false
    const doc = await this.file.read()
    if (!doc.nodes.some((n) => n.id === nodeId)) return false
    const expected = doc.secrets[nodeId]
    return typeof expected === 'string' && expected === secret
  }

  private assertNodeId(nodeId: string): void {
    if (!isId(nodeId, 'fln')) {
      throw new SelfImpulseError('INVALID_INPUT', 'fleet node ids must be fln_ identifiers')
    }
  }
}

/** Deterministic fingerprint of a fleet view (for consistency displays). */
export function fleetViewFingerprint(nodes: readonly FleetNode[]): string {
  const material = nodes
    .map((n) => `${n.id}:${n.online ? 1 : 0}:${n.activeAgents}:${n.runsToday}`)
    .sort()
    .join('|')
  return stableStringify(material)
}
