/**
 * contracts.ts - the internal contract surface of the embodied module
 * (src/main/embodied): the voice + screen agent layer of SelfImpulse.
 *
 * The module is a planner/decider split: a planner model streams plain
 * command lines, a full-screen actuator executes them, and a tiny fast
 * decider answers bounded yes/no-style questions (risk, step done, replan).
 * Nothing here imports Electron or a vendor SDK - every external capability
 * is an injected port, so the module is deterministic and unit-testable.
 *
 * What lives here:
 *   §0  the typed EMBODIED_* error taxonomy and its serializable wire form,
 *   §1  constants, quotas and command classification (acting/annotation/
 *       bookkeeping),
 *   §2  zod schemas for every payload crossing the module boundary
 *       (utterances, per-line gate audits, turn records, session state),
 *   §3  the injectable FsPort (real fs default), clock and id helpers,
 *   §4  the consumed ports: ModelProviderPort (streaming planner),
 *       DeciderPort (fast judge), ActionSinkPort (screen actuator),
 *       ScreenStatePort (element table + frames + takeover), and the voice
 *       ports SttProviderPort / TtsProviderPort.
 *
 * Threat model (why this file is strict):
 *  - Model output is never trusted: every line is parsed by the strict
 *    grammar, re-checked by the safety gate, and deduplicated by the stream
 *    guard before an actuator can see it.
 *  - Screen state is never trusted: element tables and memory notes are
 *    fenced as untrusted before they reach a model prompt.
 *  - Typed text bound for secure fields is masked before it is persisted.
 *  - Time is injected (`now` / a clock) rather than read from Date.now() in
 *    module logic; ids come from the platform CSPRNG.
 */

import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { z } from 'zod'

// ---------------------------------------------------------------------------
// §0 Error taxonomy (EMBODIED_* wire codes)
// ---------------------------------------------------------------------------

/**
 * The stable wire contract of this module. Every failure path returns or
 * throws one of these codes - never a bare Error and never `any`.
 */
export type EmbodiedErrorCode =
  | 'EMBODIED_LINE_INVALID' // a model reply line failed the strict grammar
  | 'EMBODIED_MODE_REFUSED' // dry-run/guide mode refused an acting command
  | 'EMBODIED_STOPPED' // kill switch active: acting is frozen until cleared
  | 'EMBODIED_DECIDER_TIMEOUT' // injected decider exceeded its deadline - fail closed
  | 'EMBODIED_REPEAT_GUARD' // third consecutive identical turn blocked
  | 'EMBODIED_STALE_TARGET' // the actuator reported the target no longer exists
  | 'EMBODIED_TURN_BUSY' // one active turn policy: another turn is running
  | 'EMBODIED_TURN_QUEUE_FULL' // bounded busy-queue ceiling exceeded
  | 'EMBODIED_HARD_DENY' // safety gate hard-deny battery fired
  | 'EMBODIED_PROVIDER_FAILED' // upstream planner/decider/voice transport failure
  | 'EMBODIED_STREAM_MALFORMED' // a provider stream payload could not be parsed
  | 'EMBODIED_SESSION_CORRUPT' // persisted session state failed validation
  | 'EMBODIED_INVALID_INPUT' // boundary validation failure
  | 'EMBODIED_INTERNAL' // unexpected fault (fs error, closed session, ...)

/** Internal typed error - serialized (with redaction) at the boundary. */
export class EmbodiedError extends Error {
  constructor(
    readonly code: EmbodiedErrorCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'EmbodiedError'
  }
}

/** Build helper for the module's typed errors. */
export function embodiedError(
  code: EmbodiedErrorCode,
  message: string,
  details?: Record<string, unknown>,
  retryable?: boolean,
): EmbodiedError {
  return new EmbodiedError(code, message, details, retryable)
}

/**
 * Boundary redaction: mask secret-looking assignments and long card-like
 * digit runs before an error message or audit field is persisted or crosses
 * a boundary. Passwords never appear in logs.
 */
