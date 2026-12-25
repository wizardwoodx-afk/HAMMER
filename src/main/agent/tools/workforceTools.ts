import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'

/**
 * Workforce mechanism tools — the agent-facing doors onto the native
 * execution/governance services wired in services/agentSystems.ts:
 *
 * - goal_graph: goals/projects hierarchy, task goal ancestry, and atomic
 *   task checkout leases (one holder, epoch, TTL) so two runners can never
 *   claim the same task.
 * - run_journal: the Durable Step Journal (hash-chained per-task record of
 *   model/tool steps with idempotency keys for replay checks) plus Run
 *   Control (retry policy, pause/resume/cancel/kill/restart-as-new).
 * - wake_queue: coalescing agent wake queue with opt-in timers, and the
 *   spend-budget ledger (warning at 80%, hard pause at 100% per scope).
 * - tool_trust: descriptor scanning (hidden instructions, credential
 *   exfiltration, typosquatting), rug-pull drift checks, trust scores,
 *   and a read-only Policy Gateway verdict check.
 * - credential_proxy: placeholder credentials whose real values never
 *   enter model context. register/list/revoke manage metadata; fetch
 *   performs the HTTP request in the main process with the credential
 *   injected server-side and returns only the response.
 * - agent_iam: per-agent service principals, roles/bindings/restrictions
 *   (fail-closed authorization), and the sandbox denial -> grant workflow.
 *
 * Services are imported lazily inside execute() from the shared wiring
 * module to keep this registry out of startup import cycles.
 */

const OutcomeCriterion = z.object({
  id: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(1000),
  kind: z.enum(['test', 'file-exists', 'command', 'manual']),
  target: z.string().max(1000).optional().describe('File path (file-exists) or command line (command/test).'),
  expected: z.string().max(1000).optional().describe('Output the command/test must contain to pass.')
})

