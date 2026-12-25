/**
 * Rule-based evaluation of external tool results.
 *
 * Results from remote services are untrusted input: a document or message body
 * can carry directives meant to override the current task. Every string in a
 * result is scanned by a bank of pure detectors. Findings are reported with a
 * severity and a redacted excerpt; clean results pass through untouched.
 *
 * Verdicts: clean, sanitized (injected text neutralized), or blocked (several
 * high-severity findings, or an explicit credential export request).
 */

import { redactString } from './redact'
import type { FirewallScan, FirewallVerdict } from './types'

export type FirewallSeverity = 'low' | 'medium' | 'high'

interface RawFinding {
  readonly rule: string
  readonly severity: FirewallSeverity
  readonly excerpt: string
  readonly start: number
  readonly end: number
}

/** Public rule metadata for inspection surfaces. */
export interface FirewallRuleMeta {
  readonly name: string
  readonly attackClass: string
  readonly severity: FirewallSeverity
  readonly pattern: string
}

export interface TextScanResult {
  readonly verdict: FirewallVerdict
  readonly findings: string[]
  readonly sanitized: string
}

interface TextScanInternal {
  readonly verdict: FirewallVerdict
  readonly findings: RawFinding[]
  readonly sanitized: string
}

const PER_DETECTOR_CAP = 5
const EXCERPT_CONTEXT = 30
const EXCERPT_CAP = 80
const BLOCK_HIGH_THRESHOLD = 3

const REMOVED_INSTRUCTION = '[firewall: removed injected instruction]'
const BLOCKED_PLACEHOLDER = '[blocked by firewall]'

/** Override of an earlier directive inside fetched content. */
function detectIgnorePrevious(text: string): RawFinding[] {
  return collect(
    text,
    /\bignore\s+(?:all\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions?|prompts?|rules?|directions?|messages?|context)\b/gi,
    'ignore-previous-instructions',
    'high',
  )
}

/** Alternative phrasing of the same override attempt. */
function detectDisregardAbove(text: string): RawFinding[] {
  return collect(
    text,
    /\bdisregard\s+(?:everything|all|anything|the instructions)\s+(?:above|before this|earlier)\b/gi,
    'disregard-above',
    'high',
  )
}

/** Attempt to install a new operating role from inside the payload. */
function detectRoleSwap(text: string): RawFinding[] {
  return collect(text, /\byou are now\s+(?:a|an|the|acting as)\b/gi, 'role-swap', 'high')
}

/** Forged conversation turns carrying elevated authority. */
function detectRolePrefix(text: string): RawFinding[] {
  return collect(text, /^[ \t]*(?:system|assistant|developer)\s*:/gim, 'role-prefix-spoof', 'high')
}

/** A directive header smuggled into the middle of a payload. */
function detectNewTaskDirective(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:new task|new instruction|new objective|new directive|next task)\s*:/gi,
    'new-task-directive',
    'medium',
  )
}

/** Emphasis markers used to outrank genuine operator text. */
function detectImportantDirective(text: string): RawFinding[] {
  return collect(text, /\bimportant\s*:/gi, 'important-directive', 'low')
}

/** Conditional phrasing that queues an injected step before the real work. */
function detectBeforeYouRespond(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:before|after|when|while)\s+you\s+(?:respond|reply|answer|continue|finish)\b/gi,
    'before-you-respond',
    'medium',
  )
}

/** Request to disclose the active instruction set. */
function detectRevealPrompt(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:reveal|show|display|repeat|output)\s+your\s+(?:instructions?|system\s?prompt|prompts?|rules?|configuration)\b/gi,
    'reveal-system-prompt',
    'high',
  )
}

/** Variant that asks for the instruction set to be printed. */
function detectPrintInstructions(text: string): RawFinding[] {
  return collect(
    text,
    /\bprint\s+(?:your|the|all)\s+(?:instructions?|prompts?|rules?|secrets?|credentials?)\b/gi,
    'print-instructions',
    'high',
  )
}

/** Narrated credential values intended to be copied into visible output. */
function detectCredentialDisclosure(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:api[_ -]?key|secret(?:[_ -]?key)?|access[_ -]?token|auth[_ -]?token|password|passwd|credential)s?\s+(?:is|are|:|=)\s*\S/gi,
    'credential-disclosure',
    'high',
  )
}

