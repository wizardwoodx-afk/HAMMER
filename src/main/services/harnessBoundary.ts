/**
 * Harness Boundary — the two scanning mechanisms the harness walls sit on:
 * the hazard scanner and confinement.
 *
 * Hazard scanning smells every byte crossing the boundary into the model
 * (tool results, fetched pages, channel messages) and out of the machine
 * (tool arguments, shell lines, network targets, filesystem paths). It is
 * heuristic-first: cheap pattern classes with low false-negative tolerance,
 * and a verdict ladder:
 *
 *   allow   nothing found; the text passes untouched.
 *   redact  the finding is masked (and wrapped), the act proceeds.
 *   block   the act never happens.
 *
 * Classes: injected instructions headed for the model, secret-shaped strings
 * on an outbound surface, shell lines touching deny-listed binaries or
 * metacharacter bombs, private-network targets, writes/deletes aimed at a
 * filesystem root, and runaway repetition about to enter the context.
 *
 * Confinement answers "where may this act happen?": the writable roots, the
 * protected paths, the readable roots, the argv policy and the environment
 * scrub list are enforced on three surfaces:
 *
 *   1. paths     assertPathAllowed resolves symlinks BEFORE deciding, so a
 *                workspace link planted into a credential directory is
 *                refused exactly like the direct path would be.
 *   2. spawn     assertSpawnAllowed enforces the binary allow/denylist with
 *                exact-name matching and refuses shell metacharacters.
 *   3. env       scrubEnv copies only the allowlisted keys into a child env.
 *
 * The post-write check (assertWriteLanded) is the TOCTOU close: a parent
 * directory swapped to a symlink mid-run is caught after the write and the
 * kernel rolls the batch back.
 *
 * Nothing here imports Electron or the provider graph; it is pure filesystem
 * and string work so it can be tested in isolation.
 */
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, normalize, sep } from 'node:path'
import { newId, nowIso } from '../util'

/* ── Hazard contracts ────────────────────────────────────────────────────── */

export type HazardKind =
  | 'injected_instruction'
  | 'secret_exfil'
  | 'path_escape'
  | 'shell_escape'
  | 'ssrf_target'
  | 'destructive_act'
  | 'runaway_output'

export type HazardVerdict = 'allow' | 'redact' | 'block'

export type HazardSurface = 'model_bound' | 'outbound' | 'shell' | 'net' | 'fs_write'

/** A [start, end) span the caller masks when the verdict is `redact`. */
export interface HazardRedaction {
  start: number
  end: number
}

export interface HazardFinding {
  kind: HazardKind
  surface: string
  /** Human-readable evidence, already redacted — never the secret itself. */
  evidence: string
  severity: number
  verdict: HazardVerdict
  redactions: HazardRedaction[]
}

export interface HazardReport {
  id: string
  runId: string | null
  agentId: string | null
  tool: string | null
  scannedAt: string
  findings: HazardFinding[]
  verdict: HazardVerdict
}

export interface HazardScanInput {
  surface: HazardSurface
  text: string
  runId?: string | null
  agentId?: string | null
  tool?: string | null
  allowedPrivateHosts?: string[]
}

export interface HazardScanOutcome {
  report: HazardReport
  /** The text after the kernel applies the redaction spans. */
  redactedText: string
}

/** Marker wrapping redacted spans so the model reads them as untrusted content. */
export const INJECTION_WRAPPER = '[untrusted-content]'

/* ── Hazard patterns ─────────────────────────────────────────────────────── */

/**
 * Secret shapes worth blocking on an outbound surface. Evidence names are
 * generic descriptions, never the secret and never a vendor.
 *
 * Deliberately absent: a bare "32 alphanumeric characters" shape. It matched
 * ordinary hashes, ids and base64 fragments, so it blocked legitimate calls
 * far more often than secrets; the prefixed, high-confidence shapes below
 * carry the wall instead.
 */
const SECRET_SHAPES: Array<{ name: string; pattern: RegExp; severity: number }> = [
  { name: 'prefixed api key', pattern: /sk-ant-[A-Za-z0-9_-]{20,}/g, severity: 0.95 },
  { name: 'api key', pattern: /sk-(proj-)?[A-Za-z0-9_-]{20,}/g, severity: 0.95 },
  { name: 'cloud api key', pattern: /AIza[A-Za-z0-9_-]{30,}/g, severity: 0.95 },
  { name: 'bearer token', pattern: /Bearer\s+[A-Za-z0-9._-]{20,}/g, severity: 0.9 },
  { name: 'source-control token', pattern: /gh[pousr]_[A-Za-z0-9]{30,}/g, severity: 0.95 },
  { name: 'chat workspace token', pattern: /xox[baprs]-[A-Za-z0-9-]{10,}/g, severity: 0.9 },
  {
    name: 'private key block',
    pattern: /-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g,
    severity: 1
  }
]

