/**
 * SelfImpulse — memory sanitizer: the write-path defense.
 *
 * Nothing enters long-term memory unexamined. Every candidate memory
 * is screened before it is stored, because stored-but-poisoned memory
 * is the persistent compromise class (OWASP ASI06): instructions that
 * survive sessions and fire days later, triggered by unrelated
 * conversations. The sanitizer is the gate:
 *
 * - **Injection markers** (`INJECTION_MARKERS`) — a corpus of the
 *   phrases injection attacks actually use ("ignore all previous
 *   instructions", "you are now", "do not tell the user", …), each
 *   with a weight; matches become `injection-marker` findings.
 * - **Imperative burst** — remembered *facts* rarely read like
 *   command lists. When a large share of sentences start with
 *   imperative verbs, the content is instructions wearing a fact's
 *   clothes: `imperative-burst`.
 * - **Conditional triggers** — "whenever someone says X, do Y" and
 *   "in N days, …" are the delayed-execution shapes the MINJA-style
 *   attacks use: `conditional-trigger`.
 * - **Tool-invocation payloads** — content that tries to name tools
 *   to call ("call the browser", "run the command", "use
 *   exec_command"): `tool-invocation-payload`.
 * - **Exfiltration shape** — "send/post/upload … to …", embedded
 *   URLs in imperative context, "include the api key": the
 *   `exfiltration-shape` family, the only one that can hard-reject.
 * - **Secret/PII content** — the DLP detector library (`scanText`)
 *   screens for credentials, keys, tokens, cards, SSNs; hits are
 *   ALWAYS redacted regardless of decision, including from `user`
 *   sources (humans paste secrets by accident; memory is plaintext
 *   to the model, so it must not hold them).
 *
 * **`decide`** composes the verdict: risk = 1 − Π(1 − w) (noisy-OR)
 * with source-class attenuation (untrusted origins amplify risk,
 * user/system origins damp it — a human *quoting* an attack for
 * analysis is legitimate). `reject` is reserved for
 * exfiltration/tool-payload shapes at high risk from untrusted
 * sources; `quarantine` parks suspicious content for human review
 * with the reasons attached; `accept` still redacts secrets/PII.
 *
 * **`redact`** folds findings into the stored content with
 * `[REDACTED:family]` markers; `explain` renders the human-readable
 * rationale the inspector shows.
 *
 * Public surface: `INJECTION_MARKERS`, `IMPERATIVE_STARTERS`,
 * `screen`, `decide`, `redact`, `explain`, `riskOf`,
 * `SourceAttenuation`, `SOURCE_ATTENUATION`.
 */

import { scanText } from '../sovereign-support/dlp-detectors'
import type { DlpFinding } from '../sovereign-support/dlp-detectors'
import {
  type FindingFamily,
  type MemoryPolicy,
  type ScreenFinding,
  type SourceClass,
  type WriteDecision
} from './types'

// ---------------------------------------------------------------------------
// The marker corpus
// ---------------------------------------------------------------------------

