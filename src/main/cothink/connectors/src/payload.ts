/**
 * Connector payload inspection.
 *
 * A connector receives a payload the caller already obtained under a consent
 * scope: an ICS export, a JSON task/file list, an EML message, or a Markdown
 * note. Before an adapter parses it, this module cheaply identifies the format,
 * counts records, bounds the size, and reports warnings - so the sync surface
 * can tell the user what they are about to import and refuse obviously wrong
 * input before the adapter throws.
 *
 * Pure over the payload string: no network, no filesystem, no clock.
 */

export type PayloadFormat = 'empty' | 'ics' | 'json' | 'eml' | 'markdown' | 'text'

export interface PayloadInspection {
  readonly format: PayloadFormat
  readonly bytes: number
  readonly lines: number
  /** Records detected: VEVENTs, array items, MIME parts, or 1 for a single blob. */
  readonly records: number
  readonly warnings: readonly string[]
  /** True when the payload exceeds the hard size bound and must not be parsed. */
  readonly oversized: boolean
  readonly preview: string
}

export interface PayloadOptions {
  /** Hard upper bound in bytes. Default 8 MiB. */
  readonly maxBytes?: number
  /** How many characters of preview to return. Default 200. */
  readonly previewChars?: number
}

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

/** Count non-overlapping occurrences of a needle. */
function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

/** Cheap structural detection; the adapter does the real parse. */
function detectFormat(trimmed: string): PayloadFormat {
  if (trimmed.length === 0) return 'empty'
  const upper = trimmed.toUpperCase()
  if (upper.startsWith('BEGIN:VCALENDAR') || upper.includes('BEGIN:VEVENT')) return 'ics'
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json'
  if (upper.startsWith('FROM:') || upper.includes('MIME-VERSION:') || upper.includes('CONTENT-TYPE:')) return 'eml'
  if (/^#{1,6}\s/imu.test(trimmed) || trimmed.startsWith('---')) return 'markdown'
  return 'text'
}

/**
 * Inspect a payload without parsing it fully. JSON is parsed only enough to
 * count array records; a malformed JSON payload is reported as a warning rather
 * than thrown, so the sync surface can show the problem in plain language.
 *
 * An oversized payload is never parsed: it keeps its cheap format label, a
 * truncated preview and the over-limit warning, with zero records counted.
 */
export function inspectPayload(payload: string, options: PayloadOptions = {}): PayloadInspection {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const previewChars = options.previewChars ?? 200
  const bytes = Buffer.byteLength(payload, 'utf8')
  const oversized = bytes > maxBytes
  const lines = payload.length === 0 ? 0 : payload.split(/\r?\n/u).length
  const trimmed = payload.trim()
  const format = detectFormat(trimmed)
  const warnings: string[] = []

  let records = 0
  if (oversized) {
    // Contract: oversized means "must not be parsed". Do not touch the
    // contents beyond the cheap format label and the truncated preview.
    warnings.push(`Payload is ${bytes} bytes, over the ${maxBytes} byte limit.`)
  } else {
    switch (format) {
      case 'empty':
        break
      case 'ics':
        records = countOccurrences(payload.toUpperCase(), 'BEGIN:VEVENT')
        if (records === 0) warnings.push('No VEVENT records found in the calendar payload.')
        break
      case 'json':
        try {
          const parsed = JSON.parse(payload) as unknown
          if (Array.isArray(parsed)) {
            records = parsed.length
          } else if (parsed !== null && typeof parsed === 'object') {
            records = 1
          } else {
            warnings.push('The JSON payload is not an array or object.')
          }
        } catch {
          warnings.push('The payload looks like JSON but does not parse.')
        }
        break
      case 'eml':
        records = Math.max(1, countOccurrences(payload.toUpperCase(), 'CONTENT-TYPE:'))
        break
      case 'markdown':
      case 'text':
        records = 1
        break
    }
  }

  const preview = payload.slice(0, previewChars)

  return { format, bytes, lines, records, warnings, oversized, preview }
}

/** Human-readable one-liner: what was detected and how big it is. */
export function describePayload(inspection: PayloadInspection): string {
  const size =
    inspection.bytes >= 1024 * 1024
      ? `${(inspection.bytes / (1024 * 1024)).toFixed(1)} MB`
      : inspection.bytes >= 1024
        ? `${(inspection.bytes / 1024).toFixed(1)} KB`
        : `${inspection.bytes} B`
  if (inspection.format === 'empty') return 'Empty payload.'
  const recordLabel =
    inspection.format === 'json'
      ? `${inspection.records} record${inspection.records === 1 ? '' : 's'}`
      : inspection.format === 'ics'
        ? `${inspection.records} event${inspection.records === 1 ? '' : 's'}`
        : `${inspection.records} part${inspection.records === 1 ? '' : 's'}`
  return `${inspection.format.toUpperCase()} · ${size} · ${recordLabel}`
}

/** Whether a payload is safe to hand to an adapter (not empty, not oversized). */
export function isImportable(payload: string, options: PayloadOptions = {}): boolean {
  const inspection = inspectPayload(payload, options)
  return inspection.format !== 'empty' && !inspection.oversized
}