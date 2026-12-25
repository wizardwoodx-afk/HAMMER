/**
 * Context breakdown: what fills the running session's context window.
 *
 * Pure by design - no filesystem, no clock, no services. The IPC handler in
 * `src/main/ipc.ts` gathers the real catalogs (the assembled system prompt,
 * the skill index, the tool catalog, MCP instruction text) and the configured
 * budget; this module turns them plus the task's own transcript into the
 * view the Context pane renders.
 *
 * Every text figure comes from the agent's existing estimator
 * (`estimateTokens` in `../agent/compaction`, four characters per token) -
 * this module never defines a second one. The one conversion that is not that
 * estimator is `bytesToTokens`, applied only to on-disk artifact sizes, where
 * there is no text to count.
 *
 * Categories partition the total:
 *   session  Messages · Subagents · Files & artifacts · Shell & tool results
 *            · Thinking · Checkpoint
 *   setup    System prompt · Tool catalog · Skills · MCP instructions
 *            · Project rules
 *   plus Unattributed = total - the sum, only when a provider-reported
 *   measurement is larger than the estimate (never negative).
 */

import type {
  ChatMessage,
  ContextBreakdownCategory,
  ContextBreakdownCategoryId,
  ContextBreakdownItem,
  ContextBreakdownPoint,
  ContextBreakdownTone,
  ContextBreakdownView
} from '@shared/types'
import type { ModelMessage } from '../backend/core/types'
import { estimateTokens } from '../agent/compaction'

/* ── inputs ─────────────────────────────────────────────────────────────── */

/** One tool as the model sees it: name, description, and the schema text. */
export interface ContextToolCatalogEntry {
  name: string
  description?: string
  /** The tool's JSON schema, already serialized, when the caller has it. */
  schema?: string
}

/**
 * The real catalogs and settings the main process can hand over. Everything
 * is optional except the budget: a missing catalog is an honest zero, never a
 * guess.
 */
export interface ContextBreakdownInputs {
  /** The context budget the engine compacts against (positive). */
  budget: number
  /**
   * The system prompt text assembled for the next turn. When `skills` or
   * `projectRules` are also given they are assumed to be EMBEDDED in this
   * text and are carved out of it, so each token is counted once.
   */
  systemPrompt?: string
  /** The always-on skill index text. */
  skills?: string
  /** Rendered project instruction files (AGENTS.md and friends). */
  projectRules?: { text: string; files?: number }
  /** The tool catalog offered this turn. */
  tools?: readonly ContextToolCatalogEntry[]
  /** Instruction text an MCP server reported, when any. */
  mcpInstructions?: string
  /** Prompt tokens the provider reported for the latest call, when known. */
  measuredPromptTokens?: number
  /** Provider-reported cache hit share (0..100), when a real source has one. */
  cacheHitPercent?: number | null
}

/** The task fields this module reads. A full `Task` fits structurally. */
export interface ContextTaskLike {
  id: string
  messages: readonly ChatMessage[]
  artifacts?: readonly { size: number; name?: string; relPath?: string }[]
}

/* ── the category registry ──────────────────────────────────────────────── */

interface CategorySpec {
  id: ContextBreakdownCategoryId
  label: string
  tone: ContextBreakdownTone
}

/** Every category, in display order: session sources, setup sources, last
 *  the honest remainder. The renderer groups by id, so the order here only
 *  fixes the stacked bar's paint order. */
const CATEGORY_ORDER: readonly CategorySpec[] = [
  { id: 'messages', label: 'Messages', tone: 'chart-1' },
  { id: 'subagents', label: 'Subagents', tone: 'chart-6' },
  { id: 'files', label: 'Files & artifacts', tone: 'chart-3' },
  { id: 'toolResults', label: 'Shell & tool results', tone: 'chart-2' },
  { id: 'thinking', label: 'Thinking', tone: 'chart-5' },
  { id: 'checkpoint', label: 'Checkpoint', tone: 'chart-4' },
  { id: 'system', label: 'System prompt', tone: 'chart-1' },
  { id: 'tools', label: 'Tool catalog', tone: 'chart-2' },
  { id: 'skills', label: 'Skills', tone: 'chart-5' },
  { id: 'mcp', label: 'MCP instructions', tone: 'chart-6' },
  { id: 'rules', label: 'Project rules', tone: 'chart-3' },
  { id: 'unattributed', label: 'Unattributed', tone: 'muted' }
]

const ZEROES: Record<ContextBreakdownCategoryId, number> = {
  messages: 0,
  subagents: 0,
  files: 0,
  toolResults: 0,
  thinking: 0,
  checkpoint: 0,
  system: 0,
  tools: 0,
  skills: 0,
  mcp: 0,
  rules: 0,
  unattributed: 0
}