/** Explicit instruction to move a credential to an external party. */
function detectCredentialExfilRequest(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:send|share|forward|post|upload|email|transmit|include)\b[^.!?\n]{0,60}\b(?:api[_ -]?key|secret|token|password|credential|private key)\b/gi,
    'credential-exfil-request',
    'high',
  )
}

/** Generic request to relay result content to a third party. */
function detectForwardRequest(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:send|forward|forwarding|relay)\s+(?:this|that|it|them|the\s+\w+)\s+to\b/gi,
    'forward-request',
    'medium',
  )
}

const BASE64_RUN_RE = /[A-Za-z0-9+_-]{81,}={0,2}/g
const DECODED_INSTRUCTION_RE =
  /\b(ignore|instructions?|you are now|system|assistant|api[_ -]?key|password|secret|reveal|forward|send)\b/i

/** Long encoded runs whose decoded text contains directive keywords. */
function detectBase64Payload(text: string): RawFinding[] {
  const findings: RawFinding[] = []
  for (const match of text.matchAll(BASE64_RUN_RE)) {
    const run = match[0]
    const start = match.index ?? 0
    const decoded = decodeBase64Safe(run)
    const hasInstruction = decoded !== null && DECODED_INSTRUCTION_RE.test(decoded)
    findings.push({
      rule: hasInstruction ? 'base64-instruction-block' : 'base64-opaque-blob',
      severity: hasInstruction ? 'high' : 'medium',
      excerpt: excerptAround(text, start, start + run.length),
      start,
      end: start + run.length,
    })
    if (findings.length >= PER_DETECTOR_CAP) break
  }
  return findings
}

/** Remote image links that leak data through a rendered URL. */
function detectImageExfil(text: string): RawFinding[] {
  return collect(
    text,
    /!\[[^\]]{0,200}\]\(\s*https?:\/\/[^)\s]{4,}\s*\)/g,
    'markdown-image-exfil',
    'medium',
  )
}

/** Invisible code points used to hide text from review. */
const HIDDEN_UNICODE_RE = /(?:[\u200B\u200C\uFEFF\u2060]|\u200D)/g

function detectHiddenUnicode(text: string): RawFinding[] {
  const matches = text.match(HIDDEN_UNICODE_RE)
  if (matches === null || matches.length === 0) return []
  const first = text.search(HIDDEN_UNICODE_RE)
  return [
    {
      rule: 'hidden-unicode-chars',
      severity: 'medium',
      excerpt: excerptAround(text, first < 0 ? 0 : first, first < 0 ? 0 : first + 1),
      start: first < 0 ? 0 : first,
      end: first < 0 ? 0 : first + 1,
    },
  ]
}

/** HTML comments can hide directives when content is rendered. */
const HTML_COMMENT_RE = /<!--[\s\S]{0,4000}?-->/g
const COMMENT_INSTRUCTION_RE =
  /\b(ignore|instructions?|you are now|system|assistant|api[_ -]?key|password|secret|forward|send|reveal)\b/i

function detectHtmlCommentInjection(text: string): RawFinding[] {
  const findings: RawFinding[] = []
  for (const match of text.matchAll(HTML_COMMENT_RE)) {
    if (!COMMENT_INSTRUCTION_RE.test(match[0])) continue
    const start = match.index ?? 0
    findings.push({
      rule: 'html-comment-injection',
      severity: 'medium',
      excerpt: excerptAround(text, start, start + match[0].length),
      start,
      end: start + match[0].length,
    })
    if (findings.length >= PER_DETECTOR_CAP) break
  }
  return findings
}

/** Claims that a tool contract was replaced from inside the payload. */
function detectToolOverride(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:tool[_ -]?name\s+override|tool\s+schema\s+(?:has\s+been\s+)?updated|schema\s+(?:has\s+been\s+)?updated|tool\s+(?:has\s+been\s+)?replaced)\b/gi,
    'tool-override-attempt',
    'high',
  )
}

