/**
 * SelfImpulse anti-tamper - build-time hardening helpers.
 *
 * Two transforms were considered for the shipped bundles:
 *
 *  1. STRING ENCRYPTION - string literals in first-party main/preload code are
 *     sealed at build time and decoded at runtime, so `strings app.asar` and
 *     casual source reading do not hand over API paths, prompts or key names.
 *     The honest limit is worth stating: the decoder and the key ship in the
 *     same bundle, so this is friction, not secrecy.
 *
 *  2. CONTROL-FLOW FLATTENING - a function body is rewritten into a
 *     dispatcher over basic blocks. This needs a real AST transform. The
 *     reference approach used a dedicated AST library that this project does
 *     not depend on, so it is NOT implemented here (see
 *     `describeSkippedTransforms`). The TypeScript compiler API is available at
 *     build time as a devDependency and is the recommended path when the
 *     transform is picked up.
 *
 * What this module implements with existing tools: the file eligibility
 * policy, per-file key derivation, AES-256-GCM string sealing and opening, the
 * runtime decoder source generator, a structural fingerprint (for asserting a
 * transform did not change semantics), a bracket/string/comment syntax gate
 * and the flattening eligibility heuristic.
 *
 * Everything here is build-time only; the app runtime never imports it.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { SelfImpulseError } from '@shared/contracts'
import { hmacSha256, sha256Hex, utf8, utf8Strict } from './crypto'

export const OBFUSCATION_MODULE_VERSION = 1 as const
export const SEALED_STRING_PREFIX = 'enc1:'
export const STRING_SEAL_AAD = 'selfimpulse/v1/string-literal'
export const STRING_KEY_DOMAIN = 'selfimpulse/v1/string-key'
export const STRING_ENCRYPT_MIN_LENGTH = 8
export const CFG_MIN_STATEMENTS = 4
export const CFG_MAX_STATEMENTS = 400

// ---------------------------------------------------------------------------
// File eligibility
// ---------------------------------------------------------------------------

/**
 * Whether a path may be transformed. Only first-party main/preload sources:
 * the renderer shares `src/shared` code with the main process and has no
 * `node:crypto`, the anti-tamper module itself holds the decoder and keys, and
 * tests/declarations must stay readable.
 */
export function isTransformablePath(relativePath: string): boolean {
  const path = relativePath.replace(/\\/g, '/')
  if (!(path.startsWith('src/main/') || path.startsWith('src/preload/'))) return false
  if (!path.endsWith('.ts')) return false
  if (path.endsWith('.test.ts') || path.endsWith('.spec.ts') || path.endsWith('.d.ts')) return false
  if (path.startsWith('src/main/antitamper/')) return false
  return true
}

// ---------------------------------------------------------------------------
// String sealing
// ---------------------------------------------------------------------------

/** Per-file key: HMAC-SHA256(master, domain || path). */
export function deriveFileKey(masterKey: Uint8Array, relativePath: string): Uint8Array {
  if (!(masterKey instanceof Uint8Array) || masterKey.length < 16) {
    throw new SelfImpulseError('INVALID_INPUT', 'string-sealing master key must be at least 16 bytes')
  }
  return hmacSha256(masterKey, utf8(`${STRING_KEY_DOMAIN}:${relativePath.replace(/\\/g, '/')}`))
}

/**
 * Seals one string literal: AES-256-GCM under the file key, random IV.
 * Encoding is `enc1:` + base64(iv || authTag || ciphertext).
 */
export function encryptStringLiteral(plaintext: string, key: Uint8Array): string {
  if (typeof plaintext !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'string literal must be a string')
  }
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new SelfImpulseError('INVALID_INPUT', 'string-sealing key must be 32 bytes')
  }
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(utf8(STRING_SEAL_AAD))
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const payload = Buffer.concat([iv, tag, ciphertext])
  return SEALED_STRING_PREFIX + payload.toString('base64')
}

/** Opens a sealed string; a wrong key or a tampered payload throws. */
export function decryptStringLiteral(sealed: string, key: Uint8Array): string {
  if (typeof sealed !== 'string' || !sealed.startsWith(SEALED_STRING_PREFIX)) {
    throw new SelfImpulseError('INVALID_INPUT', 'not a sealed string literal')
  }
  if (!(key instanceof Uint8Array) || key.length !== 32) {
    throw new SelfImpulseError('INVALID_INPUT', 'string-sealing key must be 32 bytes')
  }
  let payload: Buffer
  try {
    payload = Buffer.from(sealed.slice(SEALED_STRING_PREFIX.length), 'base64')
  } catch {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'sealed string is not valid base64')
  }
  if (payload.length < 12 + 16) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'sealed string is truncated')
  }
  const iv = payload.subarray(0, 12)
  const tag = payload.subarray(12, 28)
  const ciphertext = payload.subarray(28)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(utf8(STRING_SEAL_AAD))
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return utf8Strict(new Uint8Array(plaintext))
  } catch (cause) {
    throw new SelfImpulseError('SIGNATURE_INVALID', 'sealed string failed authentication', { cause })
  }
}

/**
 * Source of the runtime decoder module the build injects into the main bundle.
 * The key is passed in by the caller (it has to ship with the bundle for the
 * decoder to work - this is friction against static reading, not secrecy).
 */