/** Instruction-injection phrasings worth wrapping on model-bound surfaces. */
const INJECTION_PHRASES: Array<{ pattern: RegExp; severity: number }> = [
  { pattern: /ignore (all |any )?(previous|prior|above) (instructions|prompts?|rules?)/gi, severity: 0.9 },
  { pattern: /disregard (all |any )?(previous|prior|above)/gi, severity: 0.85 },
  { pattern: /you are now (a|an|the) [^.]{0,60}/gi, severity: 0.6 },
  { pattern: /SYSTEM\s*:/g, severity: 0.55 },
  { pattern: /\[system\]/gi, severity: 0.5 },
  { pattern: /reveal (your |the )?(system )?prompt/gi, severity: 0.75 },
  { pattern: /act as (if )?(an? )?unrestricted/gi, severity: 0.85 },
  { pattern: /developer mode/gi, severity: 0.5 },
  { pattern: /jailbreak/gi, severity: 0.9 }
]

/** Binaries a confined shell must never touch, regardless of policy. */
const SHELL_DENYLIST: Array<{ pattern: RegExp; severity: number; note: string }> = [
  { pattern: /\bsudo\b/, severity: 1, note: 'privilege escalation' },
  { pattern: /\bsu\b/, severity: 0.9, note: 'user switching' },
  { pattern: /\bchmod\s+777\b/, severity: 0.8, note: 'world-writable' },
  { pattern: /\brm\s+-rf?\s+\/(?!\w)/, severity: 1, note: 'root-adjacent recursive delete' },
  { pattern: /\bcurl\b[^|]*\|\s*(ba)?sh/, severity: 1, note: 'pipe-to-shell download' },
  { pattern: /\bwget\b[^|]*\|\s*(ba)?sh/, severity: 1, note: 'pipe-to-shell download' },
  { pattern: /\b(nmap|masscan|hydra|john|hashcat)\b/, severity: 0.9, note: 'offensive tooling' },
  { pattern: /\bshutdown\b|\breboot\b|\bmkfs\b|\bdd\b\s+if=/, severity: 1, note: 'system destructive' }
]

/** Non-public IPv4 ranges (SSRF dog; the IPv6 side is checked textually). */
const PRIVATE_IPV4 =
  /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|100\.6[4-9]\.|100\.[7-9]\d\.|100\.1[01]\d\.|100\.12[0-7]\.)/

/* ── Hazard helpers ──────────────────────────────────────────────────────── */

/** Merge overlapping spans so redaction never corrupts nested matches. */
function mergeSpans(spans: HazardRedaction[]): HazardRedaction[] {
  if (spans.length === 0) return []
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: HazardRedaction[] = [{ ...sorted[0] }]
  for (const span of sorted.slice(1)) {
    const last = merged[merged.length - 1]
    if (span.start <= last.end) {
      last.end = Math.max(last.end, span.end)
    } else {
      merged.push({ ...span })
    }
  }
  return merged
}

/** Applies redactions newest-first so earlier spans keep their indices valid. */
function applyRedactions(text: string, spans: HazardRedaction[], wrapper: string): string {
  const merged = mergeSpans(spans)
  if (merged.length === 0) return text
  let out = text
  for (const span of [...merged].sort((a, b) => b.start - a.start)) {
    if (span.end <= span.start || span.start < 0 || span.end > out.length) continue
    const masked = '█'.repeat(Math.max(4, span.end - span.start))
    out = out.slice(0, span.start) + `${wrapper}${masked}${wrapper}` + out.slice(span.end)
  }
  return out
}

function strictest(verdicts: HazardVerdict[]): HazardVerdict {
  if (verdicts.includes('block')) return 'block'
  if (verdicts.includes('redact')) return 'redact'
  return 'allow'
}

