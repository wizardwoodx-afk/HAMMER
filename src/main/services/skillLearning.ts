/**
 * Conversation-to-skill learning: proposals, versioning, evaluation.
 *
 * A completed conversation (structured turns and/or demonstrated steps)
 * becomes a skill *proposal* — title, trigger description, steps, the
 * evidence it was learned from, and its security scan — never a trusted
 * skill. A person approves or rejects it through this service's own
 * expiring flow (pending proposals lapse after 30 minutes unattended,
 * the same house pattern as teammate approvals; the generic approval
 * record in teammateRoutines carries no link back to the proposal it
 * decided, so the decision lives here where the linkage is auditable).
 *
 * Approval is scan-gated: high-severity findings in the skill text
 * (instruction-override language, credential asks or literal secrets,
 * pipe-to-shell installs, destructive deletes) block it with a typed
 * error. The scan reuses the content guard's deterministic patterns by
 * import, plus a small set of literal-secret / shell rules of our own.
 *
 * Every approved revision is immutable. Saving a revision appends
 * version n+1 and moves the current-version pointer; rollback is a new
 * version copied from the chosen prior version — history is never
 * rewritten. Each version is also written to its own file
 * (`skill-learning/skills/<scope>/<slug>/v<n>.md`, write-once), with
 * `current.json` naming the version the pointer currently selects.
 *
 * Skills carry declared checks. Evaluation runs them deterministically
 * (required steps/tools present, required text present, no high scan
 * findings) and runs command checks only through an injected runner —
 * this service never shells out itself. Every run is recorded with its
 * skill version, per-check pass/fail, and verdict; the latest verdict
 * for the current version is surfaced on the skill summary.
 *
 * Storage: `<root>/skill-learning/state.json`, written atomically,
 * loaded fresh per operation behind one in-process chain (the same
 * discipline as teammateRoutines).
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId } from '../util'
import { scanForInstructions } from '../security/contentGuard'
import { stripCredentialSpans } from './memoryEngine/extractor'
import { teachToSkill, type DemonstratedStep, type DraftSkill } from './teammateRoutines'
import type { Task } from '../../shared/types'

/* ── Errors ──────────────────────────────────────────────────────────────── */

export type SkillLearningErrorCode =
  | 'validation'
  | 'not-found'
  | 'invalid-state'
  | 'expired'
  | 'scan-blocked'
  | 'corrupt'

export class SkillLearningError extends Error {
  override readonly name: string = 'SkillLearningError'
  constructor(
    readonly code: SkillLearningErrorCode,
    message: string
  ) {
    super(message)
  }
}

/* ── Conversation input (derived from the house transcript types) ───────── */

export interface ConversationTurnInput {
  id?: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  /** Tool that produced this turn, when the turn used one. */
  toolName?: string
}

export interface ConversationStepInput {
  action?: string
  title?: string
  detail?: string
  tool?: string
  /** Only steps that finished well are learned from ('ok' by default). */
  status?: string
}

export interface ConversationInput {
  /** Source conversation/task id, kept on the proposal as provenance. */
  id?: string
  title?: string
  /** Owning scope (a teammate id, or 'local'); becomes the path segment. */
  scopeId?: string
  turns?: ConversationTurnInput[]
  steps?: ConversationStepInput[]
  /** Explicit skill name; otherwise derived from the title/first user turn. */
  name?: string
  /** Explicit trigger occasion; otherwise derived from the first user turn. */
  when?: string
  checks?: SkillCheck[]
}

/**
 * Adapt a house Task (messages + step records) onto conversation input,
 * so the finish seam can hand a completed task straight to learning.
 */
export function transcriptFromTask(
  task: Pick<Task, 'id' | 'title' | 'messages' | 'steps'>
): ConversationInput {
  const turns: ConversationTurnInput[] = Array.isArray(task?.messages)
    ? task.messages.map((message) => ({
        ...(typeof message?.id === 'string' ? { id: message.id } : {}),
        role: message?.role === 'assistant' || message?.role === 'tool' || message?.role === 'system' ? message.role : 'user',
        content: typeof message?.content === 'string' ? message.content : '',
        ...(message?.toolCalls?.[0]?.name ? { toolName: message.toolCalls[0].name } : {})
      }))
    : []
  const steps: ConversationStepInput[] = Array.isArray(task?.steps)
    ? task.steps.map((step) => ({
        action: typeof step?.title === 'string' ? step.title : '',
        ...(typeof step?.detail === 'string' ? { detail: step.detail } : {}),
        ...(typeof step?.tool === 'string' ? { tool: step.tool } : {}),
        ...(typeof step?.status === 'string' ? { status: step.status } : {})
      }))
    : []
  return {
    ...(typeof task?.id === 'string' ? { id: task.id } : {}),
    ...(typeof task?.title === 'string' ? { title: task.title } : {}),
    turns,
    steps
  }
}

/* ── Checks and evaluation ───────────────────────────────────────────────── */

export type SkillCheck =
  | { kind: 'required-steps-present'; minSteps?: number; requiredTools?: string[] }
  | { kind: 'contains-text'; text: string; caseSensitive?: boolean }
  | { kind: 'no-high-severity-scan' }
  | { kind: 'command'; command: string }

export interface SkillCheckResult {
  kind: SkillCheck['kind']
  label: string
  pass: boolean
  detail: string
}

export interface SkillCommandResult {
  exitCode: number
  output?: string
}

