import { createHmac, timingSafeEqual } from 'node:crypto'
import { signWithEd25519, verifyWithEd25519 } from './vaultCrypto'
import type { VaultStore } from './vaultStore'

export interface AgentCard {
  protocolVersion: '1.0'
  id: string
  name: string
  capabilities: string[]
  endpoint: string
  issuedAtIso: string
}

export interface SignedAgentCard {
  card: AgentCard
  signatureHex: string
  signatureAlg?: 'ed25519' | 'hmac-sha256'
  publicKeyPem?: string
}

/** Sign an A2A v1.0 Agent Card using Ed25519 (preferred) or legacy HMAC-SHA256. */
export function signAgentCard(
  card: AgentCard,
  signingKeyOrPrivatePem: string,
  publicKeyPem?: string
): SignedAgentCard {
  const payload = JSON.stringify(card)
  if (signingKeyOrPrivatePem.includes('BEGIN PRIVATE KEY')) {
    const signatureHex = signWithEd25519(payload, signingKeyOrPrivatePem)
    return {
      card,
      signatureHex,
      signatureAlg: 'ed25519',
      ...(publicKeyPem ? { publicKeyPem } : {}),
    }
  }
  const signatureHex = createHmac('sha256', signingKeyOrPrivatePem).update(payload).digest('hex')
  return { card, signatureHex, signatureAlg: 'hmac-sha256' }
}

export function verifyAgentCard(signed: SignedAgentCard, verifyingKeyOrPublicPem: string): boolean {
  const payload = JSON.stringify(signed.card)
  if (signed.signatureAlg === 'ed25519' || verifyingKeyOrPublicPem.includes('BEGIN PUBLIC KEY')) {
    const pub = verifyingKeyOrPublicPem.includes('BEGIN PUBLIC KEY')
      ? verifyingKeyOrPublicPem
      : signed.publicKeyPem ?? ''
    if (!pub) return false
    return verifyWithEd25519(payload, signed.signatureHex, pub)
  }
  const expected = createHmac('sha256', verifyingKeyOrPublicPem).update(payload).digest('hex')
  const a = Buffer.from(expected, 'hex')
  const b = Buffer.from(signed.signatureHex, 'hex')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Temporal Provenance & 1-Click Source-Scoped Unlearning Index.
 * Persisted to SQLite WAL when a VaultStore is attached.
 */
export class SourceProvenanceIndex {
  private readonly bySource = new Map<string, Set<string>>()

  constructor(private readonly getStore?: () => VaultStore | undefined) {}

  link(sourceId: string, nodeId: string): void {
    const store = this.getStore?.()
    if (store) {
      store
        .getDatabase()
        .prepare(`INSERT OR IGNORE INTO source_links (source_id, node_id) VALUES (?, ?)`)
        .run(sourceId, nodeId)
      return
    }
    let set = this.bySource.get(sourceId)
    if (!set) {
      set = new Set<string>()
      this.bySource.set(sourceId, set)
    }
    set.add(nodeId)
  }

  nodesForSource(sourceId: string): string[] {
    const store = this.getStore?.()
    if (store) {
      const rows = store
        .getDatabase()
        .prepare(`SELECT node_id FROM source_links WHERE source_id = ?`)
        .all(sourceId) as Array<{ node_id: string }>
      return rows.map((r) => r.node_id)
    }
    return [...(this.bySource.get(sourceId) ?? [])]
  }

  unlearnBySource(sourceId: string): string[] {
    const removed = this.nodesForSource(sourceId)
    const store = this.getStore?.()
    if (store) {
      store.getDatabase().prepare(`DELETE FROM source_links WHERE source_id = ?`).run(sourceId)
      return removed
    }
    this.bySource.delete(sourceId)
    return removed
  }
}

export interface WorkflowStep {
  tool: string
  args: Record<string, unknown>
}

export interface CompiledWorkflow {
  id: string
  steps: WorkflowStep[]
  zeroToken: true
  compiledAtIso: string
}

export class WorkflowDistiller {
  compile(id: string, steps: WorkflowStep[]): CompiledWorkflow {
    return {
      id,
      steps: steps.map((s) => ({ tool: s.tool, args: { ...s.args } })),
      zeroToken: true,
      compiledAtIso: new Date().toISOString(),
    }
  }

  dryRunPreview(workflow: CompiledWorkflow, historicalItems: string[]): Array<{ item: string; plannedSteps: number }> {
    return historicalItems.map((item) => ({
      item,
      plannedSteps: workflow.steps.length,
    }))
  }
}
