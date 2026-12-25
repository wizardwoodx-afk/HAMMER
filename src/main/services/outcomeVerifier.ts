/**
 * Outcome Verifier — independent checking of a goal's definition of done,
 * plus the approval gate for agent-proposed workspace changes.
 *
 * The worker's claim never grades the work. verifyOutcome() re-checks each
 * outcome criterion on the goal (see goalGraph OutcomeCriterion) against
 * workspace state and recorded evidence:
 *   - file-exists: the file is statted and hashed by the verifier itself;
 *   - command/test: run by the verifier's command runner only after the
 *     caller's approval channel approves that exact command (or judged from
 *     verifier-supplied output) — exit code and expected output decide;
 *   - manual: an explicit verdict from the verifier session is required.
 * The verifier identity MUST differ from the worker identity; self-grading
 * is refused before anything is recorded.
 *
 * Failed or inconclusive criteria produce a continuation task payload
 * (remaining criteria + failure evidence) so the worker can be woken with
 * exactly what is left. Continuations are capped (default 3, hard cap
 * HARD_MAX_CONTINUATIONS): past the cap the outcome is recorded `blocked`
 * honestly instead of looping forever.
 *
 * Workspace changes follow the same distrust: an agent proposal lands as a
 * reviewable record (title, diff summary, recorded file writes) and nothing
 * touches disk until a human approver (never the proposer) approves and a
 * merge applies exactly the recorded writes. When a snapshot task id is
 * named, merged writes are bracketed with the snapshot guard/markApplied
 * primitives so they stay reversible.
 *
 * On disk (atomically rewritten after every mutation, lazy rootDir):
 *   <root>/outcome-verification/store.json { verifications, workspaceChanges }
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { atomicWriteFile } from '../atomic'
import { getPaths } from '../paths'
import { newId } from '../util'
import type { GoalGraph, GoalRecord, OutcomeCriterion } from './goalGraph'
import * as snapshots from './snapshots'

export const DEFAULT_MAX_CONTINUATIONS = 3
export const HARD_MAX_CONTINUATIONS = 10

const MAX_FILE_BYTES = 1_000_000
const COMMAND_TIMEOUT_MS = 120_000

export class OutcomeVerifierError extends Error {
  override readonly name: string = 'OutcomeVerifierError'
  constructor(message = 'Outcome verification operation failed.') {
    super(message)
  }
}

export type CriterionResult = 'pass' | 'fail' | 'inconclusive'
export type OverallVerdict = 'pass' | 'fail' | 'inconclusive' | 'blocked'

export interface CriterionEvidence {
  kind: 'file' | 'command-output' | 'test-output' | 'reviewer-note' | 'none'
  summary: string
  path?: string
  hash?: string
  command?: string
  exitCode?: number
}

export interface CriterionVerdict {
  criterionId: string
  result: CriterionResult
  note?: string
  evidence: CriterionEvidence
}

export interface ContinuationFailure {
  criterionId: string
  result: CriterionResult
  note: string
  evidenceHash?: string
}

export interface ContinuationTask {
  goalId: string
  attempt: number
  remainingCriteria: OutcomeCriterion[]
  failures: ContinuationFailure[]
  prompt: string
  issuedAt: string
}

export interface VerificationRecord {
  id: string
  goalId: string
  workerSessionId: string
  verifierSessionId: string
  attempt: number
  overall: OverallVerdict
  results: CriterionVerdict[]
  evidenceHashes: Record<string, string>
  maxContinuations: number
  continuationsUsed: number
  continuation: ContinuationTask | null
  blockedReason?: string
  goalSyncError?: string
  verifiedAt: string
}

export interface CommandRunResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type CommandRunner = (command: string, cwd: string) => Promise<CommandRunResult>

export interface OutcomeEvidenceInput {
  /** Verifier-collected command/test output per criterion id; judged here, never trusted. */
  commandOutputs?: Record<string, { exitCode?: number; stdout?: string; stderr?: string }>
  /** Reviewer notes per manual criterion id. */
  manualNotes?: Record<string, string>
  /** Explicit verdicts; honoured for manual criteria only. */
  verdicts?: Array<{ criterionId: string; result: CriterionResult; note?: string }>
}

