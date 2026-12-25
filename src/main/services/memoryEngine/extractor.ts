/**
 * Deterministic fact extraction for retain().
 *
 * The engine's retain path is deliberately code, not vibes: typed patterns
 * over the user's own words and the agent's finished work, each producing
 * a candidate with an exact provenance quote. An LLM extractor can be
 * slotted behind the same CandidateFact shape later; nothing downstream
 * (typing, routing, consolidation, recall) depends on who extracted.
 *
 * Routing follows the bank the statement is ABOUT:
 * - preferences, identity, goals            -> personal
 * - projects, files, tech choices, deadlines -> workspace
 * - what the agent did / learned            -> agent
 * - company rules, policies, standards      -> organizational
 */
import type { MemoryBankId, MemoryCandidate, MemoryFactType, MemorySourceKind } from './types'

const clean = (text: string): string => text.trim().replace(/\s+/g, ' ')

/** Replacement written where a credential span was stripped from plain text. */
export const CREDENTIAL_REDACTED = '[credential redacted]'

/**
 * Strip credential spans from text headed for plain memory: password
 * assignments (`password|passwd|pwd|passcode` + is|:|= + token) and
 * email/password pairs (`someone@example.com:Secret123`). Secrets the
 * person states in chat belong to the password-locked Secured Memory
 * (see services/secureMemory.ts), never to a plain fact, its quote, or its
 * entities — so this runs at every extraction entry point below before any
 * pattern sees the text. Deliberately over-redacts: a stripped span costs
 * one fact's wording, a leaked secret costs the vault's whole point.
 */
export function stripCredentialSpans(text: string): string {
  return String(text || '')
    .replace(/\b(?:password|passwd|pwd|passcode)\s*(?:is|:|=)\s*\S{3,}/gi, CREDENTIAL_REDACTED)
    .replace(
      /[\w.+-]+@[\w-]+(?:\.[\w-]+)+\s*(?:[:/]\s*|[-\u2013]\s+)\S{3,}/g,
      CREDENTIAL_REDACTED
    )
}

function routeBank(sentence: string, fallback: MemoryBankId): MemoryBankId {
  const s = sentence.toLowerCase()
  if (/\b(policy|policies|company rule|standard|procedure|compliance|regulation|handbook|always require|must never)\b/.test(s)) {
    return 'organizational'
  }
  if (/\b(project|repo|repository|codebase|deadline|milestone|file|folder|workspace|branch|deploy|build command)\b/.test(s)) {
    return 'workspace'
  }
  if (/\b(the fix|root cause|workaround|learned|lesson|broke|failed because|turns out)\b/.test(s)) {
    return 'agent'
  }
  if (/\b(i prefer|my name|call me|i am|i like|i want|my goal|from now on|always|never)\b/.test(s)) {
    return 'personal'
  }
  return fallback
}

interface Pattern {
  re: RegExp
  type: Exclude<MemoryFactType, 'observation'>
  bank: MemoryBankId | 'route'
  confidence?: number
  /** Rewrite the captured span into a standalone statement. */
  render: (m: RegExpExecArray, sentence: string) => string
}

