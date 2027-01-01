import type {
  BiasAuditResult,
  CognitiveBiasKind,
  HarnessState,
  ImpasseRecord,
  ThoughtArchitecture,
  ThoughtArchitectureKind
} from './types'

/**
 * #14 The Properties of Visual Thought (Reality Drift Framework):
 * Every visual/structural representation reveals one relationship and hides another.
 */
export const THOUGHT_ARCHITECTURE_PROPERTIES: Record<
  ThoughtArchitectureKind,
  { reveals: string; hides: string }
> = {
  timeline: {
    reveals: 'sequence and change',
    hides: 'simultaneous causes'
  },
  hierarchy: {
    reveals: 'order and dependency',
    hides: 'reciprocity and ambiguity'
  },
  cluster: {
    reveals: 'association and similarity',
    hides: 'causal direction'
  },
  sequence: {
    reveals: 'stages and transitions',
    hides: 'feedback and interruption'
  },
  comparison: {
    reveals: 'difference and proportion',
    hides: 'shared context'
  },
  causal_chain: {
    reveals: 'directional influence',
    hides: 'multiple interacting causes'
  },
  feedback_loop: {
    reveals: 'recursion and reinforcement',
    hides: 'external conditions'
  },
  constellation: {
    reveals: 'distributed relationships',
    hides: 'priority and sequence'
  },
  spectrum: {
    reveals: 'gradual variation',
    hides: 'category breaks'
  },
  tension: {
    reveals: 'opposition and tradeoff',
    hides: 'possible synthesis'
  },
  layer: {
    reveals: 'depth and accumulation',
    hides: 'movement across levels'
  },
  open_field: {
    reveals: 'plurality and emergence',
    hides: 'stable boundaries'
  },
  bridge_analogy: {
    reveals: 'structural correspondence across domains',
    hides: 'where the analogy breaks'
  },
  matrix: {
    reveals: 'coverage across two dimensions',
    hides: 'what the empty cells mean'
  },
  funnel: {
    reveals: 'attrition between stages',
    hides: 'which items left and why'
  },
  quadrant: {
    reveals: 'position on two axes',
    hides: 'the third dimension and the axis choice'
  }
}

/** Tools that read evidence rather than changing state. */
const READ_TOOLS = ['read_file', 'search_files', 'web_fetch', 'web_search']
/** Tools that change state. */
const MUTATION_TOOLS = ['write_file', 'edit_file', 'move_path', 'delete_path']
/** Tools whose success after a mutation counts as a check on it. */
const VERIFY_TOOLS = ['read_file', 'run_command', 'verify', 'search_files']

function isRead(entry: { tool: string; isError: boolean }): boolean {
  return !entry.isError && READ_TOOLS.includes(entry.tool)
}

function successfulReads(state: HarnessState) {
  return state.toolHistory.filter(isRead)
}

/** True when nothing verified the state after the last mutation. */
function unverifiedAfterLastMutation(state: HarnessState): boolean {
  if (state.mutatedPaths.length === 0) return false
  const lastMutationIdx = findLastIndex(state.toolHistory, (entry) =>
    MUTATION_TOOLS.includes(entry.tool)
  )
  if (lastMutationIdx < 0) return false
  return !state.toolHistory
    .slice(lastMutationIdx + 1)
    .some((entry) => !entry.isError && VERIFY_TOOLS.includes(entry.tool))
}

/** A path that was written before anything ever read it. */
function hasBlindWrite(state: HarnessState): boolean {
  if (state.mutatedPaths.length === 0) return false
  const readSoFar = new Set<string>()
  const mutatedInTrace = new Set<string>()
  for (const entry of state.toolHistory) {
    if (isRead(entry) && entry.target !== undefined) readSoFar.add(entry.target)
    if (MUTATION_TOOLS.includes(entry.tool) && entry.target !== undefined) {
      mutatedInTrace.add(entry.target)
      if (state.mutatedPaths.includes(entry.target) && !readSoFar.has(entry.target)) return true
    }
  }
  // A path reported as mutated that the trace never touched was never read either.
  return state.mutatedPaths.some((path) => !mutatedInTrace.has(path))
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of items) {
    const k = key(item)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return counts
}

/**
 * #6 Cognitive Biases Guard:
 * Deterministically audits the turn's execution trace before allowing final
 * delivery. Every bias is a real predicate over `HarnessState` — none returns
 * a constant — and every one carries its own corrective action.
 */