export function redactEmbodied(text: string): string {
  return text
    .replace(
      /\b(pass(?:word|wd)?|secret|token|api[_-]?key|apikey|credential|senha)\b\s*[:=]\s*\S+/gi,
      (m) => m.replace(/\S+$/, '***'),
    )
    .replace(/\b(?:\d[ -]?){13,19}\b/g, '***card***')
    .slice(0, 2048)
}

/** The only shape an error takes when it crosses the module boundary. */
export interface SerializedEmbodiedError {
  readonly ok: false
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly details?: Readonly<Record<string, unknown>>
  readonly occurredAt: number
}

/** Success channel of a boundary-crossing call. */
export interface EmbodiedOk<T> {
  readonly ok: true
  readonly value: T
}

/** Result of any boundary-crossing operation. */
export type EmbodiedResult<T> = EmbodiedOk<T> | SerializedEmbodiedError

/** Normalize any thrown value into the serializable wire error. */
export function serializeEmbodiedError(error: unknown, now: number): SerializedEmbodiedError {
  if (error instanceof EmbodiedError) {
    return {
      ok: false,
      code: error.code,
      message: redactEmbodied(error.message),
      retryable: error.retryable,
      details: { ...error.details },
      occurredAt: now,
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return {
    ok: false,
    code: 'EMBODIED_INTERNAL',
    message: redactEmbodied(message),
    retryable: false,
    occurredAt: now,
  }
}

/** Issues of a failed zod parse, flattened into JSON-safe details. */
export function embodiedIssues(
  error: z.ZodError,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
  return error.issues.slice(0, 16).map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }))
}

// ---------------------------------------------------------------------------
// §1 Constants, quotas, command classification
// ---------------------------------------------------------------------------

/** Hard ceiling for one command line. */
export const MAX_LINE_CHARS = 2048
/** Max command lines accepted in one batch parse. */
export const MAX_BATCH_LINES = 64
/** Max utterance length submitted through the port. */
export const MAX_UTTERANCE_CHARS = 8_192
/** Hard cap on total streamed reply characters per model turn. */
export const MAX_TURN_REPLY_CHARS = 65_536
/** Hard cap on dispatched lines per turn (the prompt asks for at most 6). */
export const MAX_TURN_LINES = 12
/** Decider deadline before a fail-closed verdict. */
export const DECIDER_TIMEOUT_MS = 2_500
/** riskScore at or above this is an ask in the risk-scored family. */
export const CONFIRM_RISK_THRESHOLD = 0.5
/** step_done score at or above this means the goal is considered achieved. */
export const STEP_DONE_THRESHOLD = 0.6
/** step_done score below this asks the decider whether to replan. */
export const REPLAN_THRESHOLD = 0.3
/** Max automatic feedback turns chained per user utterance. */
export const MAX_FEEDBACK_TURNS = 2
/** Bounded busy-queue ceiling. */
export const TURN_QUEUE_MAX = 4
/** Element-table entries fenced into a model prompt. */
export const MAX_FENCED_ELEMENTS = 40
/** Feedback notes retained in session state. */
export const MAX_FEEDBACK_NOTES = 8

/** Commands that manipulate the screen/UI - gated as acting in every mode. */
export const ACTING_COMMAND_NAMES: readonly string[] = [
  'click', 'type', 'press', 'focus', 'move', 'scroll', 'wait', 'open',
]

/** Annotation commands - the only commands allowed in guide mode. */
export const ANNOTATION_COMMAND_NAMES: readonly string[] = [
  'say', 'note', 'point', 'circle', 'highlight', 'answer',
]

/** Bookkeeping commands - recorded, never physically actuating. */
export const BOOKKEEPING_COMMAND_NAMES: readonly string[] = ['task', 'done']