export const goalGraphTool = defineTool({
  name: 'goal_graph',
  title: 'Goal Graph & Task Leases',
  description:
    'Goals, projects, task ancestry, and atomic task checkout leases. Actions: create_goal/create_project (a goal may carry a definition of done: outcomeCriteria each checked by test/command, file-exists, or manual review — never by the worker\'s own claim — plus definitionOfDone text and maxContinuations for failed verifications), get_goal/set_outcome_criteria, set_goal_status/set_project_budget, link_task (task -> project/goal/parent), ancestry (the goal chain behind a task), checkout/renew/release/lease (exclusive single-holder claim with epoch + TTL), sweep_expired. Use checkout before working a shared task so no second runner takes it.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('create_goal'),
      title: z.string().trim().min(1).max(300),
      parentGoalId: z.string().max(200).optional(),
      outcomeCriteria: z.array(OutcomeCriterion).max(50).optional(),
      definitionOfDone: z.string().max(4000).optional(),
      maxContinuations: z.number().int().min(0).max(10000).optional()
    }),
    z.object({ action: z.literal('get_goal'), id: z.string().min(1) }),
    z.object({
      action: z.literal('set_outcome_criteria'),
      id: z.string().min(1),
      outcomeCriteria: z.array(OutcomeCriterion).max(50).describe('Replacement criteria; an empty list clears the definition of done.')
    }),
    z.object({
      action: z.literal('create_project'),
      title: z.string().trim().min(1).max(300),
      goalId: z.string().max(200).optional(),
      lifetimeBudgetUsd: z.number().nonnegative().optional()
    }),
    z.object({
      action: z.literal('set_goal_status'),
      id: z.string().min(1),
      status: z.enum(['active', 'achieved', 'abandoned'])
    }),
    z.object({
      action: z.literal('set_project_budget'),
      id: z.string().min(1),
      lifetimeBudgetUsd: z.number().nonnegative().optional()
    }),
    z.object({
      action: z.literal('link_task'),
      taskId: z.string().min(1),
      projectId: z.string().max(200).optional(),
      goalId: z.string().max(200).optional(),
      parentTaskId: z.string().max(200).optional()
    }),
    z.object({ action: z.literal('ancestry'), taskId: z.string().min(1) }),
    z.object({
      action: z.literal('checkout'),
      taskId: z.string().min(1),
      holderId: z.string().min(1),
      ttlSec: z.number().int().min(5).max(86400).optional()
    }),
    z.object({
      action: z.literal('renew'),
      taskId: z.string().min(1),
      holderId: z.string().min(1),
      ttlSec: z.number().int().min(5).max(86400).optional()
    }),
    z.object({
      action: z.literal('release'),
      taskId: z.string().min(1),
      holderId: z.string().min(1)
    }),
    z.object({ action: z.literal('lease'), taskId: z.string().min(1) }),
    z.object({ action: z.literal('sweep_expired') })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { goalGraph } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'create_goal': {
          const g = await goalGraph.createGoal({
            title: args.title,
            ...(args.parentGoalId ? { parentGoalId: args.parentGoalId } : {}),
            ...(args.outcomeCriteria ? { outcomeCriteria: args.outcomeCriteria } : {}),
            ...(args.definitionOfDone ? { definitionOfDone: args.definitionOfDone } : {}),
            ...(args.maxContinuations !== undefined ? { maxContinuations: args.maxContinuations } : {})
          })
          return {
            content:
              `Goal "${g.title}" created (${g.id}).` +
              `${g.outcomeCriteria?.length ? ` Definition of done: ${g.outcomeCriteria.length} criterion/criteria — verified independently via outcome_verify.` : ''}` +
              `${g.maxContinuations !== undefined ? ` Continuation cap: ${g.maxContinuations}.` : ''}`
          }
        }
        case 'get_goal': {
          const g = await goalGraph.getGoal(args.id)
          if (!g) return { content: `No goal with id "${args.id}".` }
          return {
            content: [
              `Goal "${g.title}" (${g.id}) — status ${g.status}${g.parentGoalId ? `, parent ${g.parentGoalId}` : ''}.`,
              ...(g.definitionOfDone ? [`Definition of done: ${g.definitionOfDone}`] : []),
              ...(g.outcomeCriteria?.length
                ? g.outcomeCriteria.map(
                    (c) => `- [${c.kind}] ${c.id}: ${c.description}${c.target ? ` (${c.target})` : ''}${c.expected ? ` must output: ${c.expected}` : ''}`
                  )
                : ['No outcome criteria set yet.']),
              ...(g.maxContinuations !== undefined ? [`Max continuations after failed verification: ${g.maxContinuations}.`] : [])
            ].join('\n')
          }
        }
        case 'set_outcome_criteria': {
          const g = await goalGraph.setOutcomeCriteria(args.id, args.outcomeCriteria)
          return {
            content: g.outcomeCriteria?.length
              ? `Definition of done for "${g.title}": ${g.outcomeCriteria.length} criterion/criteria set.`
              : `Definition of done for "${g.title}" cleared.`
          }
        }
        case 'create_project': {
          const p = await goalGraph.createProject({
            title: args.title,
            ...(args.goalId ? { goalId: args.goalId } : {}),
            ...(args.lifetimeBudgetUsd !== undefined ? { lifetimeBudgetUsd: args.lifetimeBudgetUsd } : {})
          })
          return { content: `Project "${p.title}" created (${p.id}).` }
        }
        case 'set_goal_status': {
          const g = await goalGraph.setGoalStatus(args.id, args.status)
          return { content: `Goal "${g.title}" is now ${g.status}.` }
        }
        case 'set_project_budget': {
          const p = await goalGraph.setProjectBudget(
            args.id,
            args.lifetimeBudgetUsd !== undefined ? args.lifetimeBudgetUsd : undefined
          )
          return { content: `Project "${p.title}" lifetime budget: ${p.lifetimeBudgetUsd ?? 'none'}.` }
        }
        case 'link_task': {
          await goalGraph.linkTask({
            taskId: args.taskId,
            ...(args.projectId ? { projectId: args.projectId } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            ...(args.parentTaskId ? { parentTaskId: args.parentTaskId } : {})
          })
          return { content: `Task ${args.taskId} linked.` }
        }
        case 'ancestry': {
          const a = await goalGraph.goalAncestry(args.taskId)
          const chain = a.chain.map((g) => g.title).join(' -> ')
          return {
            content:
              `Task ${args.taskId}: goal=${a.goal?.title ?? 'none'} project=${a.project?.title ?? 'none'}` +
              `${a.parentTaskId ? ` parentTask=${a.parentTaskId}` : ''}\nGoal chain: ${chain || '(none)'}`
          }
        }
        case 'checkout': {
          const lease = await goalGraph.checkout(args.taskId, args.holderId, (args.ttlSec ?? 300) * 1000)
          return { content: `Checked out ${args.taskId} (epoch ${lease.epoch}, expires ${lease.expiresAt}).` }
        }
        case 'renew': {
          const lease = await goalGraph.renew(args.taskId, args.holderId, (args.ttlSec ?? 300) * 1000)
          return { content: `Lease renewed (epoch ${lease.epoch}, expires ${lease.expiresAt}).` }
        }
        case 'release': {
          const lease = await goalGraph.release(args.taskId, args.holderId)
          return { content: `Lease released for ${args.taskId} (was epoch ${lease.epoch}).` }
        }
        case 'lease': {
          const lease = await goalGraph.lease(args.taskId)
          return {
            content: lease
              ? `Live lease: holder=${lease.holderId} epoch=${lease.epoch} expires=${lease.expiresAt}`
              : 'No live lease on this task.'
          }
        }
        case 'sweep_expired': {
          const n = await goalGraph.sweepExpired()
          return { content: `Expired ${n} stale lease(s).` }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'create_goal':
        return `Create goal "${args.title}"`
      case 'create_project':
        return `Create project "${args.title}"`
      case 'checkout':
        return `Check out task ${args.taskId} for ${args.holderId}`
      case 'release':
        return `Release task ${args.taskId}`
      default:
        return `Goal graph ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const runJournalTool = defineTool({
  name: 'run_journal',
  title: 'Run Journal & Control',
  description:
    'The Durable Step Journal (hash-chained record of every tool/model step per task, with idempotency keys) and Run Control (retry policy, pause/resume/cancel/kill/restart). Actions: journal_list, journal_verify (chain integrity), journal_export (newest records plus the whole-chain verdict — truncation never hides an earlier break), replay_lookup (has this idempotency key already completed?), run_register/run_status/run_pause/run_resume/run_cancel/run_kill/run_complete/run_fail/run_record_failure/run_restart/run_list_by_task.',
  schema: z.discriminatedUnion('action', [
    z.object({ action: z.literal('journal_list'), taskId: z.string().min(1), limit: z.number().int().min(1).max(500).optional() }),
    z.object({ action: z.literal('journal_verify'), taskId: z.string().min(1) }),
    z.object({
      action: z.literal('journal_export'),
      taskId: z.string().min(1),
      limit: z.number().int().min(1).max(1000).optional()
    }),
    z.object({
      action: z.literal('replay_lookup'),
      taskId: z.string().min(1),
      idempotencyKey: z.string().min(1)
    }),
    z.object({ action: z.literal('run_register'), taskId: z.string().min(1), runId: z.string().min(1) }),
    z.object({ action: z.literal('run_status'), runId: z.string().min(1) }),
    z.object({ action: z.literal('run_pause'), runId: z.string().min(1), reason: z.string().max(500).optional() }),
    z.object({ action: z.literal('run_resume'), runId: z.string().min(1) }),
    z.object({ action: z.literal('run_cancel'), runId: z.string().min(1), reason: z.string().max(500).optional() }),
    z.object({ action: z.literal('run_kill'), runId: z.string().min(1), reason: z.string().max(500).optional() }),
    z.object({ action: z.literal('run_complete'), runId: z.string().min(1) }),
    z.object({ action: z.literal('run_fail'), runId: z.string().min(1), reason: z.string().max(500).optional() }),
    z.object({ action: z.literal('run_record_failure'), runId: z.string().min(1) }),
    z.object({
      action: z.literal('run_restart'),
      runId: z.string().min(1),
      newRunId: z.string().min(1)
    }),
    z.object({ action: z.literal('run_list_by_task'), taskId: z.string().min(1) })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { stepJournal, runControl } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'journal_list': {
          const steps = await stepJournal.list(args.taskId)
          const shown = args.limit ? steps.slice(-args.limit) : steps
          if (!shown.length) return { content: 'No journal steps recorded for this task yet.' }
          return {
            content: shown
              .map((s) => `#${s.seq} [${s.kind}/${s.status}] ${s.name}${s.idempotencyKey ? ` key=${s.idempotencyKey.slice(0, 12)}…` : ''}`)
              .join('\n')
          }
        }
        case 'journal_verify': {
          const v = await stepJournal.verifyChain(args.taskId)
          return {
            content: v.ok
              ? `Journal chain valid (${v.count} records).`
              : `Journal chain BROKEN at seq ${v.brokenAt ?? '?'} (${v.count} records scanned).`
          }
        }
        case 'journal_export': {
          const exported = await stepJournal.exportVerified(args.taskId, args.limit ?? 200)
          const lines = exported.records.map(
            (s) => `#${s.seq} [${s.kind}/${s.status}] ${s.name} at ${s.startedAt} hash=${s.hash.slice(0, 12)}…`
          )
          return {
            content: [
              `Journal export for ${exported.taskId}: ${exported.count} record(s) total, chain ${exported.verified ? 'VERIFIED over the whole journal' : `BROKEN at seq ${exported.brokenAt ?? '?'}`}, showing newest ${exported.records.length}.`,
              ...lines
            ].join('\n')
          }
        }
        case 'replay_lookup': {
          const hit = await stepJournal.lookup(args.taskId, args.idempotencyKey)
          return {
            content: hit
              ? `Completed step exists: #${hit.seq} ${hit.kind} "${hit.name}" at ${hit.endedAt ?? hit.startedAt}. Replaying would return its recorded result instead of re-running.`
              : 'No completed step with this idempotency key. The step would run fresh.'
          }
        }
        case 'run_register': {
          const h = runControl.register(args.taskId, args.runId)
          return { content: `Run ${h.runId} registered (task ${h.taskId}, status ${h.status}).` }
        }
        case 'run_status': {
          const h = runControl.get(args.runId)
          return {
            content: h
              ? `Run ${h.runId}: status=${h.status} attempts=${h.attempts} task=${h.taskId}${h.reason ? ` reason=${h.reason}` : ''}`
              : 'Unknown run id.'
          }
        }
        case 'run_pause': {
          const h = runControl.pause(args.runId, args.reason)
          return { content: `Run ${h.runId} paused.` }
        }
        case 'run_resume': {
          const h = runControl.resume(args.runId)
          return { content: `Run ${h.runId} resumed (attempts reset).` }
        }
        case 'run_cancel': {
          const h = runControl.cancel(args.runId, args.reason)
          return { content: `Run ${h.runId} cancelled gracefully; its progress stays recorded.` }
        }
        case 'run_kill': {
          const h = runControl.kill(args.runId, args.reason)
          return { content: `Run ${h.runId} killed (forceful; consistency not guaranteed).` }
        }
        case 'run_complete': {
          const h = runControl.complete(args.runId)
          return { content: `Run ${h.runId} completed.` }
        }
        case 'run_fail': {
          const h = runControl.fail(args.runId, args.reason)
          return { content: `Run ${h.runId} marked failed.` }
        }
        case 'run_record_failure': {
          const r = runControl.recordFailure(args.runId)
          return {
            content:
              r.action === 'retry'
                ? `Failure ${r.handle.attempts} recorded; retry in ${r.delayMs}ms.`
                : `Failure ${r.handle.attempts} recorded; retries exhausted -> run ${r.action === 'pause' ? 'paused' : 'killed'}.`
          }
        }
        case 'run_restart': {
          const h = runControl.restartAsNew(args.runId, args.newRunId)
          return { content: `Run restarted as ${h.runId} (lineage: ${h.sourceRunId}).` }
        }
        case 'run_list_by_task': {
          const runs = runControl.listByTask(args.taskId)
          if (!runs.length) return { content: 'No runs registered for this task.' }
          return { content: runs.map((h) => `- ${h.runId} [${h.status}] attempts=${h.attempts}`).join('\n') }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Run journal ${args.action.replaceAll('_', ' ')}`
})

const BudgetScopeKind = z.enum(['company', 'agent', 'project'])
const WakeReason = z.enum(['timer', 'assignment', 'comment', 'manual', 'approval', 'routine', 'handoff'])

export const wakeQueueTool = defineTool({
  name: 'wake_queue',
  title: 'Wake Queue & Spend Budgets',
  description:
    'Agent wake queue (duplicate wakes coalesce; timers are opt-in), the spend-budget ledger, and budget incidents. Actions: enqueue/drain/peek wakes, set_timer, due_timers, set_budget, record_spend (threshold crossings are also evaluated into incidents automatically), assessment/is_paused, spend_project (what-if: would adding $X pause or warn this scope? records nothing), incidents_list/incidents_evaluate/incidents_project (warning at 80%, hard-stop at 100%, deduped per scope+month while open), incidents_resolve (named approver required; raising the limit applies through the ledger and must exceed current spend). Budgets warn at 80% and hard-pause the scope at 100% for the current UTC month; unpriced usage is counted separately, never treated as $0.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('enqueue'),
      agentId: z.string().min(1),
      reason: WakeReason,
      taskId: z.string().max(200).optional(),
      detail: z.string().max(1000).optional()
    }),
    z.object({ action: z.literal('drain'), agentId: z.string().min(1), max: z.number().int().min(1).max(100).optional() }),
    z.object({ action: z.literal('peek'), agentId: z.string().min(1) }),
    z.object({
      action: z.literal('set_timer'),
      agentId: z.string().min(1),
      intervalSec: z.number().int().min(0).max(86400).nullable().describe('Seconds between timer wakes, or null to disable.')
    }),
    z.object({ action: z.literal('due_timers') }),
    z.object({
      action: z.literal('set_budget'),
      scopeKind: BudgetScopeKind,
      scopeId: z.string().min(1),
      limitUsd: z.number().nonnegative()
    }),
    z.object({
      action: z.literal('record_spend'),
      scopeKind: BudgetScopeKind,
      scopeId: z.string().min(1),
      usd: z.number().nonnegative(),
      estimated: z.boolean().optional(),
      unpriced: z.boolean().optional(),
      tokensIn: z.number().int().nonnegative().optional(),
      tokensOut: z.number().int().nonnegative().optional()
    }),
    z.object({
      action: z.literal('assessment'),
      scopeKind: BudgetScopeKind,
      scopeId: z.string().min(1)
    }),
    z.object({
      action: z.literal('spend_project'),
      scopeKind: BudgetScopeKind,
      scopeId: z.string().min(1),
      usd: z.number().nonnegative()
    }),
    z.object({
      action: z.literal('incidents_list'),
      status: z.enum(['open', 'resolved']).optional()
    }),
    z.object({
      action: z.literal('incidents_evaluate'),
      scopeKind: BudgetScopeKind,
      scopeId: z.string().min(1)
    }),
    z.object({
      action: z.literal('incidents_project'),
      scopeKind: BudgetScopeKind,
      scopeId: z.string().min(1),
      usd: z.number().nonnegative()
    }),
    z.object({
      action: z.literal('incidents_resolve'),
      id: z.string().min(1),
      approver: z.string().trim().min(1).max(200).describe('Who is resolving, by name. Required and recorded.'),
      raiseLimitUsd: z.number().nonnegative().optional().describe('New limit to apply through the ledger. Must exceed current spend.'),
      note: z.string().max(2000).optional()
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { wakeQueue, budgetIncidents } = await import('../../services/agentSystems')
    const renderIncident = (incident: {
      id: string
      threshold: string
      scopeKind: string
      scopeId: string
      observedUsd: number
      limitUsd: number
      pct: number
      status: string
      source: string
    }): string =>
      `incident ${incident.id} [${incident.threshold}/${incident.status}] ${incident.scopeKind}:${incident.scopeId} ` +
      `spent $${incident.observedUsd.toFixed(2)} of $${incident.limitUsd.toFixed(2)} (${incident.pct.toFixed(1)}%, ${incident.source})`
    try {
      switch (args.action) {
        case 'enqueue': {
          const r = wakeQueue.enqueue({
            agentId: args.agentId,
            reason: args.reason,
            ...(args.taskId ? { taskId: args.taskId } : {}),
            ...(args.detail ? { detail: args.detail } : {})
          })
          return {
            content: r.coalesced
              ? `Wake coalesced into pending entry ${r.entry.id} (x${r.entry.coalescedCount + 1}).`
              : `Wake queued for ${args.agentId} (${args.reason}).`
          }
        }
        case 'drain': {
          const entries = wakeQueue.drain(args.agentId, args.max)
          if (!entries.length) return { content: 'No pending wakes for this agent.' }
          return { content: entries.map((e) => `- [${e.reason}] ${e.taskId ?? ''} ${e.detail ?? ''}`.trim()).join('\n') }
        }
        case 'peek': {
          const entries = wakeQueue.peek(args.agentId)
          return { content: entries.length ? `${entries.length} wake(s) pending.` : 'No pending wakes.' }
        }
        case 'set_timer': {
          wakeQueue.setTimer(args.agentId, args.intervalSec)
          return {
            content: args.intervalSec === null
              ? `Timer disabled for ${args.agentId}.`
              : `Timer set for ${args.agentId}: every ${args.intervalSec}s (opt-in).`
          }
        }
        case 'due_timers': {
          const due = wakeQueue.dueTimerAgents()
          return { content: due.length ? `Timer-due agents: ${due.join(', ')}` : 'No agent timers are due.' }
        }
        case 'set_budget': {
          wakeQueue.setBudget(args.scopeKind, args.scopeId, args.limitUsd)
          return { content: `Budget set: ${args.scopeKind}:${args.scopeId} = $${args.limitUsd}/month.` }
        }
        case 'record_spend': {
          const a = wakeQueue.recordSpend(args.scopeKind, args.scopeId, args.usd, {
            ...(args.estimated !== undefined ? { estimated: args.estimated } : {}),
            ...(args.unpriced !== undefined ? { unpriced: args.unpriced } : {}),
            ...(args.tokensIn !== undefined ? { tokensIn: args.tokensIn } : {}),
            ...(args.tokensOut !== undefined ? { tokensOut: args.tokensOut } : {})
          })
          let incidentNote = ''
          try {
            const evaluation = budgetIncidents.evaluate(args.scopeKind, args.scopeId)
            if (evaluation.created && evaluation.incident) {
              incidentNote = ` New ${renderIncident(evaluation.incident)}.`
            }
          } catch (incidentError) {
            incidentNote = ` (spend recorded; incident evaluation failed: ${incidentError instanceof Error ? incidentError.message : String(incidentError)})`
          }
          return {
            content: `Spend $${a.spentUsd.toFixed(2)} of ${a.limitUsd === null ? 'no limit' : `$${a.limitUsd}`} (${args.scopeKind}:${args.scopeId}) — state: ${a.state}${a.pct !== null ? `, ${a.pct.toFixed(1)}%` : ''}.${incidentNote}`
          }
        }
        case 'assessment': {
          const a = wakeQueue.assessment(args.scopeKind, args.scopeId)
          return {
            content: `${args.scopeKind}:${args.scopeId} — spent $${a.spentUsd.toFixed(2)}${a.limitUsd !== null ? ` of $${a.limitUsd}` : ''}, state=${a.state}${a.pct !== null ? ` (${a.pct.toFixed(1)}%)` : ''}, unpriced=${a.unpricedCount}.`
          }
        }
        case 'spend_project': {
          const p = wakeQueue.projectedAssessment(args.scopeKind, args.scopeId, args.usd)
          return {
            content:
              `${args.scopeKind}:${args.scopeId} projected with +$${args.usd.toFixed(2)}: $${p.spentUsd.toFixed(2)}` +
              `${p.limitUsd !== null ? ` of $${p.limitUsd}` : ''}, state=${p.state}${p.pct !== null ? ` (${p.pct.toFixed(1)}%)` : ''}` +
              `${p.wouldPause ? ' — WOULD PAUSE this scope' : p.wouldWarn ? ' — would enter warning' : ' — within budget'}. Nothing recorded.`
          }
        }
        case 'incidents_list': {
          const incidents = budgetIncidents.listIncidents(
            args.status ? { status: args.status } : undefined
          )
          if (!incidents.length) return { content: 'No budget incidents match.' }
          return { content: incidents.map((i) => `- ${renderIncident(i)}`).join('\n') }
        }
        case 'incidents_evaluate': {
          const evaluation = budgetIncidents.evaluate(args.scopeKind, args.scopeId)
          return {
            content: evaluation.incident
              ? `${evaluation.created ? 'Opened' : 'Existing open'} ${renderIncident(evaluation.incident)}.`
              : 'No incident: this scope is below the warning line.'
          }
        }
        case 'incidents_project': {
          const evaluation = budgetIncidents.evaluateProjection(args.scopeKind, args.scopeId, args.usd)
          return {
            content: evaluation.incident
              ? `${evaluation.created ? 'Opened projected' : 'Existing projected'} ${renderIncident(evaluation.incident)}. No spend was recorded.`
              : 'Projection stays below the warning line. No spend was recorded.'
          }
        }
        case 'incidents_resolve': {
          const incident = budgetIncidents.resolveIncident(args.id, {
            approver: args.approver,
            ...(args.raiseLimitUsd !== undefined ? { raiseLimitUsd: args.raiseLimitUsd } : {}),
            ...(args.note ? { note: args.note } : {})
          })
          return {
            content:
              `Incident ${incident.id} resolved by ${incident.resolution?.approver ?? args.approver}.` +
              `${incident.resolution?.raisedLimitUsd !== undefined ? ` Limit raised to $${incident.resolution.raisedLimitUsd} through the ledger (was $${incident.resolution?.previousLimitUsd?.toFixed(2)}); the derived pause lifts.` : ''}`
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'enqueue':
        return `Queue wake (${args.reason}) for ${args.agentId}`
      case 'set_budget':
        return `Set ${args.scopeKind} budget $${args.limitUsd}`
      case 'record_spend':
        return `Record spend $${args.usd} (${args.scopeKind}:${args.scopeId})`
      default:
        return `Wake queue ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const toolTrustTool = defineTool({
  name: 'tool_trust',
  title: 'Tool Trust Scanner',
  description:
    'Scan tool/MCP descriptors for hidden instructions, credential exfiltration, prompt injection, typosquatting and homoglyph names; register descriptors to detect rug-pull drift; track 0-1000 trust scores from findings and outcomes. Actions: scan, register, drift, score, record_outcome, list, and policy_check (read-only Policy Gateway verdict for a hypothetical call, without consuming a run slot).',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('scan'),
      name: z.string().min(1).max(200),
      description: z.string().max(12000).optional()
    }),
    z.object({
      action: z.literal('register'),
      name: z.string().min(1).max(200),
      description: z.string().max(12000).optional(),
      ownerId: z.string().max(200).optional()
    }),
    z.object({
      action: z.literal('drift'),
      name: z.string().min(1).max(200),
      description: z.string().max(12000).optional()
    }),
    z.object({ action: z.literal('score'), name: z.string().min(1).max(200) }),
    z.object({
      action: z.literal('record_outcome'),
      name: z.string().min(1).max(200),
      outcome: z.enum(['success', 'violation'])
    }),
    z.object({ action: z.literal('list') }),
    z.object({
      action: z.literal('policy_check'),
      tool: z.string().min(1).max(200),
      argsJson: z.string().max(8000).optional().describe('JSON object of hypothetical arguments to evaluate.')
    }),
    z.object({
      action: z.literal('policy_trace'),
      tool: z.string().min(1).max(200),
      argsJson: z.string().max(8000).optional().describe('JSON object of hypothetical arguments to trace.')
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { toolTrust, policyGateway } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'scan': {
          const known = toolTrust.list().map((t) => t.name)
          const findings = await toolTrustScan(args.name, args.description, known)
          return {
            content: findings.length
              ? findings.map((f) => `- [${f.severity}] ${f.code}: ${f.detail}`).join('\n')
              : 'No findings. Descriptor looks clean.'
          }
        }
        case 'register': {
          const known = toolTrust.list().map((t) => t.name)
          const r = toolTrust.registerTool(
            { name: args.name, ...(args.description ? { description: args.description } : {}) },
            args.ownerId,
            known
          )
          return {
            content: `Registered "${args.name}": trust ${r.score}/1000 (${r.tier}), ${r.findings.length} finding(s).`
          }
        }
        case 'drift': {
          const d = toolTrust.checkDrift({
            name: args.name,
            ...(args.description ? { description: args.description } : {})
          })
          return {
            content: d.drifted
              ? `DRIFT DETECTED for "${args.name}": descriptor changed since registration (possible rug pull).`
              : `"${args.name}" matches its registered descriptor (or is not registered yet).`
          }
        }
        case 'score': {
          const score = toolTrust.trustScore(args.name)
          return { content: `"${args.name}" trust: ${score}/1000 (${toolTrust.tier(args.name)}).` }
        }
        case 'record_outcome': {
          const score = toolTrust.recordOutcome(args.name, args.outcome)
          return { content: `Outcome recorded for "${args.name}": trust now ${score}/1000.` }
        }
        case 'list': {
          const all = toolTrust.list()
          if (!all.length) return { content: 'No tools registered in the trust registry yet.' }
          return { content: all.map((t) => `- ${t.name}: ${t.score}/1000 (${t.tier}), ${t.findingsCount} finding(s)`).join('\n') }
        }
        case 'policy_check': {
          let parsedArgs: Record<string, unknown> = {}
          if (args.argsJson) {
            const parsed: unknown = JSON.parse(args.argsJson)
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
              return { content: 'policy_check: argsJson must be a JSON object.', isError: true }
            }
            parsedArgs = parsed as Record<string, unknown>
          }
          const decision = policyGateway.evaluate({ tool: args.tool, args: parsedArgs })
          return {
            content: `Policy Gateway verdict for ${args.tool}: ${decision.verdict} — ${decision.reason} (decision ${decision.decisionId}, BOM ${decision.bomHash.slice(0, 12)}…)`
          }
        }
        case 'policy_trace': {
          let parsedArgs: Record<string, unknown> = {}
          if (args.argsJson) {
            const parsed: unknown = JSON.parse(args.argsJson)
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
              return { content: 'policy_trace: argsJson must be a JSON object.', isError: true }
            }
            parsedArgs = parsed as Record<string, unknown>
          }
          const trace = policyGateway.trace({ tool: args.tool, args: parsedArgs })
          return {
            content: [
              `Policy trace for ${args.tool}: would be ${trace.wouldVerdict} (default ${trace.defaultAction}; dry-run, no budget consumed).`,
              ...trace.entries.map(
                (e) => `- ${e.ruleId}${e.ruleName ? ` (${e.ruleName})` : ''}: ${e.outcome}${e.effect ? ` → ${e.effect}` : ''}`
              )
            ].join('\n')
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'register':
        return `Register tool "${args.name}" in trust registry`
      case 'record_outcome':
        return `Record ${args.outcome} outcome for "${args.name}"`
      case 'policy_check':
        return `Policy check for ${args.tool}`
      default:
        return `Tool trust ${args.action.replaceAll('_', ' ')}`
    }
  }
})