export interface ProposedFileWrite {
  path: string
  content: string
  deleted?: boolean
}

export type WorkspaceChangeStatus = 'proposed' | 'approved' | 'merged' | 'rejected'

export interface WorkspaceChangeMergeResult {
  applied: string[]
  removed: string[]
  hashes: Record<string, string>
}

export interface WorkspaceChangeProposal {
  id: string
  title: string
  summary?: string
  diffSummary: string
  files: ProposedFileWrite[]
  proposerId: string
  goalId?: string
  workspaceRoot: string
  snapshotTaskId?: string
  status: WorkspaceChangeStatus
  createdAt: string
  decidedBy?: string
  decidedAt?: string
  decisionNote?: string
  mergeResult?: WorkspaceChangeMergeResult
}

interface OutcomeStore {
  verifications: VerificationRecord[]
  workspaceChanges: WorkspaceChangeProposal[]
}

/** Default runner: the verifier really executes the criterion's command, but
 *  only through the same audited spawn seam as `run_command`
 *  (`agent/tools/shell.ts`): the static screen runs first (the blocked-command
 *  list over every subcommand, credential-location refusal, control-character
 *  refusal) and the process gets the sanitized environment and the fixed shell
 *  choice. It is never reached without an approval: checkCommand asks the
 *  caller's approval channel first and refuses to run when it is absent or
 *  declined. */
export async function defaultCommandRunner(command: string, cwd: string): Promise<CommandRunResult> {
  const line = typeof command === 'string' ? command : ''
  const { analyzeShellCommand, screenCommand, spawnAudited } = await import('../agent/tools/shell')
  const analysis = analyzeShellCommand(line)
  if (analysis.blocked) {
    return { exitCode: 1, stdout: '', stderr: analysis.blocked }
  }
  const screened = screenCommand(line, [cwd])
  if (screened) {
    return { exitCode: 1, stdout: '', stderr: screened }
  }
  if (/[\u0000-\u0008\u000E-\u001F]/.test(line)) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: 'This command contains control characters and is blocked by the safety policy.'
    }
  }
  try {
    const result = await spawnAudited(line, cwd, { timeout: COMMAND_TIMEOUT_MS })
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    const failure = error as Error & {
      code?: number | string
      stdout?: string
      stderr?: string
      killed?: boolean
    }
    return {
      exitCode: typeof failure.code === 'number' ? failure.code : 1,
      stdout: typeof failure.stdout === 'string' ? failure.stdout : '',
      stderr: typeof failure.stderr === 'string' ? failure.stderr : failure.message
    }
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function sha256Bytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function cloneRecord(record: VerificationRecord): VerificationRecord {
  return JSON.parse(JSON.stringify(record)) as VerificationRecord
}

function cloneChange(change: WorkspaceChangeProposal): WorkspaceChangeProposal {
  return JSON.parse(JSON.stringify(change)) as WorkspaceChangeProposal
}

function requireText(value: unknown, what: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new OutcomeVerifierError(`Outcome verification needs a ${what}.`)
  return text
}

/** Effective cap: requested ?? goal ?? service default, clamped to [0, HARD]. */
export function effectiveMaxContinuations(
  requested: number | undefined,
  goalMax: number | undefined,
  serviceDefault: number
): number {
  const raw = requested ?? goalMax ?? serviceDefault
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_MAX_CONTINUATIONS
  return Math.max(0, Math.min(HARD_MAX_CONTINUATIONS, Math.floor(raw)))
}

/** Resolve `target` inside `root`; null when it escapes (or is unreadable as a path). */
function resolveInside(root: string, target: string): string | null {
  const absRoot = resolve(root)
  const abs = isAbsolute(target) ? resolve(target) : resolve(absRoot, target)
  const rel = relative(absRoot, abs)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return abs
}

function parseStore(rawText: string): OutcomeStore {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new OutcomeVerifierError(
      'Outcome verification data cannot be opened: the file is not valid JSON. It was left unchanged.'
    )
  }
  if (!isRecord(parsed)) {
    throw new OutcomeVerifierError('Outcome verification data cannot be opened: unexpected shape. It was left unchanged.')
  }
  const verifications = parsed.verifications === undefined ? [] : parsed.verifications
  const workspaceChanges = parsed.workspaceChanges === undefined ? [] : parsed.workspaceChanges
  if (!Array.isArray(verifications) || !Array.isArray(workspaceChanges)) {
    throw new OutcomeVerifierError('Outcome verification data cannot be opened: unexpected shape. It was left unchanged.')
  }
  for (const entry of verifications) {
    if (!isRecord(entry) || !str(entry.id) || !str(entry.goalId)) {
      throw new OutcomeVerifierError('Outcome verification data cannot be opened: a verification record is malformed. It was left unchanged.')
    }
  }
  for (const entry of workspaceChanges) {
    if (!isRecord(entry) || !str(entry.id) || !str(entry.title) || !Array.isArray(entry.files)) {
      throw new OutcomeVerifierError('Outcome verification data cannot be opened: a workspace change record is malformed. It was left unchanged.')
    }
  }
  return {
    verifications: verifications as VerificationRecord[],
    workspaceChanges: workspaceChanges as WorkspaceChangeProposal[]
  }
}

