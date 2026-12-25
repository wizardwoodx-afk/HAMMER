/**
 * Context budget math and tool-result archiving for the live agent loop.
 *
 * Independent SelfImpulse implementation, kept pure: no filesystem, no
 * provider, no clock. The archiver decides first, mutates never, and hands
 * the caller a plan it can apply or ignore.
 *
 * Adoption: engine.ts derives its compaction budget with
 * `effectiveContextBudget()` - an explicit `contextTokenBudget` wins, a known
 * model window (`EngineInput.contextWindow`) goes through
 * `computeContextLimits`, otherwise the flat default - and before every
 * provider call it runs `archiveOutboundToolResults()`: the planned tool
 * results are preserved verbatim in the task's record file first, and only
 * then replaced with receipts that name that file. When no record can be
 * written, nothing is replaced (a result is never lost behind a handle
 * nothing resolves).
 */

export const DEFAULT_CONTEXT_RESERVE = 16_384
export const DEFAULT_SAFETY_MARGIN = 2_048

/** 95 as an integer percent: 0.95 is not exact in binary floating point. */
const INPUT_LIMIT_PERCENT = 95

export interface ContextLimitsInput {
  /** The model's total context window C, in tokens. */
  contextWindow: number
  /** The configured maximum output tokens O. */
  outputCap: number
  /** Tokens held back for the response R. Defaults to 16384. */
  reserve?: number
  /** Slack for tokenizer drift and message framing S. Defaults to 2048. */
  safetyMargin?: number
}

export interface ContextLimits {
  /** Hard ceiling for prompt tokens on one request. Always >= 1. */
  inputLimit: number
  /** Prompt size that arms automatic compaction. Never above inputLimit. */
  compactionThreshold: number
  /** Output tokens actually reserved: the cap, or the reserve when the window is tight. */
  outputEffective: number
}

/**
 * Resolve the three context lines of a model window:
 *
 *   O_eff = min(O, R) when C - O - S < R else O
 *   L     = max(1, min(floor(0.95 * C), C - R, C - O_eff - S))
 *   T     = min(L, max(1, C - min(2 * R, floor(C / 4))))
 *
 * L is the hard input admission limit: a request above it is refused. T is the
 * lower line that arms compaction while the response reserve still fits.
 *
 * Validation is deliberate: a non-finite or non-positive contextWindow, and a
 * non-finite or negative outputCap/reserve/safetyMargin, throw a RangeError
 * naming the field. An outputCap above the window is clamped to the window
 * instead of rejected, because a model can never emit more than its window and
 * a configuration slip should not fail the turn. Degenerate but finite inputs
 * (reserve larger than the window, tiny windows) are clamped to the documented
 * floor of 1. All returned token counts are whole tokens.
 */
export function computeContextLimits(input: ContextLimitsInput): ContextLimits {
  const contextWindow = requirePositive(input.contextWindow, 'contextWindow')
  const reserve = requireNonNegative(input.reserve ?? DEFAULT_CONTEXT_RESERVE, 'reserve')
  const safetyMargin = requireNonNegative(
    input.safetyMargin ?? DEFAULT_SAFETY_MARGIN,
    'safetyMargin'
  )
  const configuredOutput = requireNonNegative(input.outputCap, 'outputCap')
  const outputCap = Math.min(configuredOutput, contextWindow)

  const outputEffective = Math.floor(
    contextWindow - outputCap - safetyMargin < reserve
      ? Math.min(outputCap, reserve)
      : outputCap
  )
  const inputLimit = Math.max(
    1,
    Math.floor(
      Math.min(
        percentFloor(contextWindow, INPUT_LIMIT_PERCENT),
        contextWindow - reserve,
        contextWindow - outputEffective - safetyMargin
      )
    )
  )
  const compactionThreshold = Math.min(
    inputLimit,
    Math.max(1, Math.floor(contextWindow - Math.min(2 * reserve, Math.floor(contextWindow / 4))))
  )
  return { inputLimit, compactionThreshold, outputEffective }
}

/**
 * The fields the archiver needs from a transcript row. `ModelMessage` fits
 * structurally, and so does any other history-like record with a role and
 * textual content.
 */
export interface ArchiveHistoryItem {
  role: string
  content: string | null
  toolCallId?: string
  name?: string
  toolCalls?: readonly { name: string; args?: unknown }[]
}

/** Newest turn groups that are never archived. Matches compaction's KEEP_GROUPS. */
export const DEFAULT_PROTECTED_RECENT_TURNS = 6
/** Tool results below this many estimated tokens are not worth a handle. */
export const DEFAULT_MIN_CANDIDATE_TOKENS = 256
/** Upper bound on entries in one plan. */
export const DEFAULT_MAX_ARCHIVE_CANDIDATES = 32
/** Marker every replacement starts with, so an archived row is not planned twice. */
export const ARCHIVED_TOOL_RESULT_PREFIX = '[archived tool result'

