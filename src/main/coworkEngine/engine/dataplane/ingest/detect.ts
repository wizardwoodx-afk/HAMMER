/**
 * @cowork/engine — dataplane: delimiter and header sniffing.
 *
 * Pure text analysis used by ingestion: score candidate delimiters by how
 * consistently they split sample lines, and decide whether the first row is a
 * header by comparing a header-likeness score with the row below it. No I/O,
 * no locale tricks, identical results on every platform.
 */

/** Candidate delimiters, in preference order. */
export const CANDIDATE_DELIMITERS: readonly string[] = Object.freeze([",", "\t", ";", "|"]);

/** Result of scoring one delimiter. */
export interface DelimiterProbe {
  readonly delimiter: string;
  readonly score: number;
  readonly perLineCounts: readonly number[];
}

function countOccurrences(line: string, delimiter: string): number {
  let count = 0;
  for (const ch of line) if (ch === delimiter) count++;
  return count;
}

/**
 * Score each candidate delimiter: consistency across lines dominates raw
 * count, so prose full of commas cannot beat a real semicolon-separated file.
 */
export function sniffDelimiter(sample: string): DelimiterProbe {
  const lines = sample
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 12);
  let best: DelimiterProbe = { delimiter: ",", score: -1, perLineCounts: [] };
  for (const delimiter of CANDIDATE_DELIMITERS) {
    const counts = lines.map((line) => countOccurrences(line, delimiter));
    const nonZero = counts.filter((count) => count > 0);
    if (nonZero.length === 0) continue;
    const mean = nonZero.reduce((a, b) => a + b, 0) / nonZero.length;
    const variance =
      counts.reduce((acc, count) => acc + (count - mean) * (count - mean), 0) /
      Math.max(1, counts.length);
    const coverage = nonZero.length / counts.length;
    const score = ((mean + 1) / (1 + variance)) * (0.5 + 0.5 * coverage);
    if (score > best.score) best = { delimiter, score, perLineCounts: counts };
  }
  return best;
}

/** Header-likeness score of a split row, roughly in [0, 1]. */
export interface HeaderScore {
  readonly score: number;
  readonly reasons: readonly string[];
}

function isNumericLooking(text: string): boolean {
  return text.length > 0 && Number.isFinite(Number(text));
}

/** Score how header-like a row of already-split cells is. */
export function scoreHeaderRow(cells: readonly (string | null)[]): HeaderScore {
  const reasons: string[] = [];
  if (cells.length === 0) return { score: 0, reasons: ["empty row"] };
  const trimmed = cells.map((cell) => (cell ?? "").trim());
  const nonEmpty = trimmed.filter((cell) => cell.length > 0);
  const emptyRatio = 1 - nonEmpty.length / trimmed.length;
  let score = 1;
  if (emptyRatio > 0) {
    score -= emptyRatio;
    reasons.push("empty cells present");
  }
  const distinct = new Set(nonEmpty.map((cell) => cell.toLowerCase()));
  const distinctRatio = nonEmpty.length === 0 ? 0 : distinct.size / nonEmpty.length;
  score *= 0.35 + 0.65 * distinctRatio;
  if (distinctRatio < 1) reasons.push("repeated header cells");
  const numeric = nonEmpty.filter(isNumericLooking);
  if (numeric.length > 1) {
    score *= 0.4;
    reasons.push("numeric cells");
  } else if (numeric.length === 1) {
    score *= 0.9;
  }
  const long = nonEmpty.filter((cell) => cell.length > 40).length;
  if (long > 0) {
    score *= 0.7;
    reasons.push("long cells");
  }
  const dataish = nonEmpty.filter((cell) => /[.;!?]$/.test(cell)).length;
  if (dataish > 0) {
    score *= 0.6;
    reasons.push("trailing punctuation");
  }
  return { score: Math.max(0, Math.min(1, score)), reasons };
}

/** Decision whether the first row is a header. */
export interface HeaderDecision {
  readonly isHeader: boolean;
  readonly confidence: number;
  readonly reasons: readonly string[];
}

/** Decide whether the first row is a header by comparing it with the second. */
export function detectHeader(
  firstRow: readonly (string | null)[],
  secondRow: readonly (string | null)[] | undefined,
): HeaderDecision {
  const first = scoreHeaderRow(firstRow);
  const second = secondRow !== undefined ? scoreHeaderRow(secondRow) : { score: 0, reasons: [] };
  if (secondRow !== undefined && second.score > first.score + 0.2) {
    return {
      isHeader: false,
      confidence: second.score - first.score,
      reasons: [...first.reasons, "second row scores higher"],
    };
  }
  const confident = first.score >= 0.75;
  return {
    isHeader: confident,
    confidence: first.score,
    reasons: confident
      ? ["first row header-like", ...first.reasons]
      : [...first.reasons, "first row not header-like"],
  };
}

/**
 * Generate unique column names, preserving usable header text and falling
 * back to `col_N` for empty or oversized cells.
 */
export function normalizeColumnNames(
  raw: readonly (string | null)[],
  columnCount: number,
): readonly string[] {
  const used = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < columnCount; i++) {
    const source = raw[i];
    let candidate = source !== null && source !== "" ? source.trim() : "";
    candidate = candidate.replace(/\s+/g, "_");
    if (candidate.length === 0 || candidate.length > 128) candidate = `col_${String(i + 1)}`;
    let unique = candidate;
    let suffix = 2;
    while (used.has(unique.toLowerCase())) unique = `${candidate}_${String(suffix++)}`;
    used.add(unique.toLowerCase());
    out.push(unique);
  }
  return out;
}
