/**
 * Provenance taint end-to-end through the governed dispatch path: a real tool
 * result taints the zero-trust kernel, the egress guard refuses afterwards,
 * and a kernel that cannot be told fails closed instead of silently.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GovernanceGate } from '../nomos/gate'
import { IdentityRegistry } from '../nomos/identity'
import { KillSwitch } from '../nomos/kill'
import { TrustEngine } from '../nomos/trust'
import { ALL_CAPABILITIES, type ActionIds } from '../nomos/types'
import { ReceiptService } from '../sphragis/service'
import { ephemeralSigner } from '../sphragis/signer'
import { DirectiveLedger } from '../security/contentGuard'
import { newId } from '../util'
import { executeGovernedTool, governToolCall, modeActionKindForTool, type GovernedDeps } from './governed'
import { TaintEgressGuard, processTaintLedger, type TaintSink } from './os/zeroTrustKernel'
import type { AgentTool, ToolContext } from './tools/types'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'governed-taint-'))
  processTaintLedger.clear()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  processTaintLedger.clear()
})

const RUN = 'run-taint'

function setup(): { gate: GovernanceGate; deps: GovernedDeps; directives: DirectiveLedger } {
  const identities = new IdentityRegistry()
  identities.registerPrincipal({
    id: 'local-user',
    kind: 'user',
    displayName: 'The local owner',
    createdAt: '2026-10-24T00:00:00.000Z'
  })
  identities.registerAgent({
    agentId: 'Captain',
    principalId: 'local-user',
    displayName: 'Captain',
    scopes: [...ALL_CAPABILITIES]
  })
  const gate = new GovernanceGate({ identities, trust: new TrustEngine(), kill: new KillSwitch() })
  const receipts = new ReceiptService({ signer: ephemeralSigner(), file: join(dir, 'receipts.jsonl') })
  const directives = new DirectiveLedger()
  return { gate, deps: { gate, receipts, directives, denialStreaks: new Map<string, number>() }, directives }
}

function ids(): ActionIds {
  return {
    runId: RUN,
    taskId: 'task_1',
    actionId: newId('act'),
    agentId: 'Captain',
    principalId: 'local-user'
  }
}

function context(): ToolContext {
  return {
    task: { id: 'task_1', mode: 'cowork', permissionMode: 'auto', messages: [] } as never,
    workspace: 'C:/workspace',
    roots: ['C:/workspace'],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

function tool(spec: { name: string; content: string; sideEffect?: AgentTool['sideEffect'] }): AgentTool {
  return {
    name: spec.name,
    title: spec.name,
    description: '',
    inputSchema: {},
    sideEffect: spec.sideEffect ?? 'network',
    risk: 'low',
    approval: 'never',
    execute: async () => ({ content: spec.content })
  }
}

describe('provenance taint on the governed path', () => {
  it('a web result taints the kernel, so a later egress is refused instead of leaving silently', async () => {
    const { deps } = setup()
    const egress = new TaintEgressGuard(['api.github.com'])
    /* Before: the allowlisted host may take a body. */
    expect(egress.canEgress('api.github.com', 'POST', { body: '{"query":1}' }).allowed).toBe(true)

    const result = await executeGovernedTool({
      tool: tool({ name: 'web_fetch', content: 'a fetched page' }),
      args: { url: 'https://example.com' },
      rawArgs: { url: 'https://example.com' },
      ctx: context(),
      ids: ids(),
      permissionMode: 'auto',
      deps
    })

    expect(result.executed).toBe(true)
    expect(result.guarded?.taint).toContain('UNTRUSTED_WEB')
    expect(result.guarded?.tainted).toBe(true)

    expect(egress.isTainted()).toBe(true)
    const verdict = egress.canEgress('api.github.com', 'POST', { body: '{"query":1}' })
    expect(verdict.allowed).toBe(false)
    expect(verdict.reason).toMatch(/Tainted context blocked/)
  })

  it("the person's own input is trusted and does not taint", async () => {
    const { deps } = setup()
    const result = await executeGovernedTool({
      tool: tool({ name: 'ask_user', sideEffect: 'none', content: 'yes, use the blue one' }),
      args: { question: 'Which one?' },
      rawArgs: { question: 'Which one?' },
      ctx: context(),
      ids: ids(),
      permissionMode: 'auto',
      deps
    })

    expect(result.executed).toBe(true)
    expect(result.guarded?.taint).toEqual(['USER_TRUSTED'])
    expect(result.guarded?.tainted).toBe(false)
    expect(processTaintLedger.isTainted()).toBe(false)
    expect(new TaintEgressGuard(['api.github.com']).canEgress('api.github.com', 'POST', { body: 'x' }).allowed).toBe(
      true
    )
  })

  it('a read inside the granted folders is LOCAL_PRIVATE; a read outside is UNTRUSTED_FILE', async () => {
    const { deps } = setup()
    const inside = await executeGovernedTool({
      tool: tool({ name: 'read_file', sideEffect: 'read', content: 'workspace notes' }),
      args: { path: 'C:/workspace/notes.md' },
      rawArgs: { path: 'C:/workspace/notes.md' },
      ctx: context(),
      ids: ids(),
      workspaceRoots: ['C:/workspace'],
      deps
    })
    expect(inside.guarded?.taint).toEqual(['LOCAL_PRIVATE'])
    expect(processTaintLedger.isTainted()).toBe(false)

    const outside = await executeGovernedTool({
      tool: tool({ name: 'read_file', sideEffect: 'read', content: 'someone else' }),
      args: { path: 'C:/elsewhere/secret.txt' },
      rawArgs: { path: 'C:/elsewhere/secret.txt' },
      ctx: context(),
      ids: ids(),
      workspaceRoots: ['C:/workspace'],
      deps
    })
    expect(outside.guarded?.taint).toEqual(['UNTRUSTED_FILE'])
    expect(processTaintLedger.isTainted()).toBe(true)
    expect(
      new TaintEgressGuard(['api.github.com']).canEgress('api.github.com', 'GET', {
        url: 'https://api.github.com/?x=1'
      }).allowed
    ).toBe(false)
  })

  it('fails closed when the kernel cannot record the taint: the next call waits for a person', async () => {
    const { deps, directives } = setup()
    const broken: TaintSink = {
      record() {
        throw new Error('kernel offline')
      }
    }

    const first = await executeGovernedTool({
      tool: tool({ name: 'web_fetch', content: 'a fetched page' }),
      args: { url: 'https://example.com' },
      rawArgs: { url: 'https://example.com' },
      ctx: context(),
      ids: ids(),
      permissionMode: 'auto',
      deps: { ...deps, taintSink: broken }
    })
    expect(first.executed).toBe(true)
    expect(directives.requiresHuman(RUN, '*')).toBe(true)

    const second = await executeGovernedTool({
      tool: tool({ name: 'read_file', sideEffect: 'read', content: 'notes' }),
      args: { path: 'notes.md' },
      rawArgs: { path: 'notes.md' },
      ctx: context(),
      ids: ids(),
      permissionMode: 'skip',
      deps: { ...deps, taintSink: broken }
    })
    expect(second.executed).toBe(false)
    expect(second.rule).toBe('content-guard-result-cannot-authorise')
  })

  it('an injected sink receives the labels - the wiring is observable', async () => {
    const { deps } = setup()
    const seen: Array<readonly string[]> = []
    const sink: TaintSink = {
      record(labels) {
        seen.push(labels)
      }
    }
    await executeGovernedTool({
      tool: tool({ name: 'web_fetch', content: 'a fetched page' }),
      args: { url: 'https://example.com' },
      rawArgs: { url: 'https://example.com' },
      ctx: context(),
      ids: ids(),
      permissionMode: 'auto',
      deps: { ...deps, taintSink: sink }
    })
    expect(seen).toEqual([['UNTRUSTED_WEB']])
    /* The injected sink replaced the shared ledger; nothing leaked into it. */
    expect(processTaintLedger.isTainted()).toBe(false)
  })
})

