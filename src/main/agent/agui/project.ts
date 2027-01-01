import type {
  ApprovalRequest,
  Artifact,
  BrowserState,
  PlanItem,
  SubagentRun,
  Task
} from '@shared/types'
import { AGUI_LIMITS } from './limits'
import { maskUrlSecrets, redactAndTruncate, truncate } from './sanitize'
import type {
  AgUiApprovalView,
  AgUiArtifactView,
  AgUiBrowserView,
  AgUiPlanItemView,
  AgUiState,
  AgUiSubagentView,
  AgUiTaskView,
  JsonPatchOperation
} from './types'

/**
 * The projection from our task model into the AG-UI state document.
 *
 * State is the non-conversational half of a task: metadata, the plan, files
 * produced, the browser, sub-agents and pending approvals. It is a view, not a
 * copy of the Task: messages stream as text events, steps become tool-call
 * events, and everything a remote client does not need (workspace paths,
 * screenshots, provider settings, sub-agent transcripts) is left out here.
 */

export function initialAgUiState(): AgUiState {
  return {
    schemaVersion: 1,
    task: null,
    plan: [],
    artifacts: {},
    browser: null,
    subagents: {},
    approvals: {}
  }
}

export function projectTask(task: Task): AgUiTaskView {
  return {
    id: task.id,
    title: truncate(task.title, AGUI_LIMITS.maxShortTextChars),
    status: task.status,
    mode: task.mode,
    permissionMode: task.permissionMode,
    ...(task.planReturnMode ? { planReturnMode: task.planReturnMode } : {}),
    ...(task.agentRole ? { agentRole: task.agentRole } : {}),
    ...(task.pinned !== undefined ? { pinned: task.pinned } : {}),
    ...(task.archived !== undefined ? { archived: task.archived } : {}),
    ...(task.labels
      ? { labels: task.labels.slice(0, 20).map((label) => truncate(label, 64)) }
      : {}),
    ...(task.error ? { error: redactAndTruncate(task.error, AGUI_LIMITS.maxShortTextChars) } : {}),
    ...(task.stop
      ? {
          stop: {
            reason: redactAndTruncate(task.stop.reason, AGUI_LIMITS.maxShortTextChars),
            at: task.stop.at
          }
        }
      : {}),
    ...(task.usage
      ? {
          usage: {
            input: task.usage.input,
            output: task.usage.output,
            total: task.usage.total
          }
        }
      : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.completedAt ? { completedAt: task.completedAt } : {})
  }
}

export function projectPlanItem(item: PlanItem): AgUiPlanItemView {
  return {
    id: item.id,
    text: truncate(item.text, AGUI_LIMITS.maxSummaryChars),
    status: item.status
  }
}

export function projectArtifact(artifact: Artifact): AgUiArtifactView {
  return {
    id: artifact.id,
    name: truncate(artifact.name, AGUI_LIMITS.maxShortTextChars),
    kind: artifact.kind,
    ...(artifact.mimeType ? { mimeType: artifact.mimeType } : {}),
    size: artifact.size,
    createdAt: artifact.createdAt,
    ...(artifact.messageId ? { messageId: artifact.messageId } : {})
  }
}

export function projectBrowser(browser: BrowserState): AgUiBrowserView {
  return {
    url: maskUrlSecrets(browser.url),
    title: truncate(browser.title, AGUI_LIMITS.maxShortTextChars),
    ...(browser.open !== undefined ? { open: browser.open } : {}),
    ...(browser.loading !== undefined ? { loading: browser.loading } : {}),
    ...(browser.canGoBack !== undefined ? { canGoBack: browser.canGoBack } : {}),
    ...(browser.canGoForward !== undefined ? { canGoForward: browser.canGoForward } : {}),
    ...(browser.embedded !== undefined ? { embedded: browser.embedded } : {}),
    ...(browser.ownerLabel ? { ownerLabel: truncate(browser.ownerLabel, 128) } : {}),
    ...(browser.lastAction ? { lastAction: truncate(browser.lastAction, AGUI_LIMITS.maxShortTextChars) } : {}),
    updatedAt: browser.updatedAt
  }
}

export function projectSubagent(run: SubagentRun): AgUiSubagentView {
  return {
    id: run.id,
    taskId: run.taskId,
    role: run.role,
    status: run.status,
    startedAt: run.startedAt,
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(run.instruction
      ? { instruction: redactAndTruncate(run.instruction, AGUI_LIMITS.maxInstructionChars) }
      : {}),
    ...(run.error ? { error: redactAndTruncate(run.error, AGUI_LIMITS.maxSummaryChars) } : {}),
    ...(run.result
      ? {
          summary: redactAndTruncate(run.result.summary, AGUI_LIMITS.maxSummaryChars),
          findings: run.result.findings.length,
          ...(run.result.artifacts ? { artifacts: run.result.artifacts.length } : {})
        }
      : {}),
    ...(run.turns ? { turns: run.turns.length } : {}),
    ...(run.permissions
      ? {
          permissions: {
            categories: run.permissions.categories.slice(0, 50).map((item) => truncate(item, 128)),
            withheldCategories: run.permissions.withheldCategories
              .slice(0, 50)
              .map((item) => truncate(item, 128)),
            grantedTools: run.permissions.grantedTools.slice(0, 50).map((item) => truncate(item, 128)),
            folders: run.permissions.folders.length,
            inheritedGrants: run.permissions.inheritedGrants.length
          }
        }
      : {})
  }
}