const PATTERNS: Pattern[] = [
  {
    re: /\b(i prefer|always prefer|please always|from now on)\s+(.+?)(?:[.!?\n]|$)/i,
    type: 'opinion', bank: 'personal', confidence: 0.85,
    render: (m) => `The user prefers: ${clean(m[2]!)}`
  },
  {
    re: /\b(never use|don't ever|do not use|avoid)\s+(.+?)(?:[.!?\n]|$)/i,
    type: 'opinion', bank: 'personal', confidence: 0.85,
    render: (m) => `The user wants to avoid: ${clean(m[2]!)}`
  },
  {
    re: /\bstore my name as\s+([^.!?\n]+)/i,
    type: 'world', bank: 'personal', confidence: 0.95,
    render: (m) => `The user's name is ${clean(m[1]!)}`
  },
  {
    re: /\bi(?:'m| am) the person who (built|made|created)\b/i,
    type: 'world', bank: 'personal', confidence: 0.9,
    render: () => 'The user built SelfImpulse'
  },
  {
    re: /\b(my name is|call me|i am an?)\s+([^.!?\n]+)/i,
    type: 'world', bank: 'personal', confidence: 0.9,
    render: (m) => `The user said: ${clean(m[0])}`
  },
  {
    re: /\b(my goal is|i want to|i'm trying to|goal:)\s+(.+?)(?:[.!?\n]|$)/i,
    type: 'world', bank: 'personal', confidence: 0.8,
    render: (m) => `The user's goal: ${clean(m[2]!)}`
  },
  {
    re: /\b(we decided|decided to|going with|we chose|agreed to)\s+(.+?)(?:[.!?\n]|$)/i,
    type: 'world', bank: 'workspace', confidence: 0.8,
    render: (m) => `Decision: ${clean(m[2]!)}`
  },
  {
    re: /\b(project uses|built with|framework is|tech stack includes|package manager is|test framework is|build command is)\s+([^.!?\n]+)/i,
    type: 'world', bank: 'workspace', confidence: 0.85,
    render: (m) => `Workspace fact: ${clean(m[0])}`
  },
  {
    re: /\b(the fix (?:is|was)|resolved by|root cause (?:is|was)|solution:)\s+([^.!?\n]+)/i,
    type: 'experience', bank: 'agent', confidence: 0.8,
    render: (m) => `The agent found: ${clean(m[0])}`
  },
  {
    re: /\b(lesson:|next time(?:,| i should| we should)?|in (?:the )?future|learned that|now i know)\s+(.+?)(?:[.!?\n]|$)/i,
    type: 'experience', bank: 'agent', confidence: 0.75,
    render: (m) => `Lesson learned: ${clean(m[2]!)}`
  },
  {
    re: /\b(rule|policy|standard):\s+([^.!?\n]+)/i,
    type: 'world', bank: 'organizational', confidence: 0.85,
    render: (m) => `Standing rule: ${clean(m[2]!)}`
  },
  {
    re: /\b(remember that|note that|important:)\s+(.+?)(?:[.!?\n]|$)/i,
    type: 'world', bank: 'route', confidence: 0.8,
    render: (m) => clean(m[2]!)
  }
]

/** Capitalized multi-word names + quoted strings — the entity candidates. */
export function extractEntities(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/"([^"]{2,60})"|'([^']{2,60})'/g)) {
    found.add(clean(match[1] ?? match[2] ?? ''))
  }
  for (const match of text.matchAll(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\b/g)) {
    const name = clean(match[1]!)
    if (!/^(I|The|A|An|And|But|So|Now|Then|This|That|It)$/.test(name)) found.add(name)
  }
  for (const match of text.matchAll(/\b([\w-]+\.(?:ts|tsx|js|jsx|json|md|py|rs|go))\b/g)) {
    found.add(match[1]!)
  }
  return [...found].filter(Boolean).slice(0, 12)
}

export interface ExtractOptions {
  sourceKind: MemorySourceKind
  sourceRef?: string
  /** Bank for routed statements that carry no routing signal. */
  fallbackBank?: MemoryBankId
  occurredAt?: string
}

/**
 * Extract typed, routed fact candidates from one block of text (a user
 * message, a finished task's summary, a note). Deterministic: same input,
 * same candidates, every time.
 */
export function extractCandidates(text: string, options: ExtractOptions): MemoryCandidate[] {
  const out: MemoryCandidate[] = []
  const seen = new Set<string>()
  /* Credentials are stripped before any pattern runs, so neither the
   * rendered fact nor its provenance quote can carry a stated secret. */
  for (const rawLine of stripCredentialSpans(String(text || '')).split(/\n+/)) {
    const sentence = rawLine.trim()
    if (sentence.length < 8) continue
    for (const pattern of PATTERNS) {
      const m = pattern.re.exec(sentence)
      if (!m) continue
      const rendered = clean(pattern.render(m, sentence)).slice(0, 600)
      const key = rendered.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        bank: pattern.bank === 'route' ? routeBank(sentence, options.fallbackBank ?? 'personal') : pattern.bank,
        type: pattern.type,
        text: rendered,
        quote: sentence.slice(0, 400),
        entities: extractEntities(sentence),
        confidence: pattern.confidence,
        sourceKind: options.sourceKind,
        sourceRef: options.sourceRef,
        occurredAt: options.occurredAt
      })
      break
    }
  }
  return out
}

/**
 * Correction signal: the person is telling the agent (or itself) that a
 * retained belief is wrong. The self-improvement loop treats this as
 * negative evidence — the most similar existing fact is superseded by
 * what the correction actually says.
 */
export function isCorrectionText(text: string): boolean {
  return /(^|\n)\s*(no[,.! ]|wrong\b|actually\b|i said\b|that's not\b|that is not\b|not what i|c correction:)/i.test(text) ||
    /\bcorrection:/i.test(text)
}

/**
 * The generic per-task outcome candidate. Opt-in only: the finish seam no
 * longer retains this by default (it fired on nearly every turn and filled
 * the store with low-value "Task … completed — …" summaries). Durable
 * extraction is the explicit-marker patterns above — user statements and
 * marked lessons/fixes — which stay on.
 */
export function taskOutcomeCandidate(input: {
  title: string
  status: string
  summary?: string
  taskId: string
  at?: string
}): MemoryCandidate {
  const summary = input.summary ? clean(stripCredentialSpans(input.summary)).slice(0, 300) : ''
  return {
    bank: 'agent',
    type: 'experience',
    text: `Task "${clean(stripCredentialSpans(input.title)).slice(0, 120)}" ${input.status}${summary ? ` — ${summary}` : ''}`,
    quote: summary || clean(stripCredentialSpans(input.title)).slice(0, 300),
    entities: extractEntities(input.title),
    sourceKind: 'task-outcome',
    sourceRef: input.taskId,
    occurredAt: input.at
  }
}
