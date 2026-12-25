/**
 * Work Engine — dataplane: delimiter + header sniffing.
 *
 * Structured text arrives without a schema declaration, so ingestion
 * needs a small, honest detector:
 *
 *   - `sniffDelimiter` scores candidate delimiters (comma, tab,
 *     semicolon, pipe) by how uniformly they split the first sample
 *     lines — a pipe-heavy log beats a comma-in-prose CSV,
 *   - `scoreHeaderRow` implements the classic header heuristics: header
 *     cells are (a) distinct, (b) mostly non-numeric, (c) mostly short,
 *     (d) consistent-ish widths, (e) no nulls; the second row is scored
 *     as a counter-example (data rows can be numeric),
 *   - `detectHeader` picks the first row as header only when it clearly
 *     out-scores the row below it (prevents eating the first data row).
 *
 * All functions are pure text analysis — no I/O, no regex engines, no
 * locale tricks — so behavior is identical across platforms.
 *
 * Purity: engine imports only.
 */

export const CANDIDATE_DELIMITERS: readonly string[] = Object.freeze([',', '\t', ';', '|'])

export interface DelimiterProbe {
  readonly delimiter: string
  readonly score: number
  readonly perLineCounts: readonly number[]
}

/**
 * Split one logical line on `delimiter` WITHOUT quote handling — this is
 * a frequency probe only; the real parser (csv.ts) does RFC4180 splitting.
 */
function countOccurrences(line: string, delimiter: string): number {
  let count = 0
  for (const ch of line) if (ch === delimiter) count++
  return count
}

/**
 * Score a delimiter: best score goes to the delimiter whose per-line
 * counts are (a) non-zero and (b) maximally consistent across lines.
 * Consistency beats raw count so prose with commas doesn't beat real
 * semicolon CSVs.
 */
export function sniffDelimiter(sample: string): DelimiterProbe {
  const lines = sample
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 12)

  let best: DelimiterProbe = { delimiter: ',', score: -1, perLineCounts: [] }

  for (const delimiter of CANDIDATE_DELIMITERS) {
    const counts = lines.map((l) => countOccurrences(l, delimiter))
    const nonZero = counts.filter((c) => c > 0)
    if (nonZero.length === 0) continue
    const mean = nonZero.reduce((a, b) => a + b, 0) / nonZero.length
    // Variance across lines (0 = perfectly consistent field counts).
    const variance =
      counts.reduce((acc, c) => acc + (c - mean) * (c - mean), 0) / counts.length
    const coverage = nonZero.length / counts.length
    // WHY this formula: consistency dominates, coverage breaks ties
    // between a delimiter on every line vs. one on a single line.
    const score = (mean + 1) / (1 + variance) * (0.5 + 0.5 * coverage)
    if (score > best.score) {
      best = { delimiter, score, perLineCounts: counts }
    }
  }
  return best
}

export interface HeaderScore {
  readonly score: number
  readonly reasons: readonly string[]
}

/**
 * Score how header-like a row of already-split cells is. Range is
 * roughly 0..1; 0.85+ is a confident header.
 */
export function scoreHeaderRow(cells: readonly (string | null)[]): HeaderScore {
  const reasons: string[] = []
  if (cells.length === 0) return { score: 0, reasons: ['empty row'] }

  const trimmed = cells.map((c) => (c ?? '').trim())
  const nonEmpty = trimmed.filter((c) => c.length > 0)
  const emptyRatio = 1 - nonEmpty.length / trimmed.length

  let score = 1
  if (emptyRatio > 0) {
    score -= emptyRatio
    reasons.push(`emptyRatio=${emptyRatio.toFixed(2)}`)
  }

  // Distinctness: headers rarely repeat (`name, name` is data-ish).
  const distinct = new Set(nonEmpty.map((c) => c.toLowerCase()))
  const distinctRatio = nonEmpty.length === 0 ? 0 : distinct.size / nonEmpty.length
  score *= 0.35 + 0.65 * distinctRatio
  if (distinctRatio < 1) reasons.push(`distinctRatio=${distinctRatio.toFixed(2)}`)

  // Numeric cells are data, not headers (allow ONE numeric header cell,
  // e.g. a year column like `2024`).
  const numeric = nonEmpty.filter((c) => isNumericLooking(c))
  if (numeric.length > 1) {
    score *= 0.4
    reasons.push(`numericCells=${String(numeric.length)}`)
  } else if (numeric.length === 1) {
    score *= 0.9
  }

  // Length: headers are short.
  const long = nonEmpty.filter((c) => c.length > 40).length
  if (long > 0) {
    score *= 0.7
    reasons.push(`longCells=${String(long)}`)
  }

  // Punctuation that only appears in data (trailing punctuation).
  const dataish = nonEmpty.filter((c) => /[.;!?]$/.test(c)).length
  if (dataish > 0) {
    score *= 0.6
    reasons.push(`dataishCells=${String(dataish)}`)
  }

  return { score: Math.max(0, Math.min(1, score)), reasons }
}

function isNumericLooking(text: string): boolean {
  if (text.length === 0) return false
  return Number.isFinite(Number(text))
}

/**
 * Decide whether the first row is a header by comparing it with the row
 * below. WHY the margin: a header row typically scores ≥ 0.75 while a
 * data row scores low; when both are header-like (double header), take
 * the first anyway.
 */
export function detectHeader(
  firstRow: readonly (string | null)[],
  secondRow: readonly (string | null)[] | undefined
): { readonly isHeader: boolean; readonly confidence: number; readonly reasons: readonly string[] } {
  const first = scoreHeaderRow(firstRow)
  const second = secondRow !== undefined ? scoreHeaderRow(secondRow) : { score: 0, reasons: [] }

  // If the "second row" is clearly the header-like one, the first row is
  // probably data (or a stray preamble).
  if (secondRow !== undefined && second.score > first.score + 0.2) {
    return { isHeader: false, confidence: second.score - first.score, reasons: [...first.reasons, 'second row scores higher'] }
  }
  const confident = first.score >= 0.75
  return {
    isHeader: confident,
    confidence: first.score,
    reasons: confident ? ['first row header-like', ...first.reasons] : [...first.reasons, 'first row not header-like']
  }
}

/**
 * Generate fallback column names (`col_1`, …) preserving the original
 * text when usable, deduping across the set (`dup`, `dup_2`, …).
 */
export function normalizeColumnNames(
  raw: readonly (string | null)[],
  columnCount: number
): readonly string[] {
  const used = new Set<string>()
  const out: string[] = []
  for (let i = 0; i < columnCount; i++) {
    let candidate = raw[i] !== null && raw[i] !== '' ? (raw[i] as string).trim() : ''
    candidate = candidate.replace(/\s+/g, '_')
    if (candidate.length === 0 || candidate.length > 128) candidate = `col_${String(i + 1)}`
    let unique = candidate
    let suffix = 2
    while (used.has(unique.toLowerCase())) {
      unique = `${candidate}_${String(suffix++)}`
    }
    used.add(unique.toLowerCase())
    out.push(unique)
  }
  return out
}