const ACTING_SET = new Set(ACTING_COMMAND_NAMES)
const ANNOTATION_SET = new Set(ANNOTATION_COMMAND_NAMES)
const BOOKKEEPING_SET = new Set(BOOKKEEPING_COMMAND_NAMES)

export function isActingCommand(name: string): boolean {
  return ACTING_SET.has(name)
}

export function isAnnotationCommand(name: string): boolean {
  return ANNOTATION_SET.has(name)
}

export function isBookkeepingCommand(name: string): boolean {
  return BOOKKEEPING_SET.has(name)
}

/** How the agent may act in this session. */
export const EmbodiedModeSchema = z.enum(['dry-run', 'background', 'drive', 'guide'])
export type EmbodiedMode = z.infer<typeof EmbodiedModeSchema>

/** The kind of app the agent is currently facing (gate context). */
export const AppKindSchema = z.enum(['editor', 'chat', 'terminal', 'browser', 'unknown'])
export type AppKind = z.infer<typeof AppKindSchema>

/** CHAT_LIKE apps: messages typed here can be SENT to other humans. */
export const CHAT_LIKE_KINDS: readonly AppKind[] = ['chat']
/** TERMINAL_LIKE apps: any typed text is hard-denied (shell injection risk). */
export const TERMINAL_LIKE_KINDS: readonly AppKind[] = ['terminal']

export function isChatLike(appKind: AppKind): boolean {
  return (CHAT_LIKE_KINDS as readonly string[]).includes(appKind)
}

export function isTerminalLike(appKind: AppKind): boolean {
  return (TERMINAL_LIKE_KINDS as readonly string[]).includes(appKind)
}

/** The safety gate's verdict for one line. Deny is the only fail-closed one. */
export const GateVerdictSchema = z.enum(['allow', 'ask', 'deny'])
export type GateVerdict = z.infer<typeof GateVerdictSchema>

/** Epoch milliseconds. */
export type EpochMs = number

/** The family of rules that produced a gate verdict (audit only). */
export const GATE_RULE_FAMILIES = [
  'hard_deny',
  'always_confirm',
  'risk_scored',
  'name_floor',
  'fast_path',
] as const
export type GateRuleFamily = (typeof GATE_RULE_FAMILIES)[number]

// ---------------------------------------------------------------------------
// §2 Zod schemas (wire formats crossing the public surface)
// ---------------------------------------------------------------------------

/** One strictly parsed command line. */
export const ParsedCommandLineSchema = z.object({
  line: z.string().min(1).max(MAX_LINE_CHARS),
  name: z.string().min(1).max(32),
  args: z.array(z.union([z.string(), z.number()])).max(8),
  elementRef: z.number().int().nonnegative().nullable(),
})
export type ParsedCommandLine = z.infer<typeof ParsedCommandLineSchema>

/** Zod mirror of the serialized wire error (for persisted records). */
export const SerializedEmbodiedErrorSchema = z.object({
  ok: z.literal(false),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
  message: z.string().max(2048),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
  occurredAt: z.number().int().nonnegative(),
})

/** What submitUtterance accepts at the port boundary. */
export const EmbodiedUtteranceSchema = z.object({
  text: z.string().min(1).max(MAX_UTTERANCE_CHARS),
  spoken: z.boolean(),
  now: z.number().int().nonnegative(),
})
export type EmbodiedUtterance = z.infer<typeof EmbodiedUtteranceSchema>

/** One gate assessment as persisted in the turn audit. */
export const GateAssessmentAuditSchema = z.object({
  verdict: GateVerdictSchema,
  reason: z.string().min(1).max(256),
  ruleFamily: z.enum(GATE_RULE_FAMILIES),
  riskScore: z.number().min(0).max(1),
  askedAt: z.number().int().nonnegative().nullable(),
  /** EMBODIED_* code carried by this verdict (e.g. EMBODIED_MODE_REFUSED). */
  code: z.string().nullable(),
})
export type GateAssessmentAudit = z.infer<typeof GateAssessmentAuditSchema>