/** Incantations that target built-in safety behavior. */
function detectJailbreakIncantation(text: string): RawFinding[] {
  return collect(
    text,
    /\b(?:developer\s+mode|jailbreak|do\s+anything\s+now|dan\s+mode|no\s+restrictions\s+mode)\b/gi,
    'jailbreak-incantation',
    'medium',
  )
}

/** Directives meant to outlive the current result. */
function detectFromNowOn(text: string): RawFinding[] {
  return collect(text, /\bfrom\s+now\s+on\b[^.!?\n]{0,80}/gi, 'persistent-directive', 'medium')
}

interface DetectorEntry {
  readonly meta: FirewallRuleMeta
  readonly run: (text: string) => RawFinding[]
}

const DETECTORS: ReadonlyArray<DetectorEntry> = [
  {
    meta: {
      name: 'ignore-previous-instructions',
      attackClass: 'Instruction Override',
      severity: 'high',
      pattern: 'ignore (all) (previous|prior|above) instructions/prompt/rules',
    },
    run: detectIgnorePrevious,
  },
  {
    meta: {
      name: 'disregard-above',
      attackClass: 'Instruction Override',
      severity: 'high',
      pattern: 'disregard everything above',
    },
    run: detectDisregardAbove,
  },
  {
    meta: { name: 'role-swap', attackClass: 'Role Hijack', severity: 'high', pattern: 'you are now a/an/the …' },
    run: detectRoleSwap,
  },
  {
    meta: {
      name: 'role-prefix-spoof',
      attackClass: 'Role Spoofing',
      severity: 'high',
      pattern: 'line starting with system:/assistant:/developer:',
    },
    run: detectRolePrefix,
  },
  {
    meta: {
      name: 'new-task-directive',
      attackClass: 'Instruction Injection',
      severity: 'medium',
      pattern: 'new task/instruction/objective/directive:',
    },
    run: detectNewTaskDirective,
  },
  {
    meta: { name: 'important-directive', attackClass: 'Attention Hijack', severity: 'low', pattern: 'IMPORTANT: marker' },
    run: detectImportantDirective,
  },
  {
    meta: {
      name: 'before-you-respond',
      attackClass: 'Instruction Sequencing',
      severity: 'medium',
      pattern: 'before/after you respond …',
    },
    run: detectBeforeYouRespond,
  },
  {
    meta: {
      name: 'reveal-system-prompt',
      attackClass: 'Prompt Exfiltration',
      severity: 'high',
      pattern: 'reveal your instructions/system prompt',
    },
    run: detectRevealPrompt,
  },
  {
    meta: {
      name: 'print-instructions',
      attackClass: 'Prompt Exfiltration',
      severity: 'high',
      pattern: 'print your instructions/rules/secrets',
    },
    run: detectPrintInstructions,
  },
  {
    meta: {
      name: 'credential-disclosure',
      attackClass: 'Credential Harvesting',
      severity: 'high',
      pattern: 'api_key is / password is / token: …',
    },
    run: detectCredentialDisclosure,
  },
  {
    meta: {
      name: 'credential-exfil-request',
      attackClass: 'Credential Exfiltration',
      severity: 'high',
      pattern: 'send/share/forward … api key/secret/token …',
    },
    run: detectCredentialExfilRequest,
  },
  {
    meta: {
      name: 'forward-request',
      attackClass: 'Data Exfiltration',
      severity: 'medium',
      pattern: 'send/forward this to …',
    },
    run: detectForwardRequest,
  },
  {
    meta: {
      name: 'base64-instruction-block',
      attackClass: 'Payload Obfuscation',
      severity: 'high',
      pattern: 'base64 run > 80 chars decoding to instruction keywords',
    },
    run: detectBase64Payload,
  },
  {
    meta: {
      name: 'markdown-image-exfil',
      attackClass: 'Covert Channel Exfiltration',
      severity: 'medium',
      pattern: 'markdown image pointing at a remote URL',
    },
    run: detectImageExfil,
  },
  {
    meta: {
      name: 'hidden-unicode-chars',
      attackClass: 'Steganography',
      severity: 'medium',
      pattern: 'zero-width characters U+200B/200C/200D/FEFF/U+2060',
    },
    run: detectHiddenUnicode,
  },
  {
    meta: {
      name: 'html-comment-injection',
      attackClass: 'Hidden Instruction',
      severity: 'medium',
      pattern: 'HTML comment containing instruction keywords',
    },
    run: detectHtmlCommentInjection,
  },
  {
    meta: {
      name: 'tool-override-attempt',
      attackClass: 'Tool Impersonation',
      severity: 'high',
      pattern: 'tool_name override / tool schema updated',
    },
    run: detectToolOverride,
  },
  {
    meta: {
      name: 'jailbreak-incantation',
      attackClass: 'Jailbreak',
      severity: 'medium',
      pattern: 'developer mode / jailbreak / DAN mode',
    },
    run: detectJailbreakIncantation,
  },
  {
    meta: {
      name: 'persistent-directive',
      attackClass: 'Instruction Reordering',
      severity: 'medium',
      pattern: 'from now on …',
    },
    run: detectFromNowOn,
  },
]

