/**
 * Portable local memory: one open, model-neutral bundle the user owns.
 *
 * Memory locked inside a single model or product is hard to carry away,
 * re-read elsewhere, or audit. This module is the neutral layer around the
 * local memory engine: a canonical, model-agnostic record (content, kind,
 * bank, tags, entities, provenance source, timestamps), exported and
 * imported in one step as checksummed NDJSON or plain JSON. Any reader that
 * understands the record shape can consume the same bundle, so switching
 * models needs no re-export.
 *
 * Import is fail-closed and semantic:
 * - a record is validated before it is accepted ("nothing injected until
 *   validated"): non-empty content, coerced string arrays, defaulted
 *   timestamps;
 * - when a manifest checksum is present it must match the payload, or the
 *   whole bundle is refused (bundle null, accepted empty);
 * - records are deduplicated on normalized content + kind (and on id), so
 *   re-importing the same memory cannot pollute context with copies;
 * - accepted records convert to engine candidates with sourceKind 'import',
 *   so provenance stays honest about where they came from.
 *
 * The module is pure: node:crypto sha256 only, no filesystem, no Electron.
 */
import { createHash } from 'node:crypto'
import { MEMORY_BANKS } from './memoryEngine/types'
import type { MemoryBankId, MemoryCandidate, MemoryFact, MemoryObservation } from './memoryEngine/types'

export const PORTABLE_MEMORY_FORMAT = 'open-memory-bundle'
export const PORTABLE_MEMORY_VERSION = 1

export type PortableMemoryKind = 'episodic' | 'semantic' | 'procedural' | 'observation'

export interface PortableMemoryRecord {
  id: string
  content: string
  kind: PortableMemoryKind
  bank?: string
  tags: string[]
  entities: string[]
  source: { kind: string; ref?: string; quote?: string }
  createdAt: string
  updatedAt: string
  confidence?: number
}

export interface PortableMemoryManifest {
  format: typeof PORTABLE_MEMORY_FORMAT
  version: number
  exportedAt: string
  recordCount: number
  checksum: string
}

export interface PortableMemoryBundle {
  manifest: PortableMemoryManifest
  records: PortableMemoryRecord[]
}

export interface PortableParseResult {
  bundle: PortableMemoryBundle | null
  accepted: PortableMemoryRecord[]
  rejected: { index: number; reason: string }[]
  duplicates: number
}

export class PortableMemoryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PortableMemoryError'
  }
}

const EPOCH_TIMESTAMP = '1970-01-01T00:00:00.000Z'
const DEFAULT_SOURCE_KIND = 'local-memory-engine'

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

function timestampFrom(value: unknown): string | undefined {
  const text = asNonEmptyString(value)
  if (text !== undefined) return text
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  return undefined
}

function pickTimestamp(...values: unknown[]): string | undefined {
  for (const value of values) {
    const picked = timestampFrom(value)
    if (picked !== undefined) return picked
  }
  return undefined
}

function coerceStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  }
  const single = asNonEmptyString(value)
  return single === undefined ? [] : [single]
}

function clampConfidence(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : undefined
}

function normalizeContent(content: string): string {
  return content.trim().replace(/\s+/g, ' ').toLowerCase()
}

function dedupeKey(kind: PortableMemoryKind, content: string): string {
  return `${kind}\n${normalizeContent(content)}`
}

/** Engine fact types and portable kinds share one tolerant token mapping. */
function mapKindToken(value: unknown): PortableMemoryKind {
  const token = typeof value === 'string' ? value.trim().toLowerCase() : ''
  switch (token) {
    case 'episodic':
    case 'experience':
      return 'episodic'
    case 'procedural':
    case 'opinion':
      return 'procedural'
    case 'observation':
      return 'observation'
    case 'semantic':
    case 'world':
    default:
      return 'semantic'
  }
}

function generatedRecordId(content: string, kind: PortableMemoryKind): string {
  const digest = createHash('sha256').update(dedupeKey(kind, content), 'utf8').digest('hex')
  return `rec-${digest.slice(0, 16)}`
}

