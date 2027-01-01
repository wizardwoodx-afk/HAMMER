/**
 * Product activation of the merged dataplane's delimiter/header detector.
 * The pure engine lives in the grafted Work tree; this is the reviewed,
 * app-facing adapter used when structured text is attached to a task.
 */
import {
  detectHeader,
  normalizeColumnNames,
  sniffDelimiter
} from './selfimpulse/lib/detect'

export type TextShape = {
  delimiter: string
  delimiterScore: number
  isHeader: boolean
  headerConfidence: number
  columns: string[]
}

/** Detect delimiter, header row and fallback column names from a text sample. */
export function detectTextShape(sample: string): TextShape {
  const safe = typeof sample === 'string' ? sample : ''
  const probe = sniffDelimiter(safe)
  const lines = safe.split(/\r\n|\n|\r/).filter((line) => line.trim().length > 0)
  const split = (line: string) => line.split(probe.delimiter)
  const first = lines[0] ? split(lines[0]) : []
  const second = lines[1] ? split(lines[1]) : undefined
  const header = detectHeader(first, second)
  return {
    delimiter: probe.delimiter,
    delimiterScore: probe.score,
    isHeader: header.isHeader,
    headerConfidence: header.confidence,
    // The detector's fallback namer expects one defined entry per column;
    // pass empty strings (not a short array) when the first row is data.
    columns: [
      ...normalizeColumnNames(
        header.isHeader ? first : first.map(() => ''),
        first.length
      )
    ]
  }
}
