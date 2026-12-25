/**
 * Session titles.
 *
 * A session is named from its first exchange, not from the raw first sentence.
 * The model reads the first message and its reply and answers with a short
 * intent title; when no provider is available, or the call fails or runs long,
 * a deterministic local extraction does the same job. The derived title
 * replaces the raw first-message derivation only while that placeholder is
 * still the title and the person never renamed the session (`titleSource`
 * 'user' always wins).
 */
import type { Task } from '@shared/types'

/** Milliseconds the model gets to name the session before the local fallback. */
export const TITLE_TIMEOUT_MS = 4_000

/** The fallback never reads longer than this. */
const FALLBACK_MAX_CHARS = 48

/** The model's answer is cleaned, then bounded to this. */
const MODEL_MAX_CHARS = 60

export interface TitleExchange {
  /** The first message the person sent. */
  userMessage: string
  /** The assistant's first reply. */
  assistantReply: string
}

export type TitleCompleter = (prompt: string, signal: AbortSignal) => Promise<string>

export interface DeriveTitleOptions {
  /** Cheap model call through the app's configured provider. */
  complete?: TitleCompleter
  timeoutMs?: number
  /** Aborts the model call when the run ends. */
  signal?: AbortSignal
}

/* ─────────────────────────────── model path ─────────────────────────────── */

function clip(text: string, max: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean
}

/** The tiny naming prompt: one exchange in, one title out. */
export function buildTitlePrompt(exchange: TitleExchange): string {
  return [
    'Name this conversation.',
    'Reply with only the title: 2 to 6 words, no quotes, no emoji, no punctuation at the end.',
    'Use the same language as the person when it is clear, and name what they want, not the words they typed.',
    '',
    `Person: ${clip(exchange.userMessage, 600)}`,
    `Assistant: ${clip(exchange.assistantReply, 300)}`,
    '',
    'Title:'
  ].join('\n')
}

/** Bounds a title at a word boundary; the ellipsis only appears when truncated. */
function capAtWord(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  if (space <= 0) return text.split(' ')[0] ?? cut
  const body = cut.slice(0, space).replace(/[\s,;:.!?-]+$/, '')
  return body ? `${body}…` : ''
}