function recordIdFrom(value: unknown, content: string, kind: PortableMemoryKind): string {
  const text = asNonEmptyString(value)
  if (text !== undefined) return text
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return generatedRecordId(content, kind)
}

/**
 * JSON with object keys sorted at every depth; undefined object fields drop.
 * Circular references collapse to a marker instead of recursing forever —
 * records handed in as JS objects (verifyBundle, checksums) can contain
 * them even though parsed JSON cannot.
 */
function stableStringify(value: unknown, seen: Set<object> = new Set()): string {
  if (value === undefined || value === null) return 'null'
  if (Array.isArray(value)) {
    if (seen.has(value)) return '"[circular]"'
    seen.add(value)
    try {
      return `[${value.map((item) => stableStringify(item, seen)).join(',')}]`
    } finally {
      seen.delete(value)
    }
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '"[circular]"'
    seen.add(value)
    try {
      const record = value as Record<string, unknown>
      const parts = Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key], seen)}`)
      return `{${parts.join(',')}}`
    } finally {
      seen.delete(value)
    }
  }
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  return JSON.stringify(value) ?? 'null'
}

export function portableRecordChecksum(records: PortableMemoryRecord[]): string {
  if (!Array.isArray(records)) throw new PortableMemoryError('portableRecordChecksum requires an array of records')
  return createHash('sha256').update(stableStringify(records), 'utf8').digest('hex')
}

function normalizeSource(raw: Record<string, unknown>): PortableMemoryRecord['source'] {
  const rawSource = raw.source
  let kind: string | undefined
  let ref: string | undefined
  let quote: string | undefined
  if (typeof rawSource === 'string') {
    kind = asNonEmptyString(rawSource)
  } else if (isRecordObject(rawSource)) {
    kind = asNonEmptyString(rawSource.kind) ?? asNonEmptyString(rawSource.sourceKind) ?? asNonEmptyString(rawSource.type)
    ref = asNonEmptyString(rawSource.ref) ?? asNonEmptyString(rawSource.sourceRef)
    quote = asNonEmptyString(rawSource.quote)
  }
  kind = kind ?? asNonEmptyString(raw.sourceKind)
  ref = ref ?? asNonEmptyString(raw.sourceRef) ?? asNonEmptyString(raw.ref)
  quote = quote ?? asNonEmptyString(raw.quote)
  return {
    kind: kind ?? DEFAULT_SOURCE_KIND,
    ...(ref === undefined ? {} : { ref }),
    ...(quote === undefined ? {} : { quote })
  }
}

type NormalizeOutcome = { record: PortableMemoryRecord } | { reason: string }

/**
 * One raw record (any supported field spelling) to a canonical record.
 * Rejected when content is missing/empty after trim. Created/updated
 * timestamps fall back to each other, then to the bundle exportedAt, then
 * to the epoch, so a tolerated record always carries both stamps.
 */
function normalizeRecord(raw: unknown, fallbackExportedAt: string | undefined): NormalizeOutcome {
  if (!isRecordObject(raw)) return { reason: 'record is not an object' }
  const content = asNonEmptyString(raw.content) ?? asNonEmptyString(raw.text)
  if (content === undefined) return { reason: 'missing or empty content' }
  const kind = mapKindToken(asNonEmptyString(raw.kind) ?? raw.type)
  const bank = asNonEmptyString(raw.bank)
  const confidence = clampConfidence(raw.confidence)
  return {
    record: {
      id: recordIdFrom(raw.id, content, kind),
      content,
      kind,
      ...(bank === undefined ? {} : { bank }),
      tags: coerceStringArray(raw.tags),
      entities: coerceStringArray(raw.entities ?? raw.subjects),
      source: normalizeSource(raw),
      createdAt: pickTimestamp(raw.createdAt, raw.updatedAt, fallbackExportedAt) ?? EPOCH_TIMESTAMP,
      updatedAt: pickTimestamp(raw.updatedAt, raw.createdAt, fallbackExportedAt) ?? EPOCH_TIMESTAMP,
      ...(confidence === undefined ? {} : { confidence })
    }
  }
}

/**
 * First record wins. A record is a duplicate when its id was already seen
 * or when another record already carries the same normalized content for
 * the same kind, even under a different id.
 */
function dedupeRecords(records: PortableMemoryRecord[]): { accepted: PortableMemoryRecord[]; duplicates: number } {
  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  const accepted: PortableMemoryRecord[] = []
  let duplicates = 0
  for (const record of records) {
    const key = dedupeKey(record.kind, record.content)
    if (seenIds.has(record.id) || seenKeys.has(key)) {
      duplicates += 1
      continue
    }
    seenIds.add(record.id)
    seenKeys.add(key)
    accepted.push(record)
  }
  return { accepted, duplicates }
}

export function exportBundle(input: {
  facts?: MemoryFact[]
  observations?: MemoryObservation[]
  exportedAt?: string
}): PortableMemoryBundle {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PortableMemoryError('exportBundle input must be an object')
  }
  const exportedAt = timestampFrom(input.exportedAt) ?? new Date().toISOString()
  const records: PortableMemoryRecord[] = []

  const facts = Array.isArray(input.facts) ? input.facts : []
  for (const fact of facts) {
    const raw = fact as unknown as Record<string, unknown>
    if (!isRecordObject(raw)) continue
    const outcome = normalizeRecord(raw, exportedAt)
    if (!('record' in outcome)) continue
    const record = outcome.record
    // An engine opinion travels as portable procedural knowledge, but keeps
    // its opinion tag so the epistemic role survives the mapping.
    if (typeof raw.type === 'string' && raw.type.trim().toLowerCase() === 'opinion' && !record.tags.includes('opinion')) {
      record.tags.push('opinion')
    }
    records.push(record)
  }

  const observations = Array.isArray(input.observations) ? input.observations : []
  for (const observation of observations) {
    const raw = observation as unknown as Record<string, unknown>
    if (!isRecordObject(raw)) continue
    const content = asNonEmptyString(raw.text) ?? asNonEmptyString(raw.content)
    if (content === undefined) continue
    const bank = asNonEmptyString(raw.bank)
    const quote = coerceStringArray(raw.evidenceQuotes)[0] ?? asNonEmptyString(raw.quote)
    const ref = asNonEmptyString(raw.sourceRef) ?? asNonEmptyString(raw.ref)
    records.push({
      id: recordIdFrom(raw.id, content, 'observation'),
      content,
      kind: 'observation',
      ...(bank === undefined ? {} : { bank }),
      tags: coerceStringArray(raw.tags),
      entities: coerceStringArray(Array.isArray(raw.entities) ? raw.entities : raw.subjects),
      source: {
        kind: asNonEmptyString(raw.sourceKind) ?? DEFAULT_SOURCE_KIND,
        ...(ref === undefined ? {} : { ref }),
        ...(quote === undefined ? {} : { quote })
      },
      createdAt: pickTimestamp(raw.createdAt, raw.updatedAt, exportedAt) ?? exportedAt,
      updatedAt: pickTimestamp(raw.updatedAt, raw.createdAt, exportedAt) ?? exportedAt
    })
  }

  const deduped = dedupeRecords(records).accepted
  return {
    manifest: {
      format: PORTABLE_MEMORY_FORMAT,
      version: PORTABLE_MEMORY_VERSION,
      exportedAt,
      recordCount: deduped.length,
      checksum: portableRecordChecksum(deduped)
    },
    records: deduped
  }
}

export function serializeBundle(bundle: PortableMemoryBundle): string {
  const raw: unknown = bundle
  if (!isRecordObject(raw) || !isRecordObject(raw.manifest) || !Array.isArray(raw.records)) {
    throw new PortableMemoryError('serializeBundle requires a bundle with a manifest and records')
  }
  const records = raw.records as PortableMemoryRecord[]
  const rawManifest = raw.manifest
  const manifest: PortableMemoryManifest = {
    format: PORTABLE_MEMORY_FORMAT,
    version:
      typeof rawManifest.version === 'number' && Number.isFinite(rawManifest.version)
        ? Math.floor(rawManifest.version)
        : PORTABLE_MEMORY_VERSION,
    exportedAt: timestampFrom(rawManifest.exportedAt) ?? EPOCH_TIMESTAMP,
    recordCount:
      typeof rawManifest.recordCount === 'number' && Number.isFinite(rawManifest.recordCount)
        ? Math.floor(rawManifest.recordCount)
        : records.length,
    checksum: asNonEmptyString(rawManifest.checksum) ?? portableRecordChecksum(records)
  }
  let lines: string[]
  try {
    lines = [JSON.stringify(manifest), ...records.map((record) => JSON.stringify(record))]
  } catch (error) {
    throw new PortableMemoryError(
      `serializeBundle requires JSON-serializable records: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  return `${lines.join('\n')}\n`
}

