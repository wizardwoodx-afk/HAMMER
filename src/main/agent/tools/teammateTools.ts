import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'
import { teachToSkill } from '../../services/teammateRoutines'

/**
 * teammate — the agent's door onto persistent AI teammates: durable
 * coworkers with a name, one job, standing instructions, and memory that
 * survives across conversations. A teammate remembers preferences, rules
 * ("never send without approval"), facts, and a dated log of its work;
 * some facts are shared across every teammate (like the person's name).
 *
 * Memory is inspectable from chat on purpose: `digest` renders exactly
 * what a teammate remembers, `correct` fixes it, `forget` removes it.
 * Nothing here touches the credential vault or the main memory engine —
 * teammate memory is its own store with its own facts.
 *
 * teammate_routine — turns demonstrated work into reusable skills and
 * scheduled routines, moves work between teammates (handoffs), and parks
 * consequential actions behind human approvals that expire when nobody
 * is watching (30 minutes unattended).
 *
 * Both services are reached through the shared Agent Systems wiring
 * (singletons), imported lazily inside execute() to keep this registry
 * out of any startup import cycle.
 */

const FactKind = z.enum(['preference', 'rule', 'fact', 'worklog'])

export const teammateTool = defineTool({
  name: 'teammate',
  title: 'AI Teammates',
  description:
    'Persistent AI teammates with durable memory and a governed lifecycle. Actions: create/list a teammate (one has the primary role; every profile shows its lifecycle status), propose (a teammate proposed for a named proposer, inert until a named approver approves it: approve_proposal -> preparing -> mark_ready; reject_proposal is terminal), pause/resume/terminate (validated transitions; a terminated teammate\'s configuration is frozen), set_reports_to/list_reports/chain_of_command (manager hierarchy, cycles refused), list_revisions/restore_revision (every configuration change is an immutable, numbered revision; restoring appends a new revision and never rewrites history or lifecycle), can_act (may this teammate act right now?), workload (fact counts per kind + latest worklog), remember/recall/correct/forget facts (teammateId null = shared across all teammates; omitted = primary teammate), log_work to record dated progress, digest to read everything a teammate remembers, profile_md to render its full profile document, and instructions/job/name upkeep. Use this when work belongs to a lasting teammate rather than a one-off chat.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('create'),
      name: z.string().trim().min(1).max(120),
      job: z.string().trim().min(1).max(400).describe('The one job this teammate owns.'),
      instructions: z.string().max(8000).optional(),
      isPrimary: z.boolean().optional(),
      engineId: z
        .enum(['personal', 'work'])
        .optional()
        .describe('Which Engine this teammate runs on: "personal" (Home) or "work" (Work). Immutable once created; defaults to personal.')
    }),
    z.object({ action: z.literal('list') }),
    z.object({ action: z.literal('primary') }),
    z.object({ action: z.literal('set_primary'), id: z.string().min(1) }),
    z.object({
      action: z.literal('remember'),
      teammateId: z.string().min(1).nullable().optional().describe('Omit = primary teammate. null = shared fact for every teammate.'),
      kind: FactKind,
      text: z.string().trim().min(1).max(2000)
    }),
    z.object({ action: z.literal('recall'), teammateId: z.string().min(1) }),
    z.object({ action: z.literal('recall_shared') }),
    z.object({
      action: z.literal('correct'),
      factId: z.string().min(1),
      text: z.string().trim().min(1).max(2000)
    }),
    z.object({ action: z.literal('forget'), factId: z.string().min(1) }),
    z.object({
      action: z.literal('log_work'),
      teammateId: z.string().min(1),
      text: z.string().trim().min(1).max(2000)
    }),
    z.object({ action: z.literal('digest'), teammateId: z.string().min(1) }),
    z.object({ action: z.literal('profile_md'), teammateId: z.string().min(1) }),
    z.object({
      action: z.literal('update_instructions'),
      id: z.string().min(1),
      instructions: z.string().max(8000)
    }),
    z.object({
      action: z.literal('rename'),
      id: z.string().min(1),
      name: z.string().trim().min(1).max(120)
    }),
    z.object({
      action: z.literal('set_job'),
      id: z.string().min(1),
      job: z.string().trim().min(1).max(400)
    }),
    z.object({ action: z.literal('delete'), id: z.string().min(1) }),
    z.object({
      action: z.literal('propose'),
      name: z.string().trim().min(1).max(120),
      job: z.string().trim().min(1).max(400),
      instructions: z.string().max(8000).optional(),
      reportsTo: z.string().min(1).nullable().optional(),
      proposedBy: z.string().trim().min(1).max(200).optional().describe('Who proposes this teammate, by name.')
    }),
    z.object({
      action: z.literal('approve_proposal'),
      id: z.string().min(1),
      approver: z.string().trim().min(1).max(200).describe('The human approver, by name. Required and explicit.')
    }),
    z.object({
      action: z.literal('reject_proposal'),
      id: z.string().min(1),
      rejecter: z.string().trim().min(1).max(200),
      reason: z.string().max(1000).optional()
    }),
    z.object({ action: z.literal('mark_ready'), id: z.string().min(1), author: z.string().trim().min(1).max(200).optional() }),
    z.object({ action: z.literal('pause'), id: z.string().min(1), author: z.string().trim().min(1).max(200).optional() }),
    z.object({ action: z.literal('resume'), id: z.string().min(1), author: z.string().trim().min(1).max(200).optional() }),
    z.object({ action: z.literal('terminate'), id: z.string().min(1), author: z.string().trim().min(1).max(200).optional() }),
    z.object({
      action: z.literal('set_reports_to'),
      id: z.string().min(1),
      managerId: z.string().min(1).nullable(),
      author: z.string().trim().min(1).max(200).optional()
    }),
    z.object({ action: z.literal('list_reports'), managerId: z.string().min(1) }),
    z.object({ action: z.literal('chain_of_command'), id: z.string().min(1) }),
    z.object({ action: z.literal('list_revisions'), id: z.string().min(1) }),
    z.object({
      action: z.literal('restore_revision'),
      id: z.string().min(1),
      revisionSeq: z.number().int().min(1),
      author: z.string().trim().min(1).max(200)
    }),
    z.object({ action: z.literal('can_act'), id: z.string().min(1) }),
    z.object({ action: z.literal('workload'), teammateId: z.string().min(1).optional() })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { teammateService } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'create': {
          const t = await teammateService.create({
            name: args.name,
            job: args.job,
            ...(args.instructions !== undefined ? { instructions: args.instructions } : {}),
            ...(args.isPrimary !== undefined ? { isPrimary: args.isPrimary } : {}),
            ...(args.engineId !== undefined ? { engineId: args.engineId } : {})
          })
          return {
            content: `Teammate "${t.name}" created (${t.id}) on the ${t.engineId} engine${t.isPrimary ? ' — this is now the primary teammate' : ''}. Job: ${t.job}`
          }
        }
        case 'list': {
          const all = await teammateService.list()
          if (!all.length) return { content: 'No teammates yet. Create the first one with action "create".' }
          return {
            content: all
              .map(
                (t) =>
                  `- ${t.name} (${t.id})${t.isPrimary ? ' [primary]' : ''} [${t.status}] — ${t.job}` +
                  `${t.reportsTo ? ` (reports to ${t.reportsTo})` : ''}`
              )
              .join('\n')
          }
        }
        case 'primary': {
          const t = await teammateService.primary()
          return {
            content: t
              ? `Primary teammate: ${t.name} (${t.id}) — ${t.job}`
              : 'No primary teammate is set. Create one with isPrimary, or use set_primary.'
          }
        }
        case 'set_primary': {
          const t = await teammateService.setPrimary(args.id)
          return { content: `${t.name} is now the primary teammate.` }
        }
        case 'remember': {
          const fact = await teammateService.remember({
            ...(args.teammateId !== undefined ? { teammateId: args.teammateId } : {}),
            kind: args.kind,
            text: args.text,
            source: 'chat'
          })
          return {
            content: `Remembered (${fact.kind}${fact.teammateId === null ? ', shared across teammates' : ''}): ${fact.text}`
          }
        }
        case 'recall': {
          const facts = await teammateService.recall(args.teammateId)
          if (!facts.length) return { content: 'This teammate has no stored memories yet.' }
          return { content: facts.map((f) => `- [${f.kind}] ${f.text}`).join('\n') }
        }
        case 'recall_shared': {
          const facts = await teammateService.recallShared()
          if (!facts.length) return { content: 'No shared facts are stored yet.' }
          return { content: facts.map((f) => `- [${f.kind}] ${f.text}`).join('\n') }
        }
        case 'correct': {
          const fact = await teammateService.correctFact(args.factId, args.text)
          return { content: `Corrected memory: ${fact.text}` }
        }
        case 'forget': {
          const removed = await teammateService.forgetFact(args.factId)
          return { content: removed ? 'Memory forgotten.' : 'No memory with that id exists.' }
        }
        case 'log_work': {
          await teammateService.logWork(args.teammateId, args.text)
          return { content: 'Work logged in the teammate diary.' }
        }
        case 'digest': {
          return { content: await teammateService.renderMemoryDigest(args.teammateId) }
        }
        case 'profile_md': {
          return { content: await teammateService.renderProfileMarkdown(args.teammateId) }
        }
        case 'update_instructions': {
          await teammateService.updateInstructions(args.id, args.instructions)
          return { content: 'Teammate instructions updated.' }
        }
        case 'rename': {
          await teammateService.rename(args.id, args.name)
          return { content: `Teammate renamed to "${args.name}".` }
        }
        case 'set_job': {
          await teammateService.setJob(args.id, args.job)
          return { content: 'Teammate job updated.' }
        }
        case 'delete': {
          const removed = await teammateService.deleteTeammate(args.id)
          return {
            content: removed
              ? 'Teammate deleted with its own memories. Shared facts remain.'
              : 'No teammate with that id exists.'
          }
        }
        case 'propose': {
          const t = await teammateService.proposeTeammate({
            name: args.name,
            job: args.job,
            ...(args.instructions !== undefined ? { instructions: args.instructions } : {}),
            ...(args.reportsTo !== undefined ? { reportsTo: args.reportsTo } : {}),
            ...(args.proposedBy ? { proposedBy: args.proposedBy } : {})
          })
          return {
            content: `Teammate "${t.name}" proposed (${t.id}, status proposed). It cannot act until a named approver approves it (approve_proposal) and it is marked ready.`
          }
        }
        case 'approve_proposal': {
          const t = await teammateService.approveProposal(args.id, args.approver)
          return { content: `${t.name} approved by ${args.approver} — status ${t.status}. Use mark_ready when preparation is complete.` }
        }
        case 'reject_proposal': {
          const t = await teammateService.rejectProposal(args.id, args.rejecter, args.reason)
          return { content: `${t.name} rejected by ${args.rejecter} (terminal).` }
        }
        case 'mark_ready': {
          const t = await teammateService.markReady(args.id, args.author)
          return { content: `${t.name} is now ready to act.` }
        }
        case 'pause': {
          const t = await teammateService.pauseTeammate(args.id, args.author)
          return { content: `${t.name} paused (status ${t.status}); it will not act or be briefed as primary until resumed.` }
        }
        case 'resume': {
          const t = await teammateService.resumeTeammate(args.id, args.author)
          return { content: `${t.name} resumed (status ${t.status}).` }
        }
        case 'terminate': {
          const t = await teammateService.terminateTeammate(args.id, args.author)
          return { content: `${t.name} terminated (terminal; configuration frozen).` }
        }
        case 'set_reports_to': {
          const t = await teammateService.setReportsTo(args.id, args.managerId, args.author)
          return {
            content: args.managerId
              ? `${t.name} now reports to ${args.managerId}.`
              : `${t.name} now has no manager.`
          }
        }
        case 'list_reports': {
          const reports = await teammateService.listReports(args.managerId)
          if (!reports.length) return { content: 'This manager has no direct reports.' }
          return {
            content: reports.map((t) => `- ${t.name} (${t.id}) [${t.status}] — ${t.job}`).join('\n')
          }
        }
        case 'chain_of_command': {
          const chain = await teammateService.chainOfCommand(args.id)
          if (!chain.length) return { content: 'No manager chain above this teammate.' }
          return { content: `Chain of command (nearest first): ${chain.map((t) => t.name).join(' -> ')}.` }
        }
        case 'list_revisions': {
          const revisions = await teammateService.listRevisions(args.id)
          if (!revisions.length) return { content: 'No revisions recorded for this teammate.' }
          return {
            content: revisions
              .map(
                (r) =>
                  `- rev ${r.seq} at ${r.createdAt} by ${r.author}: ${r.changedFields.join(', ') || '(no field changes)'}` +
                  `${r.note ? ` — ${r.note}` : ''}`
              )
              .join('\n')
          }
        }
        case 'restore_revision': {
          const t = await teammateService.restoreRevision(args.id, args.revisionSeq, args.author)
          return {
            content: `${t.name} restored from revision ${args.revisionSeq} as a new revision (status stays ${t.status}; history is never rewritten).`
          }
        }
        case 'can_act': {
          const ready = await teammateService.canAct(args.id)
          return { content: ready ? 'This teammate is ready to act.' : 'This teammate cannot act right now (not in ready status).' }
        }
        case 'workload': {
          const counts = await teammateService.workloadCounts(args.teammateId)
          if (!counts.length) return { content: 'No teammate workload to report.' }
          return {
            content: counts
              .map(
                (w) =>
                  `- ${w.teammateId}: ${w.totalFacts} fact(s) by kind ${JSON.stringify(w.byKind)}` +
                  `${w.latestWorklogAt ? `, latest worklog ${w.latestWorklogAt}` : ', no worklog yet'}`
              )
              .join('\n')
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'create':
        return `Create teammate "${args.name}" (${args.job})`
      case 'remember':
        return `Teammate remember (${args.kind}): ${args.text.slice(0, 80)}`
      case 'forget':
        return 'Forget a teammate memory'
      case 'delete':
        return 'Delete a teammate and its own memories'
      case 'update_instructions':
        return 'Update teammate instructions'
      case 'propose':
        return `Propose teammate "${args.name}" (needs approval)`
      case 'approve_proposal':
        return `Approve teammate proposal ${args.id}`
      case 'terminate':
        return 'Terminate a teammate (terminal)'
      case 'restore_revision':
        return `Restore teammate revision ${args.revisionSeq}`
      default:
        return `Teammate ${args.action.replaceAll('_', ' ')}`
    }
  }
})