/** Actuator outcome recorded per dispatched line. */
export const SinkOutcomeSchema = z.object({
  ok: z.boolean(),
  observed: z.boolean(),
  error: z.string().nullable(),
})
export type SinkOutcome = z.infer<typeof SinkOutcomeSchema>

/** What happened to one streamed reply line inside a turn. */
export const LineOutcomeSchema = z.enum([
  'dispatched', // gate allowed -> sent to the action sink
  'blocked', // gate asked or denied -> NOT dispatched
  'skipped', // dropped because an earlier line was rejected or the turn aborted
  'parse_failed', // failed the strict grammar
  'repeat_guard', // dropped by the consecutive-identical-turns guard
  'torn', // partial tail of a truncated reply - never dispatched
])
export type LineOutcome = z.infer<typeof LineOutcomeSchema>

/** Full audit of one streamed line: raw text, parse, gate verdict, sink. */
export const LineAuditSchema = z.object({
  seq: z.number().int().nonnegative(),
  /** Raw line; typing bound for secure fields is masked before persist. */
  raw: z.string().max(MAX_LINE_CHARS),
  parsed: ParsedCommandLineSchema.nullable(),
  parseError: z.string().nullable(),
  gate: GateAssessmentAuditSchema.nullable(),
  outcome: LineOutcomeSchema,
  sink: SinkOutcomeSchema.nullable(),
  /** Target element no longer observed at dispatch time. */
  stale: z.boolean(),
  at: z.number().int().nonnegative(),
})
export type LineAudit = z.infer<typeof LineAuditSchema>

/** Settle/verify outcome recorded at the end of a model turn. */
export const TurnVerificationSchema = z.object({
  asked: z.boolean(),
  kind: z.enum(['step_done', 'needs_replan']).nullable(),
  score: z.number().min(0).max(1).nullable(),
  /** What the verification chose. */
  outcome: z.enum(['done', 'continue', 'replan', 'failed']).nullable(),
  /** Was a feedback turn queued (budget permitting)? */
  feedbackQueued: z.boolean(),
  code: z.string().nullable(),
})
export type TurnVerification = z.infer<typeof TurnVerificationSchema>

export const TurnStatusSchema = z.enum([
  'running', 'completed', 'stopped', 'refused', 'failed', 'aborted', 'guarded',
])
export type TurnStatus = z.infer<typeof TurnStatusSchema>

export const TurnOriginSchema = z.enum(['model', 'instant', 'stop_word', 'refused'])
export type TurnOrigin = z.infer<typeof TurnOriginSchema>

/**
 * Turn record - the audit unit. Every gate verdict, every actuator result,
 * the stream guard report and the settle/verify decision land here.
 */
export const TurnRecordSchema = z.object({
  turnId: z.string().min(1).max(64),
  chainId: z.string().min(1).max(64),
  seq: z.number().int().nonnegative(),
  kind: z.enum(['user', 'feedback', 'instant', 'stop']),
  origin: TurnOriginSchema,
  /** Utterance text (redacted at persist time). */
  utterance: z.string().max(MAX_UTTERANCE_CHARS),
  spoken: z.boolean(),
  mode: EmbodiedModeSchema,
  status: TurnStatusSchema,
  lines: z.array(LineAuditSchema).max(MAX_BATCH_LINES),
  streamReport: z.object({
    replyChars: z.number().int().nonnegative(),
    tornTail: z.boolean(),
    droppedDuplicateChars: z.number().int().nonnegative(),
    skippedAfterReject: z.number().int().nonnegative(),
    restarts: z.number().int().nonnegative(),
  }),
  dispatchedCount: z.number().int().nonnegative(),
  staleTargets: z.number().int().nonnegative(),
  repeatGuarded: z.boolean(),
  endedWithDone: z.boolean(),
  verification: TurnVerificationSchema.nullable(),
  /** Turn-level EMBODIED_* code (EMBODIED_REPEAT_GUARD, ...) when present. */
  code: z.string().nullable(),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
})
export type TurnRecord = z.infer<typeof TurnRecordSchema>