/** Accepts only a title-shaped answer: one line, no wrapping quotes, no end mark. */
export function cleanModelTitle(raw: string): string {
  let text =
    String(raw ?? '')
      .replace(/\r/g, '')
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  text = text.replace(/^title\s*[:#-]\s*/i, '')
  text = text.replace(/^[`"'“”‘’*\s]+/, '')
  /* Quotes can wrap the end mark ("Fix it."), so peel punctuation and quotes
   * in turns instead of assuming the period is last. */
  text = text
    .replace(/[.!?,;:…]+$/, '')
    .replace(/[`"'“”‘’*\s]+$/, '')
    .replace(/[.!?,;:…]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  return capAtWord(text, MODEL_MAX_CHARS)
}

/**
 * Resolves when the signal aborts even if the underlying call ignores it, so a
 * hung provider can never hold the title past its timeout.
 */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/**
 * A concise title for the exchange: the model's answer when it gives one, the
 * local extraction otherwise. Never rejects.
 */
export async function deriveTitle(
  exchange: TitleExchange,
  options: DeriveTitleOptions = {}
): Promise<string> {
  const fallback = fallbackTitle(exchange.userMessage)
  if (!options.complete) return fallback
  const complete = options.complete
  const timeoutMs = Math.max(1, options.timeoutMs ?? TITLE_TIMEOUT_MS)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal
  try {
    const call = complete(buildTitlePrompt(exchange), signal)
    /* The race below may settle before the call does; a late rejection must
     * never surface as an unhandled rejection. */
    call.catch(() => undefined)
    const raw = await abortable(call, signal)
    return cleanModelTitle(raw) || fallback
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

/* ───────────────────────────── local fallback ───────────────────────────── */

/** Requests and greetings that carry no intent of their own. Longest first. */
const FILLER_PREFIXES = [
  'i would like you to',
  "i'd like you to",
  'i need you to',
  'i want you to',
  'take a look at',
  'look at this',
  'go ahead and',
  'i need u to',
  'i want to',
  "i'd like to",
  'see this',
  'can you',
  'could you',
  'would you',
  'will you',
  'help me',
  'please',
  'kindly',
  'can u',
  'could u',
  'would u',
  "let's",
  'lets',
  'hello',
  'hey',
  'hi',
  'yo',
  'okay',
  'ok',
  'so',
  'um',
  'uh',
  'well',
  'now'
]

/** Question scaffolding a person wraps an intent in ("what is …", "how do I …"). */
const QUESTION_PREFIXES = [
  'is there a way to',
  'is there any way to',
  'i have a question about',
  'where can i find',
  'how should i',
  'how would i',
  'how do you',
  'how can i',
  'how do i',
  'how does',
  'how to',
  'what is',
  "what's",
  'what are',
  'whats',
  'where is',
  'where are',
  'where do i',
  'why is',
  'why are',
  'why does',
  'why do',
  'when is',
  'when did',
  'when do',
  'who is',
  'who are',
  'do you know'
]

/** Verbs that name an intent on their own ("find …", "fix …"). */
const INTENT_VERBS = new Set([
  'add', 'analyze', 'audit', 'build', 'calculate', 'change', 'check', 'clean',
  'compare', 'compute', 'configure', 'connect', 'convert', 'create', 'debug',
  'delete', 'deploy', 'design', 'document', 'draft', 'edit', 'explain',
  'explore', 'extract', 'fetch', 'find', 'fix', 'generate', 'get', 'help',
  'implement', 'improve', 'install', 'investigate', 'list', 'look', 'make',
  'migrate', 'move', 'open', 'optimize', 'plan', 'read', 'refactor', 'remove',
  'rename', 'replace', 'research', 'review', 'rewrite', 'run', 'search', 'send',
  'set', 'setup', 'show', 'simplify', 'summarize', 'test', 'translate',
  'update', 'upgrade', 'verify', 'write'
])

/** Verbs whose object is usually a question ("find what is …"). */
const QUESTION_VERBS = new Set(['find', 'search', 'get', 'check', 'show', 'tell', 'explain', 'look'])

/** Question phrases that read as noise right after one of QUESTION_VERBS. */
const AFTER_VERB_PREFIXES = ['what is', "what's", 'what are']

/** Trailing function words a removed file name or URL can leave behind. */
const DANGLING_TAIL = new Set([
  'in', 'at', 'on', 'to', 'from', 'for', 'with', 'and', 'or', 'but', 'of', 'by',
  'into', 'about', 'the', 'a', 'an', 'is', 'are', 'was', 'were', 'please', 'now'
])

/** Drops code, URLs, emails, file paths and file names: none belong in a title. */
function stripNoise(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, ' ')
    .replace(/\b[A-Za-z]:\\[^\s"']+/g, ' ')
    .replace(/(^|\s)(?:\.{1,2}[\\/]|[\\/])[^\s"']+/g, '$1 ')
    .replace(/\b[\w.-]+(?:[\\/][\w.-]+)*\.[A-Za-z][A-Za-z0-9]{0,7}\b/g, ' ')
}

/** One boundary-aware prefix strip, repeated so stacked fillers all go. */
function stripPrefixes(text: string, prefixes: readonly string[], passes: number): string {
  let rest = text.trim()
  for (let pass = 0; pass < passes; pass += 1) {
    const lower = rest.toLowerCase()
    const hit = prefixes.find((prefix) => {
      if (!lower.startsWith(prefix)) return false
      const next = lower.charAt(prefix.length)
      return next === '' || /[\s,.!?:;-]/.test(next)
    })
    if (!hit) break
    rest = rest.slice(hit.length).replace(/^[\s,.!?:;-]+/, '')
  }
  return rest
}

/** Keeps the leading verb and sheds a question phrase right after it. */
function preferIntentVerb(text: string): string {
  const match = /^(\S+)\s*([\s\S]*)$/.exec(text)
  if (!match) return text
  const word = match[1]
  const verb = word.replace(/[^A-Za-z]/g, '').toLowerCase()
  if (!INTENT_VERBS.has(verb)) return text
  let rest = match[2] ?? ''
  if (QUESTION_VERBS.has(verb)) {
    for (let pass = 0; pass < 2; pass += 1) {
      const lower = rest.toLowerCase()
      const hit = AFTER_VERB_PREFIXES.find((prefix) => {
        if (!lower.startsWith(prefix)) return false
        const next = lower.charAt(prefix.length)
        return next === '' || /[\s,.!?:;-]/.test(next)
      })
      if (!hit) break
      rest = rest.slice(hit.length).replace(/^[\s,.!?:;-]+/, '')
    }
  }
  return rest ? `${word} ${rest}` : word
}

/** Removes trailing filler a removed token can strand ("fix the bug in"). */
function stripDanglingTail(text: string): string {
  const words = text.split(' ')
  while (words.length > 1) {
    const last = words[words.length - 1].replace(/[^A-Za-z']/g, '').toLowerCase()
    if (!DANGLING_TAIL.has(last)) break
    words.pop()
  }
  return words.join(' ')
}

/** Only the first word is capitalized; shouting is folded to sentence case. */
function normalizeCase(text: string): string {
  const letters = text.replace(/[^A-Za-z]/g, '')
  const upper = letters.replace(/[^A-Z]/g, '')
  const body =
    letters.length >= 4 && upper.length / letters.length > 0.8 ? text.toLowerCase() : text
  return body.charAt(0).toUpperCase() + body.slice(1)
}

/**
 * The deterministic title when the model is unavailable: strip the noise and
 * the filler, keep the intent, cap at a word boundary.
 */
export function fallbackTitle(rawMessage: string): string {
  let text = stripNoise(String(rawMessage ?? ''))
  text = text.replace(/\s+/g, ' ').trim()
  text = stripPrefixes(text, FILLER_PREFIXES, 8)
  text = stripPrefixes(text, QUESTION_PREFIXES, 3)
  text = text.replace(/^(?:the|a|an)\s+/i, '')
  text = preferIntentVerb(text)
  text = text
    .replace(/^[\s'"`“”‘’#*_>|–—-]+/, '')
    .replace(/[\s'"`“”‘’#*_>|.,;:!?–—-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  text = stripDanglingTail(text)
  if (!text) return 'New chat'
  return capAtWord(normalizeCase(text), FALLBACK_MAX_CHARS) || 'New chat'
}

/* ─────────────────────────── applying the title ─────────────────────────── */

export type TitleEligibility = 'eligible' | 'user-titled' | 'no-first-exchange' | 'renamed'

/**
 * Whether the raw placeholder title the app derives from a first message is
 * still the title. Mirrors both derivations in use: the renderer's 52-char
 * cut and the store's 70-char objective cut, so an old rename to anything
 * else is recognized as a rename.
 */
export function isPlaceholderTitle(title: string, firstMessage: string): boolean {
  const current = String(title ?? '').trim()
  if (!current || current === 'New chat' || current === 'New task') return true
  const line = (String(firstMessage ?? '').split(/\r?\n/).find((entry) => entry.trim()) ?? '').trim()
  if (!line) return false
  const rendererTitle = line.length > 52 ? `${line.slice(0, 52).trimEnd()}…` : line
  const heading = line.replace(/^#+\s*/, '').trim()
  const objectiveTitle = heading.length > 70 ? `${heading.slice(0, 67)}…` : heading
  return current === line || current === rendererTitle || current === objectiveTitle
}

/** The first visible message from the person and the first reply, if both exist. */
export function firstExchange(task: Task): TitleExchange | undefined {
  const user = task.messages.find((m) => m.role === 'user' && !m.hidden && m.content.trim())
  const reply = task.messages.find((m) => m.role === 'assistant' && m.content.trim())
  if (!user || !reply) return undefined
  return { userMessage: user.content, assistantReply: reply.content }
}

/**
 * Eligible means: not renamed, exactly the first exchange exists, and the
 * title is still the raw derivation of the first message. A second assistant
 * reply means the moment passed, which is what makes the hook once-only.
 */
export function titleEligibility(task: Task): TitleEligibility {
  if (task.titleSource === 'user') return 'user-titled'
  const exchange = firstExchange(task)
  if (!exchange) return 'no-first-exchange'
  const replies = task.messages.filter((m) => m.role === 'assistant' && m.content.trim()).length
  if (replies !== 1) return 'no-first-exchange'
  if (
    !isPlaceholderTitle(task.title, exchange.userMessage) &&
    !isPlaceholderTitle(task.title, task.objective)
  ) {
    return 'renamed'
  }
  return 'eligible'
}

export interface AutoTitleInput {
  task: Task
  complete?: TitleCompleter
  save: (task: Task) => Promise<void>
  publish?: (task: Task) => void
  timeoutMs?: number
  signal?: AbortSignal
}

/**
 * Derives and applies the first-exchange title, if the task is eligible. The
 * title is re-checked after the await: a rename (or a newer reply) that landed
 * while the model was answering wins. Returns the applied title, if any.
 */
export async function autoTitleTask(input: AutoTitleInput): Promise<string | undefined> {
  const { task } = input
  if (titleEligibility(task) !== 'eligible') return undefined
  const exchange = firstExchange(task)
  if (!exchange) return undefined
  const before = task.title
  const title = await deriveTitle(exchange, {
    complete: input.complete,
    timeoutMs: input.timeoutMs,
    signal: input.signal
  })
  if (task.title !== before || task.titleSource === 'user') return undefined
  if (task.title === title) return undefined
  task.title = title
  task.titleSource = 'auto'
  await input.save(task)
  input.publish?.(task)
  return title
}
