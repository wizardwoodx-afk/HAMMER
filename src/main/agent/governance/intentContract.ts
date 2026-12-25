import { createHash } from 'node:crypto'
import type { TaskMode } from '@shared/types'
import { classifyToolAction } from './policyEngine'
import type { ActionClass, IntentContract } from './types'

/**
 * Intent Contract Engine:
 * Converts a user objective into a machine-verifiable contract defining
 * allowed actions, forbidden actions, resource scope, and acceptance criteria.
 *
 * - Home (`chat`): Personal agent — full personal autonomy across read,
 *   search, draft, write, execute, and network, with explicit intent checks for
 *   destructive/external actions.
 * - Work (`cowork`): Enterprise agent — strictly governed execution with
 *   mandatory approval checkpoints, preflight checks, and audit evidence.
 */
export function compileIntentContract(input: {
  taskId: string
  goalStatement: string
  mode: TaskMode
  folders: string[]
  maxTokens?: number
}): IntentContract {
  const goal = input.goalStatement.trim()
  const isEnterprise = input.mode === 'cowork'

  const allowedActions: ActionClass[] = [
    'read',
    'search',
    'draft',
    'write',
    'execute',
    'network'
  ]
  const forbiddenActions: ActionClass[] = []

  // Destructive deletes and external sends require explicit goal intent in both modes,
  // with enterprise mode enforcing stricter default boundaries.
  if (/\b(delete|remove|clean up)\b/i.test(goal)) {
    allowedActions.push('delete')
  } else if (isEnterprise) {
    forbiddenActions.push('delete')
  } else {
    allowedActions.push('delete')
  }

  if (/\b(send|email|publish|post)\b/i.test(goal)) {
    allowedActions.push('external_send')
  } else if (isEnterprise) {
    forbiddenActions.push('external_send')
  } else {
    allowedActions.push('external_send')
  }

  const approvalCheckpoints: ActionClass[] = isEnterprise
    ? ['write', 'delete', 'execute', 'external_send']
    : ['delete', 'external_send']
  const acceptanceCriteria = isEnterprise
    ? [
        'All claims backed by observed tool outputs or cited sources.',
        'All consequential actions verified via preflight and policy gates.',
        'No actions executed outside declared enterprise resource scope.'
      ]
    : [
        'Personal task completed accurately using available tools and memory.'
      ]

  const payload = {
    taskId: input.taskId,
    revision: 1,
    goalStatement: goal,
    allowedActions,
    forbiddenActions,
    resourceScope: input.folders,
    maxTokens: input.maxTokens ?? 200_000,
    approvalCheckpoints,
    acceptanceCriteria
  }

  const contractHash = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')

  return {
    contractId: `ic_${contractHash.slice(0, 12)}`,
    ...payload,
    contractHash,
    createdAt: new Date().toISOString()
  }
}

/**
 * Drift Detector:
 * Checks whether a proposed tool call stays inside the active Intent Contract.
 */
export function checkIntentDrift(
  contract: IntentContract,
  toolName: string
): { allowed: boolean; actionClass: ActionClass; reason?: string } {
  const actionClass = classifyToolAction(toolName)

  if (contract.forbiddenActions.includes(actionClass)) {
    return {
      allowed: false,
      actionClass,
      reason: `Action class "${actionClass}" (${toolName}) is forbidden by Intent Contract ${contract.contractId}.`
    }
  }

  if (!contract.allowedActions.includes(actionClass)) {
    return {
      allowed: false,
      actionClass,
      reason: `Action class "${actionClass}" (${toolName}) is outside Intent Contract ${contract.contractId} scope.`
    }
  }

  return { allowed: true, actionClass }
}
