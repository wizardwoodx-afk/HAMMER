import type { PermissionMode, TaskMode } from '@shared/types'
import type {
  BoundaryCheck,
  ClaritySlot,
  DecisionGateEvaluation,
  DecisionOutcome,
  HarnessDepth
} from './types'

const TRIVIAL_GREETING_RE =
  /^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|ping|status)\b[!?. ]*$/i

const HIGH_STAKES_RE =
  /\b(delete|remove|drop|wipe|format|deploy|publish|send|email|transfer|pay|buy|migrate|refactor|architecture|security|credential|secret|kill|terminate|production|prod)\b/i

const DELIBERATE_RE =
  /\b(plan|design|compare|analyze|audit|strategy|tradeoff|why|how|debug|investigate|architect|review|explain|decide|should we)\b/i

const READ_ONLY_TOOLS = new Set([
  'read_file',
  'search_files',
  'list_dir',
  'grep_search',
  'web_search',
  'web_fetch',
  'memory_search',
  'subagent_run'
])

const IRREVERSIBLE_TOOLS = new Set([
  'delete_path',
  'move_path',
  'run_command',
  'shell',
  'send_email',
  'publish',
  'webhook_send'
])

const DESTRUCTIVE_COMMAND_RE =
  /\b(rm\s+-rf|del\s+\/|rmdir|format|diskpart|drop\s+table|truncate|git\s+push\s+--force|git\s+reset\s+--hard|shutdown|taskkill)\b/i

const EXTERNAL_MUTATION_RE =
  /\b(curl\s+.*-X\s*(POST|PUT|DELETE|PATCH)|Invoke-RestMethod.*-Method\s*(Post|Put|Delete)|npm\s+publish|git\s+push)\b/i

/**
 * Adaptive Cognitive Router: determines how deep the SelfImpulse Harness
 * must run for a given turn so simple queries stay fast while complex or
 * consequential work gets full structural rigor.
 */
export function classifyHarnessDepth(input: {
  userMessage: string
  mode: TaskMode
  folders?: string[]
}): HarnessDepth {
  const text = input.userMessage.trim()
  if (!text || (text.length < 48 && TRIVIAL_GREETING_RE.test(text))) {
    return 'fast'
  }
  if (HIGH_STAKES_RE.test(text)) {
    return 'governed'
  }
  if (input.mode === 'cowork' && (input.folders?.length ?? 0) > 0) {
    return 'governed'
  }
  if (DELIBERATE_RE.test(text) || text.length > 140) {
    return 'deliberate'
  }
  return 'fast'
}

/**
 * #9 Auto-Yes Trap + #11 24 Questions:
 * Evaluates capacity, scope, and clarity slots before any model execution.
 */
export function evaluateBoundary(input: {
  userMessage: string
  mode: TaskMode
  folders: string[]
  availableTools: string[]
}): BoundaryCheck {
  const text = input.userMessage.trim()
  const missingSlots: ClaritySlot[] = []

  if (!text) {
    missingSlots.push('what')
    return {
      allowed: false,
      reason: 'No task objective was provided.',
      alternative: 'Describe what outcome you want and any constraints.',
      missingSlots
    }
  }

  // If the user asks to edit/modify/delete files in Work without a workspace
  // or any path/target, flag the missing `where` slot early instead of guessing.
  const asksFileMutation = /\b(edit|modify|delete|refactor|rename|create|fix)\b.*\b(file|folder|repo|project|codebase|workspace)\b/i.test(
    text
  )
  const hasExplicitPath = /([a-zA-Z]:\\|\/[\w.-]+|\.\w{1,6}\b)/.test(text)
  if (input.mode === 'cowork' && asksFileMutation && input.folders.length === 0 && !hasExplicitPath) {
    missingSlots.push('where')
  }

  // Check if the user explicitly requests a capability whose tool is absent
  const asksTerminal = /\b(run command|execute shell|terminal)\b/i.test(text)
  if (
    asksTerminal &&
    !input.availableTools.some((t) => t === 'run_command' || t === 'shell')
  ) {
    return {
      allowed: false,
      reason: "I can't run shell commands in this mode or permission configuration.",
      alternative:
        'I can analyze the code, draft the exact commands for you to run, or switch to Work with shell access enabled.',
      missingSlots
    }
  }

  return {
    allowed: true,
    missingSlots
  }
}

/**
 * #13 Decision Tree (Reversibility → Survivability → Uncertainty):
 * Deterministic pre-execution gate for every tool call.
 */
export function evaluateDecisionGate(input: {
  toolName: string
  args: Record<string, unknown>
  mode: TaskMode
  permissionMode: PermissionMode
}): DecisionGateEvaluation {
  const { toolName, args } = input

  if (READ_ONLY_TOOLS.has(toolName)) {
    return {
      toolName,
      reversible: true,
      downsideSurvivable: true,
      probabilitiesKnown: true,
      outcome: 'decide_and_test',
      requiresApproval: false,
      requiresSecondOrder: false,
      requiresFallback: false,
      rationale: 'Read-only operation; reversible with no state mutation.'
    }
  }

  const cmd = typeof args.command === 'string' ? args.command : ''
  const isDestructiveCmd = DESTRUCTIVE_COMMAND_RE.test(cmd)
  const isExternalMutation = EXTERNAL_MUTATION_RE.test(cmd)

  const reversible =
    !IRREVERSIBLE_TOOLS.has(toolName) && !isDestructiveCmd && !isExternalMutation
  const downsideSurvivable =
    toolName !== 'delete_path' && !isDestructiveCmd
  const probabilitiesKnown =
    toolName !== 'run_command' && toolName !== 'shell' && !isExternalMutation

  let outcome: DecisionOutcome = 'decide_and_test'
  if (!downsideSurvivable) {
    outcome = 'protect_against_ruin'
  } else if (!reversible) {
    outcome = 'slow_down_and_approve'
  } else if (!probabilitiesKnown) {
    outcome = 'build_flexibility'
  }

  const requiresApproval =
    !downsideSurvivable ||
    !reversible ||
    input.permissionMode === 'manual' ||
    input.permissionMode === 'plan'

  return {
    toolName,
    reversible,
    downsideSurvivable,
    probabilitiesKnown,
    outcome,
    requiresApproval,
    requiresSecondOrder: !reversible || !downsideSurvivable,
    requiresFallback: !downsideSurvivable || !probabilitiesKnown,
    rationale: !downsideSurvivable
      ? 'Irreversible with non-survivable downside; protect against ruin and require explicit approval.'
      : !reversible
        ? 'Irreversible or external side effect; slow down and require approval.'
        : !probabilitiesKnown
          ? 'Outcome probabilities uncertain; build flexibility with a fallback plan.'
          : 'Reversible and bounded; safe to decide and test.'
  }
}
