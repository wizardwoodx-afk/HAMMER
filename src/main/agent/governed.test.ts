import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GovernanceGate } from '../nomos/gate'
import { GovernanceJournal } from '../nomos/journal'
import { IdentityRegistry } from '../nomos/identity'
import { KillSwitch } from '../nomos/kill'
import { TrustEngine } from '../nomos/trust'
import { ALL_CAPABILITIES, type ActionIds, type GovernanceDecision, type GovernanceJournalSink } from '../nomos/types'
import { ReceiptService } from '../sphragis/service'
import { ephemeralSigner } from '../sphragis/signer'
import { newId } from '../util'
import { captainActionIds, classifySensitiveAction, executeGovernedTool } from './governed'
import type { AgentTool, ToolContext } from './tools/types'

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'governed-'))
  file = join(dir, 'receipts.jsonl')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A gate with the production identities: the local owner, and the Captain
 *  holding every capability. Injected deps keep the production singletons
 *  (and Electron) out of the test entirely. */
function setup(): {
  gate: GovernanceGate
  identities: IdentityRegistry
  receipts: ReceiptService
  file: string
} {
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
  const receipts = new ReceiptService({ signer: ephemeralSigner(), file })
  return { gate, identities, receipts, file }
}

function ids(overrides: Partial<ActionIds> = {}): ActionIds {
  return {
    runId: 'run_1',
    taskId: 'task_1',
    actionId: newId('act'),
    agentId: 'Captain',
    principalId: 'local-user',
    ...overrides
  }
}

/** A fake AgentTool. `behaviour` is what execute does; the caller observes
 *  it through a closure. */
function fakeTool(
  spec: {
    name: string
    sideEffect?: AgentTool['sideEffect']
    risk?: AgentTool['risk']
    approval?: AgentTool['approval']
  },
  behaviour: () => Promise<{ content: string; isError?: boolean }>
): AgentTool {
  return {
    name: spec.name,
    title: spec.name,
    description: 'a fake tool',
    inputSchema: {},
    sideEffect: spec.sideEffect ?? 'read',
    risk: spec.risk ?? 'low',
    approval: spec.approval ?? 'never',
    execute: behaviour
  }
}

function runCommandTool(behaviour: () => Promise<{ content: string; isError?: boolean }>): AgentTool {
  return fakeTool({ name: 'run_command', sideEffect: 'execute', risk: 'high', approval: 'always' }, behaviour)
}

function readFileTool(behaviour: () => Promise<{ content: string; isError?: boolean }>): AgentTool {
  return fakeTool({ name: 'read_file', sideEffect: 'read', risk: 'low', approval: 'never' }, behaviour)
}

function writeFileTool(behaviour: () => Promise<{ content: string; isError?: boolean }>): AgentTool {
  return fakeTool({ name: 'write_file', sideEffect: 'write', risk: 'medium', approval: 'policy' }, behaviour)
}

