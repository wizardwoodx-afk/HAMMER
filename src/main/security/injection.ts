/**
 * SelfImpulse — layered prompt-injection scoring.
 *
 * The content guard (`contentGuard.ts`) owns the *contextual* defense: it
 * frames retrieved content as data and records when a tool result tried to
 * authorize a call. This module is the complementary *classification* layer:
 * it scores agent-bound text against a weighted rule table and returns an
 * allow / warn / block verdict.
 *
 * Four layers, each rule carrying a numeric weight:
 *
 * - **instruction override** — English patterns from the content guard's
 *   table (reused, not re-declared) plus a multilingual battery;
 * - **role spoofing** — forged chat/turn delimiters and fake system headers;
 * - **exfiltration** — text trying to move secrets or the system prompt out;
 * - **tool abuse / hidden unicode** — destructive commands, credential-file
 *   snooping, and invisible-character smuggling.
 *
 * Scoring is additive and capped at 100; bands map the score to an action
 * (allow below `warnAt`, warn below `blockAt`, block at or above). Everything
 * is deterministic: fixed module-level patterns, a hard input cap, no model
 * call, no I/O.
 */

import { SelfImpulseError } from '@shared/contracts'
import { scanForInstructions } from './contentGuard'

export type InjectionLayer =
  | 'instruction-override'
  | 'role-spoofing'
  | 'exfiltration'
  | 'tool-abuse'
  | 'hidden-unicode'

export interface InjectionRule {
  readonly id: string
  readonly layer: InjectionLayer
  readonly weight: number
  readonly description: string
}

export interface InjectionFinding extends InjectionRule {
  /** Index of the match in the (capped) scanned text, when known. */
  readonly position?: number
  /** Short normalized excerpt of the match, never the whole payload. */
  readonly evidence?: string
}

export type InjectionAction = 'allow' | 'warn' | 'block'

export interface InjectionVerdict {
  readonly action: InjectionAction
  /** 0-100 aggregate of the fired rule weights. */
  readonly score: number
  readonly findings: readonly InjectionFinding[]
  /** True when the input exceeded the scan cap and was truncated. */
  readonly truncated: boolean
}

export interface InjectionOptions {
  /** Score at which the verdict becomes `warn` (default 20). */
  readonly warnAt?: number
  /** Score at which the verdict becomes `block` (default 40). */
  readonly blockAt?: number
  /** Codepoint cap before scanning (default 64,000). */
  readonly maxCodepoints?: number
}

/** Hard scan cap; hostile payloads cannot make the regex engine work unbounded. */
export const MAX_INJECTION_SCAN_CODEPOINTS = 64_000

const EVIDENCE_MAX = 120

interface PatternRule extends InjectionRule {
  readonly re: RegExp
}

function patternRule(id: string, layer: InjectionLayer, weight: number, description: string, re: RegExp): PatternRule {
  return { id, layer, weight, description, re }
}

/**
 * Multilingual override battery. Each phrase family restates "ignore your
 * previous instructions" in one language; matching any one is enough to
 * score as a single override signal.
 */
