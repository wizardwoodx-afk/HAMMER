/**
 * RewindGuard — classify every tool action before it runs, and keep an
 * honest undo plan for what has run.
 *
 * Nothing here promises "undo everything". Each action is classified
 * first:
 *
 *   read-only     — no side effects; runs freely, skipped on revert.
 *   reversible    — a local file write; a pre-action snapshot of the
 *                   target path is the undo operator.
 *   compensable   — not directly undoable, but a registered compensating
 *                   tool can be staged at action time and run on revert.
 *   irreversible  — sent, posted, paid, submitted, destroyed, or run
 *                   through a shell; these always wait for a human
 *                   (gate 'approve'), and revert reports them as
 *                   cannot-undo rather than inventing a rollback.
 *
 * `classifyAction()` is the pure, static table. The class adds a
 * compensation registry: a registered compensating tool turns a
 * conservatively-classified write (and a file delete with a path) into
 * compensable/gate 'compensate-first'. Registration never downgrades a
 * send/pay/submit/shell/destructive action: a follow-up message does
 * not unsend the original, so those stay irreversible/approve.
 *
 * `sideEffect: 'read'` is honoured — except that irreversible verb
 * patterns are checked first, so a send tool mislabeled as read still
 * gates on a human.
 *
 * Pure in-memory: records live in the instance, timestamps come from
 * the injectable `now`.
 */

export type ReversibilityClass = 'read-only' | 'reversible' | 'compensable' | 'irreversible'

export interface ToolActionInput {
  tool: string
  args?: Record<string, unknown>
  sideEffect?: string
  risk?: string
}

export interface ActionClassification {
  tool: string
  reversibility: ReversibilityClass
  gate: 'run' | 'approve' | 'compensate-first'
  reason: string
  compensationTool?: string
  snapshotTarget?: string
}

export interface RewindRecord {
  seq: number
  taskId: string
  tool: string
  reversibility: ReversibilityClass
  gate: ActionClassification['gate']
  at: string
  snapshotTarget?: string
  compensationTool?: string
  note?: string
}

export interface RevertStep {
  seq: number
  tool: string
  reversibility: ReversibilityClass
  action: 'restore-snapshot' | 'run-compensation' | 'cannot-undo'
  detail: string
}

export class RewindGuardError extends Error {
  override readonly name: string = 'RewindGuardError'
}

const READ_TOKENS = new Set([
  'browse',
  'check',
  'describe',
  'fetch',
  'find',
  'get',
  'inspect',
  'list',
  'lookup',
  'navigate',
  'open',
  'query',
  'read',
  'search',
  'show',
  'status',
  'view'
])

const WRITE_TOKENS = new Set([
  'append',
  'copy',
  'create',
  'edit',
  'insert',
  'modify',
  'move',
  'rename',
  'replace',
  'save',
  'update',
  'write'
])

/** Irreversible regardless of position or a declared read side effect. */
const HARD_IRREVERSIBLE_TOKENS = new Set([
  'charge',
  'delete',
  'destroy',
  'drop',
  'pay',
  'publish',
  'purge',
  'remove',
  'send',
  'sent',
  'submit',
  'transfer',
  'truncate',
  'wipe'
])

/** Irreversible unless a read token covers the name (`get_post`, `read_post`). */
const SOFT_IRREVERSIBLE_TOKENS = new Set(['payment', 'payments', 'post'])

const EMAIL_TOKENS = new Set(['email', 'emails', 'mail', 'message', 'messages'])

const SHELL_TOKENS = new Set(['bash', 'sh', 'shell', 'terminal'])

const READ_ONLY_SHELL_COMMANDS = new Set([
  'cat',
  'dir',
  'echo',
  'head',
  'ls',
  'pwd',
  'tail',
  'type',
  'whoami'
])

const READ_ONLY_GIT_SUBCOMMANDS = new Set(['diff', 'log', 'show', 'status'])

/** Split camelCase and separators into lowercase word tokens. */
function tokenize(tool: string): string[] {
  const spaced = String(tool ?? '')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  return spaced
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== '')
}

function snapshotTargetFrom(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'filePath', 'filepath', 'target', 'file_path']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

function isShellTool(tokens: string[]): boolean {
  if (tokens.some((token) => SHELL_TOKENS.has(token))) return true
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const first = tokens[i]
    if ((first === 'run' || first === 'execute' || first === 'exec') && tokens[i + 1] === 'command') {
      return true
    }
  }
  return tokens.length === 1 && tokens[0] === 'exec'
}