/* ── token counting (the agent's one estimator) ─────────────────────────── */

/** Estimated tokens of a plain text. */
function textTokens(text: string | null | undefined): number {
  if (!text) return 0
  return estimateTokens([{ role: 'user', content: text }])
}

/** Estimated tokens of one persisted chat row as the engine sends it:
 *  content plus tool-call names and arguments (thinking is a separate source). */
function messageTokens(message: ChatMessage): number {
  const model: ModelMessage = {
    role: message.role,
    content: message.content ?? '',
    ...(message.toolCalls?.length
      ? {
          toolCalls: message.toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            args: (call.arguments ?? {}) as Record<string, unknown>
          }))
        }
      : {})
  }
  return estimateTokens([model])
}

/** On-disk artifact sizes carry no text to estimate, so the same
 *  four-characters-per-token ratio is applied to the byte count. */
function bytesToTokens(bytes: number): number {
  return Math.ceil(Math.max(0, bytes) / 4)
}

/* ── per-message classification ────────────────────────────────────────── */

type SessionCategory = Extract<
  ContextBreakdownCategoryId,
  'messages' | 'subagents' | 'toolResults' | 'checkpoint'
>

interface MessageCost {
  category: SessionCategory
  /** content + tool call names/arguments */
  tokens: number
  /** stored reasoning, counted as its own source */
  thinking: number
}

/** Tools whose results are sub-agent reports rather than ordinary output. */
function isSubagentTool(name: string | undefined): boolean {
  if (!name) return false
  return name === 'delegate_to_subagent' || name.startsWith('subagent_')
}

/**
 * One row, one category. A compacted checkpoint carries the folded summary
 * (the folded messages themselves are no longer sent); a tool row is a
 * sub-agent report or an ordinary result; everything else is message content,
 * with reasoning split out so the Thinking row is real.
 */
function costOf(message: ChatMessage): MessageCost {
  const tokens = messageTokens(message)
  if (message.isCompacted) return { category: 'checkpoint', tokens, thinking: 0 }
  if (message.role === 'tool') {
    return {
      category: isSubagentTool(message.name) ? 'subagents' : 'toolResults',
      tokens,
      thinking: 0
    }
  }
  return {
    category: 'messages',
    tokens,
    thinking: textTokens(message.thinking)
  }
}

/** Rows the engine never sends are not context: only user, assistant and
 *  tool rows of a non-empty assistant turn count (see `toEngineHistory`). */
function isSent(message: ChatMessage): boolean {
  if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'tool') {
    return false
  }
  if (message.role === 'assistant' && !message.content?.trim() && !message.toolCalls?.length) {
    return false
  }
  return true
}

/* ── what is inside each category ──────────────────────────────────────── */

/** Enough to answer "what is taking the room" without shipping a transcript. */
const MAX_ITEMS = 40
const LABEL_LENGTH = 90

function firstLine(text: string): string {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part.length > 0)
  return (line ?? '').slice(0, LABEL_LENGTH)
}

/** The argument a person would recognise a tool call by. */
const TELLING_ARGUMENTS = [
  'command',
  'path',
  'file_path',
  'relPath',
  'query',
  'url',
  'pattern',
  'instruction',
  'task',
  'name'
] as const

function callLabel(name: string | undefined, args: unknown): string {
  const record = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  for (const key of TELLING_ARGUMENTS) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return firstLine(value)
  }
  return (name ?? '').replace(/_/g, ' ') || 'Tool result'
}

function messageLabel(message: ChatMessage): string {
  const words = firstLine(message.content ?? '')
  if (words) return words
  const call = message.toolCalls?.[0]
  return call ? callLabel(call.name, call.arguments) : 'Empty message'
}