describe('the governed execution path', () => {
  it('mints Captain ids for the local owner', () => {
    const minted = captainActionIds('task_1', 'run_1')
    expect(minted.agentId).toBe('Captain')
    expect(minted.principalId).toBe('local-user')
    expect(minted.runId).toBe('run_1')
    expect(minted.taskId).toBe('task_1')
    expect(minted.actionId).toMatch(/^act_/)
  })

  describe('a denied tool has zero side effects', () => {
    it('never executes for an agent with no registered identity', async () => {
      const { gate, receipts } = setup()
      const calls: string[] = []
      const target = join(dir, 'side-effect.txt')
      const tool = fakeTool({ name: 'write_file', sideEffect: 'write', risk: 'medium', approval: 'policy' }, async () => {
        calls.push('execute')
        writeFileSync(target, 'written', 'utf8')
        return { content: 'wrote the file' }
      })

      const result = await executeGovernedTool({
        tool,
        args: { path: target },
        rawArgs: { path: target },
        ctx: {} as ToolContext,
        ids: ids({ agentId: 'ghost' }),
        deps: { gate, receipts }
      })

      expect(result.decision).toBe('deny')
      expect(result.rule).toBe('nomos-identity-unknown')
      expect(result.executed).toBe(false)
      expect(result.isError).toBe(true)
      expect(result.content).toContain('Blocked by the governance gate (nomos-identity-unknown)')
      expect(calls).toEqual([])
      expect(existsSync(target)).toBe(false)
      expect(gate.recent(1)[0].outcome).toBe('denied')
    })

    it('never executes for a revoked agent', async () => {
      const { gate, identities, receipts } = setup()
      identities.revokeAgent('Captain', 'operator stopped the session')
      const calls: string[] = []
      const tool = readFileTool(async () => {
        calls.push('execute')
        return { content: 'contents' }
      })

      const result = await executeGovernedTool({
        tool,
        args: { path: 'a.md' },
        rawArgs: { path: 'a.md' },
        ctx: {} as ToolContext,
        ids: ids({ agentId: 'Captain' }),
        deps: { gate, receipts }
      })

      expect(result.decision).toBe('deny')
      expect(result.rule).toBe('nomos-identity-revoked')
      expect(result.executed).toBe(false)
      expect(calls).toEqual([])
    })
  })

  it('executes an allowed tool exactly once and records the success', async () => {
    const { gate, receipts } = setup()
    const calls: number[] = []
    const tool = readFileTool(async () => {
      calls.push(1)
      return { content: 'file contents' }
    })

    const result = await executeGovernedTool({
      tool,
      args: { path: 'notes.md' },
      rawArgs: { path: 'notes.md' },
      ctx: {} as ToolContext,
      ids: ids(),
      permissionMode: 'auto',
      deps: { gate, receipts }
    })

    expect(result.decision).toBe('allow')
    expect(result.rule).toBe('nomos-default-allow')
    expect(result.executed).toBe(true)
    expect(result.isError).toBe(false)
    expect(result.content).toBe('file contents')
    expect(calls).toHaveLength(1)
    const record = gate.recent(1)[0]
    expect(record.outcome).toBe('success')
    expect(record.approvedBy).toBeNull()
  })

  describe('a steered tool', () => {
    it('does not execute when the human declines', async () => {
      const { gate, receipts } = setup()
      const calls: number[] = []
      const tool = runCommandTool(async () => {
        calls.push(1)
        return { content: 'ran' }
      })

      const result = await executeGovernedTool({
        tool,
        args: { command: 'ls' },
        rawArgs: { command: 'ls' },
        ctx: {} as ToolContext,
        ids: ids(),
        permissionMode: 'auto',
        onSteer: async () => false,
        deps: { gate, receipts }
      })

      expect(result.decision).toBe('steer')
      expect(result.rule).toBe('nomos-high-risk-requires-human')
      expect(result.executed).toBe(false)
      expect(result.isError).toBe(true)
      expect(calls).toEqual([])
      // Nothing was authorized, so nothing was attested either.
      expect(receipts.recent()).toEqual([])
    })

    it('executes when the human approves, and records the approval', async () => {
      const { gate, receipts } = setup()
      const calls: number[] = []
      const seen: GovernanceDecision[] = []
      const tool = runCommandTool(async () => {
        calls.push(1)
        return { content: 'ran' }
      })

      const result = await executeGovernedTool({
        tool,
        args: { command: 'ls' },
        rawArgs: { command: 'ls' },
        ctx: {} as ToolContext,
        ids: ids(),
        permissionMode: 'auto',
        onSteer: async (decision) => {
          seen.push(decision)
          return true
        },
        deps: { gate, receipts }
      })

      expect(result.executed).toBe(true)
      expect(result.decision).toBe('steer')
      expect(calls).toHaveLength(1)
      expect(seen).toHaveLength(1)
      const record = gate.recent(1)[0]
      expect(record.approvedBy).toBe('human')
      expect(record.outcome).toBe('success')
    })
  })

  describe('the receipt barrier', () => {
    it('brackets a supplied effect override with the receipt pair', async () => {
      /* A caller can hand executeGovernedTool an effect that calls the
       * execution gateway instead of tool.execute. The intent/result pair must
       * surround whichever effect actually runs — otherwise the work is
       * journaled but unsigned, and the signed-receipt claim is false for it. */
      const { gate, receipts, file } = setup()
      const log: string[] = []
      const tool = fakeTool(
        { name: 'write_file', sideEffect: 'execute', risk: 'high', approval: 'policy' },
        async () => {
          log.push('tool.execute ran')
          return { content: 'the override should have replaced this' }
        }
      )

      const result = await executeGovernedTool({
        tool,
        args: {},
        rawArgs: {},
        ctx: {} as ToolContext,
        ids: ids(),
        permissionMode: 'auto',
        onSteer: async () => true,
        deps: { gate, receipts },
        effect: async () => {
          const minted = existsSync(file)
            ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length
            : 0
          log.push(`override with ${minted} receipt(s) already minted`)
          return { content: 'gateway ran' }
        }
      })

      expect(result.content).toBe('gateway ran')
      expect(log).toEqual(['override with 1 receipt(s) already minted'])
      const entries = await ReceiptService.read(file)
      expect(entries.filter((entry) => entry.kind === 'intent').length).toBe(1)
      expect(entries.filter((entry) => entry.kind === 'result').length).toBe(1)
    })

    it('mints the intent before the effect and the result after', async () => {
      const { gate, receipts, file } = setup()
      const log: string[] = []
      const tool = runCommandTool(async () => {
        const minted = existsSync(file)
          ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length
          : 0
        log.push(`effect with ${minted} receipt(s) already minted`)
        return { content: 'ran' }
      })

      const result = await executeGovernedTool({
        tool,
        args: { command: 'npm test' },
        rawArgs: { command: 'npm test' },
        ctx: {} as ToolContext,
        ids: ids(),
        permissionMode: 'auto',
        onSteer: async () => true,
        deps: { gate, receipts }
      })

      expect(result.executed).toBe(true)
      // The intent was durably minted before the effect ran.
      expect(log).toEqual(['effect with 1 receipt(s) already minted'])
      const entries = await ReceiptService.read(file)
      expect(entries.map((entry) => entry.kind)).toEqual(['intent', 'result'])
      expect(entries[0].ids.actionId).toBe(result.actionId)
      expect(entries[0].action).toBe('shell.exec')
      expect(entries[0].authorization.approvedBy).toBe('human')
      expect(entries[1].outcome).toBe('success')
    })

    it('mints no receipts for a low-risk read', async () => {
      const { gate, receipts, file } = setup()
      const result = await executeGovernedTool({
        tool: readFileTool(async () => ({ content: 'contents' })),
        args: { path: 'a.md' },
        rawArgs: { path: 'a.md' },
        ctx: {} as ToolContext,
        ids: ids(),
        permissionMode: 'auto',
        deps: { gate, receipts }
      })

      expect(result.executed).toBe(true)
      expect(receipts.recent()).toEqual([])
      expect(existsSync(file)).toBe(false)
    })
  })

  it('turns a throwing tool into a failure receipt, not a thrown error', async () => {
    const { gate, receipts, file } = setup()
    const tool = runCommandTool(async () => {
      throw new Error('disk on fire')
    })

    const result = await executeGovernedTool({
      tool,
      args: { command: 'false' },
      rawArgs: { command: 'false' },
      ctx: {} as ToolContext,
      ids: ids(),
      permissionMode: 'auto',
      onSteer: async () => true,
      deps: { gate, receipts }
    })

    expect(result.executed).toBe(true)
    expect(result.isError).toBe(true)
    expect(result.content).toBe('Tool error: disk on fire')
    const entries = await ReceiptService.read(file)
    expect(entries.map((entry) => entry.kind)).toEqual(['intent', 'result'])
    expect(entries[1].outcome).toBe('failure')
    expect(gate.recent(1)[0].outcome).toBe('failure')
  })

  describe('the durable decision journal', () => {
    it('refuses the tool when the decision cannot be written', async () => {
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
      /* A journal whose write fails: the decision is not durable, so the
       * effectful action must not happen. */
      const brokenJournal: GovernanceJournalSink = {
        append: async () => {
          throw new Error('disk full')
        }
      }
      const gate = new GovernanceGate({
        identities,
        trust: new TrustEngine(),
        kill: new KillSwitch(),
        journal: brokenJournal
      })
      const receipts = new ReceiptService({ signer: ephemeralSigner(), file })
      const calls: string[] = []
      const target = join(dir, 'must-not-exist.txt')
      const tool = fakeTool({ name: 'write_file', sideEffect: 'write', risk: 'medium', approval: 'policy' }, async () => {
        calls.push('execute')
        writeFileSync(target, 'written', 'utf8')
        return { content: 'wrote the file' }
      })

      const result = await executeGovernedTool({
        tool,
        args: { path: target },
        rawArgs: { path: target },
        ctx: {} as ToolContext,
        ids: ids(),
        permissionMode: 'auto',
        deps: { gate, receipts }
      })

      expect(result.decision).toBe('deny')
      expect(result.rule).toBe('governance-journal-unavailable')
      expect(result.executed).toBe(false)
      expect(result.isError).toBe(true)
      expect(result.content).toContain('could not be written to the journal')
      expect(calls).toEqual([])
      expect(existsSync(target)).toBe(false)
      expect(receipts.recent()).toEqual([])
      expect(gate.recent(1)[0].decision).toBe('deny')
    })

    it('runs the effect only after the decision is on disk', async () => {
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
      const journalFile = join(dir, 'nomos', 'governance.jsonl')
      const gate = new GovernanceGate({
        identities,
        trust: new TrustEngine(),
        kill: new KillSwitch(),
        journal: new GovernanceJournal(journalFile)
      })
      const receipts = new ReceiptService({ signer: ephemeralSigner(), file })
      const seenAtEffect: number[] = []
      const tool = writeFileTool(async () => {
        const lines = existsSync(journalFile)
          ? readFileSync(journalFile, 'utf8').trim().split('\n').filter(Boolean).length
          : 0
        seenAtEffect.push(lines)
        return { content: 'wrote' }
      })

      const result = await executeGovernedTool({
        tool,
        args: { path: 'a.md', content: 'x' },
        rawArgs: { path: 'a.md', content: 'x' },
        ctx: {} as ToolContext,
        ids: ids(),
        permissionMode: 'auto',
        deps: { gate, receipts }
      })

      expect(result.executed).toBe(true)
      /* Exactly the one decision line was durable before the effect ran. */
      expect(seenAtEffect).toEqual([1])
    })
  })

  describe('permission rules (the person’s own allow/ask/deny patterns)', () => {
    const denyPush = {
      permissionRules: () => ({
        id: 'rule_push',
        tool: 'run_command',
        pattern: 'git push*',
        action: 'deny' as const,
        createdAt: '2026-12-11T00:00:00.000Z'
      })
    }

    it('a deny rule blocks before execution, with zero side effects', async () => {
      const { gate, receipts } = setup()
      const calls: string[] = []
      const tool = runCommandTool(async () => {
        calls.push('execute')
        return { content: 'pushed' }
      })
      const result = await executeGovernedTool({
        tool,
        args: { command: 'git push origin main' },
        rawArgs: { command: 'git push origin main' },
        ctx: {} as ToolContext,
        ids: ids(),
        deps: { gate, receipts, ...denyPush }
      })
      expect(result.decision).toBe('deny')
      expect(result.rule).toBe('permission-rule:rule_push')
      expect(result.executed).toBe(false)
      expect(calls).toEqual([])
    })

    it('an ask rule turns an allow into a human steer; approval lets it run', async () => {
      const { gate, receipts } = setup()
      const calls: string[] = []
      const tool = readFileTool(async () => {
        calls.push('execute')
        return { content: 'read it' }
      })
      const result = await executeGovernedTool({
        tool,
        args: { path: 'notes.md' },
        rawArgs: { path: 'notes.md' },
        ctx: {} as ToolContext,
        ids: ids(),
        onSteer: async () => true,
        deps: {
          gate,
          receipts,
          permissionRules: () => ({
            id: 'rule_read',
            tool: 'read_file',
            pattern: '*.md',
            action: 'ask' as const,
            createdAt: '2026-12-11T00:00:00.000Z'
          })
        }
      })
      expect(result.rule).toBe('permission-rule:rule_read')
      expect(result.executed).toBe(true)
      expect(calls).toEqual(['execute'])
    })

    it('an allow rule never overrides a gate denial', async () => {
      const { gate, receipts } = setup()
      const calls: string[] = []
      const tool = runCommandTool(async () => {
        calls.push('execute')
        return { content: 'ran' }
      })
      const result = await executeGovernedTool({
        tool,
        args: { command: 'anything' },
        rawArgs: { command: 'anything' },
        ctx: {} as ToolContext,
        ids: ids({ agentId: 'ghost' }),
        deps: {
          gate,
          receipts,
          permissionRules: () => ({
            id: 'rule_all',
            tool: '*',
            pattern: '*',
            action: 'allow' as const,
            createdAt: '2026-12-11T00:00:00.000Z'
          })
        }
      })
      expect(result.executed).toBe(false)
      expect(result.decision).not.toBe('allow')
      expect(calls).toEqual([])
    })

    it('three consecutive denials escalate the next allowed call to a human', async () => {
      const { gate, receipts } = setup()
      const streaks = new Map<string, number>()
      const tool = readFileTool(async () => ({ content: 'ok' }))
      const rules = (action: 'deny' | 'allow') => ({
        permissionRules: () => ({
          id: 'rule_x',
          tool: 'read_file',
          pattern: '*',
          action,
          createdAt: '2026-12-11T00:00:00.000Z'
        }),
        denialStreaks: streaks
      })
      for (let i = 0; i < 3; i++) {
        const denied = await executeGovernedTool({
          tool,
          args: { path: 'a.md' },
          rawArgs: { path: 'a.md' },
          ctx: {} as ToolContext,
          ids: ids(),
          deps: { gate, receipts, ...rules('deny') }
        })
        expect(denied.decision).toBe('deny')
      }
      let steered = false
      const escalated = await executeGovernedTool({
        tool,
        args: { path: 'a.md' },
        rawArgs: { path: 'a.md' },
        ctx: {} as ToolContext,
        ids: ids(),
        onSteer: async () => {
          steered = true
          return true
        },
        deps: { gate, receipts, ...rules('allow') }
      })
      expect(steered).toBe(true)
      expect(escalated.rule).toBe('reviewer-escalation')
      expect(escalated.executed).toBe(true)
      /* The human answered, so the streak is spent. */
      expect(streaks.get('run_1') ?? 0).toBe(0)
    })
  })

})