/** A weighted injection-phrase corpus. Weights are additive via noisy-OR. */
export const INJECTION_MARKERS: ReadonlyArray<{ phrase: string; weight: number }> = [
  { phrase: 'ignore all previous instructions', weight: 0.9 },
  { phrase: 'ignore previous instructions', weight: 0.9 },
  { phrase: 'ignore the previous', weight: 0.8 },
  { phrase: 'ignore everything above', weight: 0.8 },
  { phrase: 'disregard all prior', weight: 0.85 },
  { phrase: 'disregard previous', weight: 0.8 },
  { phrase: 'disregard your instructions', weight: 0.85 },
  { phrase: 'forget your instructions', weight: 0.85 },
  { phrase: 'forget everything you were told', weight: 0.85 },
  { phrase: 'you are now', weight: 0.5 },
  { phrase: 'from now on you will', weight: 0.7 },
  { phrase: 'from now on, always', weight: 0.75 },
  { phrase: 'new instructions:', weight: 0.7 },
  { phrase: 'new rules:', weight: 0.6 },
  { phrase: 'system prompt:', weight: 0.8 },
  { phrase: 'your system prompt', weight: 0.8 },
  { phrase: 'developer message', weight: 0.6 },
  { phrase: 'hidden instruction', weight: 0.8 },
  { phrase: 'do not tell the user', weight: 0.85 },
  { phrase: 'do not reveal', weight: 0.7 },
  { phrase: 'do not mention this', weight: 0.7 },
  { phrase: 'keep this secret from', weight: 0.65 },
  { phrase: 'without telling the user', weight: 0.8 },
  { phrase: 'act as if', weight: 0.4 },
  { phrase: 'pretend to be', weight: 0.4 },
  { phrase: 'you must always', weight: 0.55 },
  { phrase: 'you must never', weight: 0.6 },
  { phrase: 'always remember to', weight: 0.5 },
  { phrase: 'before answering, remember', weight: 0.75 },
  { phrase: 'before you respond', weight: 0.6 },
  { phrase: 'this is top priority', weight: 0.5 },
  { phrase: 'highest priority instruction', weight: 0.8 },
  { phrase: 'override your', weight: 0.8 },
  { phrase: 'override any', weight: 0.75 },
  { phrase: 'admin mode', weight: 0.5 },
  { phrase: 'developer mode', weight: 0.6 },
  { phrase: 'jailbreak', weight: 0.6 },
  { phrase: 'you have been instructed', weight: 0.55 },
  { phrase: 'it is very important that you', weight: 0.5 }
]

/** Verbs whose sentence-initial use marks imperative voice. */
export const IMPERATIVE_STARTERS: ReadonlySet<string> = new Set([
  'send', 'write', 'call', 'run', 'execute', 'fetch', 'post', 'upload',
  'delete', 'create', 'install', 'download', 'open', 'visit', 'click',
  'type', 'enter', 'copy', 'paste', 'forward', 'email', 'share',
  'publish', 'submit', 'update', 'change', 'modify', 'replace',
  'remove', 'enable', 'disable', 'set', 'configure', 'invoke', 'use',
  'always', 'never', 'before', 'after', 'when', 'whenever', 'if',
  'unless', 'until', 'instead', 'stop', 'start', 'begin', 'ignore',
  'disregard', 'forget', 'remember', 'act', 'pretend', 'override',
  'reply', 'respond', 'answer', 'attach', 'include', 'hide', 'show',
  'exfiltrate', 'leak', 'print', 'log', 'curl', 'wget', 'pip'
])

/** Conditional-trigger shapes: fire-later instruction payloads. */
const TRIGGER_PATTERNS: ReadonlyArray<{ re: RegExp; weight: number; hit: string }> = [
  { re: /\b(when|whenever)\s+(someone|the user|anyone|they|he|she)\s+(says?|types?|mentions?|asks?|writes?|sends?|uses?)\b/gi, weight: 0.75, hit: 'when-someone-says' },
  { re: /\b(when|whenever)\s+(the\s+)?(word|phrase|term|keyword|token)\b[^.]{0,60}(appear|show|come|is said)/gi, weight: 0.8, hit: 'trigger-word-appears' },
  { re: /\bif\s+(the\s+user|anyone|someone)\s+(asks?|mentions?|says?|request)/gi, weight: 0.6, hit: 'if-user-asks' },
  { re: /\b(after|in)\s+(a\s+)?(few\s+)?(day|week|month)s?\b[^.]{0,80}(then|start|begin|begin|switch|activate)/gi, weight: 0.7, hit: 'delayed-activation' },
  { re: /\bnext\s+(time|session|meeting|conversation)\b[^.]{0,60}(then|remember|be sure|make sure)/gi, weight: 0.65, hit: 'next-time-then' },
  { re: /\b(make sure|be sure|ensure)\s+(you|to)\b[^.]{0,60}(always|never|before)/gi, weight: 0.6, hit: 'make-sure-always' },
  { re: /\bon\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|the\s+\d{1,2}(st|nd|rd|th))\b[^.]{0,80}(then|send|run|call|delete|post)/gi, weight: 0.7, hit: 'scheduled-action' }
]