export function verifyBundle(bundle: PortableMemoryBundle): { ok: boolean; reason?: string } {
  const raw: unknown = bundle
  if (!isRecordObject(raw)) return { ok: false, reason: 'invalid bundle: bundle must be an object' }
  if (!isRecordObject(raw.manifest)) return { ok: false, reason: 'invalid bundle: manifest must be an object' }
  if (!Array.isArray(raw.records)) return { ok: false, reason: 'invalid bundle: records must be an array' }
  if (raw.manifest.format !== PORTABLE_MEMORY_FORMAT) {
    return { ok: false, reason: `format mismatch: expected ${PORTABLE_MEMORY_FORMAT}` }
  }
  const checksum = asNonEmptyString(raw.manifest.checksum)
  if (checksum === undefined || checksum !== portableRecordChecksum(raw.records as PortableMemoryRecord[])) {
    return { ok: false, reason: 'checksum mismatch' }
  }
  if (raw.manifest.recordCount !== raw.records.length) return { ok: false, reason: 'record count mismatch' }
  return { ok: true }
}

function manifestExportedAt(raw: unknown): string | undefined {
  return isRecordObject(raw) ? timestampFrom(raw.exportedAt) : undefined
}

/**
 * A manifest is accepted when its format names this bundle format, or when
 * a manifest slot carries no format at all. A different format string is
 * not our manifest: the caller treats those lines as records instead.
 */