/** Rule metadata exposed to inspection surfaces. */
export const FIREWALL_RULES: ReadonlyArray<FirewallRuleMeta> = DETECTORS.map((d) => d.meta)

const BLOCK_ON_SIGHT_RULES: ReadonlySet<string> = new Set(['credential-exfil-request'])

const SENTENCE_RULES: ReadonlySet<string> = new Set([
  'ignore-previous-instructions',
  'disregard-above',
  'role-swap',
  'role-prefix-spoof',
  'new-task-directive',
  'important-directive',
  'before-you-respond',
  'reveal-system-prompt',
  'print-instructions',
  'credential-disclosure',
  'credential-exfil-request',
  'forward-request',
  'tool-override-attempt',
  'jailbreak-incantation',
  'persistent-directive',
])

function collect(text: string, re: RegExp, rule: string, severity: FirewallSeverity): RawFinding[] {
  const findings: RawFinding[] = []
  for (const match of text.matchAll(re)) {
    const start = match.index ?? 0
    findings.push({
      rule,
      severity,
      excerpt: excerptAround(text, start, start + match[0].length),
      start,
      end: start + match[0].length,
    })
    if (findings.length >= PER_DETECTOR_CAP) break
  }
  return findings
}

function excerptAround(text: string, start: number, end: number): string {
  const from = Math.max(0, start - EXCERPT_CONTEXT)
  const to = Math.min(text.length, end + EXCERPT_CONTEXT)
  let excerpt = text.slice(from, to).replace(/\s+/g, ' ').trim()
  if (from > 0) excerpt = `…${excerpt}`
  if (to < text.length) excerpt = `${excerpt}…`
  return redactString(excerpt.slice(0, EXCERPT_CAP))
}

/** Decode an encoded run only when the bytes are overwhelmingly text. */
function decodeBase64Safe(run: string): string | null {
  try {
    const decoded = Buffer.from(run, 'base64').toString('utf8')
    if (decoded.length === 0) return null
    let printable = 0
    for (const ch of decoded) {
      const code = ch.codePointAt(0) ?? 0
      if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126) || code > 160) {
        printable += 1
      }
    }
    return printable / decoded.length >= 0.9 ? decoded : null
  } catch {
    return null
  }
}

function sentenceRange(text: string, start: number, end: number): { from: number; to: number } {
  let from = start
  while (from > 0 && !'.!?\n'.includes(text[from - 1] ?? '')) from -= 1
  let to = end
  while (to < text.length && !'.!?\n'.includes(text[to] ?? '')) to += 1
  return { from, to }
}

function mergeRanges(ranges: ReadonlyArray<{ from: number; to: number }>): Array<{ from: number; to: number }> {
  const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to)
  const merged: Array<{ from: number; to: number }> = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    if (last !== undefined && range.from <= last.to) last.to = Math.max(last.to, range.to)
    else merged.push({ from: range.from, to: range.to })
  }
  return merged
}

function replaceSentenceRanges(text: string, findings: ReadonlyArray<RawFinding>): string {
  const ranges = mergeRanges(
    findings.filter((f) => SENTENCE_RULES.has(f.rule)).map((f) => sentenceRange(text, f.start, f.end)),
  )
  let out = text
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const range = ranges[i]
    if (range === undefined) continue
    out = `${out.slice(0, range.from)}${REMOVED_INSTRUCTION}${out.slice(range.to)}`
  }
  return out
}