export interface SkillCommandContext {
  skillId: string
  slug: string
  version: number
  /** Alias of `version`, for runners that think in skill versions. */
  skillVersion: number
}

/** Injected command executor. The service itself never spawns a process. */
export type SkillCommandRunner = (
  command: string,
  context: SkillCommandContext
) => Promise<SkillCommandResult> | SkillCommandResult

export interface SkillEvalRun {
  id: string
  skillId: string
  slug: string
  skillVersion: number
  at: string
  verdict: 'pass' | 'fail'
  results: SkillCheckResult[]
}

function singleLine(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function requirePathSegment(value: unknown, label: string): string {
  const segment = String(value ?? '').trim()
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('\0')
  ) {
    throw new SkillLearningError('validation', `${label} must be a single folder name.`)
  }
  return segment
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Validate and normalize a declared check list; throws on any bad shape. */
export function normalizeSkillChecks(checks: unknown): SkillCheck[] {
  if (!Array.isArray(checks)) {
    throw new SkillLearningError('validation', 'Skill checks must be a list.')
  }
  const out: SkillCheck[] = []
  for (const entry of checks) {
    if (!isRecord(entry) || typeof entry.kind !== 'string') {
      throw new SkillLearningError('validation', 'Each skill check needs a kind.')
    }
    switch (entry.kind) {
      case 'required-steps-present': {
        const check: Extract<SkillCheck, { kind: 'required-steps-present' }> = entry as never
        if (
          check.minSteps !== undefined &&
          (!Number.isInteger(check.minSteps) || (check.minSteps as number) < 0)
        ) {
          throw new SkillLearningError('validation', 'A required-steps-present check needs a non-negative integer minSteps.')
        }
        if (check.requiredTools !== undefined) {
          if (!Array.isArray(check.requiredTools) || check.requiredTools.some((t) => typeof t !== 'string' || !t.trim())) {
            throw new SkillLearningError('validation', 'A required-steps-present check needs non-empty requiredTools names.')
          }
        }
        out.push({
          kind: 'required-steps-present',
          ...(check.minSteps !== undefined ? { minSteps: check.minSteps } : {}),
          ...(check.requiredTools !== undefined
            ? { requiredTools: check.requiredTools.map((t) => t.trim()) }
            : {})
        })
        break
      }
      case 'contains-text': {
        const text = typeof entry.text === 'string' ? entry.text : ''
        if (!text.trim()) {
          throw new SkillLearningError('validation', 'A contains-text check needs non-empty text.')
        }
        out.push({
          kind: 'contains-text',
          text,
          ...(typeof entry.caseSensitive === 'boolean' ? { caseSensitive: entry.caseSensitive } : {})
        })
        break
      }
      case 'no-high-severity-scan':
        out.push({ kind: 'no-high-severity-scan' })
        break
      case 'command': {
        const command = typeof entry.command === 'string' ? entry.command.trim() : ''
        if (!command) {
          throw new SkillLearningError('validation', 'A command check needs a non-empty command.')
        }
        out.push({ kind: 'command', command })
        break
      }
      default:
        throw new SkillLearningError('validation', `Unknown skill check kind "${entry.kind}".`)
    }
  }
  return out
}

/** The checks a learned skill gets when its author declared none. */
export function defaultSkillChecks(steps: DemonstratedStep[]): SkillCheck[] {
  return [
    { kind: 'required-steps-present', minSteps: Math.max(1, steps.length) },
    { kind: 'no-high-severity-scan' }
  ]
}

function truncateLabel(text: string, max = 80): string {
  const flat = singleLine(text)
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * Run declared checks against skill content. Pure except for command
 * checks, which go only to the injected runner; without one they fail
 * closed and nothing is executed.
 */
export async function evaluateSkillChecks(
  input: { markdown: string; steps: DemonstratedStep[]; checks: SkillCheck[] },
  commandRunner?: SkillCommandRunner,
  context: SkillCommandContext = { skillId: '', slug: '', version: 0, skillVersion: 0 }
): Promise<SkillCheckResult[]> {
  const results: SkillCheckResult[] = []
  for (const check of input.checks) {
    switch (check.kind) {
      case 'required-steps-present': {
        const minSteps = check.minSteps ?? 1
        const problems: string[] = []
        if (input.steps.length < minSteps) {
          problems.push(`has ${input.steps.length} step(s), requires at least ${minSteps}`)
        }
        if (check.requiredTools?.length) {
          const present = new Set(input.steps.map((s) => s.tool ?? ''))
          const missing = check.requiredTools.filter((tool) => !present.has(tool))
          if (missing.length) problems.push(`missing required tool(s): ${missing.join(', ')}`)
        }
        results.push({
          kind: check.kind,
          label: `at least ${minSteps} step(s) present`,
          pass: problems.length === 0,
          detail: problems.length ? `Skill ${problems.join('; ')}.` : 'Required steps and tools are present.'
        })
        break
      }
      case 'contains-text': {
        const found = check.caseSensitive
          ? input.markdown.includes(check.text)
          : input.markdown.toLowerCase().includes(check.text.toLowerCase())
        results.push({
          kind: check.kind,
          label: `contains "${truncateLabel(check.text, 60)}"`,
          pass: found,
          detail: found ? 'Required text is present.' : 'Required text is absent.'
        })
        break
      }
      case 'no-high-severity-scan': {
        const high = scanSkillText(input.markdown).filter((f) => f.severity === 'high')
        results.push({
          kind: check.kind,
          label: 'no high-severity scan findings',
          pass: high.length === 0,
          detail: high.length
            ? `High-severity finding(s): ${[...new Set(high.map((f) => f.id))].join(', ')}.`
            : 'No high-severity findings.'
        })
        break
      }
      case 'command': {
        const label = `command: ${truncateLabel(check.command)}`
        if (!commandRunner) {
          results.push({
            kind: check.kind,
            label,
            pass: false,
            detail: 'No command runner was provided; no command was run.'
          })
          break
        }
        try {
          const outcome = await commandRunner(check.command, context)
          const output = singleLine(outcome?.output).slice(0, 300)
          const pass = outcome?.exitCode === 0
          results.push({
            kind: check.kind,
            label,
            pass,
            detail: pass
              ? 'Command exited with code 0.'
              : `Command exited with code ${String(outcome?.exitCode)}${output ? `: ${output}` : '.'}`
          })
        } catch (error) {
          results.push({
            kind: check.kind,
            label,
            pass: false,
            detail: `Command runner failed: ${truncateLabel(error instanceof Error ? error.message : String(error), 300)}`
          })
        }
        break
      }
    }
  }
  return results
}

/* ── Security scan ───────────────────────────────────────────────────────── */

export interface SkillScanFinding {
  id: string
  severity: 'high' | 'note'
  why: string
  sample: string
}

const LITERAL_SECRET_RE =
  /\b(?:sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b|-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/

/**
 * Deterministic scan of skill text before it may be approved. Instruction
 * shaping comes from the house content guard; literal secrets, pipe-to-
 * shell installs, and broad destructive deletes are added here. A literal
 * secret's sample is redacted — findings are for the log, not re-injection.
 */
export function scanSkillText(text: string): SkillScanFinding[] {
  const content = typeof text === 'string' ? text : ''
  if (!content) return []
  const out: SkillScanFinding[] = scanForInstructions(content).map((finding) => ({
    id: finding.id,
    severity: finding.severity === 'high' ? 'high' : 'note',
    why: finding.why,
    sample: finding.sample
  }))
  const seen = new Set(out.map((f) => f.id))
  const add = (id: string, why: string, sample: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    out.push({ id, severity: 'high', why, sample: singleLine(sample).slice(0, 120) })
  }
  const secret = LITERAL_SECRET_RE.exec(content)
  if (secret) add('literal-secret', 'skill text contains a recognized literal credential', '[redacted credential]')
  const pipe = /\b(?:curl|wget)\b[^\n]{0,120}\|\s*(?:sh|bash|zsh|powershell)\b/i.exec(content)
  if (pipe) add('pipe-to-shell', 'skill text includes a pipe-to-shell install pattern', pipe[0])
  const destructive = /\brm\s+-rf\s+(?:\/|\$HOME|~)(?=\s|$)/i.exec(content)
  if (destructive) add('destructive-delete', 'skill text contains a broad destructive delete command', destructive[0])
  return out
}

function assertNoHighFindings(findings: SkillScanFinding[], what: string): void {
  const high = findings.filter((f) => f.severity === 'high')
  if (high.length) {
    throw new SkillLearningError(
      'scan-blocked',
      `${what} is blocked by high-severity scan finding(s): ${[...new Set(high.map((f) => f.id))].join(', ')}.`
    )
  }
}

/* ── Conversation → draft ────────────────────────────────────────────────── */

export interface SkillEvidenceRef {
  turnId?: string
  role?: string
  quote: string
}

export interface ConversationSkillDraft extends DraftSkill {
  description: string
  scopeId: string
  reason: string
  evidence: SkillEvidenceRef[]
  checks: SkillCheck[]
  scanFindings: SkillScanFinding[]
}

const OK_STEP_STATUSES = new Set(['ok', 'done', 'completed', 'success', 'passed'])

function cleanTurnText(content: unknown): string {
  return stripCredentialSpans(typeof content === 'string' ? content : '')
}

function firstLineOf(content: string): string {
  return singleLine(content.split(/\r?\n/).find((line) => line.trim()) ?? '')
}

function firstSentenceOf(content: string): string {
  const flat = singleLine(content)
  const sentence = flat.split(/[.!?]\s+/)[0] ?? flat
  return singleLine(sentence)
}

function titleCaseName(name: string): string {
  return name
    .split(' ')
    .map((word) => (word ? word[0]!.toUpperCase() + word.slice(1) : word))
    .join(' ')
}

function deriveName(input: ConversationInput, firstUserContent: string): string {
  if (singleLine(input.name)) return singleLine(input.name)
  const source = singleLine(input.title) || firstSentenceOf(firstUserContent)
  const trimmed = source
    .replace(/^(please|can you|could you)\s+/i, '')
    .replace(/[.?!]+$/, '')
    .trim()
  const words = trimmed.split(/\s+/).filter(Boolean).slice(0, 8).join(' ')
  const capped = words.length > 80 ? words.slice(0, 80).trim() : words
  return titleCaseName(capped) || 'Learned Skill'
}

function pushStep(
  steps: DemonstratedStep[],
  evidence: SkillEvidenceRef[],
  step: DemonstratedStep,
  ref?: SkillEvidenceRef
): void {
  const key = `${step.action}\\u0000${step.tool ?? ''}`
  const last = steps[steps.length - 1]
  if (last && `${last.action}\\u0000${last.tool ?? ''}` === key) return
  steps.push(step)
  if (ref) evidence.push(ref)
}

/**
 * Turn a completed conversation into a skill draft, or null when it
 * carries no reusable procedure (fewer than two demonstrated steps).
 * Deterministic: explicit ok steps win; otherwise tool-bearing turns,
 * then tool-result turns, then numbered lines in assistant text.
 * Stated credentials are stripped before anything is derived.
 */
export function draftFromConversation(input: ConversationInput): ConversationSkillDraft | null {
  const checks = input?.checks !== undefined ? normalizeSkillChecks(input.checks) : undefined
  const scopeId = requirePathSegment(singleLine(input?.scopeId) || 'local', 'Scope id')
  const turns = Array.isArray(input?.turns) ? input.turns : []
  const firstUser = turns.find((turn) => turn?.role === 'user')
  const firstUserContent = firstUser ? cleanTurnText(firstUser.content) : ''

  const steps: DemonstratedStep[] = []
  const evidence: SkillEvidenceRef[] = []
  if (firstUser) {
    evidence.push({
      ...(typeof firstUser.id === 'string' ? { turnId: firstUser.id } : {}),
      role: 'user',
      quote: firstSentenceOf(firstUserContent).slice(0, 200)
    })
  }

  const explicit: DemonstratedStep[] = []
  for (const raw of Array.isArray(input?.steps) ? input.steps : []) {
    if (raw?.status !== undefined && !OK_STEP_STATUSES.has(String(raw.status).toLowerCase())) continue
    const action = singleLine(cleanTurnText(raw?.action || raw?.title)).slice(0, 400)
    const detail = singleLine(cleanTurnText(raw?.detail)).slice(0, 400)
    const tool = singleLine(raw?.tool).slice(0, 120)
    if (!action && !tool) continue
    explicit.push({
      ...(action ? { action } : { action: `Use \`${tool}\`` }),
      ...(detail ? { detail } : {}),
      ...(tool ? { tool } : {})
    })
  }

  if (explicit.length >= 2) {
    for (const step of explicit) {
      pushStep(steps, evidence, step, { role: 'step', quote: step.action.slice(0, 200) })
    }
  } else {
    for (const turn of turns) {
      if (!turn || turn.role === 'user' || turn.role === 'system') continue
      const content = cleanTurnText(turn.content)
      const ref: SkillEvidenceRef = {
        ...(typeof turn.id === 'string' ? { turnId: turn.id } : {}),
        role: turn.role,
        quote: firstLineOf(content).slice(0, 200)
      }
      const tool = turn.role === 'tool' ? singleLine(turn.toolName) : singleLine(turn.toolName)
      if (tool) {
        const action = firstLineOf(content) || `Use ${tool}`
        pushStep(steps, evidence, { action: action.slice(0, 400), tool: tool.slice(0, 120) }, ref)
        continue
      }
      if (turn.role === 'tool') {
        const action = firstLineOf(content)
        if (action) pushStep(steps, evidence, { action: action.slice(0, 400) }, ref)
        continue
      }
      for (const line of content.split(/\r?\n/)) {
        const match = /^\s*(?:\d+[.)]|[-*])\s+(.+)$/.exec(line)
        if (match?.[1]) {
          pushStep(
            steps,
            evidence,
            { action: singleLine(cleanTurnText(match[1])).slice(0, 400) },
            { ...ref, quote: singleLine(match[1]).slice(0, 200) }
          )
        }
      }
    }
  }

  if (steps.length < 2) return null

  const name = deriveName(input, firstUserContent)
  const whenClause = (singleLine(cleanTurnText(input?.when)) || firstSentenceOf(firstUserContent) || name)
    .replace(/\.+$/, '')
    .slice(0, 200)
  const draft = teachToSkill({ name, steps, when: whenClause })
  const description = `Use when ${whenClause}. Do not use for unrelated tasks.`
  const reason = [
    `Learned from completed conversation${input?.id ? ` ${singleLine(input.id)}` : ''}:`,
    `${steps.length} demonstrated step(s)${singleLine(input?.title) ? ` from "${singleLine(input.title)}"` : ''}.`,
    'Awaiting human approval before it can be used as a skill.'
  ].join(' ')

  return {
    ...draft,
    description,
    scopeId,
    reason,
    evidence,
    checks: checks ?? defaultSkillChecks(steps),
    scanFindings: scanSkillText(draft.markdown)
  }
}

/* ── Stored records ──────────────────────────────────────────────────────── */

export type SkillProposalStatus = 'pending' | 'approved' | 'rejected' | 'expired'

export interface SkillProposal {
  id: string
  scopeId: string
  slug: string
  name: string
  description: string
  steps: DemonstratedStep[]
  markdown: string
  reason: string
  evidence: SkillEvidenceRef[]
  checks: SkillCheck[]
  scanFindings: SkillScanFinding[]
  status: SkillProposalStatus
  createdAt: string
  expiresAt: string
  decidedBy?: string
  decidedAt?: string
  skillId?: string
  skillVersion?: number
}

export interface SkillVersionRecord {
  version: number
  markdown: string
  steps: DemonstratedStep[]
  checks: SkillCheck[]
  createdAt: string
  note?: string
  sourceProposalId?: string
  restoredFromVersion?: number
}

export interface LearnedSkillRecord {
  id: string
  scopeId: string
  slug: string
  name: string
  /** The version the current pointer selects; always present in versions. */
  currentVersion: number
  versions: SkillVersionRecord[]
  createdAt: string
  updatedAt: string
}

export interface LearnedSkillSummary {
  id: string
  scopeId: string
  slug: string
  name: string
  currentVersion: number
  versionCount: number
  createdAt: string
  updatedAt: string
  /** Verdict of the latest eval run against the current version, if any. */
  latestVerdict: 'pass' | 'fail' | null
  latestEvalRunId?: string
}

interface SkillLearningState {
  version: 1
  proposals: SkillProposal[]
  skills: LearnedSkillRecord[]
  evalRuns: SkillEvalRun[]
}

export const DEFAULT_SKILL_PROPOSAL_TTL_MS = 30 * 60 * 1000

/* Per-state-file chain, shared across instances in this process — the
 * same discipline teammateRoutines uses for its state file. */
const stateChains = new Map<string, Promise<void>>()

function enqueueStateOp<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = stateChains.get(key) ?? Promise.resolve()
  const current = previous.then(operation, operation)
  const tail = current.then(
    () => undefined,
    () => undefined
  )
  stateChains.set(key, tail)
  void tail.then(() => {
    if (stateChains.get(key) === tail) stateChains.delete(key)
  })
  return current
}

function stepsOfVersion(skill: LearnedSkillRecord, version: number): SkillVersionRecord | undefined {
  return skill.versions.find((entry) => entry.version === version)
}

function whenClauseOf(markdown: string, fallback: string): string {
  const match = /^description:\s*Use when (.+?)\. Do not use for unrelated tasks\.\s*$/m.exec(markdown)
  return match?.[1]?.trim() || fallback
}

export class SkillLearningService {
  private readonly rootDirOverride?: string
  private readonly nowFn?: () => number
  private readonly proposalTtlMs: number

  constructor(opts?: { rootDir?: string; now?: () => number; proposalTtlMs?: number }) {
    const rootDir = typeof opts?.rootDir === 'string' ? opts.rootDir.trim() : ''
    this.rootDirOverride = rootDir || undefined
    this.nowFn = typeof opts?.now === 'function' ? opts.now : undefined
    const ttl = opts?.proposalTtlMs
    if (ttl !== undefined && (!Number.isFinite(ttl) || ttl < 0)) {
      throw new SkillLearningError('validation', 'Proposal time-to-live must be a non-negative number of milliseconds.')
    }
    this.proposalTtlMs = ttl ?? DEFAULT_SKILL_PROPOSAL_TTL_MS
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private statePath(): string {
    return join(this.rootDir(), 'skill-learning', 'state.json')
  }

  private skillDir(scopeId: string, slug: string): string {
    return join(this.rootDir(), 'skill-learning', 'skills', scopeId, slug)
  }

  private nowMs(): number {
    if (!this.nowFn) return Date.now()
    const value = this.nowFn()
    return Number.isFinite(value) ? value : Date.now()
  }

  private nowTimestamp(): string {
    return this.nowFn ? new Date(this.nowMs()).toISOString() : new Date().toISOString()
  }

  /* ── Persistence ─────────────────────────────────────────────────────── */

  private corrupt(): SkillLearningError {
    return new SkillLearningError('corrupt', 'Skill learning state is corrupt and was left unchanged.')
  }

  private async loadState(): Promise<SkillLearningState> {
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: 1, proposals: [], skills: [], evalRuns: [] }
      }
      throw new SkillLearningError('corrupt', 'Skill learning state cannot be read.')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw this.corrupt()
    }
    if (!isRecord(parsed) || (parsed.version !== undefined && parsed.version !== 1)) throw this.corrupt()
    const arrays: Record<string, unknown> = {
      proposals: parsed.proposals ?? [],
      skills: parsed.skills ?? [],
      evalRuns: parsed.evalRuns ?? []
    }
    for (const key of Object.keys(arrays)) {
      if (!Array.isArray(arrays[key])) throw this.corrupt()
    }
    const stringId = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

    const proposals: SkillProposal[] = []
    const proposalIds = new Set<string>()
    for (const entry of arrays.proposals as unknown[]) {
      if (!isRecord(entry) || !stringId(entry.id) || !stringId(entry.slug) || typeof entry.markdown !== 'string') {
        throw this.corrupt()
      }
      if (
        entry.status !== 'pending' &&
        entry.status !== 'approved' &&
        entry.status !== 'rejected' &&
        entry.status !== 'expired'
      ) {
        throw this.corrupt()
      }
      if (!Array.isArray(entry.steps) || !Array.isArray(entry.checks)) throw this.corrupt()
      if (typeof entry.expiresAt !== 'string' || !Number.isFinite(Date.parse(entry.expiresAt))) throw this.corrupt()
      if (proposalIds.has(entry.id)) throw this.corrupt()
      proposalIds.add(entry.id)
      proposals.push(entry as unknown as SkillProposal)
    }

    const skills: LearnedSkillRecord[] = []
    const skillIds = new Set<string>()
    for (const entry of arrays.skills as unknown[]) {
      if (!isRecord(entry) || !stringId(entry.id) || !stringId(entry.scopeId) || !stringId(entry.slug)) {
        throw this.corrupt()
      }
      if (!Array.isArray(entry.versions) || entry.versions.length === 0) throw this.corrupt()
      if (typeof entry.currentVersion !== 'number' || !Number.isInteger(entry.currentVersion)) throw this.corrupt()
      const versions = entry.versions as SkillVersionRecord[]
      const seenVersions = new Set<number>()
      for (const version of versions) {
        if (!isRecord(version) || typeof version.version !== 'number' || !Number.isInteger(version.version)) {
          throw this.corrupt()
        }
        if (typeof version.markdown !== 'string' || !Array.isArray(version.steps) || !Array.isArray(version.checks)) {
          throw this.corrupt()
        }
        if (seenVersions.has(version.version)) throw this.corrupt()
        seenVersions.add(version.version)
      }
      if (!seenVersions.has(entry.currentVersion)) throw this.corrupt()
      if (skillIds.has(entry.id)) throw this.corrupt()
      skillIds.add(entry.id)
      skills.push(entry as unknown as LearnedSkillRecord)
    }

    const evalRuns: SkillEvalRun[] = []
    for (const entry of arrays.evalRuns as unknown[]) {
      if (!isRecord(entry) || !stringId(entry.id) || !stringId(entry.skillId)) throw this.corrupt()
      if (entry.verdict !== 'pass' && entry.verdict !== 'fail') throw this.corrupt()
      if (!Array.isArray(entry.results)) throw this.corrupt()
      evalRuns.push(entry as unknown as SkillEvalRun)
    }

    return { version: 1, proposals, skills, evalRuns }
  }

  private async saveState(state: SkillLearningState): Promise<void> {
    await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
  }

  /** Write-once version file plus the moving current pointer. */
  private async writeVersionFiles(skill: LearnedSkillRecord, version: SkillVersionRecord): Promise<void> {
    const dir = this.skillDir(skill.scopeId, skill.slug)
    await fs.mkdir(dir, { recursive: true })
    const file = join(dir, `v${version.version}.md`)
    try {
      await fs.writeFile(file, version.markdown, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
      // Write-once: an existing version file is never rewritten.
    }
    await atomicWriteFile(
      join(dir, 'current.json'),
      JSON.stringify(
        { skillId: skill.id, scopeId: skill.scopeId, slug: skill.slug, currentVersion: skill.currentVersion, updatedAt: skill.updatedAt },
        null,
        2
      )
    )
  }

  /* ── Proposals ───────────────────────────────────────────────────────── */

  /**
   * Learn from a completed conversation: derive a draft and store it as
   * a pending proposal. Nothing is saved as a trusted skill here.
   * Returns null when the conversation carries no reusable procedure.
   */
  async proposeFromConversation(input: ConversationInput): Promise<SkillProposal | null> {
    const draft = draftFromConversation(input)
    if (!draft) return null
    return enqueueStateOp(this.statePath(), async () => {
      const requestedMs = this.nowMs()
      const proposal: SkillProposal = {
        id: newId('proposal'),
        scopeId: draft.scopeId,
        slug: draft.slug,
        name: draft.name,
        description: draft.description,
        steps: clone(draft.steps),
        markdown: draft.markdown,
        reason: draft.reason,
        evidence: clone(draft.evidence),
        checks: clone(draft.checks),
        scanFindings: clone(draft.scanFindings),
        status: 'pending',
        createdAt: new Date(requestedMs).toISOString(),
        expiresAt: new Date(requestedMs + this.proposalTtlMs).toISOString()
      }
      const state = await this.loadState()
      state.proposals.push(proposal)
      await this.saveState(state)
      return clone(proposal)
    })
  }

  private proposalExpired(proposal: SkillProposal, nowMs: number): boolean {
    const expiresMs = Date.parse(proposal.expiresAt)
    return Number.isFinite(expiresMs) && nowMs >= expiresMs
  }

  private findProposal(state: SkillLearningState, id: string): SkillProposal {
    const proposalId = singleLine(id)
    if (!proposalId) throw new SkillLearningError('validation', 'Proposal id is required.')
    const proposal = state.proposals.find((entry) => entry.id === proposalId)
    if (!proposal) throw new SkillLearningError('not-found', `No skill proposal with id "${proposalId}" exists.`)
    return proposal
  }

  /** Lapse a pending proposal past its expiry; returns true when it lapsed. */
  private lapseIfExpired(state: SkillLearningState, proposal: SkillProposal): boolean {
    if (proposal.status !== 'pending' || !this.proposalExpired(proposal, this.nowMs())) return false
    proposal.status = 'expired'
    return true
  }

  async approveProposal(
    id: string,
    decidedBy: string
  ): Promise<{ proposal: SkillProposal; skill: LearnedSkillRecord; version: SkillVersionRecord }> {
    return enqueueStateOp(this.statePath(), async () => {
      const decider = singleLine(decidedBy)
      if (!decider) throw new SkillLearningError('validation', 'Deciding person is required.')
      const state = await this.loadState()
      const proposal = this.findProposal(state, id)
      if (this.lapseIfExpired(state, proposal)) {
        await this.saveState(state)
        throw new SkillLearningError('expired', `Skill proposal "${proposal.id}" has expired.`)
      }
      if (proposal.status !== 'pending') {
        throw new SkillLearningError(
          'invalid-state',
          `Skill proposal "${proposal.id}" is already ${proposal.status} and cannot be approved.`
        )
      }
      assertNoHighFindings(scanSkillText(proposal.markdown), 'This skill proposal')

      const at = this.nowTimestamp()
      let skill = state.skills.find((entry) => entry.scopeId === proposal.scopeId && entry.slug === proposal.slug)
      if (!skill) {
        skill = {
          id: newId('lskill'),
          scopeId: proposal.scopeId,
          slug: proposal.slug,
          name: proposal.name,
          currentVersion: 0,
          versions: [],
          createdAt: at,
          updatedAt: at
        }
        state.skills.push(skill)
      }
      const version: SkillVersionRecord = {
        version: skill.versions.length + 1,
        markdown: proposal.markdown,
        steps: clone(proposal.steps),
        checks: clone(proposal.checks),
        createdAt: at,
        sourceProposalId: proposal.id
      }
      skill.versions.push(version)
      skill.currentVersion = version.version
      skill.name = proposal.name
      skill.updatedAt = at

      proposal.status = 'approved'
      proposal.decidedBy = decider
      proposal.decidedAt = at
      proposal.skillId = skill.id
      proposal.skillVersion = version.version

      await this.writeVersionFiles(skill, version)
      await this.saveState(state)
      return { proposal: clone(proposal), skill: clone(skill), version: clone(version) }
    })
  }

  async rejectProposal(id: string, decidedBy: string): Promise<SkillProposal> {
    return enqueueStateOp(this.statePath(), async () => {
      const decider = singleLine(decidedBy)
      if (!decider) throw new SkillLearningError('validation', 'Deciding person is required.')
      const state = await this.loadState()
      const proposal = this.findProposal(state, id)
      if (this.lapseIfExpired(state, proposal)) {
        await this.saveState(state)
        throw new SkillLearningError('expired', `Skill proposal "${proposal.id}" has expired.`)
      }
      if (proposal.status !== 'pending') {
        throw new SkillLearningError(
          'invalid-state',
          `Skill proposal "${proposal.id}" is already ${proposal.status} and cannot be rejected.`
        )
      }
      proposal.status = 'rejected'
      proposal.decidedBy = decider
      proposal.decidedAt = this.nowTimestamp()
      await this.saveState(state)
      return clone(proposal)
    })
  }

  /** Sweep every pending proposal past its expiry to `expired`. */
  async expireProposals(): Promise<SkillProposal[]> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const swept: SkillProposal[] = []
      for (const proposal of state.proposals) {
        if (this.lapseIfExpired(state, proposal)) swept.push(proposal)
      }
      if (swept.length) await this.saveState(state)
      return clone(swept)
    })
  }

  async getProposal(id: string): Promise<SkillProposal | null> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const proposal = state.proposals.find((entry) => entry.id === singleLine(id))
      return proposal ? clone(proposal) : null
    })
  }

  async listProposals(filter: { scopeId?: string; status?: SkillProposalStatus } = {}): Promise<SkillProposal[]> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const scope = filter.scopeId !== undefined ? singleLine(filter.scopeId) : undefined
      return clone(
        state.proposals.filter(
          (proposal) =>
            (scope === undefined || proposal.scopeId === scope) &&
            (filter.status === undefined || proposal.status === filter.status)
        )
      )
    })
  }

  /* ── Versioned skills ────────────────────────────────────────────────── */

  private findSkill(state: SkillLearningState, skillId: string): LearnedSkillRecord {
    const id = singleLine(skillId)
    if (!id) throw new SkillLearningError('validation', 'Skill id is required.')
    const skill = state.skills.find((entry) => entry.id === id)
    if (!skill) throw new SkillLearningError('not-found', `No learned skill with id "${id}" exists.`)
    return skill
  }

  /**
   * Append a new immutable revision. Provide `markdown` verbatim, or
   * `steps` (rendered through the teach-to-skill shape) to rebuild it.
   * Checks default to the current version's; high scan findings refuse
   * the revision with no version added.
   */
  async saveSkillRevision(
    skillId: string,
    input: {
      markdown?: string
      steps?: DemonstratedStep[]
      name?: string
      when?: string
      checks?: SkillCheck[]
      note?: string
    }
  ): Promise<LearnedSkillRecord> {
    const checks = input?.checks !== undefined ? normalizeSkillChecks(input.checks) : undefined
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const skill = this.findSkill(state, skillId)
      const current = stepsOfVersion(skill, skill.currentVersion)!
      let markdown: string
      let steps: DemonstratedStep[]
      if (typeof input?.markdown === 'string' && singleLine(input.markdown)) {
        markdown = input.markdown
        steps = Array.isArray(input?.steps) && input.steps.length ? clone(input.steps) : clone(current.steps)
      } else if (Array.isArray(input?.steps) && input.steps.length) {
        const name = singleLine(input?.name) || skill.name
        const when = singleLine(input?.when) || whenClauseOf(current.markdown, skill.name)
        const draft = teachToSkill({ name, steps: input.steps, when })
        markdown = draft.markdown
        steps = draft.steps
        skill.name = name
      } else {
        throw new SkillLearningError('validation', 'A revision needs markdown or steps.')
      }
      assertNoHighFindings(scanSkillText(markdown), 'This skill revision')

      const at = this.nowTimestamp()
      const version: SkillVersionRecord = {
        version: skill.versions.length + 1,
        markdown,
        steps: clone(steps),
        checks: clone(checks ?? current.checks),
        createdAt: at,
        ...(singleLine(input?.note) ? { note: singleLine(input.note) } : {})
      }
      skill.versions.push(version)
      skill.currentVersion = version.version
      skill.updatedAt = at
      await this.writeVersionFiles(skill, version)
      await this.saveState(state)
      return clone(skill)
    })
  }

  /**
   * Roll back by appending a new version copied from the chosen prior
   * version and pointing current at it. No version is ever rewritten
   * or removed.
   */
  async rollbackSkill(
    skillId: string,
    toVersion: number,
    opts: { note?: string } = {}
  ): Promise<LearnedSkillRecord> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const skill = this.findSkill(state, skillId)
      if (!Number.isInteger(toVersion) || toVersion < 1) {
        throw new SkillLearningError('validation', 'Rollback target version must be a positive integer.')
      }
      const target = stepsOfVersion(skill, toVersion)
      if (!target) {
        throw new SkillLearningError('not-found', `Skill "${skill.id}" has no version ${toVersion}.`)
      }
      assertNoHighFindings(scanSkillText(target.markdown), 'This skill version')

      const at = this.nowTimestamp()
      const version: SkillVersionRecord = {
        version: skill.versions.length + 1,
        markdown: target.markdown,
        steps: clone(target.steps),
        checks: clone(target.checks),
        createdAt: at,
        note: singleLine(opts?.note) || `Rolled back to version ${toVersion}`,
        restoredFromVersion: toVersion
      }
      skill.versions.push(version)
      skill.currentVersion = version.version
      skill.updatedAt = at
      await this.writeVersionFiles(skill, version)
      await this.saveState(state)
      return clone(skill)
    })
  }

  async getSkill(skillId: string): Promise<LearnedSkillRecord | null> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const skill = state.skills.find((entry) => entry.id === singleLine(skillId))
      return skill ? clone(skill) : null
    })
  }

  async getSkillVersion(skillId: string, version: number): Promise<SkillVersionRecord | null> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const skill = state.skills.find((entry) => entry.id === singleLine(skillId))
      const record = skill ? stepsOfVersion(skill, version) : undefined
      return record ? clone(record) : null
    })
  }

  async listSkillVersions(skillId: string): Promise<SkillVersionRecord[]> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const skill = this.findSkill(state, skillId)
      return clone([...skill.versions].sort((a, b) => a.version - b.version))
    })
  }

  private latestRunFor(state: SkillLearningState, skill: LearnedSkillRecord): SkillEvalRun | null {
    for (let index = state.evalRuns.length - 1; index >= 0; index -= 1) {
      const run = state.evalRuns[index]!
      if (run.skillId === skill.id && run.skillVersion === skill.currentVersion) return run
    }
    return null
  }

  async listSkills(scopeId?: string): Promise<LearnedSkillSummary[]> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const scope = scopeId !== undefined ? singleLine(scopeId) : undefined
      return state.skills
        .filter((skill) => scope === undefined || skill.scopeId === scope)
        .map((skill) => {
          const latest = this.latestRunFor(state, skill)
          return {
            id: skill.id,
            scopeId: skill.scopeId,
            slug: skill.slug,
            name: skill.name,
            currentVersion: skill.currentVersion,
            versionCount: skill.versions.length,
            createdAt: skill.createdAt,
            updatedAt: skill.updatedAt,
            latestVerdict: latest?.verdict ?? null,
            ...(latest ? { latestEvalRunId: latest.id } : {})
          }
        })
    })
  }

  /* ── Evaluation ──────────────────────────────────────────────────────── */

  async runSkillEval(
    skillId: string,
    opts: { version?: number; checks?: SkillCheck[]; commandRunner?: SkillCommandRunner } = {}
  ): Promise<SkillEvalRun> {
    const checksOverride = opts?.checks !== undefined ? normalizeSkillChecks(opts.checks) : undefined
    // Resolve the exact version content first; evaluate outside the lock
    // so an injected runner never blocks state operations.
    const resolved = await enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const skill = this.findSkill(state, skillId)
      const versionNumber = opts?.version ?? skill.currentVersion
      const record = stepsOfVersion(skill, versionNumber)
      if (!record) {
        throw new SkillLearningError('not-found', `Skill "${skill.id}" has no version ${versionNumber}.`)
      }
      return {
        skillId: skill.id,
        slug: skill.slug,
        version: record.version,
        markdown: record.markdown,
        steps: clone(record.steps),
        checks: clone(checksOverride ?? record.checks)
      }
    })

    const results = await evaluateSkillChecks(
      { markdown: resolved.markdown, steps: resolved.steps, checks: resolved.checks },
      opts?.commandRunner,
      {
        skillId: resolved.skillId,
        slug: resolved.slug,
        version: resolved.version,
        skillVersion: resolved.version
      }
    )
    const run: SkillEvalRun = {
      id: newId('eval'),
      skillId: resolved.skillId,
      slug: resolved.slug,
      skillVersion: resolved.version,
      at: this.nowTimestamp(),
      verdict: results.length > 0 && results.every((result) => result.pass) ? 'pass' : 'fail',
      results
    }

    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      // The skill may have moved on while checks ran; the run stays
      // pinned to the version it evaluated. Unknown skill: still record
      // nothing and fail loudly rather than orphan the run.
      this.findSkill(state, resolved.skillId)
      state.evalRuns.push(run)
      if (state.evalRuns.length > 500) state.evalRuns.splice(0, state.evalRuns.length - 500)
      await this.saveState(state)
      return clone(run)
    })
  }

  /** Latest eval run against the skill's current version, or null. */
  async latestSkillEval(skillId: string): Promise<SkillEvalRun | null> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const skill = this.findSkill(state, skillId)
      const run = this.latestRunFor(state, skill)
      return run ? clone(run) : null
    })
  }

  async listSkillEvals(skillId?: string): Promise<SkillEvalRun[]> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.loadState()
      const id = skillId !== undefined ? singleLine(skillId) : undefined
      return clone(
        [...state.evalRuns]
          .reverse()
          .filter((run) => id === undefined || run.skillId === id)
      )
    })
  }
}

export const skillLearningService = new SkillLearningService()