export type ArchiveReason =
  /** Old tool result large enough to be worth replacing with a handle. */
  | 'stale_large_result'
  /** The result alone is larger than the reclaim target. */
  | 'oversized_result'

export interface ArchivePlanOptions {
  /** Context high-water mark that arms archiving; must be positive.
   *  Defaults to limits.compactionThreshold. */
  watermarkTokens?: number
  /** Projected total the plan tries to reach, inclusive. Defaults to the watermark. */
  targetTokens?: number
  /** Newest turn groups left untouched. Defaults to 6; 0 disables the protection. */
  protectRecentTurns?: number
  /** Tool results below this estimated size are skipped. Defaults to 256. */
  minCandidateTokens?: number
  /** Cap on entries in this plan. Defaults to 32; 0 plans nothing. */
  maxCandidates?: number
}

export interface ArchivePlanEntry {
  /** Index in the original items array. */
  index: number
  toolCallId?: string
  toolName?: string
  /** Estimated tokens the result occupies today. */
  tokens: number
  /** UTF-8 bytes of the result content. */
  bytes: number
  /** Deterministic reference the handle stands for. */
  handle: string
  /** Estimated tokens of the replacement text. */
  handleTokens: number
  /** The content that replaces the result when the plan is applied. */
  replacement: string
  /** tokens - handleTokens; always positive in a plan. */
  tokensSaved: number
  bytesSaved: number
  reason: ArchiveReason
}

export interface ArchivePlan {
  /** Estimated tokens across all items before archiving. */
  totalTokens: number
  /** Estimated tokens if every entry is applied. */
  projectedTokens: number
  /** Watermark that armed this plan. */
  watermarkTokens: number
  targetTokens: number
  entries: ArchivePlanEntry[]
  tokensSaved: number
  bytesSaved: number
}

export interface ArchiveHandle {
  index: number
  toolCallId?: string
  toolName?: string
  handle: string
  tokensSaved: number
  bytesSaved: number
}

export interface AppliedArchivePlan<T extends ArchiveHistoryItem> {
  items: T[]
  handles: ArchiveHandle[]
}

/**
 * Decide which old tool results to archive without touching the history.
 *
 * Nothing is planned below the watermark. Above it, only tool results outside
 * the protected recent tail, at least minCandidateTokens large, and with a
 * positive expected gain (replacement shorter than the original) are
 * candidates. Candidates are ordered by expected savings, largest first, and
 * taken until the projected total reaches the target or the candidate cap.
 */
export function planToolResultArchiving<T extends ArchiveHistoryItem>(
  items: readonly T[],
  limits: Pick<ContextLimits, 'compactionThreshold'>,
  options: ArchivePlanOptions = {}
): ArchivePlan {
  const watermarkTokens = requirePositive(
    options.watermarkTokens ?? limits.compactionThreshold,
    'watermarkTokens'
  )
  const targetTokens = requireNonNegative(options.targetTokens ?? watermarkTokens, 'targetTokens')
  const protectRecentTurns = requireCount(
    options.protectRecentTurns ?? DEFAULT_PROTECTED_RECENT_TURNS,
    'protectRecentTurns'
  )
  const minCandidateTokens = requireNonNegative(
    options.minCandidateTokens ?? DEFAULT_MIN_CANDIDATE_TOKENS,
    'minCandidateTokens'
  )
  const maxCandidates = requireCount(
    options.maxCandidates ?? DEFAULT_MAX_ARCHIVE_CANDIDATES,
    'maxCandidates'
  )

  const totalTokens = items.reduce((sum, item) => sum + estimateItemTokens(item), 0)
  const base: ArchivePlan = {
    totalTokens,
    projectedTokens: totalTokens,
    watermarkTokens,
    targetTokens,
    entries: [],
    tokensSaved: 0,
    bytesSaved: 0
  }
  if (totalTokens <= watermarkTokens || maxCandidates === 0) return base

  const protectedFrom = protectedFromIndex(items, protectRecentTurns)
  const candidates: ArchivePlanEntry[] = []
  for (let index = 0; index < protectedFrom; index++) {
    const item = items[index]
    if (item.role !== 'tool') continue
    const content = item.content ?? ''
    if (!content || content.startsWith(ARCHIVED_TOOL_RESULT_PREFIX)) continue
    const tokens = estimateItemTokens(item)
    if (tokens < minCandidateTokens) continue

    const bytes = utf8Bytes(content)
    const handle = archiveHandle(item.toolCallId, index, bytes)
    const label = item.name ? ` from ${item.name}` : ''
    const replacement = `${ARCHIVED_TOOL_RESULT_PREFIX}${label}: ${bytes} bytes (~${tokens} tokens) - recover with ${handle}]`
    const handleTokens = estimateTextTokens(replacement)
    const tokensSaved = tokens - handleTokens
    if (tokensSaved <= 0) continue

    candidates.push({
      index,
      ...(item.toolCallId !== undefined ? { toolCallId: item.toolCallId } : {}),
      ...(item.name !== undefined ? { toolName: item.name } : {}),
      tokens,
      bytes,
      handle,
      handleTokens,
      replacement,
      tokensSaved,
      bytesSaved: bytes - utf8Bytes(replacement),
      reason: tokens > targetTokens ? 'oversized_result' : 'stale_large_result'
    })
  }

  // Largest expected gain first; the older row wins a tie so the plan is
  // deterministic and prefers letting go of older context.
  candidates.sort((left, right) => right.tokensSaved - left.tokensSaved || left.index - right.index)

  const entries: ArchivePlanEntry[] = []
  let projectedTokens = totalTokens
  let tokensSaved = 0
  let bytesSaved = 0
  for (const candidate of candidates) {
    if (projectedTokens <= targetTokens) break
    if (entries.length >= maxCandidates) break
    entries.push(candidate)
    projectedTokens -= candidate.tokensSaved
    tokensSaved += candidate.tokensSaved
    bytesSaved += candidate.bytesSaved
  }

  return { ...base, projectedTokens, entries, tokensSaved, bytesSaved }
}

