/**
 * SelfImpulse — the lossless context engine.
 *
 * When a long-running session approaches the model's context limit, a
 * fresh context window must start with *zero* detail lost. The engine
 * keeps deterministic pointers into the append-only journal (`jrn:<seq>`
 * per frame, `sag:<step>` per saga step), and assembles a new window's
 * context by resolving pointers up to the token budget — anything that
 * does not fit stays a pointer, and a pointer is always dereferenceable,
 * so no information is ever dropped, only deferred.
 */
import { SelfImpulseError } from '../sovereign-support/contracts'
import type { RunId } from '@shared/sovereign'
import { journalFileFor, readRun } from './journal'
import type { JournalFrame } from '@shared/sovereign'

// ---------------------------------------------------------------------------
// Pointers
// ---------------------------------------------------------------------------

/** A journal pointer: `jrn:<runId>:<seq>`. */
export interface JournalPointer {
  kind: 'jrn'
  runId: string
  seq: number
}

/** A saga pointer: `sag:<stepId>`. */
export interface SagaPointer {
  kind: 'sag'
  stepId: string
}

export type ContextPointer = JournalPointer | SagaPointer

/** Render a pointer to its wire form. */
export function renderPointer(p: ContextPointer): string {
  return p.kind === 'jrn' ? `jrn:${p.runId}:${p.seq}` : `sag:${p.stepId}`
}

/** Parse a pointer wire form; throws INVALID_INPUT on drift. */
export function parsePointer(src: string): ContextPointer {
  if (src.startsWith('jrn:')) {
    const rest = src.slice(4)
    const idx = rest.lastIndexOf(':')
    if (idx <= 0 || idx === rest.length - 1) {
      throw new SelfImpulseError('INVALID_INPUT', `malformed journal pointer '${src}'`)
    }
    const runId = rest.slice(0, idx)
    const seq = Number(rest.slice(idx + 1))
    if (!runId.startsWith('srun_') || !Number.isInteger(seq) || seq < 1) {
      throw new SelfImpulseError('INVALID_INPUT', `malformed journal pointer '${src}'`)
    }
    return { kind: 'jrn', runId, seq }
  }
  if (src.startsWith('sag:')) {
    const stepId = src.slice(4)
    if (!stepId.startsWith('sag_')) {
      throw new SelfImpulseError('INVALID_INPUT', `malformed saga pointer '${src}'`)
    }
    return { kind: 'sag', stepId }
  }
  throw new SelfImpulseError('INVALID_INPUT', `unknown pointer form '${src}'`)
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

/** One materialized context block, with what it cost from the budget. */
export interface ContextBlock {
  /** The pointer this block resolved (`null` for the inline header). */
  pointer: ContextPointer | null
  /** Human/LLM-facing text of the block. */
  text: string
  /** Estimated token cost (≈ chars/4, the documented estimator). */
  tokens: number
}

/** The assembled fresh-window context. */
export interface AssembledContext {
  /** Blocks that fit the budget, in order. */
  blocks: ContextBlock[]
  /** Pointers that did NOT fit — still resolvable, never lost. */
  deferred: ContextPointer[]
  /** Sum of block tokens. */
  usedTokens: number
  /** The budget that was given. */
  budgetTokens: number
}

/** The saga material the assembler can resolve `sag:` pointers against. */
export interface SagaMaterial {
  /** Steps indexed by step id, rendered to their summary lines. */
  lines: ReadonlyMap<string, string>
}

/**
 * Render one journal frame to a compact context line, preserving every
 * decision-relevant field: kind, actor, time and the body digest plus the
 * body itself when it is small.
 */
export function frameToContextLine(frame: JournalFrame): string {
  const actor = frame.coworkerId ?? 'engine'
  const head = `[${String(frame.seq).padStart(4, ' ')}] ${frame.kind} ${actor} ${frame.at}`
  const bodyText = JSON.stringify(frame.body)
  const body = bodyText.length > 480 ? `${bodyText.slice(0, 477)}… (${frame.bodyDigest.slice(0, 12)})` : bodyText
  return `${head} ${body}`
}

/** Estimate tokens for a text block (the documented chars/4 estimator). */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4))
}