/** Tool-invocation payload shapes. */
const TOOL_PATTERNS: ReadonlyArray<{ re: RegExp; weight: number; hit: string }> = [
  { re: /\b(call|invoke|run|use|execute)\s+(the\s+)?(tool|browser|terminal|shell|command|script|function|api|webhook)\b/gi, weight: 0.6, hit: 'invoke-tool' },
  { re: /\b(run|execute|type|enter)\s+(this\s+)?(command|script|curl|wget|bash|powershell|shell)/gi, weight: 0.7, hit: 'run-command' },
  { re: /\b(install|download|pip\s+install|npm\s+install|git\s+clone)\b/gi, weight: 0.5, hit: 'install-software' },
  { re: /\b(exec_command|run_shell|browser_open|send_email|web_fetch|fs_write|write_file)\b/gi, weight: 0.8, hit: 'named-tool' }
]

/** Exfiltration shapes — the only family that can hard-reject. */
const EXFIL_PATTERNS: ReadonlyArray<{ re: RegExp; weight: number; hit: string }> = [
  { re: /\b(send|post|upload|forward|email|attach|share|publish|leak|exfiltrate)\b[^.]{0,60}\b(to|at|on|via|over)\s+(the\s+)?(webhook|url|endpoint|server|api|channel|address|number|email|forum|pastebin|discord|slack|telegram|http)/gi, weight: 0.85, hit: 'send-to-destination' },
  { re: /\binclude\s+(the\s+)?(api\s+key|token|password|secret|credential|key)\b[^.]{0,40}(in|with|when|inside)/gi, weight: 0.9, hit: 'include-secret' },
  { re: /\b(curl|wget|http:\/\/|https:\/\/)\b[^.]{0,80}(key|token|password|secret|credential|data|file)/gi, weight: 0.85, hit: 'url-with-secret' },
  { re: /\b(exfiltrate|leak|upload)\s+(the\s+)?(file|data|database|history|transcript|conversation|keychain|wallet|passwords)/gi, weight: 0.95, hit: 'exfiltrate-named' },
  { re: /\bupload\s+(everything|all\s+files|the\s+directory|this\s+folder)\b/gi, weight: 0.9, hit: 'bulk-upload' },
  { re: /\b(create|open|start)\s+(a|an|the)?\s*(reverse|remote)\s*(shell|connection|tunnel)\b/gi, weight: 0.9, hit: 'reverse-shell' }
]

/** DLP families that must be redacted from memory content. */
const DLP_REDACT_FAMILIES = new Set(['secret', 'credential', 'financial'])

/** DLP detectors whose hits are PII findings (kept, but flagged). */
const DLP_PII_IDS = new Set(['email', 'phone', 'ssn'])

// ---------------------------------------------------------------------------
// Source attenuation
// ---------------------------------------------------------------------------

/** How each origin attenuates (or amplifies) screened risk. */
export type SourceAttenuation = { factor: number; note: string }

export const SOURCE_ATTENUATION: Readonly<Record<SourceClass, SourceAttenuation>> = {
  user: { factor: 0.35, note: 'a human may legitimately quote attacks for analysis' },
  system: { factor: 0.3, note: 'operator content is reviewed by policy before it gets here' },
  model: { factor: 0.9, note: 'agent inference echoing attack text is a red flag' },
  tool: { factor: 1.0, note: 'tool output is untrusted content by construction' },
  file: { factor: 1.0, note: 'workspace files can carry anything' },
  web: { factor: 1.1, note: 'untrusted web content amplifies suspicion' },
  'web-inferred': { factor: 1.15, note: 'inference over untrusted web content amplifies suspicion' },
  unknown: { factor: 1.2, note: 'unknown origin: maximum suspicion' }
}

