import { z } from 'zod'
import { approvals } from '../../approvals'
import { resolveSafePath } from '../../security'
import { defineTool, toolResultError, type AgentTool } from './types'
import type { VerificationRecord } from '../../services/outcomeVerifier'

/**
 * outcome_verify — the agent's door onto independent outcome verification
 * and the workspace-change gate.
 *
 * Verification never grades by the worker's claim: file-exists criteria are
 * hashed from disk, command/test criteria are executed by the verifier only
 * after a person approves that exact command (or supplied output is judged by
 * exit code + expected text), and manual criteria need an explicit reviewer
 * verdict. The command approval rides the same approval broker as the shell
 * gate, is never offered a standing grant, and is judged as a T3 execution;
 * shell access disabled in Settings means commands are never approved at all.
 * The workspace root a call names is resolved inside the task's granted
 * folders, never taken as an arbitrary disk location. The verifier session must differ from
 * the worker session — a session cannot grade its own work. A non-pass
 * verdict issues a continuation task with the failed criteria and their
 * evidence, capped honestly (at the cap the outcome is blocked, never an
 * endless loop).
 *
 * The change gate records proposed workspace writes for human review:
 * nothing is written at proposal time, approval and merge require a human
 * approver who is not the proposer, and merging applies exactly the
 * recorded writes.
 *
 * The shared verifier instance comes from services/agentSystems, imported
 * lazily inside execute() to keep this registry cycle-free.
 */

const CriterionResult = z.enum(['pass', 'fail', 'inconclusive'])

const Evidence = z
  .object({
    commandOutputs: z
      .record(
        z.string(),
        z.object({
          exitCode: z.number().int().optional(),
          stdout: z.string().max(20000).optional(),
          stderr: z.string().max(20000).optional()
        })
      )
      .optional()
      .describe('Verifier-collected command/test output per criterion id — judged here, never trusted as a claim.'),
    manualNotes: z.record(z.string(), z.string().max(2000)).optional(),
    verdicts: z
      .array(
        z.object({
          criterionId: z.string().min(1).max(200),
          result: CriterionResult,
          note: z.string().max(2000).optional()
        })
      )
      .max(100)
      .optional()
      .describe('Explicit verdicts; honoured for manual criteria only.')
  })
  .optional()

const ProposedFile = z.object({
  path: z.string().trim().min(1).max(1000),
  content: z.string().max(200_000),
  deleted: z.boolean().optional()
})

function renderVerification(record: VerificationRecord): string {
  const lines = [
    `Verification ${record.id} for goal ${record.goalId}: ${record.overall.toUpperCase()} ` +
      `(attempt ${record.attempt}, verifier ${record.verifierSessionId}, worker ${record.workerSessionId}, ${record.verifiedAt}).`,
    ...record.results.map(
      (r) =>
        `- [${r.result}] ${r.criterionId}` +
        (r.note ? ` — ${r.note}` : '') +
        ` (evidence: ${r.evidence.kind}${r.evidence.hash ? ` sha256:${r.evidence.hash.slice(0, 12)}…` : ''})`
    )
  ]
  if (record.overall === 'pass') {
    lines.push('Every criterion passed with evidence. The goal is marked achieved.')
  } else if (record.continuation) {
    lines.push(
      `Continuation issued (attempt ${record.continuation.attempt}, ${record.continuationsUsed}/${record.maxContinuations} used) ` +
        `with ${record.continuation.remainingCriteria.length} remaining criterion/criteria. The worker resumes from this prompt:\n${record.continuation.prompt}`
    )
  } else if (record.overall === 'blocked') {
    lines.push(`Blocked: ${record.blockedReason ?? 'the continuation cap was reached.'}`)
  } else {
    lines.push('No continuation is available for this verdict.')
  }
  if (record.goalSyncError) lines.push(`Note: goal status sync reported: ${record.goalSyncError}`)
  return lines.join('\n')
}