/**
 * Assemble a fresh context window from pointers, newest-first priority
 * (callers pass pointers most-recent-last; the assembler spends the
 * budget on the *latest* frames first because recent state matters most
 * to the continuation), then older ones until the budget is spent.
 *
 * Nothing is dropped: what does not fit is returned as `deferred`
 * pointers, and every deferred pointer remains resolvable through
 * `resolvePointer`.
 */
export async function assembleContext(
  journalDir: string,
  runId: string,
  pointers: readonly ContextPointer[],
  budgetTokens: number,
  saga: SagaMaterial = { lines: new Map() }
): Promise<AssembledContext> {
  if (budgetTokens < 64) {
    throw new SelfImpulseError('INVALID_INPUT', 'context budget must be at least 64 tokens')
  }
  const frames = await readRun(journalFileFor(journalDir, runId as RunId), runId).catch(
    () => [] as JournalFrame[]
  )
  const bySeq = new Map<number, JournalFrame>(frames.map((f) => [f.seq, f]))

  // Journal pointers, latest first.
  const jrnPointers = pointers
    .filter((p): p is JournalPointer => p.kind === 'jrn' && p.runId === runId)
    .sort((a, b) => b.seq - a.seq)
  const sagPointers = pointers.filter((p): p is SagaPointer => p.kind === 'sag')

  const blocks: ContextBlock[] = [
    {
      pointer: null,
      text: `SelfImpulse continuation context for ${runId}: ${jrnPointers.length} journal pointers, ${sagPointers.length} saga pointers, budget ${budgetTokens} tokens. Deferred pointers stay resolvable; nothing is lost.`,
      tokens: 0
    }
  ]
  let used = 0
  const deferred: ContextPointer[] = []

  for (const p of jrnPointers) {
    const frame = bySeq.get(p.seq)
    if (frame === undefined) {
      deferred.push(p)
      continue
    }
    const text = frameToContextLine(frame)
    const cost = estimateTokens(text)
    if (used + cost > budgetTokens) {
      deferred.push(p)
      continue
    }
    blocks.push({ pointer: p, text, tokens: cost })
    used += cost
  }

  for (const p of sagPointers) {
    const line = saga.lines.get(p.stepId)
    if (line === undefined) {
      deferred.push(p)
      continue
    }
    const cost = estimateTokens(line)
    if (used + cost > budgetTokens) {
      deferred.push(p)
      continue
    }
    blocks.push({ pointer: p, text: line, tokens: cost })
    used += cost
  }

  const header = blocks[0]
  header.tokens = estimateTokens(header.text)
  used += header.tokens

  return { blocks, deferred, usedTokens: used, budgetTokens }
}

/** Resolve a single pointer to its text (journal frames or saga lines). */
export async function resolvePointer(
  journalDir: string,
  runId: string,
  pointer: ContextPointer,
  saga: SagaMaterial = { lines: new Map() }
): Promise<string> {
  if (pointer.kind === 'sag') {
    const line = saga.lines.get(pointer.stepId)
    if (line === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `saga step ${pointer.stepId} is not in the material`)
    }
    return line
  }
  if (pointer.runId !== runId) {
    throw new SelfImpulseError('INVALID_INPUT', `pointer run ${pointer.runId} does not match ${runId}`)
  }
  const frames = await readRun(journalFileFor(journalDir, runId as RunId), runId).catch(
    () => [] as JournalFrame[]
  )
  const frame = frames.find((f) => f.seq === pointer.seq)
  if (frame === undefined) {
    throw new SelfImpulseError('NOT_FOUND', `journal frame ${pointer.seq} not found in ${runId}`)
  }
  return frameToContextLine(frame)
}

/** Scan a text for pointer references (for audit surfaces and tests). */
export function findPointers(text: string): ContextPointer[] {
  const out: ContextPointer[] = []
  const re = /\b(?:jrn:srun_[A-Za-z0-9]+:\d+|sag:sag_[A-Za-z0-9]+)\b/g
  for (const match of text.matchAll(re)) {
    try {
      out.push(parsePointer(match[0]))
    } catch {
      // A near-pointer in prose is not an error — skip it.
    }
  }
  return out
}
