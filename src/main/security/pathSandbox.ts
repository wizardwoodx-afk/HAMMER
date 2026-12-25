/**
 * SelfImpulse — virtual path sandbox.
 *
 * A pure, filesystem-free containment check for path strings that arrive from
 * untrusted sources (attachment names, archive entries, connector downloads,
 * tool arguments) before anything touches disk. It complements the
 * filesystem-aware `resolveSafePath` in `src/main/security.ts`: this module
 * decides whether a *name* is structurally safe and where it would land
 * inside the sandbox, while the resolver decides whether the *real* path is
 * inside its granted roots.
 *
 * Layers, in order:
 *
 * 1. iterative percent-decoding (bounded passes) so `%2e%2e%2f` and
 *    `..%252f` are judged as the traversal they mean;
 * 2. structural refusals: NUL, Windows drive letters, UNC prefixes, absolute
 *    inputs (unless the policy allows them), reserved device names;
 * 3. real segment normalization against the virtual root with explicit
 *    escape detection (no string-replacement shortcuts);
 * 4. virtual symlink resolution with a loop bound; a symlink target may not
 *    leave the root;
 * 5. optional extension allowlist on the final segment.
 *
 * `checkSandboxPath` returns a structured verdict; `resolveSandboxPath`
 * throws the typed `CONFINEMENT_DENIED` error on refusal and returns the
 * normalized sandbox path otherwise.
 */

import { SelfImpulseError } from '@shared/contracts'

export type SandboxPathReason =
  | 'invalid-input'
  | 'too-long'
  | 'malformed-encoding'
  | 'nul-byte'
  | 'absolute-path'
  | 'unc-path'
  | 'drive-letter'
  | 'reserved-device'
  | 'ambiguous-segment'
  | 'escapes-root'
  | 'symlink-escape'
  | 'symlink-loop'
  | 'extension-not-allowed'

export interface SandboxPathPolicy {
  /** Virtual sandbox root, e.g. `/sandbox` (normalized itself). */
  readonly root: string
  /** Allowed final extensions, lowercase without the dot (empty = any). */
  readonly allowedExtensions?: readonly string[]
  /** Virtual symlink table: absolute sandbox path → sandbox path. */
  readonly symlinks?: Readonly<Record<string, string>>
  /** Maximum decode passes (default 3). */
  readonly maxDecodePasses?: number
  /** Refuse absolute inputs outright (default true). */
  readonly rejectAbsolute?: boolean
  /** Hard length cap (default 4096). */
  readonly maxLength?: number
}

export interface SandboxPathVerdict {
  readonly allowed: boolean
  readonly reasons: readonly SandboxPathReason[]
  /** Normalized absolute sandbox path when allowed, else null. */
  readonly normalized: string | null
}

const DEFAULT_MAX_LENGTH = 4096

export interface DecodeOutcome {
  readonly decoded: string
  readonly passes: number
  readonly failed: boolean
}

/**
 * One decode pass over a string: every run of `%XX` escapes is decoded as
 * UTF-8. A run that is not valid UTF-8 (overlong forms like `%c0%af`,
 * truncated multi-byte sequences) is left verbatim and reported as
 * `invalidEscape`; a `%` that does not start a hex escape is a literal
 * percent, which is how ordinary file names such as `100% done` survive.
 */
function decodeOnce(input: string): { out: string; changed: boolean; invalidEscape: boolean } {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let out = ''
  let invalidEscape = false
  let i = 0
  while (i < input.length) {
    if (input[i] !== '%') {
      out += input[i]
      i++
      continue
    }
    const bytes: number[] = []
    let j = i
    while (j + 3 <= input.length && input[j] === '%' && /^[0-9a-fA-F]{2}$/.test(input.slice(j + 1, j + 3))) {
      bytes.push(parseInt(input.slice(j + 1, j + 3), 16))
      j += 3
    }
    if (bytes.length === 0) {
      out += '%'
      i++
      continue
    }
    try {
      out += decoder.decode(new Uint8Array(bytes))
    } catch {
      invalidEscape = true
      out += input.slice(i, j)
    }
    i = j
  }
  return { out, changed: out !== input, invalidEscape }
}

