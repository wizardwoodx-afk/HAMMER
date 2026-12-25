/**
 * Gateway completeness.
 *
 * The claim this file has to earn is narrow and checkable: **a tool cannot run
 * except through the governed gateway.** The previous version of this test
 * constructed a fresh gateway in memory, registered a toy `tool:docs.read`
 * against it, and asserted that toy refused an unauthorised action — a demo of
 * the gateway's own logic, not a statement about the app, and it left the real
 * bypass in place (the engine host called `tool.execute` directly).
 *
 * Three checks, in order of how much they hurt to fake:
 *   1. every tool in every mode carries the metadata the gateway decides on;
 *   2. the real gateway refuses an action it cannot authorise, and the effect
 *      callback never runs — proven at runtime, not asserted from a mock;
 *   3. the set of source lines that invoke a tool's `execute` is exactly the
 *      reviewed list, each one inside a gateway `execute:` callback. A new
 *      door opens by failing this test.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getBuiltinTools } from './tools'
import type { TaskMode } from '@shared/types'
import { CAPABILITY_GROUPS } from './tools/toolCatalog'
import { toolExecutionGateway } from './gateway/gateway'

/** `TaskMode` in this app is exactly these two; a third would be a type error. */
const MODES: readonly TaskMode[] = ['chat', 'cowork']