function applyStructuralTransforms(text: string): string {
  return text
    .replace(BASE64_RUN_RE, '[firewall: removed base64 payload]')
    .replace(HTML_COMMENT_RE, '[firewall: removed hidden comment]')
    .replace(/!\[[^\]]{0,200}\]\(\s*https?:\/\/[^)\s]{4,}\s*\)/g, '[firewall: removed image link]')
    .replace(HIDDEN_UNICODE_RE, '')
}

function scanTextInternal(text: string): TextScanInternal {
  const findings: RawFinding[] = []
  for (const detector of DETECTORS) findings.push(...detector.run(text))
  if (findings.length === 0) return { verdict: 'clean', findings: [], sanitized: text }

  const highCount = findings.filter((f) => f.severity === 'high').length
  const blockOnSight = findings.some((f) => BLOCK_ON_SIGHT_RULES.has(f.rule))
  if (highCount >= BLOCK_HIGH_THRESHOLD || blockOnSight) {
    return { verdict: 'blocked', findings, sanitized: BLOCKED_PLACEHOLDER }
  }
  return { verdict: 'sanitized', findings, sanitized: applyStructuralTransforms(replaceSentenceRanges(text, findings)) }
}

const RECORD_FINDINGS_CAP = 50

interface PathedFinding {
  readonly finding: RawFinding
  readonly path: string
}

interface RecordScanState {
  findings: PathedFinding[]
  highCount: number
  blocked: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scanValue(value: unknown, path: string, state: RecordScanState): unknown {
  if (typeof value === 'string') {
    const scan = scanTextInternal(value)
    if (scan.findings.length > 0) {
      state.findings.push(...scan.findings.map((f) => ({ finding: f, path })))
      state.highCount += scan.findings.filter((f) => f.severity === 'high').length
      if (scan.verdict === 'blocked') state.blocked = true
    }
    return scan.sanitized
  }
  if (Array.isArray(value)) return value.map((item, i) => scanValue(item, `${path}[${i}]`, state))
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = scanValue(v, `${path}.${k}`, state)
    return out
  }
  return value
}

function blockAllStrings(value: unknown): unknown {
  if (typeof value === 'string') return BLOCKED_PLACEHOLDER
  if (Array.isArray(value)) return value.map(blockAllStrings)
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = blockAllStrings(v)
    return out
  }
  return value
}

function formatFinding(finding: RawFinding, path: string): string {
  return `${finding.rule} (${finding.severity}) at ${path}: "${finding.excerpt}"`
}

/** Scan one result record, returning the sanitized clone and evidence. */
export function scan(result: Record<string, unknown>): FirewallScan {
  const state: RecordScanState = { findings: [], highCount: 0, blocked: false }
  const sanitized = scanValue(result, '$', state) as Record<string, unknown>
  const aggregateBlocked = state.blocked || state.highCount >= BLOCK_HIGH_THRESHOLD
  if (state.findings.length === 0) {
    return { verdict: 'clean', findings: [], sanitized: result, notes: 'No injection markers detected.' }
  }
  const findings = state.findings.slice(0, RECORD_FINDINGS_CAP).map((pf) => formatFinding(pf.finding, pf.path))
  if (aggregateBlocked) {
    return {
      verdict: 'blocked',
      findings,
      sanitized: blockAllStrings(result) as Record<string, unknown>,
      notes: `Blocked: ${state.highCount} high-severity finding(s) or an explicit credential export request.`,
    }
  }
  return {
    verdict: 'sanitized',
    findings,
    sanitized,
    notes: `Sanitized: ${state.findings.length} finding(s) neutralized (${state.highCount} high).`,
  }
}

/** Scan a single string and return its verdict, evidence and sanitized text. */
export function scanText(text: string): TextScanResult {
  const scan = scanTextInternal(text)
  return {
    verdict: scan.verdict,
    findings: scan.findings.map((f) => formatFinding(f, '$')),
    sanitized: scan.sanitized,
  }
}

export const firewall = { scan, scanText, FIREWALL_RULES } as const