/**
 * Apply a plan without mutating the input: returns a new array where each
 * planned tool result is a new object carrying the archive receipt as its
 * content (role, toolCallId and every other field are preserved), plus the
 * handles a caller can persist or resolve later. Unplanned items keep their
 * identity. A plan entry whose index is not in the history is a programming
 * error and throws a RangeError.
 *
 * `receiptSuffix` is appended to every replacement (the engine passes the
 * path of the record file holding the originals, so a handle is actually
 * recoverable instead of decorative).
 */
export function applyArchivePlan<T extends ArchiveHistoryItem>(
  items: readonly T[],
  plan: ArchivePlan,
  options: { receiptSuffix?: string } = {}
): AppliedArchivePlan<T> {
  const next = items.slice()
  const handles: ArchiveHandle[] = []
  const suffix = options.receiptSuffix ?? ''
  for (const entry of plan.entries) {
    if (!Number.isInteger(entry.index) || entry.index < 0 || entry.index >= items.length) {
      throw new RangeError(
        `archive plan entry index ${entry.index} is outside the ${items.length}-item history`
      )
    }
    const item = next[entry.index]
    next[entry.index] = { ...item, content: `${entry.replacement}${suffix}` }
    handles.push({
      index: entry.index,
      ...(entry.toolCallId !== undefined ? { toolCallId: entry.toolCallId } : {}),
      ...(entry.toolName !== undefined ? { toolName: entry.toolName } : {}),
      handle: entry.handle,
      tokensSaved: entry.tokensSaved,
      bytesSaved: entry.bytesSaved
    })
  }
  return { items: next, handles }
}

/** Rough token count: four characters per token, the same cheap estimate
 *  compaction uses, kept here so this module stays standalone. */
function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

function estimateItemTokens(item: ArchiveHistoryItem): number {
  let characters = item.content?.length ?? 0
  for (const call of item.toolCalls ?? []) characters += call.name.length + safeJsonLength(call.args)
  return Math.ceil(characters / 4)
}

function archiveHandle(toolCallId: string | undefined, index: number, bytes: number): string {
  const key = toolCallId?.trim() ? toolCallId.trim() : `item-${index}`
  return `archive://tool-result/${key}/${bytes}b`
}

/**
 * Index of the first item in the protected tail. Turn groups mirror
 * compaction.groupTurns: index 0 stands alone and a tool result belongs to the
 * assistant group that asked for it.
 */
function protectedFromIndex(items: readonly ArchiveHistoryItem[], protectRecentTurns: number): number {
  if (protectRecentTurns <= 0 || !items.length) return items.length
  const groupStarts: number[] = [0]
  let current: number | null = null
  for (let index = 1; index < items.length; index++) {
    if (items[index].role === 'tool' && current !== null) continue
    current = index
    groupStarts.push(index)
  }
  const keep = Math.min(protectRecentTurns, groupStarts.length)
  return groupStarts[groupStarts.length - keep]
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

function safeJsonLength(value: unknown): number {
  if (value === undefined) return 0
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return 0
  }
}

function percentFloor(value: number, percent: number): number {
  return Math.floor((value * percent) / 100)
}

function requireFinite(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number, received ${String(value)}`)
  }
  return value
}

function requirePositive(value: number, label: string): number {
  requireFinite(value, label)
  if (value <= 0) throw new RangeError(`${label} must be greater than 0, received ${value}`)
  return value
}

function requireNonNegative(value: number, label: string): number {
  requireFinite(value, label)
  if (value < 0) throw new RangeError(`${label} must be at least 0, received ${value}`)
  return value
}

function requireCount(value: number, label: string): number {
  requireNonNegative(value, label)
  if (!Number.isInteger(value)) {
    throw new RangeError(`${label} must be an integer, received ${value}`)
  }
  return value
}