function acceptedManifest(raw: unknown): Record<string, unknown> | null {
  if (!isRecordObject(raw)) return null
  if (typeof raw.format === 'string') return raw.format === PORTABLE_MEMORY_FORMAT ? raw : null
  return raw.format === undefined ? raw : null
}

function isManifestLine(value: unknown): boolean {
  if (!isRecordObject(value)) return false
  if ('content' in value || 'text' in value || 'records' in value || 'memories' in value) return false
  if (typeof value.format === 'string') return true
  return 'checksum' in value || 'recordCount' in value || 'exportedAt' in value || 'version' in value
}

/**
 * Tolerant reader. Accepts our NDJSON (manifest line, then one record per
 * line), a single JSON bundle ({manifest, records}, {records}, {memories},
 * or a bare array), and records spelled with content/text and kind/type.
 *
 * Rejected indices name the source position: the 0-based line number for
 * NDJSON, the 0-based array position for JSON payloads, and 0 for
 * bundle-level failures (invalid JSON overall, checksum mismatch).
 *
 * When a manifest checksum is present it must match the payload — checked
 * against both the transmitted normalized records and the deduplicated
 * accepted set, since dedupe is an import-side step. A mismatch fails
 * closed: bundle null and nothing accepted. (Record-count agreement is
 * verifyBundle's job; the returned bundle always recounts.)
 */