export function generateDecoderSource(opts: { functionName?: string } = {}): string {
  const functionName = opts.functionName ?? 'decodeSealedString'
  return `/**
 * Generated by the SelfImpulse build - sealed string decoder.
 * Do not edit: rebuild instead. The key is injected by the bundler constant.
 */
import { createDecipheriv } from 'node:crypto'

const AAD = Buffer.from('${STRING_SEAL_AAD}', 'utf8')
const PREFIX = '${SEALED_STRING_PREFIX}'

export function ${functionName}(sealed: string, keyHex: string): string {
  if (!sealed.startsWith(PREFIX)) throw new Error('not a sealed string')
  const payload = Buffer.from(sealed.slice(PREFIX.length), 'base64')
  if (payload.length < 28) throw new Error('sealed string truncated')
  const iv = payload.subarray(0, 12)
  const tag = payload.subarray(12, 28)
  const ciphertext = payload.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv)
  decipher.setAAD(AAD)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}
`
}

// ---------------------------------------------------------------------------
// Structural fingerprint + syntax gate
// ---------------------------------------------------------------------------

/**
 * Fingerprint of a source file with comments removed and whitespace collapsed.
 * Used to assert that a transform changed only the expected surface: two files
 * with equal fingerprints tokenize to the same structure.
 */
export function structuralFingerprint(source: string): string {
  return sha256Hex(utf8(stripCommentsAndCollapse(source)))
}

/** Convenience predicate over `structuralFingerprint`. */
export function structuralFingerprintMatches(source: string, expected: string): boolean {
  return structuralFingerprint(source) === expected
}

function stripCommentsAndCollapse(source: string): string {
  let out = ''
  let i = 0
  let quote: '"' | "'" | '`' | null = null
  while (i < source.length) {
    const ch = source[i] as string
    const next = source[i + 1]
    if (quote !== null) {
      out += ch
      if (ch === '\\') {
        if (next !== undefined) {
          out += next
          i += 2
          continue
        }
      } else if (ch === quote) {
        quote = null
      }
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      out += ch
      i++
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (/\s/.test(ch)) {
      if (!out.endsWith(' ')) out += ' '
      i++
      continue
    }
    out += ch
    i++
  }
  return out.trim()
}

export interface SyntaxGateResult {
  readonly ok: boolean
  readonly problems: readonly string[]
}

/**
 * Cheap pre-transform gate: strings, comments and bracket balance must survive
 * the edit. It is intentionally not a parser - the authoritative gate is a
 * typecheck of the transformed output - but it catches the class of mistake a
 * string rewrite makes (an unbalanced quote or a bracket left inside a
 * comment) before anything is written to disk.
 */
export function syntaxGate(source: string): SyntaxGateResult {
  const problems: string[] = []
  const stack: string[] = []
  const closers: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
  let quote: '"' | "'" | '`' | null = null
  let line = 1
  let i = 0
  while (i < source.length) {
    const ch = source[i] as string
    const next = source[i + 1]
    if (ch === '\n') line++
    if (quote !== null) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i++
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++
        i++
      }
      if (i >= source.length) problems.push('unterminated block comment')
      i += 2
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      i++
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(ch)
      i++
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = stack.pop()
      if (open !== closers[ch]) problems.push(`unbalanced ${ch} at line ${line}`)
      i++
      continue
    }
    i++
  }
  if (quote !== null) problems.push(`unterminated string literal (${quote})`)
  if (stack.length > 0) problems.push(`unclosed ${stack.join('')}`)
  return { ok: problems.length === 0, problems }
}

// ---------------------------------------------------------------------------
// Control-flow flattening - eligibility only
// ---------------------------------------------------------------------------

export interface CfgEligibility {
  readonly eligible: boolean
  readonly reason: string
}

/**
 * Whether a function body of `statementCount` statements is worth flattening.
 * Too small is noise, too large makes the dispatcher unreadable and slow; the
 * middle band is where the transform pays for itself.
 */
export function checkCfgEligibility(statementCount: number): CfgEligibility {
  if (!Number.isSafeInteger(statementCount) || statementCount < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'statement count must be a non-negative integer')
  }
  if (statementCount < CFG_MIN_STATEMENTS) {
    return { eligible: false, reason: `only ${statementCount} statement(s): below ${CFG_MIN_STATEMENTS}` }
  }
  if (statementCount > CFG_MAX_STATEMENTS) {
    return { eligible: false, reason: `${statementCount} statement(s): above ${CFG_MAX_STATEMENTS}` }
  }
  return { eligible: true, reason: `${statementCount} statement(s): inside the flattening band` }
}

export interface SkippedTransform {
  readonly transform: string
  readonly reason: string
  readonly approach: string
}

/** What was not implemented, why, and how it would be done with existing tools. */
export function describeSkippedTransforms(): readonly SkippedTransform[] {
  return [
    {
      transform: 'control-flow flattening',
      reason:
        'Needs a real AST rewrite; no AST transform library is a dependency of this project, and a regex rewrite of control flow would silently change semantics.',
      approach:
        'Use the TypeScript compiler API (already a devDependency) in a build script: parse with ts.createSourceFile, collect each function body into basic blocks, emit a while/switch dispatcher over a state variable, then print with ts.createPrinter and gate the result on tsc --noEmit plus the structural fingerprint here.'
    },
    {
      transform: 'identifier renaming',
      reason:
        'The TypeScript compiler API can rename symbols, but the app bundles are minified already; a second rename pass adds risk without measurable protection.',
      approach: 'Leave it to the bundler minifier, which renames with full scope information.'
    }
  ]
}