const fileChains = new Map<string, Promise<void>>()

export class OutcomeVerifier {
  private readonly rootDirOverride?: string
  private readonly nowFn: () => number
  private readonly goalGraph: Pick<GoalGraph, 'getGoal' | 'setGoalStatus'>
  private readonly defaultWorkspaceRoot?: string
  private readonly serviceMaxContinuations: number
  private readonly commandRunner: CommandRunner
  private state: OutcomeStore = { verifications: [], workspaceChanges: [] }
  private writeChain: Promise<void> = Promise.resolve()

  /**
   * @param opts.goalGraph Goal source. Required: verification must read the
   *   one shared Goal Graph instance (constructing a private one here would
   *   violate the one-instance rule and could verify against stale goals).
   * @param opts.rootDir Directory holding `store.json`; omit to resolve
   *   `<profile root>/outcome-verification` lazily through getPaths().
   * @param opts.workspaceRoot Default root for file-exists criteria and merges.
   * @param opts.commandRunner How command/test criteria are executed by the
   *   verifier (after the caller's approval channel has approved them).
   */
  constructor(opts: {
    goalGraph: Pick<GoalGraph, 'getGoal' | 'setGoalStatus'>
    rootDir?: string
    now?: () => number
    workspaceRoot?: string
    maxContinuations?: number
    commandRunner?: CommandRunner
  }) {
    if (!opts?.goalGraph) {
      throw new OutcomeVerifierError(
        'Outcome verification must share the one Goal Graph instance; no goalGraph was provided.'
      )
    }
    this.rootDirOverride = opts.rootDir || undefined
    this.nowFn = opts.now ?? (() => Date.now())
    this.goalGraph = opts.goalGraph
    this.defaultWorkspaceRoot = opts.workspaceRoot || undefined
    this.serviceMaxContinuations = effectiveMaxContinuations(opts.maxContinuations, undefined, DEFAULT_MAX_CONTINUATIONS)
    this.commandRunner = opts.commandRunner ?? defaultCommandRunner
  }

  private rootDir(): string {
    return this.rootDirOverride ?? join(getPaths().root, 'outcome-verification')
  }

  private filePath(): string {
    return join(this.rootDir(), 'store.json')
  }

  private isoNow(): string {
    const value = this.nowFn()
    return new Date(Number.isFinite(value) ? value : Date.now()).toISOString()
  }

  private enqueueOp<T>(operation: () => Promise<T>): Promise<T> {
    const key = this.filePath()
    const previous = fileChains.get(key) ?? Promise.resolve()
    const current = previous.then(operation, operation)
    const tail = current.then(
      () => undefined,
      () => undefined
    )
    fileChains.set(key, tail)
    void tail.then(() => {
      if (fileChains.get(key) === tail) fileChains.delete(key)
    })
    return current
  }