/**
 * Decode percent-encoding repeatedly until stable (bounded passes).
 * `failed` reports an escape that decoded to invalid UTF-8 (the ambiguity
 * attackers exploit), not a mere literal percent sign.
 */
export function decodeLayered(raw: string, maxPasses = 3): DecodeOutcome {
  let decoded = raw
  let passes = 0
  let failed = false
  for (let i = 0; i < maxPasses; i++) {
    if (!decoded.includes('%')) break
    const pass = decodeOnce(decoded)
    if (pass.invalidEscape) failed = true
    if (!pass.changed) break
    decoded = pass.out
    passes++
  }
  return { decoded, passes, failed }
}

export interface NormalizedSegments {
  readonly segments: readonly string[]
  readonly escaped: boolean
  readonly traversals: number
  /** A segment was ambiguous after Windows trailing-dot/space folding. */
  readonly ambiguous: boolean
}

/**
 * Resolve `.`/`..` segments of `input` into a stack. Traversal above the
 * (empty) base marks `escaped`. Windows semantics are respected: trailing
 * dots and spaces are stripped from names, and variants like `...` or `.. `
 * count as traversal rather than as harmless names.
 */
export function normalizeSegments(input: string): NormalizedSegments {
  const stack: string[] = []
  let escaped = false
  let traversals = 0
  for (const raw of input.replace(/\\/g, '/').split('/')) {
    if (raw === '' || raw === '.') continue
    const stripped = raw.replace(/[. ]+$/, '')
    const isTraversal = raw === '..' || stripped === '..' || /^\.\.[. ]+$/.test(raw)
    if (isTraversal) {
      traversals++
      if (stack.length === 0) escaped = true
      else stack.pop()
      continue
    }
    if (stripped.length === 0) {
      // Only dots/spaces left: Windows would fold it to nothing, so the path
      // means something different on disk than in the string. Fail closed.
      return { segments: [], escaped: true, traversals, ambiguous: true }
    }
    stack.push(stripped)
  }
  return { segments: stack, escaped, traversals, ambiguous: false }
}

const RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

function rootSegments(root: string): string[] {
  return root
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.')
}

function extensionOf(segment: string): string | null {
  const dot = segment.lastIndexOf('.')
  if (dot <= 0 || dot === segment.length - 1) return null
  const extension = segment.slice(dot + 1).toLowerCase()
  return extension.length > 16 ? null : extension
}

interface SymlinkResolution {
  readonly segments: readonly string[]
  readonly escaped: boolean
  readonly looped: boolean
}

/**
 * Resolve a normalized segment list through the virtual symlink table by
 * longest-ancestor prefix. Absolute targets must sit inside the root;
 * relative targets are normalized and re-checked. Bounded to 8 expansions.
 */
function resolveSymlinks(
  root: readonly string[],
  start: readonly string[],
  symlinks: Readonly<Record<string, string>>
): SymlinkResolution {
  const rootPrefix = '/' + root.join('/')
  let segments = [...start]
  for (let guard = 0; guard < 8; guard++) {
    let expanded = false
    for (let depth = segments.length; depth >= 1; depth--) {
      const key = '/' + [...root, ...segments.slice(0, depth)].join('/')
      const target = symlinks[key]
      if (target === undefined) continue
      let targetRelative: string
      if (target.startsWith('/') || /^[a-zA-Z]:/.test(target) || target.startsWith('\\')) {
        const normalizedTarget = target.replace(/\\/g, '/')
        if (normalizedTarget !== rootPrefix && !normalizedTarget.startsWith(rootPrefix + '/')) {
          return { segments, escaped: true, looped: false }
        }
        targetRelative = normalizedTarget.slice(rootPrefix.length)
      } else {
        targetRelative = target
      }
      const resolvedTarget = normalizeSegments(targetRelative)
      if (resolvedTarget.escaped) return { segments, escaped: true, looped: false }
      segments = [...resolvedTarget.segments, ...segments.slice(depth)]
      expanded = true
      break
    }
    if (!expanded) return { segments, escaped: false, looped: false }
  }
  return { segments, escaped: false, looped: true }
}