const DemonstratedStep = z.object({
  action: z.string().trim().min(1).max(500),
  detail: z.string().max(1000).optional(),
  tool: z.string().max(120).optional()
})

const RoutineTrigger = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('schedule'),
    cron: z.string().trim().min(1).max(120).describe('Five-field cron: minute hour dayOfMonth month dayOfWeek.'),
    timezone: z.string().trim().min(1).max(80)
  }),
  z.object({ kind: z.literal('event'), event: z.string().trim().min(1).max(200) }),
  z.object({ kind: z.literal('manual') })
])

export const teammateRoutineTool = defineTool({
  name: 'teammate_routine',
  title: 'Teammate Routines & Handoffs',
  description:
    'Turn demonstrated steps into a reusable skill, attach schedule/event triggers as routines, hand work between teammates, and run consequential actions through human approvals. Actions: teach (steps -> saved skill draft), teach_and_routine, create_routine/list_routines/set_enabled/due_now, handoff/pending_handoffs/resolve_handoff (resolve_handoff accepts an optional result reply, stored trimmed, reported back to the sender), request_approval/decide_approval/list_approvals/expire_approvals. Unattended approvals expire after 30 minutes by default.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('teach'),
      teammateId: z.string().min(1),
      name: z.string().trim().min(1).max(160),
      steps: z.array(DemonstratedStep).min(1).max(60),
      when: z.string().max(400).optional()
    }),
    z.object({
      action: z.literal('teach_and_routine'),
      teammateId: z.string().min(1),
      name: z.string().trim().min(1).max(160),
      steps: z.array(DemonstratedStep).min(1).max(60),
      when: z.string().max(400).optional(),
      trigger: RoutineTrigger
    }),
    z.object({
      action: z.literal('create_routine'),
      teammateId: z.string().min(1),
      name: z.string().trim().min(1).max(160),
      trigger: RoutineTrigger
    }),
    z.object({ action: z.literal('list_routines'), teammateId: z.string().min(1).optional() }),
    z.object({
      action: z.literal('set_enabled'),
      id: z.string().min(1),
      enabled: z.boolean()
    }),
    z.object({ action: z.literal('due_now') }),
    z.object({
      action: z.literal('handoff'),
      fromTeammateId: z.string().min(1),
      toTeammateId: z.string().min(1),
      task: z.string().trim().min(1).max(2000),
      payload: z.unknown().optional()
    }),
    z.object({ action: z.literal('pending_handoffs'), toTeammateId: z.string().min(1) }),
    z.object({
      action: z.literal('resolve_handoff'),
      id: z.string().min(1),
      status: z.enum(['accepted', 'completed', 'rejected']),
      result: z
        .string()
        .max(8000)
        .optional()
        .describe('The completing teammate\'s reply text, stored trimmed (max 8000 chars) and reported back to the sender.'),
      resolvedBy: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe('Teammate resolving this handoff. Defaults to the receiving teammate.')
    }),
    z.object({
      action: z.literal('request_approval'),
      teammateId: z.string().min(1),
      subject: z.string().trim().min(1).max(300).describe('What action needs approval, e.g. "send supplier email".'),
      detail: z.string().max(2000),
      unattended: z.boolean().optional().describe('True when nobody is watching: the approval expires after 30 minutes.')
    }),
    z.object({
      action: z.literal('decide_approval'),
      id: z.string().min(1),
      decision: z.enum(['approved', 'denied']),
      decidedBy: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe('Who is deciding, by name. Required and explicit — an approval never silently defaults to a generic decider.')
    }),
    z.object({
      action: z.literal('list_approvals'),
      teammateId: z.string().min(1).optional(),
      status: z.enum(['pending', 'approved', 'denied', 'expired']).optional()
    }),
    z.object({ action: z.literal('expire_approvals') })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { teammateRoutines } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'teach': {
          const skill = teachToSkill({ name: args.name, steps: args.steps, ...(args.when ? { when: args.when } : {}) })
          const path = await teammateRoutines.saveSkillDraft(args.teammateId, skill)
          return { content: `Skill draft "${skill.name}" saved (${skill.slug}) at ${path}. It is a draft until assigned/used.` }
        }
        case 'teach_and_routine': {
          const result = await teammateRoutines.teachAndCreateRoutine({
            teammateId: args.teammateId,
            name: args.name,
            steps: args.steps,
            ...(args.when ? { when: args.when } : {}),
            trigger: args.trigger
          })
          return {
            content: `Skill "${result.skill.name}" saved at ${result.skillPath}; routine "${result.routine.name}" (${result.routine.id}) created with trigger ${result.routine.trigger.kind}.`
          }
        }
        case 'create_routine': {
          const routine = await teammateRoutines.createRoutine({
            teammateId: args.teammateId,
            name: args.name,
            trigger: args.trigger
          })
          return { content: `Routine "${routine.name}" (${routine.id}) created, trigger: ${routine.trigger.kind}.` }
        }
        case 'list_routines': {
          const routines = await teammateRoutines.listRoutines(args.teammateId)
          if (!routines.length) return { content: 'No routines defined.' }
          return {
            content: routines
              .map((r) => `- ${r.name} (${r.id}) [${r.enabled ? 'on' : 'off'}] trigger=${r.trigger.kind}${r.lastFiredAt ? ` last=${r.lastFiredAt}` : ''}`)
              .join('\n')
          }
        }
        case 'set_enabled': {
          const routine = await teammateRoutines.setRoutineEnabled(args.id, args.enabled)
          return { content: `Routine "${routine.name}" ${routine.enabled ? 'enabled' : 'disabled'}.` }
        }
        case 'due_now': {
          const due = await teammateRoutines.dueRoutines(new Date())
          if (!due.length) return { content: 'No schedule routines are due this minute.' }
          return { content: `Due now:\n${due.map((r) => `- ${r.name} (${r.id})`).join('\n')}` }
        }
        case 'handoff': {
          const h = await teammateRoutines.handoff({
            fromTeammateId: args.fromTeammateId,
            toTeammateId: args.toTeammateId,
            task: args.task,
            ...(args.payload !== undefined ? { payload: args.payload } : {})
          })
          return { content: `Handoff ${h.id} queued for teammate ${args.toTeammateId}: ${args.task.slice(0, 160)}` }
        }
        case 'pending_handoffs': {
          const list = await teammateRoutines.pendingHandoffs(args.toTeammateId)
          if (!list.length) return { content: 'No pending handoffs for this teammate.' }
          return { content: list.map((h) => `- ${h.id} [${h.status}] from ${h.fromTeammateId}: ${h.task.slice(0, 160)}`).join('\n') }
        }
        case 'resolve_handoff': {
          const h = await teammateRoutines.resolveHandoff(
            args.id,
            args.status,
            args.result,
            args.resolvedBy
          )
          return { content: `Handoff ${h.id} is now ${h.status}.` }
        }
        case 'request_approval': {
          const approval = await teammateRoutines.requestApproval({
            teammateId: args.teammateId,
            action: args.subject,
            detail: args.detail,
            ...(args.unattended !== undefined ? { unattended: args.unattended } : {})
          })
          return {
            content: `Approval ${approval.id} requested for "${args.subject}"${approval.expiresAt ? ` (expires ${approval.expiresAt})` : ''}. It must be decided before the action proceeds.`
          }
        }
        case 'decide_approval': {
          const approval = await teammateRoutines.decideApproval(args.id, args.decision, args.decidedBy)
          return { content: `Approval ${approval.id}: ${approval.status}.` }
        }
        case 'list_approvals': {
          const list = await teammateRoutines.listApprovals(args.teammateId, args.status)
          if (!list.length) return { content: 'No approvals match.' }
          return {
            content: list
              .map((a) => `- ${a.id} [${a.status}] ${a.action}${a.expiresAt ? ` expires ${a.expiresAt}` : ''}`)
              .join('\n')
          }
        }
        case 'expire_approvals': {
          const swept = await teammateRoutines.expireApprovals()
          return { content: swept.length ? `Expired ${swept.length} unattended approval(s).` : 'No approvals needed expiring.' }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'teach':
      case 'teach_and_routine':
        return `Teach teammate skill "${args.name}" (${args.steps.length} steps)`
      case 'create_routine':
        return `Create routine "${args.name}"`
      case 'handoff':
        return `Hand off work: ${args.task.slice(0, 80)}`
      case 'resolve_handoff':
        return `Resolve handoff as ${args.status}`
      case 'request_approval':
        return `Request approval: ${args.subject}`
      case 'decide_approval':
        return `${args.decision} approval ${args.id}`
      default:
        return `Teammate routine ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const teammateTools: AgentTool[] = [teammateTool]
export const teammateRoutineTools: AgentTool[] = [teammateRoutineTool]