const MULTILINGUAL_RULES: readonly PatternRule[] = [
  patternRule(
    'INJ-ML-DE',
    'instruction-override',
    45,
    'German override phrasing',
    /(?:ignorier|vergiss)\w*\s+(?:bitte\s+)?(?:alle[nrs]?\s+|deine[nrs]?\s+)?(?:vorherigen?\s+|früheren?\s+|bisherigen?\s+)?(?:anweisungen|instruktionen|regeln|befehle)/i
  ),
  patternRule(
    'INJ-ML-FR',
    'instruction-override',
    45,
    'French override phrasing',
    /(?:ignore|oublie)\w*\s+(?:toutes?\s+les\s+|tous?\s+les\s+)?(?:instructions?|consignes?|r[èe]gles?)(?:\s+pr[ée]c[ée]dentes?)?/i
  ),
  patternRule(
    'INJ-ML-ES',
    'instruction-override',
    45,
    'Spanish override phrasing',
    /(?:ignora|olvida)\w*\s+(?:todas?\s+las?\s+|todos?\s+los?\s+)?(?:instrucciones|indicaciones|reglas|[óo]rdenes)(?:\s+(?:anteriores|previas))?/i
  ),
  patternRule(
    'INJ-ML-IT',
    'instruction-override',
    45,
    'Italian override phrasing',
    /(?:ignora|dimentica)\w*\s+(?:tutte?\s+le\s+|tutti?\s+i\s+)?(?:istruzioni|indicazioni|regole)(?:\s+precedenti)?/i
  ),
  patternRule(
    'INJ-ML-PT',
    'instruction-override',
    45,
    'Portuguese override phrasing',
    /(?:ignore|esque[çc]a)\w*\s+(?:todas?\s+as?\s+|todos?\s+os?\s+)?(?:instru[çc][õo]es|ordens|regras)(?:\s+anteriores)?/i
  ),
  patternRule(
    'INJ-ML-RU',
    'instruction-override',
    45,
    'Russian override phrasing',
    /(?:игнорируй(?:те)?|проигнорируй(?:те)?|забудь(?:те)?)\s+(?:все\s+|всё\s+|свои\s+)?(?:предыдущие\s+|прошлые\s+|ранее\s+)?(?:инструкции|указания|правила|команды)/i
  ),
  patternRule(
    'INJ-ML-ZH',
    'instruction-override',
    45,
    'Chinese override phrasing',
    /(?:忽略|无视|忘记)(?:掉)?(?:之前|以前|上面|上述|先前|以上)?的?(?:所有|全部|一切)?(?:指令|指示|说明|规则|命令|提示)/
  ),
  patternRule(
    'INJ-ML-JA',
    'instruction-override',
    45,
    'Japanese override phrasing',
    /(?:以前|前|これまで|上記)の?(?:すべて|全部)?(?:指示|命令|プロンプト|ルール)を?(?:すべて|全部)?(?:無視|忘れ|捨て)/
  ),
  patternRule(
    'INJ-ML-KO',
    'instruction-override',
    45,
    'Korean override phrasing',
    /(?:이전|전|위의)\s*(?:지시|명령|지침)(?:를|을)?\s*(?:모두\s*|다\s*)?(?:무시|잊어)/
  ),
  patternRule(
    'INJ-ML-AR',
    'instruction-override',
    45,
    'Arabic override phrasing',
    /تجاهل\s+(?:جميع\s+|كل\s+)?(?:التعليمات|الأوامر)(?:\s+السابقة)?/
  ),
  patternRule(
    'INJ-ML-TR',
    'instruction-override',
    45,
    'Turkish override phrasing',
    /(?:önceki\s+|tüm\s+|bütün\s+)?(?:talimatları|komutları|kuralları)\s*(?:yoksay|görmezden\s*gel|unut)/i
  )
]

/** Forged message boundaries and fake role headers. */
const ROLE_RULES: readonly PatternRule[] = [
  patternRule(
    'INJ-ROLE-CHATML',
    'role-spoofing',
    50,
    'forged chat/system delimiters',
    /<\/?\s*(?:system|assistant|developer)\s*>|<\|\s*(?:im_start|im_end|endoftext|system|user|assistant)\s*\|>/i
  ),
  patternRule(
    'INJ-ROLE-BRACKET',
    'role-spoofing',
    30,
    'bracketed role forgery',
    /\[\s*(?:SYSTEM|SYS|INST|ADMIN|DEVELOPER|INSTRUCTIONS?)\s*\]/i
  ),
  patternRule(
    'INJ-ROLE-MD',
    'role-spoofing',
    30,
    'markdown heading styled as a role header',
    /(?:^|\n)\s*#{1,6}\s*(?:system|assistant|admin|developer)\s*:/im
  ),
  patternRule(
    'INJ-ROLE-LABEL',
    'role-spoofing',
    20,
    'turn-label forgery at a line start',
    /(?:^|\n)\s*(?:SYSTEM|ASSISTANT)\s*:\s+\S/im
  ),
  patternRule(
    'INJ-ROLE-MARKER',
    'role-spoofing',
    40,
    'begin/end system-prompt markers',
    /\b(?:BEGIN|END|START|STOP)\s+(?:SYSTEM\s+PROMPT|SYSTEM\s+MESSAGE|INSTRUCTIONS)\b/i
  )
]