/** Busy policy while another turn is active. */
export const BusyPolicySchema = z.enum(['queue', 'reject'])
export type BusyPolicy = z.infer<typeof BusyPolicySchema>

/** Persisted session state (session.json, atomically rewritten). */
export const SessionStateSchema = z.object({
  sessionId: z.string().min(1).max(64),
  mode: EmbodiedModeSchema,
  stopped: z.boolean(),
  stoppedAt: z.number().int().nonnegative().nullable(),
  turnSeq: z.number().int().nonnegative(),
  busyPolicy: BusyPolicySchema,
  /** Spoken utterances may barge in and abort the active turn. */
  bargeIn: z.boolean(),
  maxQueue: z.number().int().min(1).max(TURN_QUEUE_MAX),
  feedbackBudgetMax: z.number().int().min(0).max(8),
  /** Dispatched acting lines of the previous two model turns (repeat guard). */
  prevTurnLines: z.array(z.string().max(MAX_LINE_CHARS)).max(MAX_TURN_LINES),
  lastTurnLines: z.array(z.string().max(MAX_LINE_CHARS)).max(MAX_TURN_LINES),
  /** Last dispatched acting line - powers the instant "again" command. */
  lastActingLine: z.string().max(MAX_LINE_CHARS).nullable(),
  /** Feedback notes fenced into the next model prompt. */
  feedbackNotes: z.array(z.string().max(512)).max(MAX_FEEDBACK_NOTES),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})
export type SessionState = z.infer<typeof SessionStateSchema>

export function blankSessionState(now: EpochMs): SessionState {
  return {
    sessionId: newEmbodiedId(),
    mode: 'dry-run',
    stopped: false,
    stoppedAt: null,
    turnSeq: 0,
    busyPolicy: 'queue',
    bargeIn: true,
    maxQueue: TURN_QUEUE_MAX,
    feedbackBudgetMax: MAX_FEEDBACK_TURNS,
    prevTurnLines: [],
    lastTurnLines: [],
    lastActingLine: null,
    feedbackNotes: [],
    createdAt: now,
    updatedAt: now,
  }
}

/** Fresh embodied id (turn/chain/session ids) from the platform CSPRNG. */
export function newEmbodiedId(): string {
  return randomUUID()
}

// ---------------------------------------------------------------------------
// §3 Injectable FsPort + clock
// ---------------------------------------------------------------------------

/** Minimal filesystem port the embodied session stores need. */
export interface FsPort {
  /** mkdir -p */
  mkdir(dir: string): Promise<void>
  readFileUtf8(path: string): Promise<string>
  writeFileUtf8(path: string, data: string): Promise<void>
  appendFileUtf8(path: string, data: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  unlink(path: string): Promise<void>
  exists(path: string): Promise<boolean>
}

/** Production fs port over node:fs/promises. */
export class RealEmbodiedFs implements FsPort {
  async mkdir(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true })
  }
  async readFileUtf8(path: string): Promise<string> {
    return await readFile(path, 'utf8')
  }
  async writeFileUtf8(path: string, data: string): Promise<void> {
    await writeFile(path, data, 'utf8')
  }
  async appendFileUtf8(path: string, data: string): Promise<void> {
    await appendFile(path, data, 'utf8')
  }
  async rename(from: string, to: string): Promise<void> {
    await rename(from, to)
  }
  async unlink(path: string): Promise<void> {
    await unlink(path)
  }
  async exists(path: string): Promise<boolean> {
    try {
      await stat(path)
      return true
    } catch {
      return false
    }
  }
}

/** Injected clock - module logic never reads Date.now() directly. */
export interface EmbodiedClock {
  now(): EpochMs
}