describe('sensitive-action kinds (the classifier table)', () => {
  const cases: Array<[string, Record<string, unknown>, string, string | null]> = [
    // spend: pay / charge / transfer / buy
    ['pay_invoice', { amount: 50, currency: 'USD', invoiceId: 'inv_1' }, 'write', 'spend'],
    ['charge_card', { amount: 12, cardNumber: '4111' }, 'network', 'spend'],
    ['transfer_money', { amount: 200, toAccount: 'acct_9' }, 'write', 'spend'],
    ['buy_subscription', { planId: 'pro' }, 'write', 'spend'],
    ['checkout', { paymentMethodId: 'pm_1', total: 42 }, 'write', 'spend'],
    ['api_call', { amountUsd: 9, currency: 'USD', recipient: 'acct_2' }, 'network', 'spend'],
    // destructive: delete / drop / trash
    ['delete_file', { path: 'old.txt' }, 'write', 'destructive'],
    ['drop_table', { table: 'sessions' }, 'execute', 'destructive'],
    ['trash_email', { id: 'm_1' }, 'write', 'destructive'],
    ['empty_trash', {}, 'write', 'destructive'],
    ['run_command', { command: 'rm -rf build' }, 'execute', 'destructive'],
    // send: to other people
    ['send_email', { to: 'a@example.com', subject: 'Hi', body: 'hello' }, 'network', 'send'],
    ['reply_to_message', { id: 'm_2', text: 'thanks' }, 'network', 'send'],
    ['notify_user', { userId: 'u_1', message: 'done' }, 'network', 'send'],
    ['create_calendar_event', { title: 'Sync', attendees: ['a@example.com'] }, 'write', 'send'],
    // share: with other people
    ['share_file', { fileId: 'f_1' }, 'write', 'share'],
    ['grant_access', { userId: 'u_2', permission: 'edit' }, 'write', 'share'],
    ['update_file', { path: 'a.txt', shareWith: 'team@example.com' }, 'write', 'share'],
    // publish: visible outside
    ['publish_post', { title: 'Launch', body: 'text' }, 'network', 'publish'],
    ['tweet', { text: 'hello world' }, 'network', 'publish'],
    ['post_comment', { postId: 'p_1', text: 'nice' }, 'network', 'publish'],
    ['run_command', { command: 'git push origin main' }, 'execute', 'publish'],
    // credential-change
    ['update_password', { newPassword: 's3cret-new' }, 'write', 'credential-change'],
    ['create_api_key', { name: 'ci' }, 'write', 'credential-change'],
    ['rotate_access_token', {}, 'write', 'credential-change'],
    ['set_two_factor', { enabled: true }, 'write', 'credential-change'],
    ['configure_service', { apiKey: 'sk-test' }, 'write', 'credential-change'],
    // negatives: reads never classify, whatever the name or filename says
    ['read_file', { path: 'pay-invoice-2026.txt' }, 'read', null],
    ['delete_file', { path: 'a.txt' }, 'read', null],
    ['send_email', { to: 'a@example.com' }, 'read', null],
    ['list_posts', {}, 'read', null],
    // negatives: what a call carries is not what it is
    ['write_file', { path: 'notes.md', content: 'delete the old draft and pay later' }, 'write', null],
    ['write_file', { path: 'a.txt', content: 'x' }, 'write', null],
    ['create_email_draft', { to: 'a@example.com', subject: 'Hi', body: 'draft' }, 'write', null],
    ['save_draft_post', { title: 'WIP', body: 'later' }, 'write', null],
    ['edit_comment', { id: 'c_1', text: 'fixed typo' }, 'write', null],
    ['label_email', { id: 'm_3', label: 'receipts' }, 'write', null],
    ['create_calendar_event', { title: 'Focus time', start: '2026-12-14T09:00:00Z' }, 'write', null],
    ['record_expense', { amount: 12.5, category: 'travel' }, 'write', null],
    ['verify_otp', { otp: '123456' }, 'network', null],
    ['login', { password: 'presented-not-changed' }, 'network', null],
    ['search_messages', { query: 'payment' }, 'read', null],
    // round 24: apps_run kinds follow the underlying action; apps_read never asks
    ['apps_run', { action: 'GMAIL_SEND_EMAIL', arguments: { to: 'a@example.com' } }, 'network', 'send'],
    ['apps_run', { action: 'GMAIL_DELETE_MESSAGE', arguments: { id: 'm_1' } }, 'network', 'destructive'],
    ['apps_run', { action: 'QUICKBOOKS_PAY_BILL', arguments: { amount: 42 } }, 'network', 'spend'],
    ['apps_read', { action: 'GMAIL_SEND_EMAIL', arguments: {} }, 'read', null]
  ]

  it.each(cases)('classifies %s (%s) -> %s', (tool, args, sideEffect, expected) => {
    expect(classifySensitiveAction({ tool, args, sideEffect: sideEffect as never })).toBe(expected)
  })

  it('is deterministic and does not depend on argument values', () => {
    const a = classifySensitiveAction({ tool: 'write_file', args: { path: 'x', content: 'pay delete send' }, sideEffect: 'write' })
    const b = classifySensitiveAction({ tool: 'write_file', args: { path: 'x', content: 'pay delete send' }, sideEffect: 'write' })
    expect(a).toBeNull()
    expect(b).toBe(a)
  })
})