/**
 * Structural containment check for one untrusted path string.
 *
 * Never throws for hostile input: every refusal is a reason in the verdict.
 * Only a non-string input or a malformed policy is a programmer error.
 */
export function checkSandboxPath(input: string, policy: SandboxPathPolicy): SandboxPathVerdict {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'checkSandboxPath: input must be a string')
  }
  if (typeof policy?.root !== 'string' || policy.root.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'checkSandboxPath: policy.root is required')
  }
  const maxLength = policy.maxLength ?? DEFAULT_MAX_LENGTH
  const rejectAbsolute = policy.rejectAbsolute ?? true
  const deny = (reasons: SandboxPathReason[]): SandboxPathVerdict => ({ allowed: false, reasons, normalized: null })

  if (input.length === 0) return deny(['invalid-input'])
  if (input.length > maxLength) return deny(['too-long'])

  const decoded = decodeLayered(input, policy.maxDecodePasses ?? 3)
  if (decoded.failed) return deny(['malformed-encoding'])
  const path = decoded.decoded

  if (input.includes('\u0000') || path.includes('\u0000') || /%00/i.test(input)) return deny(['nul-byte'])

  const trimmed = path.trim()
  if (/^[a-zA-Z]:/.test(trimmed) || /^[a-zA-Z]:/.test(input.trim())) return deny(['drive-letter'])
  const looksUnc = /^[/\\]{2}/.test(trimmed) || /^[/\\]{2}/.test(input.trim())
  const isAbsolute = trimmed.startsWith('/')
  if (looksUnc) {
    // A UNC path is absolute by nature; allowing absolute inputs does not
    // make a network share acceptable.
    return deny(['unc-path'])
  }
  if (isAbsolute && rejectAbsolute) return deny(['absolute-path'])

  const root = rootSegments(policy.root)
  const working = isAbsolute ? trimmed : path
  const normalized = normalizeSegments(working)
  if (normalized.ambiguous) return deny(['ambiguous-segment'])
  let segments = normalized.segments
  if (normalized.escaped) return deny(['escapes-root'])
  if (isAbsolute) {
    // Absolute input is tolerated only when it already sits inside the root.
    const inside = root.every((segment, index) => segments[index] === segment)
    if (!inside) return deny(['escapes-root'])
    segments = segments.slice(root.length)
  }

  for (const segment of segments) {
    if (RESERVED_DEVICE.test(segment)) return deny(['reserved-device'])
  }

  if (policy.symlinks !== undefined && Object.keys(policy.symlinks).length > 0) {
    const resolved = resolveSymlinks(root, segments, policy.symlinks)
    if (resolved.looped) return deny(['symlink-loop'])
    if (resolved.escaped) return deny(['symlink-escape'])
    segments = [...resolved.segments]
  }

  const last = segments[segments.length - 1]
  if (policy.allowedExtensions !== undefined && policy.allowedExtensions.length > 0 && last !== undefined) {
    const extension = extensionOf(last)
    const allowed = new Set(policy.allowedExtensions.map((value) => value.toLowerCase()))
    if (extension === null || !allowed.has(extension)) return deny(['extension-not-allowed'])
  }

  const normalizedPath = segments.length === 0 ? '/' + root.join('/') : '/' + [...root, ...segments].join('/')
  return { allowed: true, reasons: [], normalized: normalizedPath }
}

/**
 * Throwing variant: returns the normalized sandbox path when the input is
 * contained, or throws `CONFINEMENT_DENIED` with every refusal reason.
 */
export function resolveSandboxPath(input: string, policy: SandboxPathPolicy): string {
  const verdict = checkSandboxPath(input, policy)
  if (!verdict.allowed || verdict.normalized === null) {
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'path rejected by the sandbox guard', {
      details: { reasons: verdict.reasons }
    })
  }
  return verdict.normalized
}