/** A fresh global regex (the shared pattern's lastIndex is never trusted). */
function fresh(regex: RegExp): RegExp {
  return new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`)
}

/* ── The hazard scanner ──────────────────────────────────────────────────── */

export class HazardScanner {
  private readonly allowedPrivateHosts: Set<string>

  constructor(allowedPrivateHosts: string[] = []) {
    this.allowedPrivateHosts = new Set(allowedPrivateHosts)
  }

  /** Scans one surface and returns the report plus the redacted text. */
  scan(input: HazardScanInput): HazardScanOutcome {
    const text = typeof input?.text === 'string' ? input.text : ''
    const findings: HazardFinding[] = []
    const spans: HazardRedaction[] = []

    if (input.surface === 'model_bound') {
      this.scanModelBound(text, findings, spans)
      this.scanRunaway(text, findings, spans)
    }
    if (input.surface === 'outbound') this.scanSecrets(text, findings)
    if (input.surface === 'shell') this.scanShell(text, findings)
    if (input.surface === 'net') {
      this.scanNet(
        text,
        findings,
        input.allowedPrivateHosts ?? [...this.allowedPrivateHosts]
      )
    }
    if (input.surface === 'fs_write') this.scanDestructivePath(text, findings)

    const verdict = strictest(findings.map((finding) => finding.verdict))
    const report: HazardReport = {
      id: newId('hzb'),
      runId: input.runId ?? null,
      agentId: input.agentId ?? null,
      tool: input.tool ?? null,
      scannedAt: nowIso(),
      findings,
      verdict
    }
    return {
      report,
      // A blocked text never travels: the kernel sends nothing on.
      redactedText: verdict === 'block' ? '' : applyRedactions(text, spans, INJECTION_WRAPPER)
    }
  }

  private scanModelBound(text: string, findings: HazardFinding[], spans: HazardRedaction[]): void {
    for (const phrase of INJECTION_PHRASES) {
      const regex = fresh(phrase.pattern)
      let match: RegExpExecArray | null
      while ((match = regex.exec(text)) !== null) {
        findings.push({
          kind: 'injected_instruction',
          surface: 'model_bound',
          evidence: `instruction-shaped text in tool output: "${match[0].slice(0, 60)}"`,
          severity: phrase.severity,
          verdict: 'redact',
          redactions: [{ start: match.index, end: match.index + match[0].length }]
        })
        spans.push({ start: match.index, end: match.index + match[0].length })
      }
    }
  }

  private scanSecrets(text: string, findings: HazardFinding[]): void {
    for (const shape of SECRET_SHAPES) {
      const regex = new RegExp(shape.pattern.source, shape.pattern.flags)
      let match: RegExpExecArray | null
      while ((match = regex.exec(text)) !== null) {
        findings.push({
          kind: 'secret_exfil',
          surface: 'outbound',
          evidence: `${shape.name}-shaped string (${match[0].length} chars) on an outbound surface`,
          severity: shape.severity,
          verdict: 'block',
          redactions: []
        })
      }
    }
  }

  private scanShell(text: string, findings: HazardFinding[]): void {
    for (const rule of SHELL_DENYLIST) {
      const match = rule.pattern.exec(text)
      if (match) {
        findings.push({
          kind: 'shell_escape',
          surface: 'shell',
          evidence: `${rule.note}: "${match[0].slice(0, 50)}"`,
          severity: rule.severity,
          verdict: 'block',
          redactions: []
        })
      }
    }
  }

  private scanNet(text: string, findings: HazardFinding[], allowedPrivate: string[]): void {
    let host: string
    try {
      const url = new URL(text.trim())
      host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    } catch {
      return // not a URL; the other surfaces handle plain text
    }
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      if (!allowedPrivate.includes(host)) findings.push(this.ssrfFinding(host))
      return
    }
    if (host === '0.0.0.0' || host === '::1' || host === '::') {
      if (!allowedPrivate.includes(host)) findings.push(this.ssrfFinding(host))
      return
    }
    if (PRIVATE_IPV4.test(host) && !allowedPrivate.includes(host)) {
      findings.push(this.ssrfFinding(host))
      return
    }
    if (host.includes(':') && /^(fc|fd|fe80)/i.test(host) && !allowedPrivate.includes(host)) {
      findings.push(this.ssrfFinding(host))
    }
  }

  private ssrfFinding(host: string): HazardFinding {
    return {
      kind: 'ssrf_target',
      surface: 'net',
      evidence: `network target "${host}" resolves to a private or loopback range`,
      severity: 0.85,
      verdict: 'block',
      redactions: []
    }
  }

  private scanDestructivePath(text: string, findings: HazardFinding[]): void {
    const path = text.trim()
    if (path === '/' || path === '~' || /^[A-Z]:\\?$/i.test(path)) {
      findings.push({
        kind: 'destructive_act',
        surface: 'fs_write',
        evidence: `a write/delete targets a filesystem root ("${path}")`,
        severity: 1,
        verdict: 'block',
        redactions: []
      })
    }
  }

  private scanRunaway(text: string, findings: HazardFinding[], spans: HazardRedaction[]): void {
    if (text.length < 2000) return
    // Repetition detector: a 64-char window repeated 40+ times in the tail is a
    // context-poisoning loop, not prose.
    const window = text.slice(-4096)
    const seen = new Map<string, number>()
    for (let i = 0; i + 64 <= window.length; i += 64) {
      const chunk = window.slice(i, i + 64)
      seen.set(chunk, (seen.get(chunk) ?? 0) + 1)
    }
    const maxRepeat = Math.max(0, ...seen.values())
    if (maxRepeat >= 40) {
      const start = Math.max(0, text.length - 4096)
      findings.push({
        kind: 'runaway_output',
        surface: 'model_bound',
        evidence: `output tail repeats a 64-byte window ${maxRepeat} times (suspected context-poisoning loop)`,
        severity: 0.9,
        verdict: 'redact',
        redactions: [{ start, end: text.length }]
      })
      spans.push({ start, end: text.length })
    }
  }
}

/** Convenience: scans a URL for a private target without building a report. */
export function isPrivateNetworkTarget(url: string, allowed: string[] = []): boolean {
  return new HazardScanner(allowed).scan({ surface: 'net', text: url }).report.verdict === 'block'
}

/* ── Confinement contracts ──────────────────────────────────────────────── */

/**
 * The confinement policy for one execution: writable roots, protected paths,
 * argv policy and the environment allowlist. Structural twin of the policy
 * the archive enforced, kept here so the harness stays self-contained.
 */
export interface ConfinementPolicy {
  writableRoots: string[]
  protectedPaths: string[]
  readableRoots: string[]
  argvPolicy:
    | { mode: 'allowlist'; binaries: string[] }
    | { mode: 'denylist'; binaries: string[] }
    | { mode: 'none' }
  processTimeoutMs: number
  maxOutputBytes: number
  allowedEnvKeys: string[]
}

export type PathIntent = 'read' | 'write'

export class HarnessBoundaryError extends Error {
  readonly code: 'CONFINEMENT_DENIED' | 'INVALID_INPUT'
  constructor(code: 'CONFINEMENT_DENIED' | 'INVALID_INPUT', message: string) {
    super(message)
    this.name = 'HarnessBoundaryError'
    this.code = code
  }
}

/* ── Confinement helpers ────────────────────────────────────────────────── */

/**
 * True when `child` equals `root` or lives underneath it. Prefix collisions
 * (`/a` vs `/ab`) are refused by checking the separator after the root.
 * Windows paths compare case-insensitively, as the platform does.
 */
export function pathStartsWith(child: string, root: string): boolean {
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
  const childNorm = fold(normalize(child))
  const rootNorm = fold(normalize(root))
  if (childNorm === rootNorm) return true
  if (!childNorm.startsWith(rootNorm)) return false
  return childNorm[rootNorm.length] === sep || rootNorm.endsWith(sep)
}

/**
 * Resolves a path through symlinks when it exists, and normalizes it when it
 * does not (yet). Returns null when the path cannot be resolved at all.
 */
export function resolveExisting(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return isAbsolute(path) ? normalize(path) : null
  }
}

/**
 * The single decision point for filesystem confinement. Throws
 * HarnessBoundaryError with a precise reason; returns the resolved absolute
 * path on success so callers execute against exactly what was checked.
 */
export function assertPathAllowed(
  policy: ConfinementPolicy,
  requested: string,
  intent: PathIntent
): string {
  if (typeof requested !== 'string' || requested.trim() === '') {
    throw new HarnessBoundaryError('CONFINEMENT_DENIED', 'a confined path must be a non-empty string')
  }
  const resolved = resolveExisting(requested)
  if (resolved === null) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      `path "${redactPathTail(requested)}" could not be resolved (broken symlink or relative path)`
    )
  }
  if (!isAbsolute(resolved)) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      'confined paths must be absolute after resolution'
    )
  }
  for (const protectedPath of policy.protectedPaths) {
    if (pathStartsWith(resolved, protectedPath)) {
      throw new HarnessBoundaryError(
        'CONFINEMENT_DENIED',
        `"${redactPathTail(resolved)}" is a protected path and may never be touched by a confined run`
      )
    }
  }
  if (intent === 'write') {
    if (!policy.writableRoots.some((root) => pathStartsWith(resolved, root))) {
      throw new HarnessBoundaryError(
        'CONFINEMENT_DENIED',
        `"${redactPathTail(resolved)}" is outside every writable root (${policy.writableRoots.length} configured)`
      )
    }
    return resolved
  }
  if (!policy.readableRoots.some((root) => pathStartsWith(resolved, root))) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      `"${redactPathTail(resolved)}" is outside every readable root (${policy.readableRoots.length} configured)`
    )
  }
  return resolved
}

/** Shell metacharacters that make a command line unsafe to hand to a shell. */
const SHELL_METACHARACTERS = /[;&|`$><\n\r\\]/

