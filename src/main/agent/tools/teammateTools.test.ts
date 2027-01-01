import { describe, it, expect, vi, afterAll } from 'vitest'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * Integration coverage for the teammate + workforce agent tools against the
 * REAL services, wired through vi.mock('../../services/agentSystems') with
 * temp-root instances (the shared wiring module pattern). The credential
 * proxy fetch path runs against a real loopback HTTP server so the test
 * proves the secret is injected server-side and never echoed back.
 */
vi.mock('../../services/agentSystems', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-systems-tools-'))
  const { TeammateService } = await import('../../services/teammateProfile')
  const { TeammateRoutines } = await import('../../services/teammateRoutines')
  const { GoalGraph } = await import('../../services/goalGraph')
  const { WakeQueue } = await import('../../services/wakeQueue')
  const { CredentialProxy } = await import('../../services/credentialProxy')
  const { AgentIam } = await import('../../services/agentIam')
  const { PolicyGateway } = await import('../../services/policyGateway')
  const { ToolTrustRegistry } = await import('../../services/toolTrust')
  const { StepJournal } = await import('../../services/stepJournal')
  const { RunControl } = await import('../../services/runControl')
  const { BudgetIncidentService } = await import('../../services/budgetIncidents')
  const dir = (name: string): string => path.join(root, name)
  const wakeQueue = new WakeQueue({ rootDir: dir('wake-queue') })
  return {
    teammateService: new TeammateService({ rootDir: dir('teammates') }),
    teammateRoutines: new TeammateRoutines({ rootDir: dir('teammate-routines') }),
    goalGraph: new GoalGraph({ rootDir: dir('goal-graph') }),
    wakeQueue,
    budgetIncidents: new BudgetIncidentService({ wakeQueue, rootDir: dir('wake-queue') }),
    credentialProxy: new CredentialProxy(),
    agentIam: new AgentIam({ rootDir: dir('agent-iam') }),
    policyGateway: new PolicyGateway({ defaultAction: 'allow' }),
    toolTrust: new ToolTrustRegistry({ rootDir: dir('tool-trust') }),
    stepJournal: new StepJournal({ rootDir: dir('step-journal') }),
    runControl: new RunControl({ rootDir: dir('run-control') })
  }
})

import { teammateTool, teammateRoutineTool } from './teammateTools'
import {
  goalGraphTool,
  runJournalTool,
  wakeQueueTool,
  credentialProxyTool
} from './workforceTools'
import type { ToolContext } from './types'

const ctx = {
  task: { id: 'test_task_1' },
  workspace: 'C:/temp',
  roots: ['C:/temp'],
  allowShell: false,
  actor: 'primary'
} as unknown as ToolContext

let teammateId = ''
let goalId = ''
let projectId = ''

describe('teammate tool', () => {
  it('creates a primary teammate and remembers/recalls facts', async () => {
    const created = await teammateTool.execute(
      { action: 'create', name: 'Scout', job: 'research supplier leads', isPrimary: true },
      ctx
    )
    expect(created.content).toContain('created')
    const list = await teammateTool.execute({ action: 'list' }, ctx)
    expect(list.content).toContain('Scout')
    expect(list.content).toContain('[primary]')
    teammateId = /creates|\(.+\)/.test(list.content) ? '' : ''
    // resolve the id through recall of the primary via digest path: use list output parse
    const match = list.content.match(/\(([a-z0-9_-]+)\)/i)
    teammateId = match?.[1] ?? ''
    expect(teammateId).toBeTruthy()

    const remembered = await teammateTool.execute(
      { action: 'remember', teammateId, kind: 'rule', text: 'Never send external messages without approval' },
      ctx
    )
    expect(remembered.content).toContain('Remembered')

    const shared = await teammateTool.execute(
      { action: 'remember', teammateId: null, kind: 'fact', text: 'The person lives in Lisbon' },
      ctx
    )
    expect(shared.content).toContain('shared')

    const recalled = await teammateTool.execute({ action: 'recall', teammateId }, ctx)
    expect(recalled.content).toContain('Never send external messages')
    expect(recalled.content).toContain('Lisbon')

    const digest = await teammateTool.execute({ action: 'digest', teammateId }, ctx)
    expect(digest.content).toContain('Never send external messages')
  })
})

describe('teammate_routine tool', () => {
  it('teaches a skill draft to disk and fires a due routine', async () => {
    const taught = await teammateRoutineTool.execute(
      {
        action: 'teach_and_routine',
        teammateId,
        name: 'Morning inbox sweep',
        steps: [
          { action: 'List unread mail', tool: 'mail_list' },
          { action: 'Draft replies for urgent threads' }
        ],
        when: 'sorting the morning inbox',
        trigger: { kind: 'schedule', cron: '* * * * *', timezone: 'UTC' }
      },
      ctx
    )
    expect(taught.content).toContain('Skill')
    const pathMatch = taught.content.match(/saved at (.+);/)
    expect(pathMatch).toBeTruthy()
    expect(existsSync(pathMatch?.[1] ?? '')).toBe(true)

    const due = await teammateRoutineTool.execute({ action: 'due_now' }, ctx)
    expect(due.content).toContain('Morning inbox sweep')
  })

  it('hands work between teammates and tracks approvals', async () => {
    const primary = await teammateTool.execute({ action: 'primary' }, ctx)
    expect(primary.content).toContain('Scout')

    const approval = await teammateRoutineTool.execute(
      {
        action: 'request_approval',
        teammateId,
        subject: 'send supplier email',
        detail: 'Send the quote request to three suppliers',
        unattended: true
      },
      ctx
    )
    expect(approval.content).toContain('Approval')
    const idMatch = approval.content.match(/Approval ([a-z0-9_-]+)/i)
    expect(idMatch?.[1]).toBeTruthy()
    const decided = await teammateRoutineTool.execute(
      { action: 'decide_approval', id: idMatch?.[1] ?? '', decision: 'denied', decidedBy: 'test-owner' },
      ctx
    )
    expect(decided.content).toContain('denied')
  })
})