export const outcomeVerifyTool = defineTool({
  name: 'outcome_verify',
  title: 'Outcome Verification & Change Gate',
  description:
    'Independent verification of goal outcomes (definition of done) and the human-reviewed workspace-change gate. Actions: verify (grade a goal\'s criteria with evidence — file hashes from disk, verifier-run commands, reviewer verdicts for manual criteria; the verifier session must differ from the worker session, and a non-pass verdict issues a capped continuation task), latest/list/get verifications, propose_change (record file writes for human review; nothing is written yet), list_changes/get_change, approve_change/reject_change/merge_change (a human approver who is not the proposer; merge applies exactly the recorded writes). Use verify before telling the person work is done whenever the goal carries outcome criteria.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('verify'),
      goalId: z.string().min(1).max(200),
      workerSessionId: z.string().trim().min(1).max(200),
      verifierSessionId: z.string().trim().min(1).max(200),
      workspaceRoot: z.string().min(1).max(1000).optional(),
      maxContinuations: z.number().int().min(0).max(100).optional(),
      evidence: Evidence
    }),
    z.object({ action: z.literal('latest'), goalId: z.string().min(1).max(200) }),
    z.object({ action: z.literal('list'), goalId: z.string().min(1).max(200).optional() }),
    z.object({ action: z.literal('get'), id: z.string().min(1).max(200) }),
    z.object({
      action: z.literal('propose_change'),
      title: z.string().trim().min(1).max(300),
      proposerId: z.string().trim().min(1).max(200),
      files: z.array(ProposedFile).min(1).max(100),
      summary: z.string().max(2000).optional(),
      diffSummary: z.string().max(8000).optional(),
      goalId: z.string().min(1).max(200).optional(),
      workspaceRoot: z.string().min(1).max(1000).optional(),
      snapshotTaskId: z.string().min(1).max(200).optional()
    }),
    z.object({
      action: z.literal('list_changes'),
      status: z.enum(['proposed', 'approved', 'merged', 'rejected']).optional()
    }),
    z.object({ action: z.literal('get_change'), id: z.string().min(1).max(200) }),
    z.object({
      action: z.literal('approve_change'),
      id: z.string().min(1).max(200),
      approverId: z.string().trim().min(1).max(200).describe('The human approver, by name/id. Must differ from the proposer.')
    }),
    z.object({
      action: z.literal('reject_change'),
      id: z.string().min(1).max(200),
      approverId: z.string().trim().min(1).max(200),
      reason: z.string().max(2000).optional()
    }),
    z.object({
      action: z.literal('merge_change'),
      id: z.string().min(1).max(200),
      approverId: z.string().trim().min(1).max(200)
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    const { outcomeVerifier } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'verify': {
          /* The model-supplied workspace root is a request, not an authority:
             it must land inside the folders this task was granted (the same
             rule run_command applies to its cwd). */
          const workspaceRoot = await resolveSafePath(
            ctx.roots,
            args.workspaceRoot ?? ctx.workspace,
            { mode: 'read' }
          )
          const record = await outcomeVerifier.verifyOutcome({
            goalId: args.goalId,
            workerSessionId: args.workerSessionId,
            verifierSessionId: args.verifierSessionId,
            workspaceRoot,
            ...(args.maxContinuations !== undefined ? { maxContinuations: args.maxContinuations } : {}),
            ...(args.evidence ? { evidence: args.evidence } : {}),
            /* Command/test criteria run code on this machine, so each one is
               put to a person with the exact command and folder. No standing
               grant is offered, the effect is a T3 execution, and a disabled
               shell setting refuses before anything is asked. */
            approveCommand: async (command, cwd) => {
              if (!ctx.allowShell) return false
              return approvals.request(ctx.task.id, {
                tool: 'outcome_verify',
                title: 'Run this verification command?',
                summary: command,
                details: [
                  `Command: ${command}`,
                  `Folder:  ${cwd}`,
                  `Goal:    ${args.goalId}`
                ].join('\n'),
                risk: 'high',
                allowAlways: false,
                ...(ctx.approvalTtlMs ? { ttlMs: ctx.approvalTtlMs } : {}),
                effect: { sideEffect: 'execute', capability: 'shell.exec' }
              })
            }
          })
          return { content: renderVerification(record) }
        }
        case 'latest': {
          const record = await outcomeVerifier.latestVerification(args.goalId)
          return {
            content: record ? renderVerification(record) : `No verification recorded for goal ${args.goalId} yet.`
          }
        }
        case 'list': {
          const records = await outcomeVerifier.listVerifications(args.goalId)
          if (!records.length) return { content: 'No verifications recorded.' }
          return {
            content: records
              .map((r) => `- ${r.id} goal=${r.goalId} ${r.overall.toUpperCase()} attempt=${r.attempt} at ${r.verifiedAt}`)
              .join('\n')
          }
        }
        case 'get': {
          const record = await outcomeVerifier.getVerification(args.id)
          return { content: record ? renderVerification(record) : `No verification with id "${args.id}".` }
        }
        case 'propose_change': {
          /* Same authority rule as verify: a named root must sit inside the
             task's granted folders, and the default is the task workspace,
             never the process cwd. */
          const workspaceRoot = await resolveSafePath(
            ctx.roots,
            args.workspaceRoot ?? ctx.workspace,
            { mode: 'write' }
          )
          const change = await outcomeVerifier.proposeWorkspaceChange({
            title: args.title,
            proposerId: args.proposerId,
            files: args.files,
            workspaceRoot,
            ...(args.summary ? { summary: args.summary } : {}),
            ...(args.diffSummary ? { diffSummary: args.diffSummary } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            ...(args.snapshotTaskId ? { snapshotTaskId: args.snapshotTaskId } : {})
          })
          return {
            content:
              `Change proposal ${change.id} ("${change.title}") recorded for human review — nothing written yet. ` +
              `${change.files.length} file(s), proposed by ${change.proposerId}. It merges only after a human approves it.`
          }
        }
        case 'list_changes': {
          const changes = await outcomeVerifier.listWorkspaceChanges(args.status)
          if (!changes.length) return { content: 'No workspace change proposals recorded.' }
          return {
            content: changes
              .map((c) => `- ${c.id} [${c.status}] ${c.title} (${c.files.length} file(s), by ${c.proposerId})`)
              .join('\n')
          }
        }
        case 'get_change': {
          const change = await outcomeVerifier.getWorkspaceChange(args.id)
          if (!change) return { content: `No change proposal with id "${args.id}".` }
          return {
            content: [
              `Change ${change.id}: "${change.title}" [${change.status}] by ${change.proposerId} at ${change.createdAt}`,
              ...(change.summary ? [`Summary: ${change.summary}`] : []),
              'Diff summary:',
              change.diffSummary,
              ...(change.decidedBy ? [`Decided by ${change.decidedBy} at ${change.decidedAt}.`] : []),
              ...(change.mergeResult
                ? [`Merged: applied [${change.mergeResult.applied.join(', ')}] removed [${change.mergeResult.removed.join(', ')}].`]
                : [])
            ].join('\n')
          }
        }
        case 'approve_change': {
          const change = await outcomeVerifier.approveWorkspaceChange(args.id, {
            approverId: args.approverId
          })
          return { content: `Change ${change.id} approved by ${change.decidedBy}. It can now be merged.` }
        }
        case 'reject_change': {
          const change = await outcomeVerifier.rejectWorkspaceChange(args.id, {
            approverId: args.approverId,
            ...(args.reason ? { reason: args.reason } : {})
          })
          return { content: `Change ${change.id} rejected by ${change.decidedBy}. Nothing was written.` }
        }
        case 'merge_change': {
          const change = await outcomeVerifier.mergeWorkspaceChange(args.id, {
            approverId: args.approverId
          })
          const result = change.mergeResult
          return {
            content: result
              ? `Change ${change.id} merged: applied [${result.applied.join(', ')}]` +
                `${result.removed.length ? ` removed [${result.removed.join(', ')}]` : ''}. Every write is hash-recorded.`
              : `Change ${change.id} merged.`
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'verify':
        return `Verify goal ${args.goalId} independently`
      case 'propose_change':
        return `Propose workspace change "${args.title}"`
      case 'merge_change':
        return `Merge approved change ${args.id}`
      case 'approve_change':
        return `Approve change ${args.id}`
      case 'reject_change':
        return `Reject change ${args.id}`
      default:
        return `Outcome verification ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const outcomeVerifyTools: AgentTool[] = [outcomeVerifyTool]