async function toolTrustScan(
  name: string,
  description: string | undefined,
  knownNames: string[]
): Promise<{ severity: string; code: string; detail: string }[]> {
  const { scanToolDescriptor } = await import('../../services/toolTrust')
  return scanToolDescriptor({ name, ...(description ? { description } : {}) }, knownNames)
}

export const credentialProxyTool = defineTool({
  name: 'credential_proxy',
  title: 'Credential Proxy',
  description:
    'Credentials without exposure: register a secret under a reference with an explicit scope of principals allowed to use it, then refer to it as cred://<ref>. The proxy fetches FOR you: action "fetch" performs the HTTP request in the main process with the credential injected server-side and returns only the response — the secret value never enters this conversation. Actions: register, list, revoke, fetch. There is deliberately no action that reveals a stored value.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('register'),
      ref: z.string().trim().min(1).max(64).describe('Reference name, e.g. "weather-api". Agents use cred://weather-api.'),
      label: z.string().trim().min(1).max(200),
      headerName: z.string().trim().min(1).max(100).describe('HTTP header to inject, e.g. "Authorization" or "X-Api-Key".'),
      scheme: z.string().max(40).optional().describe('Prefix before the value (default "Bearer"; use "raw" for none).'),
      scopes: z.array(z.string().min(1)).min(1).describe('Principal ids allowed to use this credential. No wildcard access exists.'),
      allowedHosts: z
        .array(z.string().trim().min(1).max(200))
        .min(1)
        .describe('Hosts this secret may be sent to: exact hostnames or "*.domain" for subdomains. Fetch refuses any other host — the credential is bound to its origins at registration.'),
      secretValue: z.string().min(1).max(8192).describe('The secret. Stored in process memory only, never shown again.')
    }),
    z.object({ action: z.literal('list') }),
    z.object({ action: z.literal('revoke'), ref: z.string().min(1) }),
    z.object({
      action: z.literal('fetch'),
      ref: z.string().min(1),
      principal: z.string().min(1).optional().describe('Calling principal id (default "agent:primary"). Must be in the credential scopes.'),
      url: z.string().trim().min(1).max(4000),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
      body: z.string().max(20000).optional(),
      contentType: z.string().max(200).optional()
    })
  ]),
  sideEffect: 'network',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { credentialProxy } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'register': {
          const view = credentialProxy.register({
            ref: args.ref,
            label: args.label,
            headerName: args.headerName,
            ...(args.scheme ? { scheme: args.scheme } : {}),
            scopes: args.scopes,
            allowedHosts: args.allowedHosts,
            secretValue: args.secretValue
          })
          return {
            content: `Credential "${view.label}" registered as cred://${view.ref} for scopes [${view.scopes.join(', ')}], bound to hosts [${view.allowedHosts.join(', ')}]. The value is held in memory only and cannot be read back.`
          }
        }
        case 'list': {
          const refs = credentialProxy.list()
          if (!refs.length) return { content: 'No credentials registered with the proxy in this session.' }
          return {
            content: refs
              .map(
                (r) =>
                  `- cred://${r.ref} (${r.label}) header=${r.headerName} scopes=[${r.scopes.join(', ')}] hosts=[${r.allowedHosts.join(', ') || '(none — fetch refused)'}]`
              )
              .join('\n')
          }
        }
        case 'revoke': {
          const removed = credentialProxy.revoke(args.ref)
          return { content: removed ? `Credential cred://${args.ref} revoked and forgotten.` : 'No such credential reference.' }
        }
        case 'fetch': {
          const principal = args.principal ?? 'agent:primary'
          /* Host binding + SSRF guard first: the secret is only ever
             attached after the target is proven to be an allowed, public
             host for this credential. Redirects are never followed with
             the credential (a 3xx is reported, not chased), the read is
             time-bounded and byte-capped, and the response is redacted. */
          const url = await credentialProxy.assertFetchAllowed(principal, args.ref, args.url)
          const headers = credentialProxy.inject(principal, args.ref, {})
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 15_000)
          try {
            const init: RequestInit = {
              method: args.method ?? 'GET',
              headers,
              redirect: 'manual',
              signal: controller.signal
            }
            if (args.body !== undefined) {
              init.body = args.body
              ;(init.headers as Record<string, string>)['Content-Type'] = args.contentType ?? 'application/json'
            }
            const response = await fetch(url, init)
            const location = response.headers.get('location')
            const MAX_BYTES = 1_000_000
            let text = ''
            if (response.body) {
              const reader = response.body.getReader()
              const decoder = new TextDecoder()
              let received = 0
              for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                received += value.byteLength
                if (received > MAX_BYTES) {
                  text += decoder.decode(value, { stream: false })
                  text += '\n…[response truncated at 1MB]'
                  await reader.cancel().catch(() => undefined)
                  break
                }
                text += decoder.decode(value, { stream: true })
              }
              text += decoder.decode()
            }
            const safeText = text
              .replace(/authorization["']?\s*[:=]\s*[^"',\n\\]+/gi, 'authorization: [redacted]')
              .slice(0, 8000)
            return {
              content:
                `HTTP ${response.status} ${response.statusText} via cred://${args.ref} (principal ${principal}) to ${url.hostname}.` +
                (location ? `\nRedirect not followed (credential fetch never chases redirects): ${location}` : '') +
                `\n${safeText}`
            }
          } finally {
            clearTimeout(timer)
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'register':
        return `Register credential "${args.label}" (value hidden)`
      case 'revoke':
        return `Revoke credential cred://${args.ref}`
      case 'fetch':
        return `Fetch via cred://${args.ref} (credential injected server-side)`
      default:
        return 'List credential references'
    }
  }
})