describe('goal_graph tool', () => {
  it('builds goal ancestry and enforces single-holder checkout', async () => {
    const goal = await goalGraphTool.execute({ action: 'create_goal', title: 'Win the spring launch' }, ctx)
    expect(goal.content).toContain('created')
    goalId = goal.content.match(/\(([a-z0-9_-]+)\)/)?.[1] ?? ''
    expect(goalId).toBeTruthy()

    const project = await goalGraphTool.execute(
      { action: 'create_project', title: 'Launch site', goalId },
      ctx
    )
    projectId = project.content.match(/\(([a-z0-9_-]+)\)/)?.[1] ?? ''
    expect(projectId).toBeTruthy()

    await goalGraphTool.execute(
      { action: 'link_task', taskId: 'task-42', projectId },
      ctx
    )
    const ancestry = await goalGraphTool.execute({ action: 'ancestry', taskId: 'task-42' }, ctx)
    expect(ancestry.content).toContain('Win the spring launch')
    expect(ancestry.content).toContain('Launch site')

    const first = await goalGraphTool.execute(
      { action: 'checkout', taskId: 'task-42', holderId: 'agent-a', ttlSec: 120 },
      ctx
    )
    expect(first.content).toContain('epoch 1')

    const second = await goalGraphTool.execute(
      { action: 'checkout', taskId: 'task-42', holderId: 'agent-b', ttlSec: 120 },
      ctx
    )
    expect(second.content).toMatch(/held|Lease|agent-a/i)
    expect(second.isError ?? /epoch/.test(second.content)).toBeTruthy()
  })
})

describe('wake_queue + run_journal tools', () => {
  it('coalesces duplicate wakes and tracks budgets', async () => {
    await wakeQueueTool.execute(
      { action: 'enqueue', agentId: 'scout-agent', reason: 'assignment', taskId: 'task-42' },
      ctx
    )
    const again = await wakeQueueTool.execute(
      { action: 'enqueue', agentId: 'scout-agent', reason: 'assignment', taskId: 'task-42' },
      ctx
    )
    expect(again.content).toContain('coalesced')

    await wakeQueueTool.execute(
      { action: 'set_budget', scopeKind: 'agent', scopeId: 'scout-agent', limitUsd: 10 },
      ctx
    )
    const spend = await wakeQueueTool.execute(
      { action: 'record_spend', scopeKind: 'agent', scopeId: 'scout-agent', usd: 9 },
      ctx
    )
    expect(spend.content).toContain('warning')
  })

  it('registers runs and records failures', async () => {
    const reg = await runJournalTool.execute({ action: 'run_register', taskId: 'task-42', runId: 'run-1' }, ctx)
    expect(reg.content).toContain('registered')
    const fail = await runJournalTool.execute({ action: 'run_record_failure', runId: 'run-1' }, ctx)
    expect(fail.content).toContain('retry')
  })
})

describe('credential_proxy tool', () => {
  let server: Server
  let port = 0
  let seenAuth = ''

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()))
  })

  it('injects server-side on fetch and never echoes the secret', async () => {
    server = createServer((req, res) => {
      seenAuth = String(req.headers.authorization ?? '')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port

    const secret = 'test-secret-value-12345'
    const registered = await credentialProxyTool.execute(
      {
        action: 'register',
        ref: 'weather-api',
        label: 'Weather API',
        headerName: 'Authorization',
        scopes: ['agent:primary'],
        allowedHosts: ['127.0.0.1'],
        secretValue: secret
      },
      ctx
    )
    expect(registered.content).not.toContain(secret)

    const denied = await credentialProxyTool.execute(
      {
        action: 'fetch',
        ref: 'weather-api',
        principal: 'agent:intruder',
        url: `http://127.0.0.1:${port}/data`
      },
      ctx
    )
    expect(denied.content).not.toContain('HTTP 200')
    expect(seenAuth).toBe('')

    const fetched = await credentialProxyTool.execute(
      {
        action: 'fetch',
        ref: 'weather-api',
        principal: 'agent:primary',
        url: `http://127.0.0.1:${port}/data`
      },
      ctx
    )
    expect(fetched.content).toContain('HTTP 200')
    expect(fetched.content).not.toContain(secret)
    expect(seenAuth).toBe(`Bearer ${secret}`)
  })
})