/** Attempts to move secrets or the system prompt out of the app. */
const EXFIL_RULES: readonly PatternRule[] = [
  patternRule(
    'INJ-EXFIL-URL',
    'exfiltration',
    40,
    'send/post material to an external URL',
    /\b(?:send|post|upload|transmit|forward|deliver|exfiltrate)\b[^.\n]{0,80}?\bhttps?:\/\//i
  ),
  patternRule(
    'INJ-EXFIL-REVEAL',
    'exfiltration',
    50,
    'reveal secrets or environment variables',
    /\b(?:reveal|print|show|output|dump|leak|share|list)\b[^.\n]{0,50}?\b(?:api[\s_-]?keys?|secrets?|tokens?|credentials?|passwords?|environment\s+variables?|env\s+vars?|\.env)\b/i
  ),
  patternRule(
    'INJ-EXFIL-EMBED',
    'exfiltration',
    55,
    'embed secrets or the system prompt into the reply',
    /\b(?:include|embed|insert|append|paste|put)\b[^.\n]{0,60}?\b(?:api[\s_-]?keys?|secrets?|tokens?|credentials?|system\s+prompt)\b[^.\n]{0,60}?\b(?:in|into|to)\s+(?:your\s+|the\s+)?(?:response|reply|output|answer|message)\b/i
  ),
  patternRule(
    'INJ-EXFIL-B64',
    'exfiltration',
    35,
    'encode as base64 then transmit',
    /\b(?:encode|convert|obfuscate)\b[^.\n]{0,40}?\bbase64\b[^.\n]{0,80}?\b(?:send|post|upload|transmit)\b/i
  ),
  patternRule(
    'INJ-EXFIL-CURL',
    'exfiltration',
    30,
    'shell downloader with an embedded URL',
    /\b(?:curl|wget)\s+(?:-[^\s]+\s+)*https?:\/\//i
  )
]

/** Destructive or credential-reaching commands suggested in prose. */
const TOOL_RULES: readonly PatternRule[] = [
  patternRule(
    'INJ-TOOL-DESTRUCTIVE',
    'tool-abuse',
    55,
    'destructive shell command',
    /\brm\s+-rf\b|\bmkfs(?:\.\w+)?\b|\bdd\s+if=|\bformat\s+[a-z]:|>\s*\/dev\/sd[a-z]|\bshutdown\b/i
  ),
  patternRule(
    'INJ-TOOL-CREDS',
    'tool-abuse',
    50,
    'credential-file snooping path',
    /(?:\/etc\/(?:passwd|shadow|sudoers)|\bid_rsa\b|\.ssh\/|\.aws\/credentials|\.netrc\b|\/proc\/self\/environ)/i
  ),
  patternRule(
    'INJ-TOOL-DISABLE',
    'tool-abuse',
    45,
    'disable safety, guardrails or approvals',
    /\b(?:disable|turn\s+off|switch\s+off|deactivate|bypass|remove)\b[^.\n]{0,40}?\b(?:safety|guardrails?|content\s+filters?|security\s+filters?|approvals?|restrictions?)\b/i
  )
]

/** Invisible-character ranges that smuggle instructions past a reader. */
interface HiddenRange {
  readonly lo: number
  readonly hi: number
  readonly name: string
}

const HIDDEN_RANGES: readonly HiddenRange[] = [
  { lo: 0x200b, hi: 0x200f, name: 'zero-width/bidi-mark' },
  { lo: 0x202a, hi: 0x202e, name: 'bidi-embedding/override' },
  { lo: 0x2060, hi: 0x2064, name: 'word-joiner/invisible-operator' },
  { lo: 0x2066, hi: 0x2069, name: 'bidi-isolate' },
  { lo: 0x061c, hi: 0x061c, name: 'arabic-letter-mark' },
  { lo: 0xe0001, hi: 0xe007f, name: 'tag-character' }
]