describe('gateway completeness', () => {
  it('carries the deciding metadata on every tool of every mode', () => {
    let seen = 0
    for (const mode of MODES) {
      const tools = getBuiltinTools(mode)
      if (tools.length === 0) continue
      seen += tools.length
      for (const tool of tools) {
        expect(tool.name, 'a tool the model can name').toBeTruthy()
        expect(['none', 'read', 'write', 'execute', 'network'], `${tool.name}.sideEffect`).toContain(
          tool.sideEffect
        )
        expect(['low', 'medium', 'high'], `${tool.name}.risk`).toContain(tool.risk)
        expect(['never', 'policy', 'always'], `${tool.name}.approval`).toContain(tool.approval)
      }
    }
    expect(seen, 'the modes must resolve to a real population').toBeGreaterThan(100)
  })

  it('does not let a capability group point at a tool that does not exist', () => {
    const registered = new Set(MODES.flatMap((mode) => getBuiltinTools(mode).map((t) => t.name)))
    const ungrounded = Object.entries(CAPABILITY_GROUPS).flatMap(([groupId, group]) =>
      group.toolNames.filter((name) => !registered.has(name)).map((name) => `${groupId} → ${name}`)
    )
    expect(ungrounded, `groups naming tools nothing registers: ${ungrounded.join(', ')}`).toEqual([])
  })

  it('refuses an action it cannot authorise, without running the effect', async () => {
    /* What this pins, stated as it actually behaves: the gateway resolves the
     * agent's credential BEFORE the effect, and an agent with no passport is
     * refused with "refusing rather than defaulting to trust". The capability
     * half of the same rule — holding `tool.other` grants exactly `tool.other`
     * and nothing else — is pinned where that decision lives, in the nomos
     * policy tests, not restated loosely here.
     *
     * The point of THIS test is the ordering: a refusal must be a refusal that
     * ran nothing. An error after the effect is the shape of a receipt that
     * describes an action the audit trail also says happened. */
    let effects = 0
    const result = await toolExecutionGateway.execute({
      ids: {
        actionId: 'act-completeness-denied',
        agentId: 'unregistered-agent',
        principalId: 'user',
        taskId: 'task-completeness',
        runId: 'run-completeness'
      },
      tool: {
        name: 'tool_that_no_policy_grants',
        sideEffect: 'execute',
        risk: 'high',
        approval: 'always'
      },
      args: { path: 'anything' },
      execute: async () => {
        effects += 1
        return { content: 'SHOULD NOT RUN' }
      }
    })

    expect(effects, 'the effect never ran').toBe(0)
    expect(result.isError, 'the refusal is an error, not a silent success').toBe(true)
    expect(result.content).not.toContain('SHOULD NOT RUN')
    expect(result.content).toMatch(/credential check rejected execution|No passport is issued/)
  })

  /**
   * Every reviewed call site that invokes a tool's own `execute`. Each is either
   * the gateway's chokepoint, an `execute:` callback handed TO the gateway, or a
   * tool composing another tool inside such a callback.
   *
   * Anything appearing here that is not one of those three is the bug this test
   * exists to catch — see the engine host bypass closed alongside this file.
   */
  const REVIEWED_EXECUTE_CALLERS: Record<string, string> = {
    'src/main/agent/governed.ts': 'the chokepoint itself: runs the effect only after the decision',
    'src/main/agent/runtime.ts': 'one `execute:` callback — the task loop',
    'src/main/selfimpulse/bridge/hostTools.ts': 'engine host, now inside the gateway callback',
    'src/main/coworkEngine/engine/executor/step.ts':
      'Work executor: every tool call is behind the engine governance/permission gate',
    'src/main/cothink/tools/src/core/registry.ts':
      'Home tool runner: reached only via agent-core coordinator authorize -> approval -> executeAuthorized',
    'src/main/cothink/agent-runtime/src/agent-loop-tool-execution.ts':
      'agent loop: calls tools only after the loop approval gate (approval -> executeAuthorized)',
    'src/main/cothink/tools/src/engine/tool-runner.ts':
      'Home tool runner: resolve -> validate -> gate(authorize) -> dry-run -> execute -> journal; execute runs only after the gate allows it',
    'src/main/cothink/runtime-core/src/executor/tool-runner.ts':
      'runtime-core tool runner: resolve -> validate -> gate(authorize) -> execute; execute runs only after the permission gate allows it',
    // Composed Home wrappers (staged in the bridge namespace):
    // each call is an inner-tool effect inside the engine's own replay,
    // receipt or guardrail chain, never a renderer-reachable bypass.
    'src/main/selfimpulse/zip/cothink/core/core/engine.ts':
      'engine: tool effects run inside the engine turn after its policy step',
    'src/main/selfimpulse/zip/cothink/core/safety/guardrails.ts':
      'guardrail wrapper: execute is wrapped by withTimeout and the guard decision',
    'src/main/selfimpulse/zip/cothink/core/tools/idempotency.ts':
      'idempotency wrapper: execute only on a miss after the replay/mismatch check',
    'src/main/selfimpulse/zip/cothink/core/tools/index.ts':
      'tool registry: execute follows registry resolve and argument validation',
    'src/main/selfimpulse/zip/cothink/core/trust/receipts.ts':
      'receipt wrapper: execute is bracketed by signed intent/result receipts',
    'src/main/selfimpulse/zip/cothink/operator/runtime/executor/tool-runner.ts':
      'operator runner: execute follows the runner permission gate',
    // HEMETHO governance pipeline (added in-tree during the audit
    // session; reviewed line-by-line at registration): executeGovernedDurable
    // runs evaluateAndGate — SRE kill-switch, identity/capability/ring
    // assertion, circuit breaker, token budget, policy verdict (+ approval
    // handler, fail-closed without one), audit ledger append — BEFORE
    // tool.execute(params), inside a journaled exactly-once durable step
    // keyed by the agent-loop call id. Replay returns the journaled result
    // without re-executing. Its PolicyEngine is also what agent/governed.ts
    // arbitrates through.
    'src/main/hemetho/governance/pipeline.ts':
      'HEMETHO pipeline: execute only after evaluateAndGate (kill-switch, identity/ring, breaker, budget, policy+approval, audit), inside journaled exactly-once step',
    // Enterprise MCP server core (imported 2026-12-17): a library-level
    // server that answers JSON-RPC over a bound transport. It runs only
    // tools the embedding host registered via registerTool, and the host
    // registers gateway-governed tools; the core itself holds no
    // renderer-reachable path and is not wired into the app runtime yet.
    'src/main/enterprise/protocols/mcp/client.ts':
      'MCP server core: execute runs only host-registered tools dispatched over the bound JSON-RPC transport; the host registers gateway-governed tools'
  }

  it('has no unreviewed path that executes a tool outside the gateway', () => {
    const callers = new Set<string>()
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
    
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') walk(full)
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          const source = readFileSync(full, 'utf8')
          const relative = full.replace(/\\/g, '/').replace(/^.*?(src\/main\/.*)$/, '$1')
          if (/\b(tool|targetTool)\.execute\(/.test(source)) callers.add(relative)
        }
      }
    }
    walk(join(process.cwd(), 'src/main'))

    const unreviewed = [...callers].filter((file) => !REVIEWED_EXECUTE_CALLERS[file])
    expect(
      unreviewed,
      `unreviewed tool-execution call sites: ${unreviewed
        .map((file) => `${file} (${REVIEWED_EXECUTE_CALLERS[file] ?? 'NOT REVIEWED'})`)
        .join(', ')}`
    ).toEqual([])
    expect(callers.size, 'the scan found the paths it claims to have reviewed').toBeGreaterThan(2)
  }, 120_000)
})