export const BIAS_CHECKS: readonly {
  kind: CognitiveBiasKind
  detect: (state: HarnessState) => boolean
  correctiveAction: string
}[] = [
  {
    kind: 'sunk_cost',
    detect: (state) => state.failedToolStreak >= 3,
    correctiveAction:
      'Stop repeating the failing approach; re-enter the design spiral, question assumptions, and pick an alternative path.'
  },
  {
    kind: 'anchoring',
    detect: (state) =>
      state.depth !== 'fast' && state.mutatedPaths.length > 0 && state.distinctSourcesRead <= 1,
    correctiveAction:
      'Verify at least one independent source or related file before finalizing changes.'
  },
  {
    kind: 'confirmation',
    detect: (state) => state.depth === 'governed' && unverifiedAfterLastMutation(state),
    correctiveAction:
      'Run a post-edit verification (read back, typecheck, or test) to disconfirm hidden regressions.'
  },
  {
    kind: 'availability',
    detect: (state) => {
      if (state.depth === 'fast') return false
      const reads = successfulReads(state).filter((entry) => entry.target !== undefined)
      return [...countBy(reads, (entry) => entry.target as string).values()].some(
        (count) => count >= 3
      )
    },
    correctiveAction:
      'The same source was re-read three or more times; go and read something independent instead of the material already at hand.'
  },
  {
    kind: 'status_quo',
    detect: (state) =>
      [...countBy(state.toolHistory, (entry) => `${entry.tool}\u0000${entry.target ?? ''}`).values()].some(
        (count) => count >= 3
      ),
    correctiveAction:
      'The identical call was made three or more times; name what it is expected to change and switch approach if nothing did.'
  },
  {
    kind: 'survivorship',
    detect: hasBlindWrite,
    correctiveAction:
      'A path was changed without ever being read first; read the current state before writing over it.'
  },
  {
    kind: 'overconfidence',
    detect: (state) => state.depth === 'deliberate' && unverifiedAfterLastMutation(state),
    correctiveAction:
      'Deliberate work shipped unverified; state the one check that would most cheaply prove this wrong and run it.'
  },
  {
    kind: 'premature_closure',
    detect: (state) => state.mutatedPaths.length > 0 && state.lastGate === undefined,
    correctiveAction:
      'State changed without passing the decision gate; gate the remaining mutations and re-check reversibility.'
  },
  {
    kind: 'framing',
    detect: (state) => state.mutatedPaths.length > 0 && state.clarity.missingSlots.length > 0,
    correctiveAction:
      'Required context was still missing when state changed; ask for it or state the assumption you are acting on.'
  },
  {
    kind: 'planning_fallacy',
    detect: (state) => state.spiralCount >= 2,
    correctiveAction:
      'The plan had to be re-entered twice; re-estimate the remaining work from what the trace shows, not from the original plan.'
  },
  {
    kind: 'loss_aversion',
    detect: (state) =>
      state.lastGate !== undefined &&
      !state.lastGate.reversible &&
      !state.lastGate.requiresApproval,
    correctiveAction:
      'An irreversible action passed without approval; route it back through the gate with a named blast radius.'
  },
  {
    kind: 'illusion_of_validity',
    detect: (state) => {
      if (state.depth === 'fast' || state.mutatedPaths.length === 0) return false
      const reads = successfulReads(state).filter((entry) => entry.target !== undefined)
      return (
        reads.length > 0 && reads.every((entry) => state.mutatedPaths.includes(entry.target as string))
      )
    },
    correctiveAction:
      'Every source read was produced by this turn; the evidence is the artefact, so check it against something this turn did not write.'
  },
  {
    kind: 'overreliance',
    detect: (state) => {
      if (state.depth === 'fast' || state.toolHistory.length < 5) return false
      const counts = countBy(state.toolHistory, (entry) => entry.tool)
      const largest = Math.max(...counts.values())
      return largest / state.toolHistory.length >= 0.8
    },
    correctiveAction:
      'One tool supplied almost the whole trace; confirm the conclusion with a different instrument before delivering.'
  }
]

/**
 * Runs every bias check over the turn's trace.
 */
export function auditCognitiveBiases(state: HarnessState): BiasAuditResult {
  const triggered: CognitiveBiasKind[] = []
  const actions: string[] = []

  for (const check of BIAS_CHECKS) {
    if (!check.detect(state)) continue
    triggered.push(check.kind)
    actions.push(
      check.kind === 'framing'
        ? `Required context (${state.clarity.missingSlots.join(', ')}) was still missing when state changed; ask for it or state the assumption you are acting on.`
        : check.correctiveAction
    )
  }
  return {
    passed: triggered.length === 0,
    triggeredBiases: triggered,
    correctiveAction: actions.length ? actions.join(' ') : undefined
  }
}

/**
 * #5/#14/#2 Thought Architecture Builder:
 * Packages structured reasoning with explicit reveals/hides anti-drift metadata.
 */
export function selectThoughtArchitecture(
  kind: ThoughtArchitectureKind,
  title: string,
  nodes: string[]
): ThoughtArchitecture {
  const props = THOUGHT_ARCHITECTURE_PROPERTIES[kind]
  return {
    kind,
    title,
    reveals: props.reveals,
    hides: props.hides,
    nodes
  }
}

/**
 * The two-strike rule: the same call failing twice in a row is an impasse, not
 * a retry. The record is what the router reads to halt instead of looping.
 */
export function detectImpasse(state: HarnessState): ImpasseRecord | null {
  if (state.failedToolStreak < 2) return null
  const last = state.toolHistory[state.toolHistory.length - 1]
  const previous = state.toolHistory[state.toolHistory.length - 2]
  if (last === undefined || previous === undefined) return null
  if (last.tool !== previous.tool || last.target !== previous.target) return null
  return {
    kind: 'repeated_tool_failure',
    strikes: state.failedToolStreak,
    tool: last.tool,
    target: last.target,
    reason: `${last.tool}${last.target === undefined ? '' : ` on ${last.target}`} failed ${state.failedToolStreak} times in a row`,
    correctiveAction:
      'Halt: do not issue the same call again. Report what was tried, what failed, and what would unblock it.'
  }
}

function findLastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i])) return i
  }
  return -1
}
