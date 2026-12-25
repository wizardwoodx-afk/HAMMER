/**
 * Provenance taint: where a tool result came from, as a typed label set.
 *
 * The labels are the shared contract's `TaintLabel` plus `UNTRUSTED_FILE`, the
 * file-origin label for reads that leave the folders a task was granted (the
 * shared contract predates the file case; the zero-trust kernel decides on the
 * `UNTRUSTED_` prefix, so the extension composes with it unchanged).
 *
 * The mapping is deterministic and origin-based: tool identity, path-shaped
 * arguments and the granted roots decide the label. Result CONTENT is never
 * parsed for taint - hostile content must not be able to talk its way into a
 * weaker label - it only contributes its emptiness (no bytes, nothing to leak).
 */
import { isAbsolute, normalize, relative, resolve } from 'node:path'
import type { TaintLabel } from '@shared/osContracts'
import type { ToolSideEffect } from '../agent/tools/types'

export type ProvenanceTaint = TaintLabel | 'UNTRUSTED_FILE'

export interface ToolTaintInput {
  /** The tool that produced the result. */
  tool: string
  /** The tool's declared side effect, when the caller has it. */
  sideEffect?: ToolSideEffect
  /** The raw arguments of the call. Only path-shaped fields are read. */
  args?: Record<string, unknown> | null
  /** The folders this task may read. A path inside is local-private; a path
   *  outside (or a path that cannot be checked against any root) is untrusted. */
  workspaceRoots?: readonly string[] | null
  /** The task workspace, used to resolve relative paths. */
  workspace?: string
  /** The result content. Only its emptiness is read. */
  result?: string
}

export interface TaintVerdict {
  /** Every label the result carries, most severe first, deduped. */
  labels: ProvenanceTaint[]
  /** True when any label is `UNTRUSTED_*`: egress must not happen silently. */
  untrusted: boolean
  /** Deterministic derivation, for the audit trail. Never quotes content. */
  reason: string
}

const TAINT_ORDER: readonly ProvenanceTaint[] = [
  'UNTRUSTED_WEB',
  'UNTRUSTED_EMAIL',
  'UNTRUSTED_FILE',
  'UNTRUSTED_TOOL',
  'LOCAL_PRIVATE',
  'USER_TRUSTED'
]

/** The one bit the zero-trust kernel acts on: only `UNTRUSTED_*` taints. */
export function isUntrustedTaint(label: string): boolean {
  return typeof label === 'string' && label.startsWith('UNTRUSTED_')
}

/** The person's own words. Never derived from a tool result's text. */
export const USER_INPUT_TAINTS: readonly ProvenanceTaint[] = ['USER_TRUSTED']

/** This machine's own private state: the workspace, memory, local models. */
export const LOCAL_DATA_TAINTS: readonly ProvenanceTaint[] = ['LOCAL_PRIVATE']

export function userInputTaint(reason = "the person provided it"): TaintVerdict {
  return verdict(USER_INPUT_TAINTS, reason)
}

export function localDataTaint(reason = "it is this machine's own private state"): TaintVerdict {
  return verdict(LOCAL_DATA_TAINTS, reason)
}

function verdict(labels: readonly ProvenanceTaint[], reason: string): TaintVerdict {
  const ordered = [...new Set(labels)].sort((a, b) => TAINT_ORDER.indexOf(a) - TAINT_ORDER.indexOf(b))
  return {
    labels: ordered,
    untrusted: ordered.some((label) => isUntrustedTaint(label)),
    reason
  }
}

/* Tool identity rules. Every pattern is anchored on name segments so
 * `search_files` is a file read while `search_web` is not, and vice versa. */

/** Reaches the open web or a remote MCP/HTTP server. */
const WEB_TOOL = /(^|_)(web|browser|http|mcp)(_|$)|^stage_|^fetch/

/** Mail and messaging surfaces. */
const EMAIL_TOOL = /(^|_)(email|mail|inbox|imap|gmail|outlook|slack|discord|telegram|sms|messages?)(_|$)/

/** A verb that ACTS on the mailbox rather than reading it. */
const EMAIL_ACTION = /^(send|reply|forward|post|publish|compose|draft|archive|delete|label|mark|move|create|update)(_|$)/

/** The person answering a question is the one source trusted by construction. */
const USER_TOOL = /^(ask_user|user_input|request_user|human)(_|$)/