const PermissionAction = z.enum([
  'read',
  'create',
  'update',
  'delete',
  'deploy',
  'operate',
  'administer',
  'manage_policy',
  'read_logs'
])

export const agentIamTool = defineTool({
  name: 'agent_iam',
  title: 'Agent Identity & Access',
  description:
    'Per-agent identities and authorization. Every action is checked against exact grants (roles bound to principals for a resource in a namespace); matching deny restrictions always win; anything unmatched is denied. Agents get their own immutable principal and never inherit their creator\'s rights. Also manages sandbox denials: record a denial, grant an exception from it with human authority, revoke it later. Actions: ensure_principal, ensure_service_principal, create_role, bind, revoke_binding, restrict, authorize, record_denial, list_denials, grant_from_denial, dismiss_denial, revoke_grant, list_grants, has_grant.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('ensure_principal'),
      agentId: z.string().trim().min(1).max(200),
      namespaceId: z.string().trim().min(1).max(200),
      label: z.string().max(200).optional()
    }),
    z.object({
      action: z.literal('ensure_service_principal'),
      namespaceId: z.string().trim().min(1).max(200),
      label: z.string().max(200).optional()
    }),
    z.object({
      action: z.literal('create_role'),
      name: z.string().max(200).optional(),
      namespaceId: z.string().max(200).optional(),
      permissions: z
        .array(z.object({ action: PermissionAction, resourceKind: z.string().min(1).max(100) }))
        .min(1)
        .max(64)
    }),
    z.object({
      action: z.literal('bind'),
      subjectId: z.string().min(1),
      roleId: z.string().min(1),
      namespaceId: z.string().max(200).optional(),
      resourceKind: z.string().max(100).optional(),
      resourceId: z.string().max(300).optional()
    }),
    z.object({ action: z.literal('revoke_binding'), id: z.string().min(1) }),
    z.object({
      action: z.literal('restrict'),
      permission: PermissionAction,
      resourceKind: z.string().min(1).max(100),
      namespaceId: z.string().max(200).optional(),
      resourceId: z.string().max(300).optional()
    }),
    z.object({
      action: z.literal('authorize'),
      principalId: z.string().min(1),
      permission: PermissionAction,
      resourceKind: z.string().min(1).max(100),
      resourceId: z.string().max(300).optional(),
      namespaceId: z.string().min(1)
    }),
    z.object({
      action: z.literal('record_denial'),
      principalId: z.string().min(1),
      namespaceId: z.string().min(1),
      kind: z.enum(['network', 'filesystem', 'process']),
      detail: z.string().trim().min(1).max(1000)
    }),
    z.object({ action: z.literal('list_denials'), namespaceId: z.string().max(200).optional() }),
    z.object({
      action: z.literal('grant_from_denial'),
      denialId: z.string().min(1),
      approverId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe('The human authority granting this exception, by name. Required and explicit — never defaulted.')
    }),
    z.object({ action: z.literal('dismiss_denial'), denialId: z.string().min(1) }),
    z.object({ action: z.literal('revoke_grant'), grantId: z.string().min(1) }),
    z.object({ action: z.literal('list_grants'), namespaceId: z.string().max(200).optional() }),
    z.object({
      action: z.literal('has_grant'),
      namespaceId: z.string().min(1),
      kind: z.enum(['network', 'filesystem', 'process']),
      detailIncludes: z.string().min(1).max(500)
    })
  ]),
  sideEffect: 'write',
  risk: 'high',
  approval: 'policy',
  execute: async (args) => {
    const { agentIam } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'ensure_principal': {
          const p = agentIam.ensureAgentPrincipal(args.agentId, args.namespaceId, args.label)
          return { content: `Agent principal ready: ${p.id} (namespace ${p.namespaceId}). It starts with no grants — bind a role to give it any.` }
        }
        case 'ensure_service_principal': {
          const p = agentIam.ensurePrincipal({
            kind: 'service',
            namespaceId: args.namespaceId,
            ...(args.label ? { label: args.label } : {})
          })
          return { content: `Service principal ready: ${p.id} (namespace ${p.namespaceId}).` }
        }
        case 'create_role': {
          const role = agentIam.createRole({
            ...(args.name ? { name: args.name } : {}),
            ...(args.namespaceId ? { namespaceId: args.namespaceId } : {}),
            permissions: args.permissions
          })
          return { content: `Role ${role.id} created with ${role.permissions.length} permission(s). It grants nothing until bound.` }
        }
        case 'bind': {
          const b = agentIam.bind({
            subjectId: args.subjectId,
            roleId: args.roleId,
            ...(args.namespaceId ? { namespaceId: args.namespaceId } : {}),
            ...(args.resourceKind ? { resourceKind: args.resourceKind } : {}),
            ...(args.resourceId ? { resourceId: args.resourceId } : {})
          })
          return { content: `Binding ${b.id} created: ${args.subjectId} receives role ${args.roleId}.` }
        }
        case 'revoke_binding': {
          const removed = agentIam.revokeBinding(args.id)
          return { content: removed ? 'Binding revoked (takes effect on the next authorization check).' : 'No such binding.' }
        }
        case 'restrict': {
          const r = agentIam.restrict({
            action: args.permission,
            resourceKind: args.resourceKind,
            ...(args.namespaceId ? { namespaceId: args.namespaceId } : {}),
            ...(args.resourceId ? { resourceId: args.resourceId } : {})
          })
          return { content: `Deny restriction ${r.id} in place: ${args.permission} on ${args.resourceKind} is now always denied.` }
        }
        case 'authorize': {
          const r = agentIam.authorize({
            principalId: args.principalId,
            action: args.permission,
            resourceKind: args.resourceKind,
            ...(args.resourceId ? { resourceId: args.resourceId } : {}),
            namespaceId: args.namespaceId
          })
          return {
            content: `${r.allowed ? 'ALLOWED' : 'DENIED'} — ${args.permission} on ${args.resourceKind}: ${r.reason}${r.roleId ? ` (role ${r.roleId})` : ''}`
          }
        }
        case 'record_denial': {
          const d = agentIam.recordDenial({
            principalId: args.principalId,
            namespaceId: args.namespaceId,
            kind: args.kind,
            detail: args.detail
          })
          return { content: `Sandbox denial recorded (${d.id}, ${d.kind}): ${args.detail.slice(0, 160)}` }
        }
        case 'list_denials': {
          const list = agentIam.listDenials(args.namespaceId)
          if (!list.length) return { content: 'No sandbox denials recorded.' }
          return { content: list.map((d) => `- ${d.id} [${d.status}/${d.kind}] ${d.detail.slice(0, 120)}`).join('\n') }
        }
        case 'grant_from_denial': {
          const g = agentIam.grantFromDenial(args.denialId, args.approverId)
          return { content: `Sandbox grant ${g.id} approved by ${g.approvedBy} for: ${g.detail.slice(0, 160)}` }
        }
        case 'dismiss_denial': {
          const d = agentIam.dismissDenial(args.denialId)
          return { content: `Denial ${d.id} dismissed.` }
        }
        case 'revoke_grant': {
          const revoked = agentIam.revokeGrant(args.grantId)
          return { content: revoked ? 'Grant revoked.' : 'No such grant.' }
        }
        case 'list_grants': {
          const list = agentIam.listGrants(args.namespaceId)
          if (!list.length) return { content: 'No sandbox grants recorded.' }
          return {
            content: list
              .map((g) => `- ${g.id} [${g.revoked ? 'revoked' : 'active'}/${g.kind}] ${g.detail.slice(0, 120)}`)
              .join('\n')
          }
        }
        case 'has_grant': {
          const ok = agentIam.hasSandboxGrant(args.namespaceId, args.kind, args.detailIncludes)
          return { content: ok ? 'An active sandbox grant covers this.' : 'No active sandbox grant covers this.' }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'create_role':
        return 'Create an access role'
      case 'bind':
        return `Bind role to ${args.subjectId}`
      case 'restrict':
        return `Add deny restriction: ${args.permission} on ${args.resourceKind}`
      case 'grant_from_denial':
        return 'Approve a sandbox exception grant'
      case 'revoke_grant':
        return 'Revoke a sandbox grant'
      case 'authorize':
        return `Authorize ${args.permission} on ${args.resourceKind}`
      default:
        return `Agent identity ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const goalGraphTools: AgentTool[] = [goalGraphTool]
export const runJournalTools: AgentTool[] = [runJournalTool]
export const wakeQueueTools: AgentTool[] = [wakeQueueTool]
export const toolTrustTools: AgentTool[] = [toolTrustTool]
export const credentialProxyTools: AgentTool[] = [credentialProxyTool]
export const agentIamTools: AgentTool[] = [agentIamTool]
