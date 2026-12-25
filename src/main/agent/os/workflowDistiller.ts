import type { DistilledWorkflow, VaultMode } from '@shared/osContracts'
import type { ProvenanceHashLedger, TemporalKnowledgeGraph } from './temporalMemory'
import type { VaultStore } from './vaultStore'

export interface ShadowDryRunReport {
  workflowId: string
  readOnly: true
  replayedEvents: number
  projectedMutations: number
  riskFlags: string[]
}

/**
 * Deterministic Workflow Distillation ("Reason Once, Compile to Code") +
 * strictly read-only 7-Day Dry-Run Shadow Mode.
 */
export class DeterministicWorkflowEngine {
  constructor(private readonly getStore?: (vault: VaultMode) => VaultStore | undefined) {}

  saveWorkflow(workflow: DistilledWorkflow): void {
    const store = this.getStore?.(workflow.vault)
    if (!store) return
    store
      .getDatabase()
      .prepare(
        `INSERT INTO workflows (id, vault, payload_enc, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET payload_enc = excluded.payload_enc, updated_at = excluded.updated_at`
      )
      .run(workflow.id, workflow.vault, store.encryptJson(workflow), new Date().toISOString())
  }

  listWorkflows(vault: VaultMode): DistilledWorkflow[] {
    const store = this.getStore?.(vault)
    if (!store) return []
    const rows = store
      .getDatabase()
      .prepare(`SELECT payload_enc FROM workflows WHERE vault = ? ORDER BY updated_at DESC`)
      .all(vault) as Array<{ payload_enc: string }>
    return rows.map((r) => store.decryptJson<DistilledWorkflow>(r.payload_enc))
  }

  /** Strictly read-only 7-day historical replay; never mutates live state. */
  runSevenDayShadow(
    workflow: Readonly<DistilledWorkflow>,
    historicalEvents7d: ReadonlyArray<{ id: string; kind: string; risk?: string }>
  ): ShadowDryRunReport {
    const riskFlags: string[] = []
    let projectedMutations = 0
    for (const ev of historicalEvents7d) {
      projectedMutations += workflow.steps.length
      if (ev.risk === 'high') riskFlags.push(`High-risk event ${ev.id} (${ev.kind})`)
    }
    return {
      workflowId: workflow.id,
      readOnly: true,
      replayedEvents: historicalEvents7d.length,
      projectedMutations,
      riskFlags,
    }
  }

  /**
   * Executes a compiled workflow at 0 LLM tokens, validating input/output
   * shapes and waking the LLM exception handler strictly on schema drift.
   */
  async executeCompiled(
    workflow: Readonly<DistilledWorkflow>,
    input: Record<string, unknown>,
    runners: Record<string, (args: Record<string, unknown>) => Promise<unknown>>,
    onSchemaDrift: (stepId: string, reason: string) => Promise<unknown>
  ): Promise<{ ok: boolean; llmTokensUsed: 0 | number; results: unknown[]; drifted: boolean }> {
    let requiredKeys!: string[]
    let outputKeys!: string[]
    try {
      requiredKeys = Object.keys(JSON.parse(workflow.inputSchemaJson || '{}') as Record<string, unknown>)
      outputKeys = Object.keys(JSON.parse(workflow.outputSchemaJson || '{}') as Record<string, unknown>)
    } catch (err) {
      const fallback = await onSchemaDrift('schema', err instanceof Error ? err.message : 'Invalid workflow schema JSON')
      return { ok: false, llmTokensUsed: 1, results: [fallback], drifted: true }
    }
    for (const key of requiredKeys) {
      if (!(key in input)) {
        const fallback = await onSchemaDrift('input', `Missing required input key "${key}"`)
        return { ok: false, llmTokensUsed: 1, results: [fallback], drifted: true }
      }
    }

    const results: unknown[] = []
    for (const step of workflow.steps) {
      const fn = Object.hasOwn(runners, step.toolId) ? runners[step.toolId] : undefined
      if (!fn) {
        const fallback = await onSchemaDrift(step.id, `Tool "${step.toolId}" unavailable or drifted`)
        return { ok: false, llmTokensUsed: 1, results: [...results, fallback], drifted: true }
      }
      try {
        results.push(await fn({ ...step.argsTemplate, ...input }))
      } catch (err) {
        const fallback = await onSchemaDrift(step.id, err instanceof Error ? err.message : String(err))
        return { ok: false, llmTokensUsed: 1, results: [...results, fallback], drifted: true }
      }
    }
    if (outputKeys.length > 0 && results.length > 0) {
      const last = results.at(-1)
      if (!last || typeof last !== 'object' || outputKeys.some((k) => !(k in (last as Record<string, unknown>)))) {
        const fallback = await onSchemaDrift('output', 'Workflow output failed outputSchemaJson contract')
        return { ok: false, llmTokensUsed: 1, results: [...results, fallback], drifted: true }
      }
    }
    return { ok: true, llmTokensUsed: 0, results, drifted: false }
  }
}

export class SleepTimeComputeDaemon {
  runConsolidation(
    vault: VaultMode,
    graph: TemporalKnowledgeGraph,
    ledger: ProvenanceHashLedger
  ): { activeFacts: number; quarantinedFacts: number; ledgerVerified: boolean } {
    const active = graph.queryActive(vault)
    const quarantined = graph.queryQuarantined(vault)
    ledger.append(vault, 'nhi:sleep:10', 'sleep.consolidation', active.map((f) => f.sourceId).slice(0, 20))
    const check = ledger.verifyChain()
    return {
      activeFacts: active.length,
      quarantinedFacts: quarantined.length,
      ledgerVerified: check.ok,
    }
  }
}