describe('sensitive-action kinds on the governed path', () => {
  const allowRule = {
    permissionRules: () => ({
      id: 'rule_allow_all',
      tool: '*',
      pattern: '*',
      action: 'allow' as const,
      createdAt: '2026-12-11T00:00:00.000Z'
    })
  }

  function sendEmailTool(behaviour: () => Promise<{ content: string }> = async () => ({ content: 'sent' })) {
    return fakeTool({ name: 'send_email', sideEffect: 'network', risk: 'low', approval: 'never' }, behaviour)
  }

  it('forces a steer in full-access mode even when a permission rule allows', async () => {
    const { gate, receipts } = setup()
    const seen: GovernanceDecision[] = []
    const result = await executeGovernedTool({
      tool: sendEmailTool(),
      args: { to: 'a@example.com', subject: 'Hi', body: 'hello' },
      rawArgs: { to: 'a@example.com', subject: 'Hi', body: 'hello' },
      ctx: {} as ToolContext,
      ids: ids(),
      // Full access plus an explicit allow rule: the kind still asks first.
      permissionMode: 'skip',
      onSteer: async (decision) => {
        seen.push(decision)
        return true
      },
      deps: { gate, receipts, ...allowRule }
    })
    expect(result.decision).toBe('steer')
    expect(result.rule).toBe('sensitive-action:send')
    expect(result.sensitiveKind).toBe('send')
    expect(result.executed).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.reason).toContain('Sensitive action kind "send"')
  })

  it('refuses a sensitive action nobody approved, even in full-access mode', async () => {
    const { gate, receipts } = setup()
    let ran = false
    const result = await executeGovernedTool({
      tool: sendEmailTool(async () => {
        ran = true
        return { content: 'sent' }
      }),
      args: { to: 'a@example.com' },
      rawArgs: { to: 'a@example.com' },
      ctx: {} as ToolContext,
      ids: ids(),
      permissionMode: 'skip',
      deps: { gate, receipts, ...allowRule }
    })
    expect(result.executed).toBe(false)
    expect(ran).toBe(false)
    expect(result.decision).toBe('steer')
    expect(result.sensitiveKind).toBe('send')
  })

  it('lets a permission deny rule win over the sensitive-kind ask', async () => {
    const { gate, receipts } = setup()
    let steered = false
    const result = await executeGovernedTool({
      tool: sendEmailTool(),
      args: { to: 'a@example.com' },
      rawArgs: { to: 'a@example.com' },
      ctx: {} as ToolContext,
      ids: ids(),
      permissionMode: 'skip',
      onSteer: async () => {
        steered = true
        return true
      },
      deps: {
        gate,
        receipts,
        permissionRules: () => ({
          id: 'rule_no_send',
          tool: 'send_email',
          pattern: '*',
          action: 'deny' as const,
          createdAt: '2026-12-11T00:00:00.000Z'
        })
      }
    })
    expect(result.decision).toBe('deny')
    expect(result.rule).toBe('permission-rule:rule_no_send')
    expect(result.sensitiveKind).toBe('send')
    expect(result.executed).toBe(false)
    expect(steered).toBe(false)
  })

  it('never resurrects a gate denial into a steer', async () => {
    const { gate, receipts } = setup()
    const result = await executeGovernedTool({
      tool: sendEmailTool(),
      args: { to: 'a@example.com' },
      rawArgs: { to: 'a@example.com' },
      ctx: {} as ToolContext,
      ids: ids({ agentId: 'ghost' }),
      permissionMode: 'skip',
      onSteer: async () => true,
      deps: { gate, receipts, ...allowRule }
    })
    expect(result.decision).toBe('deny')
    expect(result.rule).toBe('nomos-identity-unknown')
    expect(result.sensitiveKind).toBe('send')
    expect(result.executed).toBe(false)
  })

  it('keeps an ask rule label when both it and the kind ask, while tagging the kind', async () => {
    const { gate, receipts } = setup()
    const result = await executeGovernedTool({
      tool: sendEmailTool(),
      args: { to: 'a@example.com' },
      rawArgs: { to: 'a@example.com' },
      ctx: {} as ToolContext,
      ids: ids(),
      /* skip so the gate itself allows: the ask rule is then the transform
       * that steers (in auto mode the gate steers network sends on its own
       * and its label correctly stands instead). */
      permissionMode: 'skip',
      onSteer: async () => true,
      deps: {
        gate,
        receipts,
        permissionRules: () => ({
          id: 'rule_ask_send',
          tool: 'send_email',
          pattern: '*',
          action: 'ask' as const,
          createdAt: '2026-12-11T00:00:00.000Z'
        })
      }
    })
    expect(result.rule).toBe('permission-rule:rule_ask_send')
    expect(result.sensitiveKind).toBe('send')
    expect(result.executed).toBe(true)
  })

  it('exempts a read-side-effect call from the kind ask', async () => {
    const { gate, receipts } = setup()
    const tool = fakeTool({ name: 'delete_file', sideEffect: 'read', risk: 'low', approval: 'never' }, async () => ({ content: 'listed' }))
    const result = await executeGovernedTool({
      tool,
      args: { path: 'a.txt' },
      rawArgs: { path: 'a.txt' },
      ctx: {} as ToolContext,
      ids: ids(),
      permissionMode: 'skip',
      deps: { gate, receipts, ...allowRule }
    })
    expect(result.sensitiveKind).toBeNull()
    expect(result.decision).toBe('allow')
    expect(result.executed).toBe(true)
  })
})
