/**
 * Content addressing for immutable revisions.
 *
 * A revision's hash is the SHA-256 of its canonical JSON: object keys sorted,
 * array order preserved (tool order is meaningful), `undefined` members
 * dropped. The hash is stored on the revision and recomputed on every load, so
 * a hand-edited revision is refused as corrupt instead of silently served.
 */
import { createHash } from 'node:crypto'
import type { AgentRevisionSpec } from './schemas'

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, member]) => member !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`).join(',')}}`
}

export function revisionContentHash(spec: AgentRevisionSpec): string {
  return createHash('sha256').update(canonicalJson(spec)).digest('hex')
}