/** Names that read from disk even when the tool's side effect is not `read`. */
const FILE_READ_TOOL = /^(read|list|search|glob|grep|open|view|stat|find|scan|index|walk|tree)(_|$)|(_|^)files?$/

/** Argument keys the file tools use to name a place on disk. Normalized to
 *  lowercase alphanumerics before the lookup, so `filePath`, `file_path` and
 *  `FilePath` are one key. */
const PATH_ARG_KEYS = new Set([
  'path',
  'paths',
  'file',
  'files',
  'filepath',
  'filename',
  'target',
  'destination',
  'dest',
  'folder',
  'folderpath',
  'dir',
  'directory',
  'cwd',
  'root',
  'source',
  'output',
  'outputpath'
])

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function collectStringLeaves(value: unknown, out: string[], depth = 0): void {
  if (depth > 3) return
  if (typeof value === 'string') {
    if (value.trim()) out.push(value)
    return
  }
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectStringLeaves(item, out, depth + 1)
    return
  }
  for (const item of Object.values(value as Record<string, unknown>)) collectStringLeaves(item, out, depth + 1)
}

function collectPathCandidates(value: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > 3 || value === null || value === undefined) return out
  if (Array.isArray(value)) {
    for (const item of value) collectPathCandidates(item, depth + 1, out)
    return out
  }
  if (typeof value !== 'object') return out
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (PATH_ARG_KEYS.has(normalizeKey(key))) {
      collectStringLeaves(child, out, depth + 1)
    } else {
      collectPathCandidates(child, depth + 1, out)
    }
  }
  return out
}

/** Resolve one candidate the way the tool would: absolute stays, relative lands
 *  in the workspace. Null means "cannot be placed on disk", which is judged
 *  outside every root (fail closed). */
function resolveCandidate(candidate: string, workspace?: string): string | null {
  const trimmed = candidate.trim()
  if (!trimmed) return null
  if (isAbsolute(trimmed)) return normalize(trimmed)
  if (workspace && workspace.trim()) return resolve(workspace, trimmed)
  return null
}

/** Containment that treats `..` segments as leaving, never as a prefix match. */
function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function bounded(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat
}

/**
 * The taint of one tool result. Same input, same verdict - no clock, no model,
 * no filesystem.
 */
export function deriveToolTaint(input: ToolTaintInput): TaintVerdict {
  const tool = typeof input.tool === 'string' ? input.tool : ''
  const name = tool.toLowerCase()

  if (input.result !== undefined && input.result.trim().length === 0) {
    return { labels: [], untrusted: false, reason: 'the result carried no bytes, so nothing entered the context' }
  }

  if (USER_TOOL.test(name)) {
    return userInputTaint(`"${tool}" returns the person's own input`)
  }
  if (WEB_TOOL.test(name)) {
    return verdict(['UNTRUSTED_WEB'], `"${tool}" carries content fetched from the web or a remote server`)
  }
  if (EMAIL_TOOL.test(name) && !EMAIL_ACTION.test(name)) {
    return verdict(['UNTRUSTED_EMAIL'], `"${tool}" carries third-party mail or message content`)
  }
  if (input.sideEffect === 'read' || FILE_READ_TOOL.test(name)) {
    const roots = (input.workspaceRoots ?? []).filter((root) => typeof root === 'string' && root.trim().length > 0)
    const candidates = [...new Set(collectPathCandidates(input.args ?? {}))]
    if (candidates.length === 0) {
      return localDataTaint(`"${tool}" read inside the app's own sandbox with no path argument`)
    }
    const resolved = candidates.map((candidate) => ({ candidate, absolute: resolveCandidate(candidate, input.workspace) }))
    const outside = resolved.find((entry) => {
      const absolute = entry.absolute
      if (absolute === null) return true
      return !roots.some((root) => isInside(root, absolute))
    })
    if (outside) {
      return verdict(
        ['UNTRUSTED_FILE'],
        `"${tool}" read ${bounded(outside.candidate)} outside the folders this task was granted`
      )
    }
    return localDataTaint(`"${tool}" read ${bounded(resolved[0]?.candidate ?? '')} inside the folders this task was granted`)
  }
  if (input.sideEffect === 'write' || input.sideEffect === 'none') {
    return localDataTaint(`"${tool}" only reports this machine's own state`)
  }
  return verdict(
    ['UNTRUSTED_TOOL'],
    `"${tool}" has no trusted origin rule, so its result is treated as untrusted`
  )
}