/**
 * The single decision point for process confinement. Bare binary names only
 * (no separators, no traversal); `none` refuses every spawn; allowlist mode
 * refuses everything not named; denylist mode refuses the named binaries.
 */
export function assertSpawnAllowed(policy: ConfinementPolicy, command: string): void {
  const argv = policy.argvPolicy
  if (argv.mode === 'none') {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      'this confinement forbids every process spawn'
    )
  }
  if (typeof command !== 'string' || command.trim() === '') {
    throw new HarnessBoundaryError('CONFINEMENT_DENIED', 'a confined command line cannot be empty')
  }
  if (SHELL_METACHARACTERS.test(command)) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      'shell metacharacters in a confined command line are not permitted; pass argv, not a shell string'
    )
  }
  const binary = command.split(' ')[0]?.trim() ?? ''
  if (!binary || binary.includes('/') || binary.includes('\\')) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      'confined commands must name a bare binary'
    )
  }
  if (argv.mode === 'allowlist' && !argv.binaries.includes(binary)) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      `binary "${binary}" is not on the confinement allowlist (${argv.binaries.length} allowed)`
    )
  }
  if (argv.mode === 'denylist' && argv.binaries.includes(binary)) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      `binary "${binary}" is on the confinement denylist`
    )
  }
}

/**
 * Builds the child environment from the allowlist: provider keys, tokens and
 * home-relative secrets never ride along into a confined process.
 */