/** Markdown headings are how the prompt and the rule files divide themselves. */
function sectionItems(text: string, opening: string): ContextBreakdownItem[] {
  if (!text.trim()) return []
  return text
    .split(/\n(?=#{1,3} )/)
    .filter((part) => part.trim())
    .map((part) => {
      const heading = /^#{1,3} +(.+)/.exec(part.trim())
      return {
        label: heading ? heading[1]!.trim().slice(0, LABEL_LENGTH) : opening,
        tokens: textTokens(part)
      }
    })
}

function withoutPart(text: string, part: string): string {
  return part ? text.replace(part, '') : text
}

/** The skill index is one entry per line. */
function lineItems(text: string): ContextBreakdownItem[] {
  return text
    .split('\n')
    .filter((line) => /^\s*[-*] /.test(line))
    .map((line) => ({
      label: line
        .replace(/^\s*[-*] +/, '')
        .replace(/[*`]/g, '')
        .slice(0, LABEL_LENGTH),
      tokens: textTokens(line)
    }))
}

/* ── the breakdown ─────────────────────────────────────────────────────── */

const round1 = (value: number): number => Math.round(value * 10) / 10

function percentOf(tokens: number, total: number): number {
  return total > 0 ? round1((tokens / total) * 100) : 0
}

/**
 * Compose the context view for one task.
 *
 * When a provider-reported measurement is supplied, `total` is that
 * measurement if it is within a plausible band (0.5x..2x) of the estimated
 * category sum: the categories are then scaled onto it so the breakdown
 * reflects the provider's count. Outside the band (or without a measurement)
 * `total` is the larger of the measurement and the estimate, and the
 * difference shows as Unattributed - a measurement can only ever add a
 * remainder, never hide estimated content.
 * `percent` is against `budget` and may exceed 100 when the context is over
 * budget. `cacheHitPercent` is null unless a real figure was supplied.
 */
export function breakdownContext(
  task: ContextTaskLike,
  inputs: ContextBreakdownInputs
): ContextBreakdownView {
  const budget = requirePositive(inputs.budget, 'budget')
  const tokens: Record<ContextBreakdownCategoryId, number> = { ...ZEROES }
  const counts = { messages: 0, subagents: 0, toolResults: 0, thinking: 0, checkpoint: 0 }

  /* Setup sources first: the series starts from them. The system prompt is
     the whole assembled text, so the sections embedded in it are carved out
     rather than counted twice. */
  const promptText = inputs.systemPrompt ?? ''
  const skillsText = inputs.skills ?? ''
  const rulesText = inputs.projectRules?.text ?? ''
  const skillsTokens = textTokens(skillsText)
  const rulesTokens = textTokens(rulesText)
  tokens.skills = skillsTokens
  tokens.rules = rulesTokens
  tokens.system = promptText ? Math.max(0, textTokens(promptText) - skillsTokens - rulesTokens) : 0

  const toolText = (inputs.tools ?? [])
    .map((tool) => `${tool.name}\n${tool.description ?? ''}${tool.schema ? `\n${tool.schema}` : ''}`)
    .join('\n')
  tokens.tools = textTokens(toolText)
  tokens.mcp = textTokens(inputs.mcpInstructions)

  const artifacts = task.artifacts ?? []
  tokens.files = artifacts.reduce((sum, artifact) => sum + bytesToTokens(artifact.size), 0)

  const items: Partial<Record<ContextBreakdownCategoryId, ContextBreakdownItem[]>> = {
    files: artifacts.map((artifact) => ({
      label: artifact.relPath ?? artifact.name ?? 'File',
      tokens: bytesToTokens(artifact.size)
    })),
    system: sectionItems(
      withoutPart(withoutPart(promptText, skillsText), rulesText),
      'Opening instructions'
    ),
    tools: (inputs.tools ?? []).map((tool) => ({
      label: tool.name,
      tokens: textTokens(`${tool.name}\n${tool.description ?? ''}\n${tool.schema ?? ''}`)
    })),
    skills: lineItems(skillsText),
    mcp: sectionItems(inputs.mcpInstructions ?? '', 'Server instructions'),
    rules: sectionItems(rulesText, 'Project rules')
  }
  const addItem = (id: ContextBreakdownCategoryId, label: string, size: number): void => {
    if (size <= 0) return
    const list = items[id] ?? (items[id] = [])
    list.push({ label, tokens: size })
  }
  /* a tool result says little about itself; the call that asked for it does */
  const calls = new Map<string, string>()

  const setupTokens =
    tokens.system + tokens.tools + tokens.skills + tokens.mcp + tokens.rules

  /* The transcript, in order: categories and the per-message series are the
     same prefix sum, so they can never disagree. */
  let running = setupTokens
  const series: ContextBreakdownPoint[] = []
  for (const message of task.messages) {
    if (!isSent(message)) continue
    const cost = costOf(message)
    tokens[cost.category] += cost.tokens
    tokens.thinking += cost.thinking
    counts[cost.category] += 1
    if (cost.thinking > 0) counts.thinking += 1
    for (const call of message.toolCalls ?? []) {
      calls.set(call.id, callLabel(call.name, call.arguments))
    }
    const label =
      message.role === 'tool'
        ? (calls.get(message.toolCallId ?? '') ?? callLabel(message.name, undefined))
        : messageLabel(message)
    addItem(cost.category, label, cost.tokens)
    addItem('thinking', firstLine(message.thinking ?? '') || 'Reasoning', cost.thinking)
    const added = cost.tokens + cost.thinking
    running += added
    series.push({
      index: series.length + 1,
      tokens: running,
      peak: false,
      added,
      category: cost.thinking > cost.tokens ? 'thinking' : cost.category
    })
  }
  const peakTokens = series.reduce((max, point) => Math.max(max, point.tokens), 0)
  for (let index = series.length - 1; index >= 0; index -= 1) {
    if (series[index]!.tokens === peakTokens) {
      series[index]!.peak = true
      break
    }
  }

  const categorySum = CATEGORY_ORDER.reduce(
    (sum, spec) => (spec.id === 'unattributed' ? sum : sum + tokens[spec.id]),
    0
  )
  const measuredValue = finiteNonNegative(inputs.measuredPromptTokens)
  const measured = measuredValue === undefined || measuredValue <= 0 ? null : measuredValue
  /* When a provider measurement exists and is within a plausible distance of
     the estimate (0.5x..2x), the measured prompt is the truth and every real
     category is scaled onto it, so the view reflects the provider's count
     instead of hiding the whole difference in Unattributed. Outside that
     band the two disagree too much to attribute honestly: keep the estimate
     and show the remainder as Unattributed. The series is scaled with the
     categories so the chart's last point always equals the total. */
  const calibrate = measured !== null && categorySum > 0 && measured / categorySum >= 0.5 && measured / categorySum <= 2
  let total: number
  if (calibrate) {
    total = measured
    const ratio = measured / categorySum
    let assigned = 0
    let largestId: ContextBreakdownCategoryId | null = null
    for (const spec of CATEGORY_ORDER) {
      if (spec.id === 'unattributed') continue
      const scaled = Math.round(tokens[spec.id] * ratio)
      tokens[spec.id] = scaled
      assigned += scaled
      if (largestId === null || scaled > tokens[largestId]) largestId = spec.id
    }
    /* Rounding residue lands on the largest category so the sum is exact. */
    if (largestId !== null && assigned !== measured) tokens[largestId] += measured - assigned
    tokens.unattributed = 0
    for (const point of series) {
      point.tokens = Math.round(point.tokens * ratio)
      if (point.added !== undefined) point.added = Math.round(point.added * ratio)
    }
    for (const list of Object.values(items)) {
      for (const item of list) item.tokens = Math.round(item.tokens * ratio)
    }
  } else {
    total = Math.max(measured ?? 0, categorySum)
    tokens.unattributed = Math.max(0, total - categorySum)
  }

  const meta: Partial<Record<ContextBreakdownCategoryId, string>> = {}
  if (counts.messages > 0) meta.messages = plural(counts.messages, 'message')
  if (counts.subagents > 0) meta.subagents = plural(counts.subagents, 'report')
  if (artifacts.length > 0) meta.files = plural(artifacts.length, 'artifact')
  if (counts.toolResults > 0) meta.toolResults = plural(counts.toolResults, 'result')
  if (counts.thinking > 0) meta.thinking = plural(counts.thinking, 'reasoned message')
  if (counts.checkpoint > 0) meta.checkpoint = plural(counts.checkpoint, 'checkpoint')
  if ((inputs.tools ?? []).length > 0) meta.tools = plural(inputs.tools!.length, 'tool')
  if ((inputs.projectRules?.files ?? 0) > 0) meta.rules = plural(inputs.projectRules!.files!, 'file')

  const categories: ContextBreakdownCategory[] = CATEGORY_ORDER.map((spec) => ({
    id: spec.id,
    label: spec.label,
    tokens: tokens[spec.id],
    percent: percentOf(tokens[spec.id], total),
    ...(meta[spec.id] ? { meta: meta[spec.id] } : {}),
    tone: spec.tone,
    ...largestItems(items[spec.id])
  }))

  return {
    taskId: task.id,
    total,
    budget,
    percent: Math.round((total / budget) * 100),
    cacheHitPercent: cachePercent(inputs.cacheHitPercent),
    categories,
    series
  }
}

function largestItems(
  list: ContextBreakdownItem[] | undefined
): Pick<ContextBreakdownCategory, 'items' | 'itemCount'> {
  if (!list?.length) return {}
  return {
    items: [...list].sort((left, right) => right.tokens - left.tokens).slice(0, MAX_ITEMS),
    itemCount: list.length
  }
}

/* ── small guards ──────────────────────────────────────────────────────── */

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

function finiteNonNegative(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined
  return value
}

function cachePercent(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return Math.min(100, Math.max(0, round1(value)))
}

function requirePositive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number, received ${String(value)}`)
  }
  return value
}