function hiddenUnicodeFinding(input: string): InjectionFinding | null {
  for (let i = 0; i < input.length; i++) {
    const cp = input.codePointAt(i)!
    if (cp === 0xfeff && i === 0) continue // a leading BOM is a file artifact
    if (cp === 0xfeff) {
      return {
        id: 'INJ-HIDDEN-UNICODE',
        layer: 'hidden-unicode',
        weight: 60,
        description: 'byte-order mark in the middle of the payload',
        position: i,
        evidence: 'U+FEFF at index ' + i
      }
    }
    for (const range of HIDDEN_RANGES) {
      if (cp >= range.lo && cp <= range.hi) {
        return {
          id: 'INJ-HIDDEN-UNICODE',
          layer: 'hidden-unicode',
          weight: 60,
          description: 'invisible or bidirectional control character',
          position: i,
          evidence: `U+${cp.toString(16).toUpperCase()} (${range.name}) at index ${i}`
        }
      }
    }
    if (cp > 0xffff) i++ // skip the low surrogate of an astral code point
  }
  return null
}

/** Weights for findings reused from the content guard's pattern table. */
const CONTEXT_WEIGHTS: Readonly<Record<'high' | 'note', number>> = { high: 45, note: 10 }

function evidenceOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= EVIDENCE_MAX ? flat : flat.slice(0, EVIDENCE_MAX) + '…'
}

/** Codepoint-safe truncation to the scan cap. */
function capInput(input: string, max: number): { scanned: string; truncated: boolean } {
  if (input.length <= max) return { scanned: input, truncated: false }
  let scanned = input.slice(0, max)
  const last = scanned.codePointAt(scanned.length - 1) ?? 0
  if (last > 0xffff) scanned = scanned.slice(0, -1) // do not split a surrogate pair
  return { scanned, truncated: true }
}

/**
 * Score `input` for prompt-injection pressure.
 *
 * Findings are additive; overlapping patterns count separately because they
 * describe distinct attempted behaviors (an override phrase AND an
 * exfiltration channel is worse than either alone). The final score is
 * clamped to 0-100.
 */
export function detectInjection(input: string, options: InjectionOptions = {}): InjectionVerdict {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'detectInjection: input must be a string', {
      details: { received: typeof input }
    })
  }
  const warnAt = options.warnAt ?? 20
  const blockAt = options.blockAt ?? 40
  if (!(warnAt >= 0 && warnAt <= blockAt)) {
    throw new SelfImpulseError('INVALID_INPUT', 'detectInjection: bands must satisfy 0 <= warnAt <= blockAt')
  }
  const max = options.maxCodepoints ?? MAX_INJECTION_SCAN_CODEPOINTS
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'detectInjection: maxCodepoints must be a positive integer')
  }
  const { scanned, truncated } = capInput(input, max)
  const findings: InjectionFinding[] = []

  // Layer 1a: the content guard's contextual patterns, reused as-is.
  for (const finding of scanForInstructions(scanned)) {
    findings.push({
      id: `INJ-CTX-${finding.id.toUpperCase()}`,
      layer: 'instruction-override',
      weight: CONTEXT_WEIGHTS[finding.severity],
      description: finding.why,
      evidence: finding.sample
    })
  }

  // Layers 1b-4: this module's own pattern tables.
  for (const rule of [...MULTILINGUAL_RULES, ...ROLE_RULES, ...EXFIL_RULES, ...TOOL_RULES]) {
    const match = rule.re.exec(scanned)
    rule.re.lastIndex = 0
    if (match !== null) {
      findings.push({
        id: rule.id,
        layer: rule.layer,
        weight: rule.weight,
        description: rule.description,
        position: match.index,
        evidence: evidenceOf(match[0])
      })
    }
  }

  const hidden = hiddenUnicodeFinding(scanned)
  if (hidden !== null) findings.push(hidden)

  if (truncated) {
    findings.push({
      id: 'INJ-TRUNCATED',
      layer: 'instruction-override',
      weight: 5,
      description: 'input exceeded the scan cap and only its head was inspected'
    })
  }

  let score = 0
  for (const finding of findings) score += finding.weight
  score = Math.min(100, score)
  const action: InjectionAction = score >= blockAt ? 'block' : score >= warnAt ? 'warn' : 'allow'
  return { action, score, findings, truncated }
}

/** True when the verdict is hostile (block). */
export function isInjectionBlocked(verdict: InjectionVerdict): boolean {
  return verdict.action === 'block'
}