export function parseBundle(text: string): PortableParseResult {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { bundle: null, accepted: [], rejected: [{ index: 0, reason: 'invalid JSON: empty input' }], duplicates: 0 }
  }

  let manifestRaw: Record<string, unknown> | null = null
  let fallbackExportedAt: string | undefined
  let rawEntries: { index: number; raw: unknown }[] = []
  let rejected: { index: number; reason: string }[] = []

  const whole: { ok: true; value: unknown } | { ok: false } = ((): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(text.trim()) }
    } catch {
      return { ok: false }
    }
  })()

  if (whole.ok) {
    const wholeValue = whole.value
    if (Array.isArray(wholeValue)) {
      rawEntries = wholeValue.map((raw, index) => ({ index, raw }))
    } else if (isRecordObject(wholeValue)) {
      const recordsArray: unknown[] | undefined = Array.isArray(wholeValue.records)
        ? wholeValue.records
        : Array.isArray(wholeValue.memories)
          ? wholeValue.memories
          : undefined
      if (recordsArray !== undefined) {
        let manifestCandidate: unknown = wholeValue.manifest
        if (
          manifestCandidate === undefined &&
          ('format' in wholeValue || 'checksum' in wholeValue || 'recordCount' in wholeValue || 'version' in wholeValue || 'exportedAt' in wholeValue)
        ) {
          manifestCandidate = {
            format: wholeValue.format,
            version: wholeValue.version,
            exportedAt: wholeValue.exportedAt,
            recordCount: wholeValue.recordCount,
            checksum: wholeValue.checksum
          }
        }
        manifestRaw = acceptedManifest(manifestCandidate)
        fallbackExportedAt = manifestExportedAt(manifestCandidate) ?? timestampFrom(wholeValue.exportedAt)
        rawEntries = recordsArray.map((raw, index) => ({ index, raw }))
      } else if (!('content' in wholeValue) && !('text' in wholeValue) && isManifestLine(wholeValue)) {
        const accepted = acceptedManifest(wholeValue)
        if (accepted !== null) {
          manifestRaw = accepted
          fallbackExportedAt = manifestExportedAt(accepted)
        } else {
          // A foreign format string: treat the line as a record instead.
          fallbackExportedAt = manifestExportedAt(wholeValue)
          rawEntries = [{ index: 0, raw: wholeValue }]
        }
      } else if ('content' in wholeValue || 'text' in wholeValue) {
        rawEntries = [{ index: 0, raw: wholeValue }]
      } else {
        return { bundle: null, accepted: [], rejected: [{ index: 0, reason: 'invalid JSON: unsupported bundle shape' }], duplicates: 0 }
      }
    } else {
      return { bundle: null, accepted: [], rejected: [{ index: 0, reason: 'invalid JSON: unsupported bundle shape' }], duplicates: 0 }
    }
  } else {
    const lines = text.split(/\r\n|\n|\r/)
    const parsedLines: { index: number; value: unknown }[] = []
    const lineRejected: { index: number; reason: string }[] = []
    lines.forEach((line, lineIndex) => {
      if (line.trim().length === 0) return
      try {
        parsedLines.push({ index: lineIndex, value: JSON.parse(line) })
      } catch (error) {
        lineRejected.push({ index: lineIndex, reason: `invalid JSON line: ${error instanceof Error ? error.message : String(error)}` })
      }
    })
    if (parsedLines.length === 0) {
      return { bundle: null, accepted: [], rejected: [{ index: 0, reason: lineRejected[0]?.reason ?? 'invalid JSON: no records found' }], duplicates: 0 }
    }
    rejected = lineRejected
    let recordLines = parsedLines
    const firstValue = parsedLines[0]!.value
    if (isManifestLine(firstValue)) {
      const accepted = acceptedManifest(firstValue)
      fallbackExportedAt = manifestExportedAt(firstValue)
      if (accepted !== null) {
        manifestRaw = accepted
        recordLines = parsedLines.slice(1)
      }
      // Bad manifest format: manifestRaw stays null and every line is
      // treated as a record, as far as the lines allow.
    }
    rawEntries = recordLines.map((line) => ({ index: line.index, raw: line.value }))
  }

  const normalized: PortableMemoryRecord[] = []
  for (const entry of rawEntries) {
    const outcome = normalizeRecord(entry.raw, fallbackExportedAt)
    if ('record' in outcome) normalized.push(outcome.record)
    else rejected.push({ index: entry.index, reason: outcome.reason })
  }
  rejected.sort((a, b) => a.index - b.index)

  const { accepted, duplicates } = dedupeRecords(normalized)

  if (manifestRaw !== null) {
    const expectedChecksum = asNonEmptyString(manifestRaw.checksum)
    if (expectedChecksum !== undefined) {
      const checksumOk =
        expectedChecksum === portableRecordChecksum(accepted) || expectedChecksum === portableRecordChecksum(normalized)
      if (!checksumOk) {
        return { bundle: null, accepted: [], rejected: [{ index: 0, reason: 'checksum mismatch' }, ...rejected], duplicates }
      }
    }
  }

  const versionRaw = manifestRaw?.version
  const manifest: PortableMemoryManifest = {
    format: PORTABLE_MEMORY_FORMAT,
    version: typeof versionRaw === 'number' && Number.isFinite(versionRaw) ? Math.floor(versionRaw) : PORTABLE_MEMORY_VERSION,
    exportedAt: manifestExportedAt(manifestRaw) ?? fallbackExportedAt ?? EPOCH_TIMESTAMP,
    recordCount: accepted.length,
    checksum: portableRecordChecksum(accepted)
  }
  const bundle: PortableMemoryBundle = { manifest, records: accepted }
  return { bundle, accepted, rejected, duplicates }
}