  private async reloadState(): Promise<void> {
    await this.writeChain
    const file = this.filePath()
    if (!existsSync(file)) {
      this.state = { verifications: [], workspaceChanges: [] }
      return
    }
    let raw: string
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = { verifications: [], workspaceChanges: [] }
        return
      }
      throw new OutcomeVerifierError('Outcome verification data cannot be opened: the file cannot be read. It was left unchanged.')
    }
    this.state = parseStore(raw)
  }

  private async persist(): Promise<void> {
    const snapshotText = JSON.stringify(this.state, null, 2)
    const write = (): Promise<void> => atomicWriteFile(this.filePath(), snapshotText)
    const current = this.writeChain.then(write, write)
    this.writeChain = current.then(
      () => undefined,
      () => undefined
    )
    void current.catch(() => undefined)
    return current
  }

  private workspaceRootFor(inputRoot?: string): string {
    return resolve(inputRoot?.trim() || this.defaultWorkspaceRoot || process.cwd())
  }

  /* ── Verification ──────────────────────────────────────────────────────── */

  async verifyOutcome(input: {
    goalId: string
    workerSessionId: string
    verifierSessionId: string
    evidence?: OutcomeEvidenceInput
    workspaceRoot?: string
    maxContinuations?: number
    /** Per-command decision channel. Command/test criteria never run without
     *  it: absent or declined means the command is left unexecuted. */
    approveCommand?: (command: string, cwd: string) => Promise<boolean>
  }): Promise<VerificationRecord> {
    return this.enqueueOp(() => this.verifyOutcomeLocked(input))
  }

  private async verifyOutcomeLocked(input: {
    goalId: string
    workerSessionId: string
    verifierSessionId: string
    evidence?: OutcomeEvidenceInput
    workspaceRoot?: string
    maxContinuations?: number
    approveCommand?: (command: string, cwd: string) => Promise<boolean>
  }): Promise<VerificationRecord> {
    const goalId = requireText(input?.goalId, 'goal id')
    const workerSessionId = requireText(input?.workerSessionId, 'worker session id')
    const verifierSessionId = requireText(input?.verifierSessionId, 'verifier session id')
    if (verifierSessionId === workerSessionId) {
      throw new OutcomeVerifierError(
        'The verifier must differ from the worker: a session cannot grade its own work.'
      )
    }
    await this.reloadState()
    const goal: GoalRecord | null = await this.goalGraph.getGoal(goalId)
    if (!goal) throw new OutcomeVerifierError(`No goal with id "${goalId}" exists.`)
    const workspaceRoot = this.workspaceRootFor(input?.workspaceRoot)
    const criteria = goal.outcomeCriteria ?? []
    const results: CriterionVerdict[] = []
    for (const criterion of criteria) {
      results.push(await this.checkCriterion(criterion, input?.evidence, workspaceRoot, input?.approveCommand))
    }

    const prior = this.state.verifications.filter((r) => r.goalId === goalId)
    const attempt = prior.length + 1
    const continuationsUsed = prior.filter((r) => r.continuation !== null).length
    const maxContinuations = effectiveMaxContinuations(
      input?.maxContinuations,
      goal.maxContinuations,
      this.serviceMaxContinuations
    )
    const evidenceHashes: Record<string, string> = {}
    for (const r of results) {
      if (r.evidence.hash) evidenceHashes[r.criterionId] = r.evidence.hash
    }

    let overall: OverallVerdict
    if (!criteria.length) overall = 'inconclusive'
    else if (results.every((r) => r.result === 'pass')) overall = 'pass'
    else if (results.some((r) => r.result === 'fail')) overall = 'fail'
    else overall = 'inconclusive'

    let continuation: ContinuationTask | null = null
    let blockedReason: string | undefined
    if (overall !== 'pass' && criteria.length) {
      const remaining = results.filter((r) => r.result !== 'pass').map((r) => r.criterionId)
      const remainingCriteria = criteria.filter((c) => remaining.includes(c.id))
      if (continuationsUsed >= maxContinuations) {
        overall = 'blocked'
        blockedReason = `Continuation cap reached: ${continuationsUsed} of ${maxContinuations} continuations used. The outcome is blocked until a person raises the cap or fixes the remaining criteria.`
      } else {
        const failures: ContinuationFailure[] = results
          .filter((r) => r.result !== 'pass')
          .map((r) => ({
            criterionId: r.criterionId,
            result: r.result,
            note: r.note ?? r.evidence.summary,
            ...(r.evidence.hash ? { evidenceHash: r.evidence.hash } : {})
          }))
        const lines = failures.map(
          (f) => `- ${f.criterionId} ${f.result}: ${f.note}${f.evidenceHash ? ` (evidence sha256 ${f.evidenceHash})` : ''}`
        )
        continuation = {
          goalId,
          attempt,
          remainingCriteria,
          failures,
          prompt:
            `Independent verification attempt ${attempt} did not pass every criterion for goal "${goal.title}". ` +
            `Fix only the remaining criteria, then request verification again:\n${lines.join('\n')}`,
          issuedAt: this.isoNow()
        }
      }
    }

    const record: VerificationRecord = {
      id: newId('verification'),
      goalId,
      workerSessionId,
      verifierSessionId,
      attempt,
      overall,
      results,
      evidenceHashes,
      maxContinuations,
      continuationsUsed,
      continuation,
      ...(blockedReason ? { blockedReason } : {}),
      verifiedAt: this.isoNow()
    }
    this.state.verifications.push(record)
    await this.persist()

    if (overall === 'pass' && typeof this.goalGraph.setGoalStatus === 'function') {
      try {
        await this.goalGraph.setGoalStatus(goalId, 'achieved')
      } catch (error) {
        record.goalSyncError = error instanceof Error ? error.message : 'goal status could not be updated'
        this.state.verifications[this.state.verifications.length - 1] = record
        await this.persist()
      }
    }
    return cloneRecord(record)
  }

  private async checkCriterion(
    criterion: OutcomeCriterion,
    evidence: OutcomeEvidenceInput | undefined,
    workspaceRoot: string,
    approveCommand?: (command: string, cwd: string) => Promise<boolean>
  ): Promise<CriterionVerdict> {
    if (criterion.kind === 'file-exists') return this.checkFileExists(criterion, workspaceRoot)
    if (criterion.kind === 'command' || criterion.kind === 'test') {
      return this.checkCommand(criterion, evidence, workspaceRoot, approveCommand)
    }
    return this.checkManual(criterion, evidence)
  }

  private async checkFileExists(criterion: OutcomeCriterion, workspaceRoot: string): Promise<CriterionVerdict> {
    const target = criterion.target ?? ''
    const abs = resolveInside(workspaceRoot, target)
    if (abs === null) {
      return {
        criterionId: criterion.id,
        result: 'inconclusive',
        note: `Target "${target}" is outside the workspace root, so it was not checked.`,
        evidence: { kind: 'none', summary: 'target outside workspace root', path: target }
      }
    }
    let bytes: Buffer
    try {
      const stats = await fs.stat(abs)
      if (!stats.isFile()) {
        return {
          criterionId: criterion.id,
          result: 'fail',
          note: `Target "${target}" exists but is not a regular file.`,
          evidence: { kind: 'file', summary: 'not a regular file', path: abs }
        }
      }
      bytes = await fs.readFile(abs)
    } catch {
      return {
        criterionId: criterion.id,
        result: 'fail',
        note: `Target "${target}" does not exist in the workspace.`,
        evidence: { kind: 'file', summary: 'file missing', path: abs }
      }
    }
    const hash = sha256Bytes(bytes)
    return {
      criterionId: criterion.id,
      result: 'pass',
      note: `File "${target}" exists (${bytes.length} bytes).`,
      evidence: { kind: 'file', summary: `file present, ${bytes.length} bytes`, path: abs, hash }
    }
  }

  private async checkCommand(
    criterion: OutcomeCriterion,
    evidence: OutcomeEvidenceInput | undefined,
    workspaceRoot: string,
    approveCommand?: (command: string, cwd: string) => Promise<boolean>
  ): Promise<CriterionVerdict> {
    const kind: CriterionEvidence['kind'] = criterion.kind === 'test' ? 'test-output' : 'command-output'
    const supplied = evidence?.commandOutputs?.[criterion.id]
    let run: CommandRunResult
    if (supplied) {
      const exitCode = supplied.exitCode
      if (typeof exitCode !== 'number' || !Number.isFinite(exitCode)) {
        /* A claim without a numeric exit code proves nothing: a missing code
         * must never be read as success. */
        return {
          criterionId: criterion.id,
          result: 'inconclusive',
          note: 'Supplied command evidence has no numeric exit code, so success cannot be proven.',
          evidence: {
            kind,
            summary: 'supplied command output without an exit code',
            command: criterion.target
          }
        }
      }
      run = {
        exitCode,
        stdout: supplied.stdout ?? '',
        stderr: supplied.stderr ?? ''
      }
    } else {
      const command = criterion.target ?? ''
      /* Running code is a shell-class act, so it is never implicit: without a
       * person's approval for THIS command it does not run, whatever the outer
       * tool call was classified as or however the task's mode is set. */
      if (!approveCommand) {
        return {
          criterionId: criterion.id,
          result: 'inconclusive',
          note:
            'Running a verification command needs a person\'s approval, and no approval channel is available here, so it did not run.',
          evidence: { kind, summary: 'command not run: no approval channel', command: criterion.target }
        }
      }
      let approved: boolean
      try {
        approved = (await approveCommand(command, workspaceRoot)) === true
      } catch {
        /* An approval channel that fails is a refusal, never a pass. */
        approved = false
      }
      if (!approved) {
        return {
          criterionId: criterion.id,
          result: 'inconclusive',
          note: 'The command was not approved to run, so it did not run.',
          evidence: { kind, summary: 'command not approved', command: criterion.target }
        }
      }
      try {
        run = await this.commandRunner(command, workspaceRoot)
      } catch (error) {
        return {
          criterionId: criterion.id,
          result: 'inconclusive',
          note: `Command could not be run: ${error instanceof Error ? error.message : 'unknown error'}`,
          evidence: { kind, summary: 'command runner failed', command: criterion.target }
        }
      }
    }
    const combined = `${run.stdout}${run.stderr}`
    const hash = sha256(combined)
    const expectedMissing = criterion.expected ? !combined.includes(criterion.expected) : false
    const pass = run.exitCode === 0 && !expectedMissing
    const note = pass
      ? `Command exited 0${criterion.expected ? ` and output contained "${criterion.expected}"` : ''}.`
      : run.exitCode !== 0
        ? `Command exited ${run.exitCode}.`
        : `Command output did not contain expected "${criterion.expected}".`
    return {
      criterionId: criterion.id,
      result: pass ? 'pass' : 'fail',
      note,
      evidence: {
        kind,
        summary: `exit ${run.exitCode}, ${combined.length} output chars`,
        hash,
        command: criterion.target,
        exitCode: run.exitCode
      }
    }
  }

  private checkManual(criterion: OutcomeCriterion, evidence: OutcomeEvidenceInput | undefined): CriterionVerdict {
    const verdict = evidence?.verdicts?.find((v) => v.criterionId === criterion.id)
    const note = verdict?.note?.trim() || evidence?.manualNotes?.[criterion.id]?.trim() || undefined
    if (!verdict) {
      return {
        criterionId: criterion.id,
        result: 'inconclusive',
        note: 'No reviewer verdict supplied for this manual criterion.',
        evidence: { kind: 'reviewer-note', summary: 'no verdict supplied' }
      }
    }
    return {
      criterionId: criterion.id,
      result: verdict.result,
      note: note ?? `Reviewer verdict: ${verdict.result}.`,
      evidence: {
        kind: 'reviewer-note',
        summary: note ?? `verdict ${verdict.result}`,
        ...(note ? { hash: sha256(note) } : {})
      }
    }
  }

  async getVerification(id: string): Promise<VerificationRecord | null> {
    return this.enqueueOp(async () => {
      await this.reloadState()
      const found = this.state.verifications.find((r) => r.id === id?.trim())
      return found ? cloneRecord(found) : null
    })
  }

  async listVerifications(goalId?: string): Promise<VerificationRecord[]> {
    return this.enqueueOp(async () => {
      await this.reloadState()
      const wanted = goalId?.trim()
      return this.state.verifications
        .filter((r) => !wanted || r.goalId === wanted)
        .map((r) => cloneRecord(r))
    })
  }

  async latestVerification(goalId: string): Promise<VerificationRecord | null> {
    const all = await this.listVerifications(goalId)
    return all.length ? all[all.length - 1]! : null
  }

  /* ── Workspace change gate ─────────────────────────────────────────────── */

  async proposeWorkspaceChange(input: {
    title: string
    proposerId: string
    files: ProposedFileWrite[]
    summary?: string
    diffSummary?: string
    goalId?: string
    workspaceRoot?: string
    snapshotTaskId?: string
  }): Promise<WorkspaceChangeProposal> {
    return this.enqueueOp(() => this.proposeWorkspaceChangeLocked(input))
  }

  private async proposeWorkspaceChangeLocked(input: {
    title: string
    proposerId: string
    files: ProposedFileWrite[]
    summary?: string
    diffSummary?: string
    goalId?: string
    workspaceRoot?: string
    snapshotTaskId?: string
  }): Promise<WorkspaceChangeProposal> {
    await this.reloadState()
    const title = requireText(input?.title, 'change title')
    const proposerId = requireText(input?.proposerId, 'proposer id')
    if (!Array.isArray(input?.files) || !input.files.length) {
      throw new OutcomeVerifierError('A workspace change proposal needs at least one recorded file write.')
    }
    const workspaceRoot = this.workspaceRootFor(input?.workspaceRoot)
    const files: ProposedFileWrite[] = []
    const seen = new Set<string>()
    for (const file of input.files) {
      if (!isRecord(file)) throw new OutcomeVerifierError('Each proposed file write must be an object.')
      const relPath = typeof file.path === 'string' ? file.path.trim() : ''
      if (!relPath) throw new OutcomeVerifierError('Each proposed file write needs a path.')
      if (resolveInside(workspaceRoot, relPath) === null) {
        throw new OutcomeVerifierError(
          `Proposed path "${relPath}" is outside the workspace root; proposals must stay inside it.`
        )
      }
      if (seen.has(relPath)) throw new OutcomeVerifierError(`Duplicate proposed path "${relPath}".`)
      seen.add(relPath)
      const deleted = file.deleted === true
      const content = typeof file.content === 'string' ? file.content : ''
      if (!deleted && Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
        throw new OutcomeVerifierError(`Proposed content for "${relPath}" exceeds ${MAX_FILE_BYTES} bytes.`)
      }
      files.push({ path: relPath, content: deleted ? '' : content, ...(deleted ? { deleted: true } : {}) })
    }
    const diffSummary =
      input?.diffSummary?.trim() ||
      files
        .map((f) => (f.deleted ? `delete ${f.path}` : `write ${f.path} (${Buffer.byteLength(f.content, 'utf8')} bytes, sha256 ${sha256(f.content)})`))
        .join('\n')
    const proposal: WorkspaceChangeProposal = {
      id: newId('change'),
      title,
      ...(input?.summary?.trim() ? { summary: input.summary.trim() } : {}),
      diffSummary,
      files,
      proposerId,
      ...(input?.goalId?.trim() ? { goalId: input.goalId.trim() } : {}),
      workspaceRoot,
      ...(input?.snapshotTaskId?.trim() ? { snapshotTaskId: input.snapshotTaskId.trim() } : {}),
      status: 'proposed',
      createdAt: this.isoNow()
    }
    this.state.workspaceChanges.push(proposal)
    await this.persist()
    return cloneChange(proposal)
  }

  async listWorkspaceChanges(status?: WorkspaceChangeStatus): Promise<WorkspaceChangeProposal[]> {
    return this.enqueueOp(async () => {
      await this.reloadState()
      return this.state.workspaceChanges
        .filter((c) => !status || c.status === status)
        .map((c) => cloneChange(c))
    })
  }

  async getWorkspaceChange(id: string): Promise<WorkspaceChangeProposal | null> {
    return this.enqueueOp(async () => {
      await this.reloadState()
      const found = this.state.workspaceChanges.find((c) => c.id === id?.trim())
      return found ? cloneChange(found) : null
    })
  }

  async approveWorkspaceChange(
    id: string,
    input: { approverId: string }
  ): Promise<WorkspaceChangeProposal> {
    return this.enqueueOp(async () => {
      await this.reloadState()
      const change = this.requireChange(id)
      if (change.status !== 'proposed') {
        throw new OutcomeVerifierError(`Change "${change.title}" is ${change.status}, so it cannot be approved.`)
      }
      const approverId = this.requireApprover(change, input?.approverId)
      change.status = 'approved'
      change.decidedBy = approverId
      change.decidedAt = this.isoNow()
      await this.persist()
      return cloneChange(change)
    })
  }

  async rejectWorkspaceChange(
    id: string,
    input: { approverId: string; reason?: string }
  ): Promise<WorkspaceChangeProposal> {
    return this.enqueueOp(async () => {
      await this.reloadState()
      const change = this.requireChange(id)
      if (change.status !== 'proposed' && change.status !== 'approved') {
        throw new OutcomeVerifierError(`Change "${change.title}" is ${change.status}, so it cannot be rejected.`)
      }
      const approverId = this.requireApprover(change, input?.approverId)
      change.status = 'rejected'
      change.decidedBy = approverId
      change.decidedAt = this.isoNow()
      if (input?.reason?.trim()) change.decisionNote = input.reason.trim()
      await this.persist()
      return cloneChange(change)
    })
  }

  /**
   * Apply exactly the recorded writes of an approved proposal. Refused for
   * proposed/rejected/merged changes and when the merger is the proposer.
   * Writes go through atomicWriteFile; snapshot-task writes are bracketed
   * with guard() before and markApplied() after.
   */
  async mergeWorkspaceChange(
    id: string,
    input: { approverId: string }
  ): Promise<WorkspaceChangeProposal> {
    return this.enqueueOp(async () => {
      await this.reloadState()
      const change = this.requireChange(id)
      if (change.status === 'merged') {
        throw new OutcomeVerifierError(`Change "${change.title}" is already merged.`)
      }
      if (change.status !== 'approved') {
        throw new OutcomeVerifierError(
          `Change "${change.title}" is ${change.status}; it must be approved by a human before merging.`
        )
      }
      this.requireApprover(change, input?.approverId)
      const applied: string[] = []
      const removed: string[] = []
      const hashes: Record<string, string> = {}
      for (const file of change.files) {
        const abs = resolveInside(change.workspaceRoot, file.path)
        if (abs === null) {
          throw new OutcomeVerifierError(`Recorded path "${file.path}" is outside the workspace root; merge refused.`)
        }
        if (change.snapshotTaskId) await snapshots.guard(change.snapshotTaskId, abs)
        if (file.deleted) {
          await fs.rm(abs, { force: true })
          removed.push(file.path)
        } else {
          await fs.mkdir(dirname(abs), { recursive: true })
          await atomicWriteFile(abs, file.content)
          applied.push(file.path)
          hashes[file.path] = sha256(file.content)
        }
        if (change.snapshotTaskId) await snapshots.markApplied(change.snapshotTaskId, abs)
      }
      change.status = 'merged'
      change.decidedAt = this.isoNow()
      change.mergeResult = { applied, removed, hashes }
      await this.persist()
      return cloneChange(change)
    })
  }

  private requireChange(id: string): WorkspaceChangeProposal {
    const wanted = typeof id === 'string' ? id.trim() : ''
    const found = this.state.workspaceChanges.find((c) => c.id === wanted)
    if (!found) throw new OutcomeVerifierError(`No workspace change with id "${wanted}" exists.`)
    return found
  }

  private requireApprover(change: WorkspaceChangeProposal, approverId: unknown): string {
    const approver = requireText(approverId, 'approver id')
    if (approver === change.proposerId) {
      throw new OutcomeVerifierError(
        'The approver must differ from the proposer: an agent cannot approve its own workspace change.'
      )
    }
    return approver
  }
}