/**
 * The approval as a remote client may see it. Deliberately absent: `details`,
 * the review's diff lines or library-page content, the grant folder, and the
 * escalation decision records. Those are either file contents or the identity
 * of other approvers, and the client answers through `respondApproval`, which
 * keeps the broker's own checks in the loop.
 */
export function projectApproval(request: ApprovalRequest): AgUiApprovalView {
  return {
    id: request.id,
    taskId: request.taskId,
    tool: request.tool,
    title: redactAndTruncate(request.title, AGUI_LIMITS.maxShortTextChars),
    summary: redactAndTruncate(request.summary, AGUI_LIMITS.maxSummaryChars),
    risk: request.risk,
    allowAlways: request.allowAlways,
    ...(request.options
      ? {
          options: request.options
            .slice(0, AGUI_LIMITS.maxApprovalOptions)
            .map((option) => redactAndTruncate(option, AGUI_LIMITS.maxShortTextChars))
        }
      : {}),
    ...(request.expiresAt ? { expiresAt: request.expiresAt } : {}),
    ...(request.actionClass ? { actionClass: request.actionClass } : {}),
    ...(request.actionLabel
      ? { actionLabel: truncate(request.actionLabel, AGUI_LIMITS.maxShortTextChars) }
      : {}),
    ...(request.fingerprint ? { fingerprint: truncate(request.fingerprint, 256) } : {}),
    createdAt: request.createdAt,
    ...(request.review
      ? {
          review:
            request.review.kind === 'diff'
              ? {
                  kind: 'diff',
                  added: request.review.added,
                  removed: request.review.removed,
                  truncated: request.review.truncated
                }
              : { kind: request.review.kind }
        }
      : {}),
    ...(request.escalation
      ? {
          escalation: {
            requiredRole: truncate(request.escalation.requiredRole, 128),
            dualApproval: request.escalation.dualApproval,
            requiredApprovers: request.escalation.requiredApprovers,
            state: request.escalation.state,
            reason: redactAndTruncate(request.escalation.reason, AGUI_LIMITS.maxSummaryChars)
          }
        }
      : {})
  }
}

/** The task snapshot is authoritative for the fields it carries. Sub-agent
 *  runs and approvals come from their own events and are preserved. */
export function applyTaskToState(state: AgUiState, task: Task): AgUiState {
  return {
    ...state,
    task: projectTask(task),
    plan: task.plan.map(projectPlanItem),
    artifacts: Object.fromEntries(
      task.artifacts.map((artifact) => [artifact.id, projectArtifact(artifact)])
    ),
    browser: task.browser ? projectBrowser(task.browser) : null
  }
}

export function withArtifact(state: AgUiState, artifact: Artifact): AgUiState {
  const view = projectArtifact(artifact)
  return { ...state, artifacts: { ...state.artifacts, [view.id]: view } }
}

export function withBrowser(state: AgUiState, browser: BrowserState): AgUiState {
  return { ...state, browser: projectBrowser(browser) }
}

export function withSubagent(state: AgUiState, run: SubagentRun): AgUiState {
  const view = projectSubagent(run)
  return { ...state, subagents: { ...state.subagents, [view.id]: view } }
}

export function withApproval(state: AgUiState, request: ApprovalRequest): AgUiState {
  const view = projectApproval(request)
  return { ...state, approvals: { ...state.approvals, [view.id]: view } }
}

export function withoutApproval(state: AgUiState, approvalId: string): AgUiState {
  if (!(approvalId in state.approvals)) return state
  const approvals = { ...state.approvals }
  delete approvals[approvalId]
  return { ...state, approvals }
}

/** Whether two projected values are the same JSON document. */
export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * The RFC 6902 delta between two state documents, in a fixed order:
 * task, plan, artifacts, browser, subagents, approvals. Record keys are
 * sorted, so the same pair of states always produces the same operations.
 */
export function diffAgUiState(prev: AgUiState, next: AgUiState): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = []
  if (!sameJson(prev.task, next.task)) ops.push({ op: 'replace', path: '/task', value: next.task })
  if (!sameJson(prev.plan, next.plan)) ops.push({ op: 'replace', path: '/plan', value: next.plan })
  diffRecord(prev.artifacts, next.artifacts, '/artifacts', ops)
  if (!sameJson(prev.browser, next.browser)) {
    ops.push({ op: 'replace', path: '/browser', value: next.browser })
  }
  diffRecord(prev.subagents, next.subagents, '/subagents', ops)
  diffRecord(prev.approvals, next.approvals, '/approvals', ops)
  return ops
}

function diffRecord(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
  base: string,
  ops: JsonPatchOperation[]
): void {
  const keys = [...new Set([...Object.keys(prev), ...Object.keys(next)])].sort()
  for (const key of keys) {
    const path = `${base}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`
    const before = prev[key]
    const after = next[key]
    if (after === undefined) {
      if (before !== undefined) ops.push({ op: 'remove', path })
    } else if (before === undefined) {
      ops.push({ op: 'add', path, value: after })
    } else if (!sameJson(before, after)) {
      ops.push({ op: 'replace', path, value: after })
    }
  }
}