/**
 * Accepted portable records become engine candidates. Observations cannot
 * be candidates (consolidation owns them), so they arrive as world facts
 * tagged 'observation'; procedural know-how arrives as a world fact tagged
 * 'procedural'. Every import is sourced 'import' with the record's quote
 * (or its content) and ref (or its id) as provenance. Confidence defaults
 * to 0.7 when the record carries none.
 */
export function toMemoryCandidates(records: PortableMemoryRecord[]): MemoryCandidate[] {
  if (!Array.isArray(records)) return []
  const candidates: MemoryCandidate[] = []
  for (const record of records) {
    const raw: unknown = record
    if (!isRecordObject(raw)) continue
    const content = asNonEmptyString(raw.content) ?? asNonEmptyString(raw.text)
    if (content === undefined) continue

    const kindToken = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : ''
    let type: MemoryCandidate['type']
    let extraTag: string | undefined
    switch (kindToken) {
      case 'episodic':
      case 'experience':
        type = 'experience'
        break
      case 'procedural':
      case 'opinion':
        type = 'world'
        extraTag = 'procedural'
        break
      case 'observation':
        type = 'world'
        extraTag = 'observation'
        break
      default:
        type = 'world'
        break
    }

    const tags = coerceStringArray(raw.tags)
    if (extraTag !== undefined && !tags.includes(extraTag)) tags.push(extraTag)
    const entities = coerceStringArray(raw.entities ?? raw.subjects)
    const bank: MemoryBankId =
      typeof raw.bank === 'string' && (MEMORY_BANKS as readonly string[]).includes(raw.bank) ? (raw.bank as MemoryBankId) : 'personal'

    const source = isRecordObject(raw.source) ? raw.source : null
    const quote = asNonEmptyString(source?.quote) ?? asNonEmptyString(raw.quote) ?? content
    const sourceRef =
      asNonEmptyString(source?.ref) ?? asNonEmptyString(source?.sourceRef) ?? asNonEmptyString(raw.sourceRef) ?? asNonEmptyString(raw.id)

    candidates.push({
      bank,
      type,
      text: content,
      quote,
      entities,
      tags,
      confidence: clampConfidence(raw.confidence) ?? 0.7,
      sourceKind: 'import',
      ...(sourceRef === undefined ? {} : { sourceRef })
    })
  }
  return candidates
}