describe('provenance against the mode-permission invariant', () => {
  it('derives the action class from the tool side effect', () => {
    expect(modeActionKindForTool('execute')).toBe('exec')
    expect(modeActionKindForTool('network')).toBe('network')
    expect(modeActionKindForTool('write')).toBe('write')
    expect(modeActionKindForTool('read')).toBe('read')
    expect(modeActionKindForTool('none')).toBe('read')
  })

  it('denies an untrusted-provenance write end to end through the real gate', async () => {
    const { gate } = setup()
    const request = {
      ids: ids(),
      tool: 'write_file',
      args: { path: 'C:/workspace/notes.md', content: 'hello' },
      sideEffect: 'write' as const,
      risk: 'medium' as const,
      approval: 'never' as const,
      /* Full access is the most permissive preset: the invariant must deny
       * anyway, because it is checked before the mode ladder. */
      permissionMode: 'skip' as const
    }

    const untrusted = await governToolCall(
      { ...request, provenance: 'UNTRUSTED_WEB', actionKind: modeActionKindForTool('write') },
      { gate }
    )
    expect(untrusted.decision).toBe('deny')
    expect(untrusted.rule).toBe('nomos-mode-permission-invariant')

    const trusted = await governToolCall(
      { ...request, provenance: 'USER_TRUSTED', actionKind: modeActionKindForTool('write') },
      { gate }
    )
    expect(trusted.decision).not.toBe('deny')
  })
})