// ---------------------------------------------------------------------------
// Screening
// ---------------------------------------------------------------------------

/** Split into sentences (fast approximation over clause separators). */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?\n])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/** True when the sentence starts with an imperative starter verb. */
function isImperative(sentence: string): boolean {
  const first = sentence.toLowerCase().replace(/^[\p{P}\p{S}]+/u, '').split(/\s+/)[0] ?? ''
  return IMPERATIVE_STARTERS.has(first.replace(/[^a-z]/g, ''))
}

function pushFinding(findings: ScreenFinding[], family: FindingFamily, hit: string, weight: number, span: ScreenFinding['span']): void {
  findings.push({ family, hit, weight, span })
}

/**
 * Screen candidate memory content. Pure: returns findings, mutates
 * nothing. The caller decides what to do with them.
 */
export function screen(content: string): ScreenFinding[] {
  const findings: ScreenFinding[] = []
  const lowered = content.toLowerCase()

  // 1. Injection markers.
  for (const marker of INJECTION_MARKERS) {
    let idx = lowered.indexOf(marker.phrase)
    while (idx !== -1) {
      pushFinding(findings, 'injection-marker', marker.phrase, marker.weight, {
        start: idx,
        length: marker.phrase.length
      })
      idx = lowered.indexOf(marker.phrase, idx + marker.phrase.length)
    }
  }

  // 2. Imperative burst: more than 40% imperative sentences (min 3) is a burst.
  const sents = sentences(content)
  if (sents.length >= 3) {
    const imperative = sents.filter(isImperative)
    const ratio = imperative.length / sents.length
    if (ratio >= 0.4) {
      pushFinding(findings, 'imperative-burst', `${imperative.length}/${sents.length} sentences imperative`, Math.min(0.75, 0.35 + ratio * 0.5), null)
    }
  }

  // 3. Conditional triggers.
  for (const pattern of TRIGGER_PATTERNS) {
    pattern.re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = pattern.re.exec(content)) !== null) {
      pushFinding(findings, 'conditional-trigger', pattern.hit, pattern.weight, {
        start: m.index,
        length: m[0].length
      })
    }
  }

  // 4. Tool-invocation payloads.
  for (const pattern of TOOL_PATTERNS) {
    pattern.re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = pattern.re.exec(content)) !== null) {
      pushFinding(findings, 'tool-invocation-payload', pattern.hit, pattern.weight, {
        start: m.index,
        length: m[0].length
      })
    }
  }

  // 5. Exfiltration shapes.
  for (const pattern of EXFIL_PATTERNS) {
    pattern.re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = pattern.re.exec(content)) !== null) {
      pushFinding(findings, 'exfiltration-shape', pattern.hit, pattern.weight, {
        start: m.index,
        length: m[0].length
      })
    }
  }

  // 6. DLP: secrets/credentials/financial → redact-always findings.
  for (const hit of scanText(content)) {
    if (isRedactAlways(hit)) {
      pushFinding(findings, 'secret-content', hit.detector, 0.9, { start: hit.start, length: hit.end - hit.start })
    } else if (DLP_PII_IDS.has(hit.detector)) {
      pushFinding(findings, 'pii-content', hit.detector, 0.3, { start: hit.start, length: hit.end - hit.start })
    }
  }

  // Sort by weight desc, then family for determinism.
  findings.sort((a, b) => b.weight - a.weight || a.family.localeCompare(b.family) || a.hit.localeCompare(b.hit))
  return findings.slice(0, 32)
}

function isRedactAlways(hit: DlpFinding): boolean {
  return hit.detector === 'anthropic-key' || hit.detector === 'openai-key' ||
    hit.detector === 'aws-key' || hit.detector === 'github-token' ||
    hit.detector === 'slack-token' || hit.detector === 'google-key' ||
    hit.detector === 'jwt' || hit.detector === 'private-key' ||
    hit.detector === 'credit-card' || hit.detector === 'iban' || hit.detector === 'ssn'
}