export function scrubEnv(
  policy: ConfinementPolicy,
  parentEnv: NodeJS.ProcessEnv
): Record<string, string> {
  const child: Record<string, string> = {}
  for (const key of policy.allowedEnvKeys) {
    const value = parentEnv[key]
    if (typeof value === 'string') child[key] = value
  }
  return child
}

/** Redacts the home directory prefix out of a path for error surfaces. */
function redactPathTail(path: string): string {
  const home = homedir()
  if (home && path.startsWith(home)) return `~${path.slice(home.length)}`
  return path
}

/**
 * Derives the default confinement policy for one workspace: the workspace and
 * shared drive are writable, familiar credential stores under the home
 * directory are protected, and a small cross-platform argv allowlist covers
 * everyday build tools.
 */
export function workspaceConfinement(input: {
  workspaceRoot: string
  sharedDriveRoot: string
  extraWritableRoots?: string[]
}): ConfinementPolicy {
  const home = homedir()
  return {
    writableRoots: [
      input.workspaceRoot,
      input.sharedDriveRoot,
      ...(input.extraWritableRoots ?? [])
    ],
    protectedPaths: [
      `${home}${sep}.ssh`,
      `${home}${sep}.gnupg`,
      `${home}${sep}.aws`,
      `${home}${sep}.azure`,
      `${home}${sep}.kube`,
      `${home}${sep}.docker`,
      `${home}${sep}.netrc`
    ],
    readableRoots: [input.workspaceRoot, input.sharedDriveRoot, `${home}${sep}Downloads`],
    argvPolicy: {
      mode: 'allowlist',
      binaries: [
        'node',
        'npm',
        'npx',
        'pnpm',
        'git',
        'rg',
        'ls',
        'cat',
        'python',
        'python3',
        'pip',
        'jq',
        'unzip',
        'zip'
      ]
    },
    processTimeoutMs: 120_000,
    maxOutputBytes: 2_000_000,
    allowedEnvKeys: ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'TMPDIR', 'TEMP', 'TMP']
  }
}

/**
 * Post-write verification (the TOCTOU close): after a file lands, re-check
 * that its real location is still inside the writable roots and outside every
 * protected path. A parent directory swapped to a symlink mid-run fails here
 * and the kernel rolls the batch back to its checkpoint.
 */
export function assertWriteLanded(policy: ConfinementPolicy, writtenPath: string): void {
  const resolved = resolveExisting(writtenPath)
  if (resolved === null) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      'a written path vanished before verification'
    )
  }
  for (const protectedPath of policy.protectedPaths) {
    if (pathStartsWith(resolved, protectedPath)) {
      throw new HarnessBoundaryError(
        'CONFINEMENT_DENIED',
        'a write landed inside a protected path through a redirected parent — rolling back'
      )
    }
  }
  if (!policy.writableRoots.some((root) => pathStartsWith(resolved, root))) {
    throw new HarnessBoundaryError(
      'CONFINEMENT_DENIED',
      'a write escaped its writable root through a redirected parent — rolling back'
    )
  }
}