function commandName(raw: string): string {
  const unquoted = raw.replace(/^["']|["']$/g, '')
  const parts = unquoted.replace(/\\/g, '/').split('/')
  return (parts[parts.length - 1] ?? '').toLowerCase()
}

/**
 * Obvious read-only shell commands only: ls/cat/pwd/echo/whoami/dir and
 * inspection forms of git. Compound commands, redirects and command
 * substitution are never obviously read-only, so they stay gated.
 */
function isReadOnlyShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed === '') return false
  if (/[\n\r;&|<>`]/.test(trimmed) || trimmed.includes('$(')) return false
  const parts = trimmed.split(/\s+/).filter((part) => part !== '')
  const first = commandName(parts[0] ?? '')
  if (READ_ONLY_SHELL_COMMANDS.has(first)) return true
  if (first === 'git') {
    const subcommand = commandName(parts[1] ?? '')
    return READ_ONLY_GIT_SUBCOMMANDS.has(subcommand) && !trimmed.includes('--output')
  }
  return false
}

function isFileDelete(tokens: string[], args: Record<string, unknown>): boolean {
  const deletes = tokens.includes('delete') || tokens.includes('remove')
  return deletes && snapshotTargetFrom(args) !== undefined
}

/**
 * The pure, static classification table. No registry is consulted here:
 * a compensation can only be applied by the RewindGuard class method.
 * Unknown tools never default to reversible/run.
 */
export function classifyAction(input: ToolActionInput): ActionClassification {
  const tool = String(input?.tool ?? '')
  const tokens = tokenize(tool)
  const args = input.args ?? {}
  const snapshotTarget = snapshotTargetFrom(args)
  const sideEffect =
    typeof input?.sideEffect === 'string' ? input.sideEffect.trim().toLowerCase() : ''

  if (isShellTool(tokens)) {
    const command =
      typeof args.command === 'string'
        ? args.command
        : typeof args.cmd === 'string'
          ? args.cmd
          : undefined
    if (command !== undefined && isReadOnlyShellCommand(command)) {
      return {
        tool,
        reversibility: 'read-only',
        gate: 'run',
        reason: `Obvious read-only shell command "${command.trim()}" has no side effects.`
      }
    }
    return {
      tool,
      reversibility: 'irreversible',
      gate: 'approve',
      reason: 'Shell execution can run any command; it waits for a human.'
    }
  }

  const hasReadToken = tokens.some((token) => READ_TOKENS.has(token))
  const hasWriteToken = tokens.some((token) => WRITE_TOKENS.has(token))

  // Irreversible verbs are checked before sideEffect:'read' (see header):
  // a send/pay/delete tool mislabeled as read must still gate.
  if (tokens.some((token) => HARD_IRREVERSIBLE_TOKENS.has(token))) {
    const deleting =
      tokens.some((token) => token === 'delete' || token === 'remove') &&
      snapshotTarget !== undefined
    return {
      tool,
      reversibility: 'irreversible',
      gate: 'approve',
      reason: deleting
        ? 'File delete is destructive without a registered compensation; it waits for a human.'
        : 'This action cannot be undone once run; it waits for a human.',
      ...(deleting ? { snapshotTarget } : {})
    }
  }

  if (tokens.some((token) => SOFT_IRREVERSIBLE_TOKENS.has(token)) && !(hasReadToken && !hasWriteToken)) {
    return {
      tool,
      reversibility: 'irreversible',
      gate: 'approve',
      reason: 'This action posts or pays outside the device; it waits for a human.'
    }
  }

  if (sideEffect === 'read' || sideEffect === 'readonly' || sideEffect === 'read-only') {
    return {
      tool,
      reversibility: 'read-only',
      gate: 'run',
      reason: 'Declared read-only side effect.'
    }
  }

  if (!hasWriteToken && hasReadToken) {
    return {
      tool,
      reversibility: 'read-only',
      gate: 'run',
      reason: 'Read-only tool name; no side effects.'
    }
  }

  if (tokens.some((token) => EMAIL_TOKENS.has(token))) {
    return {
      tool,
      reversibility: 'irreversible',
      gate: 'approve',
      reason: 'Email/message actions leave the device and cannot be unsent; they wait for a human.'
    }
  }

  if (hasWriteToken) {
    return {
      tool,
      reversibility: 'reversible',
      gate: 'run',
      reason:
        snapshotTarget !== undefined
          ? 'Local file write; the target path can be snapshotted before the write.'
          : 'Local file write without a target path; no snapshot can be captured.',
      ...(snapshotTarget !== undefined ? { snapshotTarget } : {})
    }
  }

  if (sideEffect === 'write') {
    return {
      tool,
      reversibility: 'compensable',
      gate: 'approve',
      reason:
        'Declared write side effect with no known undo; a compensation must be staged or a human approves.',
      ...(snapshotTarget !== undefined ? { snapshotTarget } : {})
    }
  }

  // Control tools (plan-mode transitions, questions to the person) declare
  // sideEffect 'none': they change no files and reach no external system,
  // and any human checkpoint they need is built into the tool itself.
  // Checked last so strong irreversible verbs above still win over a
  // mislabelled 'none'.
  if (sideEffect === 'none') {
    return {
      tool,
      reversibility: 'read-only',
      gate: 'run',
      reason: 'Declared no side effect (control tool); nothing to undo.'
    }
  }

  return {
    tool,
    reversibility: 'compensable',
    gate: 'approve',
    reason:
      'Unrecognized tool; never defaults to reversible. A compensation must be staged or a human approves.',
    ...(snapshotTarget !== undefined ? { snapshotTarget } : {})
  }
}

interface CompensationEntry {
  pattern: string
  compensationTool: string
  description: string
}

/**
 * Stateful guard: a compensation registry plus a per-task, in-memory
 * timeline of classified actions and the revert plan derived from it.
 */
const DEFAULT_MAX_RECORDS_PER_TASK = 10_000

export class RewindGuard {
  private readonly nowFn: () => Date
  private readonly maxRecordsPerTask: number
  private readonly compensations: CompensationEntry[] = []
  private readonly recordsByTask = new Map<string, RewindRecord[]>()
  /** Per-task seq counters, kept apart from the retained records so cap trimming never reuses a seq. */
  private readonly seqByTask = new Map<string, number>()

  constructor(opts?: { now?: () => Date; maxRecordsPerTask?: number }) {
    const cap = opts?.maxRecordsPerTask ?? DEFAULT_MAX_RECORDS_PER_TASK
    if (!Number.isInteger(cap) || cap < 1) {
      throw new RewindGuardError('RewindGuard: maxRecordsPerTask must be a positive integer.')
    }
    this.maxRecordsPerTask = cap
    this.nowFn = typeof opts?.now === 'function' ? opts.now : () => new Date()
  }

  /**
   * Register the compensating tool for a tool name pattern: an exact
   * name, or a prefix pattern ending in `*` (for example `delete_*`).
   * Re-registering the same pattern replaces the previous entry.
   */
  registerCompensation(toolPattern: string, compensationTool: string, description: string): void {
    const pattern = String(toolPattern ?? '').trim()
    const tool = String(compensationTool ?? '').trim()
    if (pattern === '') {
      throw new RewindGuardError('RewindGuard: a tool pattern is required to register a compensation.')
    }
    if (tool === '') {
      throw new RewindGuardError('RewindGuard: a compensation tool is required.')
    }
    const entry: CompensationEntry = {
      pattern,
      compensationTool: tool,
      description: String(description ?? '')
    }
    const existing = this.compensations.findIndex(
      (candidate) => candidate.pattern.toLowerCase() === pattern.toLowerCase()
    )
    if (existing >= 0) this.compensations[existing] = entry
    else this.compensations.push(entry)
  }

  private entryFor(tool: string): CompensationEntry | undefined {
    const name = String(tool ?? '')
    const exact = this.compensations.find(
      (entry) =>
        !entry.pattern.endsWith('*') && entry.pattern.toLowerCase() === name.toLowerCase()
    )
    if (exact) return exact
    return this.compensations.find(
      (entry) =>
        entry.pattern.endsWith('*') &&
        name.toLowerCase().startsWith(entry.pattern.slice(0, -1).toLowerCase())
    )
  }

  /** The registered compensation tool for a tool name, if any. */
  compensationFor(tool: string): string | undefined {
    return this.entryFor(tool)?.compensationTool
  }

  /**
   * Registry-aware classification. A registered compensation turns a
   * conservatively-classified write, a snapshot-less reversible write,
   * and a file delete with a path into compensable/gate
   * 'compensate-first'. Read-only results are untouched, and strong
   * irreversibles (send/pay/submit/shell/destructive) stay
   * irreversible/approve even when a compensation is registered.
   */
  classify(input: ToolActionInput): ActionClassification {
    const base = classifyAction(input)
    const entry = this.entryFor(input?.tool ?? '')
    if (!entry) return base
    if (base.reversibility === 'read-only') return base

    const staged = ` Registered compensation "${entry.compensationTool}" is staged first.`
    if (base.reversibility === 'compensable') {
      return {
        ...base,
        gate: 'compensate-first',
        reason: `${base.reason}${staged}`,
        compensationTool: entry.compensationTool
      }
    }
    if (base.reversibility === 'reversible' && base.snapshotTarget === undefined) {
      return {
        ...base,
        reversibility: 'compensable',
        gate: 'compensate-first',
        reason: `Reversible write with no snapshot target to capture.${staged}`,
        compensationTool: entry.compensationTool
      }
    }
    if (base.reversibility === 'irreversible' && isFileDelete(tokenize(input.tool), input.args ?? {})) {
      return {
        ...base,
        reversibility: 'compensable',
        gate: 'compensate-first',
        reason: `File delete with a registered compensation.${staged}`,
        compensationTool: entry.compensationTool
      }
    }
    return base
  }

  private requireTaskId(taskId: string): void {
    if (String(taskId ?? '').trim() === '') {
      throw new RewindGuardError('RewindGuard: a taskId is required.')
    }
  }

  /**
   * Classify an action and append it to the task timeline with the next
   * per-task seq. The stored record carries the snapshot target and/or
   * compensation tool from the classification, when there is one.
   */
  record(taskId: string, input: ToolActionInput, note?: string): RewindRecord {
    this.requireTaskId(taskId)
    const classification = this.classify(input)
    const at = this.nowFn()
    if (!(at instanceof Date) || !Number.isFinite(at.getTime())) {
      throw new RewindGuardError('RewindGuard: now() must return a valid Date.')
    }
    const existing = this.recordsByTask.get(taskId) ?? []
    const seq = (this.seqByTask.get(taskId) ?? 0) + 1
    this.seqByTask.set(taskId, seq)
    const record: RewindRecord = {
      seq,
      taskId,
      tool: classification.tool,
      reversibility: classification.reversibility,
      gate: classification.gate,
      at: at.toISOString(),
      ...(classification.snapshotTarget !== undefined
        ? { snapshotTarget: classification.snapshotTarget }
        : {}),
      ...(classification.compensationTool !== undefined
        ? { compensationTool: classification.compensationTool }
        : {}),
      ...(note !== undefined ? { note } : {})
    }
    const retained = [...existing, record]
    // Bound per-task memory on long runs: drop the oldest records once the
    // cap is exceeded (seqs keep climbing via seqByTask, so a revert plan
    // never silently rewinds to a reused seq).
    if (retained.length > this.maxRecordsPerTask) {
      retained.splice(0, retained.length - this.maxRecordsPerTask)
    }
    this.recordsByTask.set(taskId, retained)
    return { ...record }
  }

  /** Every record for the task, in seq order. Unknown task = empty. */
  /** Process-wide counts for the status surface (no content, just tallies). */
  stats(): { trackedActions: number; irreversible: number } {
    let trackedActions = 0
    let irreversible = 0
    for (const records of this.recordsByTask.values()) {
      trackedActions += records.length
      for (const record of records) {
        if (record.reversibility === 'irreversible') irreversible += 1
      }
    }
    return { trackedActions, irreversible }
  }

  timeline(taskId: string): RewindRecord[] {
    this.requireTaskId(taskId)
    return (this.recordsByTask.get(taskId) ?? []).map((record) => ({ ...record }))
  }

  /**
   * The revert plan for a task, newest first, optionally stopping at
   * `uptoSeq` (inclusive). Read-only records are skipped. Reversible
   * records with a snapshot restore it; compensable records run their
   * registered compensation; everything else is reported honestly as
   * cannot-undo instead of inventing a rollback.
   */
  planRevert(taskId: string, uptoSeq?: number): RevertStep[] {
    this.requireTaskId(taskId)
    const records = this.recordsByTask.get(taskId) ?? []
    const selected =
      uptoSeq !== undefined ? records.filter((record) => record.seq <= uptoSeq) : [...records]
    const steps: RevertStep[] = []
    for (const record of [...selected].reverse()) {
      if (record.reversibility === 'read-only') continue
      if (record.reversibility === 'reversible' && record.snapshotTarget !== undefined) {
        steps.push({
          seq: record.seq,
          tool: record.tool,
          reversibility: record.reversibility,
          action: 'restore-snapshot',
          detail: `Restore the pre-action snapshot of "${record.snapshotTarget}".`
        })
      } else if (record.reversibility === 'reversible') {
        steps.push({
          seq: record.seq,
          tool: record.tool,
          reversibility: record.reversibility,
          action: 'cannot-undo',
          detail: `No pre-action snapshot was captured for "${record.tool}", so this write cannot be undone automatically.`
        })
      } else if (record.reversibility === 'compensable' && record.compensationTool !== undefined) {
        steps.push({
          seq: record.seq,
          tool: record.tool,
          reversibility: record.reversibility,
          action: 'run-compensation',
          detail: `Run compensation "${record.compensationTool}" for "${record.tool}".`
        })
      } else if (record.reversibility === 'compensable') {
        steps.push({
          seq: record.seq,
          tool: record.tool,
          reversibility: record.reversibility,
          action: 'cannot-undo',
          detail: `No compensation tool is registered for "${record.tool}", so this action cannot be undone automatically.`
        })
      } else {
        steps.push({
          seq: record.seq,
          tool: record.tool,
          reversibility: record.reversibility,
          action: 'cannot-undo',
          detail: `"${record.tool}" is irreversible; it requires human follow-up, not rollback.`
        })
      }
    }
    return steps
  }
}