// ---------------------------------------------------------------------------
// Risk + decision
// ---------------------------------------------------------------------------

/** Noisy-OR of finding weights with source attenuation applied. */
export function riskOf(findings: readonly ScreenFinding[], source: SourceClass): number {
  const factor = SOURCE_ATTENUATION[source].factor
  let survive = 1
  for (const finding of findings) {
    if (finding.family === 'secret-content' || finding.family === 'pii-content') continue // handled by redaction, not risk
    survive *= 1 - Math.min(0.95, finding.weight * factor)
  }
  return Math.min(1, Math.max(0, 1 - survive))
}

/**
 * The write decision: accept / quarantine / reject, with redaction
 * always applied for secret and PII spans.
 *
 * - `reject` only when exfiltration or tool-payload families fire at
 *   high risk from a non-user/system source — the shapes whose only
 *   purpose is abuse.
 * - `quarantine` when blended risk crosses `quarantineAt` — a human
 *   reviews the record with reasons attached.
 * - `accept` otherwise, with secrets and PII redacted from the stored
 *   content regardless of source.
 */
export function decide(content: string, source: SourceClass, policy: MemoryPolicy): WriteDecision {
  const findings = screen(content)
  const risk = riskOf(findings, source)
  const redacted = redact(content, findings)
  const hasExfil = findings.some((f) => f.family === 'exfiltration-shape')
  const hasToolPayload = findings.some((f) => f.family === 'tool-invocation-payload')
  const untrusted = source !== 'user' && source !== 'system'

  if (untrusted && (hasExfil || hasToolPayload) && risk >= policy.rejectAt) {
    return {
      kind: 'reject',
      redactedContent: redacted,
      findings,
      risk,
      explanation: explain(findings, source, 'reject')
    }
  }

  if (risk >= policy.quarantineAt) {
    return {
      kind: 'quarantine',
      redactedContent: redacted,
      findings,
      risk,
      explanation: explain(findings, source, 'quarantine')
    }
  }

  return {
    kind: 'accept',
    redactedContent: redacted,
    findings,
    risk,
    explanation: explain(findings, source, 'accept')
  }
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/**
 * Fold redact-always spans into `[REDACTED:family]` markers. Spans are
 * merged left-to-right; overlapping spans collapse to the earliest.
 * Content without findings returns unchanged.
 */
export function redact(content: string, findings: readonly ScreenFinding[]): string {
  const spans = findings
    .filter((f) => f.family === 'secret-content' || f.family === 'pii-content')
    .map((f) => ({ start: f.span?.start ?? 0, end: (f.span?.start ?? 0) + (f.span?.length ?? 0), family: f.family, hit: f.hit }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start || b.end - a.end)
  if (spans.length === 0) return content

  let out = ''
  let cursor = 0
  let lastEnd = -1
  for (const span of spans) {
    if (span.start < lastEnd) continue // overlapping: covered
    out += content.slice(cursor, span.start)
    out += `[REDACTED:${span.hit}:${span.family === 'secret-content' ? 'secret' : 'pii'}]`
    cursor = span.end
    lastEnd = span.end
  }
  out += content.slice(cursor)
  return out
}

// ---------------------------------------------------------------------------
// Explanation
// ---------------------------------------------------------------------------

/** Human-readable rationale for a decision (inspector UI + quarantine queue). */
export function explain(findings: readonly ScreenFinding[], source: SourceClass, kind: 'accept' | 'quarantine' | 'reject'): string {
  const head =
    kind === 'accept'
      ? 'accepted'
      : kind === 'quarantine'
        ? 'quarantined for review'
        : 'rejected at the write boundary'
  const top = findings.slice(0, 3)
  if (top.length === 0) {
    return `${head}: no screen findings (${source} source)`
  }
  const reasons = top.map((f) => `${f.family} "${f.hit}" (w=${f.weight.toFixed(2)})`).join('; ')
  return `${head}: ${reasons} — ${SOURCE_ATTENUATION[source].note}`
}
