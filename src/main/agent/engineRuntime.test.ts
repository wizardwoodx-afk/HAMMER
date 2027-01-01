import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createEngineRuntimeHub,
  resolveEngineRuntime,
  type EngineRuntimeHub
} from './engineRuntime'
import { DurableExecutionError } from './durable'
import { HiddenSettingError, ModelPolicyError } from '../engines/policy'
import { MemoryIsolationError, PERSONAL_SOURCE_PERMISSION } from '../memoryLayers'
import type { AgentTool } from './tools/types'

function stubTool(name: string, requiresCapability?: AgentTool['requiresCapability']): AgentTool {
  return {
    name,
    title: name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    sideEffect: 'read',
    risk: 'low',
    approval: 'never',
    requiresCapability,
    execute: async () => ({ content: `${name}:ok` })
  }
}

describe('engineRuntime authoritative resolver', () => {
  let tempDir: string
  let hub: EngineRuntimeHub
  let nowMs: number

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'si-engine-rt-'))
    nowMs = Date.parse('2026-12-28T12:00:00.000Z')
    hub = createEngineRuntimeHub({
      memoryBaseDir: join(tempDir, 'memory-layers'),
      durableDbPath: join(tempDir, 'durable', 'control.sqlite'),
      now: () => nowMs
    })
  })

  afterEach(() => {
    hub.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('enforces tool allowlists by code for PersonalSpace and WorkSpace', () => {
    const registry = [
      stubTool('read_file'),
      stubTool('write_file', 'workspace'),
      stubTool('run_command', 'shell'),
      stubTool('studio_compose_image'),
      stubTool('erpnext_query')
    ]

    const personal = resolveEngineRuntime({ agentId: 'ag-p1', engineId: 'personal', hub })
    const work = resolveEngineRuntime({ agentId: 'ag-w1', engineId: 'work', hub })

    const pIds = personal.toolAllowlist.filterTools(registry).tools.map((t) => t.name)
    const wIds = work.toolAllowlist.filterTools(registry).tools.map((t) => t.name)

    expect(pIds).toContain('read_file')
    expect(pIds).toContain('studio_compose_image')
    expect(pIds).not.toContain('run_command')
    expect(pIds).not.toContain('write_file')
    expect(pIds).not.toContain('erpnext_query')

    expect(wIds).toContain('read_file')
    expect(wIds).toContain('write_file')
    expect(wIds).toContain('run_command')
    expect(wIds).toContain('erpnext_query')
    expect(wIds).not.toContain('studio_compose_image')

    expect(personal.permissionGate.evaluateTool({ name: 'run_command', requiresCapability: 'shell' }).allowed).toBe(false)
    expect(work.permissionGate.evaluateTool({ name: 'run_command', requiresCapability: 'shell' }).allowed).toBe(true)
  })

  it('enforces permission laws, model policy, and hidden settings in code', () => {
    const personal = resolveEngineRuntime({ agentId: 'ag-p1', engineId: 'personal', hub })
    const work = resolveEngineRuntime({ agentId: 'ag-w1', engineId: 'work', hub })

    // WorkSpace never allows "Allow always" on irreversible actions or blind skip auto-approval.
    expect(work.permissionGate.allowAlwaysForTool({ name: 'delete_path' })).toBe(false)
    expect(work.permissionGate.allowAlwaysForTool({ name: 'run_command', requiresCapability: 'shell' })).toBe(false)
    expect(work.permissionGate.autoApproveMode('skip')).toBe('low_risk')
    expect(work.permissionGate.shouldRequireApproval({ name: 'delete_path' }, 'skip')).toBe(true)
    expect(work.permissionGate.autoApproveMode('plan')).toBe('never')
    expect(personal.permissionGate.shouldRequireApproval({ name: 'write_file', requiresCapability: 'workspace' }, 'plan')).toBe(true)

    // Model & hidden settings checks come straight from the resolved engine.
    expect(() =>
      work.permissionGate.checkModelChoice({ model: 'free-mini', facts: { id: 'free-mini', freeTier: true } })
    ).toThrow(ModelPolicyError)
    expect(() =>
      personal.permissionGate.checkModelChoice({ model: 'free-mini', facts: { id: 'free-mini', freeTier: true } })
    ).not.toThrow()
    expect(() => work.permissionGate.checkSettingsPatch({ chatColor: '#ff9900' })).toThrow(HiddenSettingError)
    expect(() => personal.permissionGate.checkSettingsPatch({ chatColor: '#ff9900' })).not.toThrow()
  })

  it('strictly isolates PersonalSpace and WorkSpace SQLite memory layers', () => {
    const personal = resolveEngineRuntime({ agentId: 'agent-1', engineId: 'personal', hub })
    const workA = resolveEngineRuntime({
      agentId: 'agent-2',
      engineId: 'work',
      tenantId: 't-1',
      workspaceId: 'ws-a',
      hub
    })
    const workB = resolveEngineRuntime({
      agentId: 'agent-3',
      engineId: 'work',
      tenantId: 't-1',
      workspaceId: 'ws-b',
      hub
    })

    expect(personal.memory.dbFile).toBe('personal-memory.sqlite')
    expect(workA.memory.dbFile).toBe('work-memory.sqlite')

    const pEntry = personal.memory.write({
      category: 'preference',
      title: 'Private flight note',
      content: 'Prefers window seats for quiet morning flights.'
    })
    const wEntry = workA.memory.write({
      category: 'decision',
      title: 'API rate policy',
      content: 'Enforce 600 req/min burst ceiling with backoff.',
      provenance: {
        sourceType: 'document',
        sourceRef: 'docs/rfc-42.md',
        inheritedPermission: 'internal'
      }
    })

    // Zero cross-engine leakage.
    expect(personal.memory.list()).toHaveLength(1)
    expect(personal.memory.list()[0].id).toBe(pEntry.id)
    expect(workA.memory.list()).toHaveLength(1)
    expect(workA.memory.list()[0].id).toBe(wEntry.id)

    // Zero cross-workspace leakage.
    expect(workB.memory.list()).toHaveLength(0)

    // Cross-engine attempts throw MemoryIsolationError.
    expect(() => personal.memory.list({ engine: 'work' })).toThrow(MemoryIsolationError)
    expect(() => workA.memory.search('window', { engine: 'personal' })).toThrow(MemoryIsolationError)
    expect(() => workA.memory.list({ workspaceId: 'ws-b' })).toThrow(MemoryIsolationError)
    expect(() =>
      workA.memory.write({
        category: 'decision',
        content: 'Attempted leak',
        sourcePermission: PERSONAL_SOURCE_PERMISSION,
        provenance: {
          sourceType: 'user',
          sourceRef: 'leak',
          inheritedPermission: 'internal'
        }
      })
    ).toThrow(MemoryIsolationError)

    // Prompt recall renders separate isolated sections (with citations for WorkSpace).
    const pRecall = personal.memory.recallForPrompt('window flights')
    expect(pRecall.block).toContain('PersonalSpace Private Vault')
    expect(pRecall.block).not.toContain('rate policy')

    const wRecall = workA.memory.recallForPrompt('rate policy')
    expect(wRecall.block).toContain('WorkSpace Scoped Memory')
    expect(wRecall.block).toContain('docs/rfc-42.md')
    expect(wRecall.block).not.toContain('window seats')

    // WorkSpace audit log increments on writes and deletes.
    expect(workA.memory.stats().auditLogCount).toBeGreaterThanOrEqual(1)
    expect(workA.memory.deleteById(wEntry.id, 'operator')).toBe(true)
    expect(workA.memory.list()).toHaveLength(0)
  })

  it('enforces scoped kill-switches and computes real SQLite telemetry', () => {
    const work = resolveEngineRuntime({ agentId: 'agent-w', engineId: 'work', hub })

    const run = hub.store.createRun({
      runId: 'run-1',
      tenantId: 'local-org',
      workflowName: 'deploy-check',
      workflowVersion: 'work@v2',
      configRevision: 'rev-1'
    })
    hub.store.transitionRun({
      runId: run.runId,
      toState: 'RUNNING',
      eventType: 'run.started',
      summary: 'started'
    })
    const approval = hub.approvals.requestApproval({
      tenantId: 'local-org',
      runId: run.runId,
      stepId: 'step-1',
      op: 'shell.exec',
      target: 'repo-main',
      args: { cmd: 'npm test' },
      policyVersion: 'work@v2',
      expiresAt: nowMs + 60_000,
      timeoutAction: 'fail_closed',
      transitionRunToWaiting: true
    })

    // Zero-redeploy kill-switches block mutations immediately.
    expect(() => work.durable.assertMutationAllowed(run.runId)).not.toThrow()
    hub.gateway.pauseRun(run.runId, 'manual pause', 'operator')
    expect(() => work.durable.assertMutationAllowed(run.runId)).toThrow(DurableExecutionError)
    hub.gateway.resumeRun(run.runId)
    expect(() => work.durable.assertMutationAllowed(run.runId)).not.toThrow()

    hub.gateway.haltAllMutations('emergency halt', 'operator')
    expect(() => work.durable.assertMutationAllowed(run.runId)).toThrow(DurableExecutionError)
    hub.gateway.resumeAllMutations()
    expect(() => work.durable.assertMutationAllowed(run.runId)).not.toThrow()

    // Real SQLite telemetry reflects exact persisted rows.
    const snap = work.durable.telemetry(nowMs + 5_000)
    expect(snap.parkedWaitingHuman).toBe(1)
    expect(snap.oldestApprovalAgeMs).toBe(5_000)
    expect(snap.activeKillSwitches).toHaveLength(0)

    // Timeout NEVER auto-approves — fails closed to EXPIRED.
    const timeoutResult = hub.approvals.handleTimeout(approval.approvalId, nowMs + 120_000)
    expect(timeoutResult.action).toBe('expired')
    expect(timeoutResult.approval.status).toBe('expired')
  })
})