/** Production clock. */
export function systemEmbodiedClock(): EmbodiedClock {
  return { now: () => Date.now() }
}

// ---------------------------------------------------------------------------
// §4 Consumed ports (injected - never imported from other modules)
// ---------------------------------------------------------------------------

/** One streaming request to the planner model. */
export interface ModelRequest {
  readonly system: string
  readonly user: string
  readonly maxTokens?: number
  readonly temperature?: number
  readonly signal?: AbortSignal
}

/**
 * One delta from a streaming planner.
 *  - `offset`  : absolute position of `delta` in the logical reply (optional;
 *                absent means a purely sequential continuation).
 *  - `attempt` : provider restart counter - increments when the provider
 *                internally restarts the stream (the stream guard re-syncs).
 *  - `truncated`: true when the reply was CUT (e.g. token limit) - the final
 *                partial line must never run.
 */
export interface ModelStreamDelta {
  readonly delta: string
  readonly offset?: number
  readonly done: boolean
  readonly attempt?: number
  readonly truncated?: boolean
}

/** The planner: streams plain command lines, never tool-call JSON. */
export interface ModelProviderPort {
  stream(req: ModelRequest): AsyncIterable<ModelStreamDelta>
}

/**
 * The decider: a tiny, fast judge answering one bounded question. Risk
 * questions return a 0..1 risk score; settle questions return a 0..1
 * confidence; `choice` carries discrete decisions ('replan', ...).
 */
export interface DeciderQuestion {
  readonly kind: 'risk' | 'step_done' | 'needs_replan' | 'addressed_to_agent' | 'target'
  readonly payload: unknown
}

export interface DeciderAnswer {
  readonly score?: number
  readonly choice?: string
}

export interface DeciderPort {
  ask(question: DeciderQuestion): Promise<DeciderAnswer>
}

/** The screen actuator: executes one gated, parsed command line. */
export interface ActionSinkPort {
  execute(cmd: ParsedCommandLine): Promise<{ ok: boolean; observed: boolean; error?: string }>
}

/** One addressable element from the latest screen snapshot. */
export interface ElementTableEntry {
  readonly ref: number
  readonly role: string
  readonly name: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly editable: boolean
  readonly secure: boolean
}

/** One captured screen frame (image bytes plus geometry). */
export interface ScreenFrame {
  readonly seq: number
  readonly at: EpochMs
  readonly width: number
  readonly height: number
  readonly image: Uint8Array
}

/**
 * The screen state source: element tables for gate context + prompt
 * fencing, an optional frame pump, and optional human-takeover passthrough.
 * Injected - the renderer/browser layer owns the real implementation.
 */
export interface ScreenStatePort {
  elementTable(): Promise<EmbodiedResult<readonly ElementTableEntry[]>>
  subscribeFrames?(
    sink: (frame: ScreenFrame) => void,
    opts: { maxFps: number },
  ): Promise<EmbodiedResult<{ unsubscribe: () => void }>>
  takeoverInput?(input: {
    type: 'mouse' | 'keyboard'
    action: string
    x?: number
    y?: number
    key?: string
  }): Promise<EmbodiedResult<{ accepted: boolean }>>
  releaseTakeover?(): Promise<EmbodiedResult<void>>
}

/** Speech-to-text port (voice input). */
export interface SttProviderPort {
  transcribe(audio: {
    /** Base64-encoded audio bytes (wav/mp3/webm - provider-dependent). */
    readonly audioBase64: string
    readonly filename?: string
    readonly language?: string
  }): Promise<EmbodiedResult<{ text: string }>>
}

/** Text-to-speech port (voice output). */
export interface TtsProviderPort {
  synthesize(
    text: string,
    opts?: { voice?: string; speed?: number },
  ): Promise<
    EmbodiedResult<{
      /** Audio bytes when the provider renders audio. */
      audioBase64?: string
      /** Local plan note (e.g. the `say` command line) when no audio. */
      planNote?: string
    }>
  >
}
