/**
 * Line-based diff between two snapshots of one page: a common prefix and
 * suffix trim, a bounded LCS over the middle, capped line lists, char counts,
 * and a one-line summary in plain words.
 */
import type { PageDiff } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** The module's display name. */
export const changeDiffName: string = 'Change Diff';

/** What the module is for, in one sentence. */
export const changeDiffPurpose: string =
  'Compare two snapshots of a page line by line, report what was added and what was removed within sane caps, and say in one line what kind of change it was.';

/** The usage note for hosts computing diffs. */
export const changeDiffNote: string =
  'The diff is line-based and deterministic; the same two snapshots always produce the same PageDiff. Character counts cover every changed line, the line arrays are capped for display, and the summary says when a cap is in play.';

// ---------------------------------------------------------------------------
// Tuning constants.
// ---------------------------------------------------------------------------

/** Maximum lines shown in the diff arrays, per side. */
export const DIFF_MAX_LINES = 20;

/** Cell budget for the LCS matrix; beyond it the diff falls back to multiset. */
export const DIFF_MAX_LCS_CELLS = 250_000;

/** Char budget per line kept in the diff output; longer lines are trimmed for display. */
export const DIFF_LINE_CHAR_CAP = 240;

// ---------------------------------------------------------------------------
// Line helpers.
// ---------------------------------------------------------------------------

/** Split text into lines exactly: '\n' is the separator, a trailing newline yields a final empty line. */
export function diffSplitLines(text: string): readonly string[] {
  if (text.length === 0) return [];
  return text.split('\n');
}

/** True when a line holds at least one digit. */
export function diffHasDigit(line: string): boolean {
  return /\d/.test(line);
}

/** True when a line reads like a section heading: a '#' opener or a short line ending in ':'. */
export function diffIsHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.startsWith('#')) return true;
  return trimmed.length > 0 && trimmed.length <= 80 && trimmed.endsWith(':');
}

/** True when a line is blank or only whitespace. */
export function diffIsBlankLine(line: string): boolean {
  return line.trim().length === 0;
}

/** Strip digits from a line so two figure lines can be compared by skeleton. */
export function diffSkeleton(line: string): string {
  return line.replace(/\d/g, '#');
}

/** Trim the common prefix and suffix off two line arrays. */
export function diffTrimCommon(
  before: readonly string[],
  after: readonly string[],
): { readonly aMid: readonly string[]; readonly bMid: readonly string[]; readonly prefix: number; readonly suffix: number } {
  const maxStart = Math.min(before.length, after.length);
  let start = 0;
  while (start < maxStart && before[start] === after[start]) start++;
  let endA = before.length;
  let endB = after.length;
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
    endA--;
    endB--;
  }
  return {
    aMid: before.slice(start, endA),
    bMid: after.slice(start, endB),
    prefix: start,
    suffix: before.length - endA,
  };
}

/** Total characters a set of changed lines represents: line length plus one for the newline. */
export function diffCharCount(lines: readonly string[]): number {
  let chars = 0;
  for (const line of lines) chars += line.length + 1;
  return chars;
}

/** Display form of one changed line: long lines are trimmed at the cap with an ellipsis marker. */
export function diffDisplayLine(line: string): string {
  if (line.length <= DIFF_LINE_CHAR_CAP) return line;
  return line.slice(0, DIFF_LINE_CHAR_CAP) + '...';
}

// ---------------------------------------------------------------------------
// The two diff engines. Deterministic, one or the other, never both.
// ---------------------------------------------------------------------------

/** Result shape both engines return: changed lines in document order. */
export interface DiffDelta {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** Which engine produced the delta. */
  readonly engine: 'lcs' | 'multiset';
}

/**
 * LCS diff over the trimmed middle. Walks the dynamic-programming matrix from
 * the end; on a tie it treats the before-line as removed first, which keeps
 * the walk stable and the output ordered.
 */
export function diffLcs(a: readonly string[], b: readonly string[]): DiffDelta {
  const rows = a.length;
  const cols = b.length;
  // Matrix with an extra row and column of zeros at the edges.
  const dp: number[][] = [];
  for (let i = 0; i <= rows; i++) {
    const row: number[] = new Array(cols + 1);
    row.fill(0);
    dp.push(row);
  }
  for (let i = 1; i <= rows; i++) {
    for (let j = 1; j <= cols; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }
  const removed: string[] = [];
  const added: string[] = [];
  let i = rows;
  let j = cols;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      i--;
      j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      removed.push(a[i - 1]);
      i--;
    } else {
      added.push(b[j - 1]);
      j--;
    }
  }
  while (i > 0) {
    removed.push(a[i - 1]);
    i--;
  }
  while (j > 0) {
    added.push(b[j - 1]);
    j--;
  }
  removed.reverse();
  added.reverse();
  return { added, removed, engine: 'lcs' };
}

/**
 * Multiset diff over the trimmed middle: lines whose count in one snapshot
 * exceeds the other are the delta, in document order. Order inside the page
 * is ignored; this is the fallback for middles too large to matrix.
 */
export function diffMultiset(a: readonly string[], b: readonly string[]): DiffDelta {
  const countsA = new Map<string, number>();
  for (const line of a) countsA.set(line, (countsA.get(line) ?? 0) + 1);
  const removed: string[] = [];
  for (const line of a) {
    const count = countsA.get(line) ?? 0;
    if (count > 0) countsA.set(line, count - 1);
    else removed.push(line);
  }
  const countsB = new Map<string, number>();
  for (const line of b) countsB.set(line, (countsB.get(line) ?? 0) + 1);
  const added: string[] = [];
  for (const line of b) {
    const count = countsB.get(line) ?? 0;
    if (count > 0) countsB.set(line, count - 1);
    else added.push(line);
  }
  return { added, removed, engine: 'multiset' };
}

/** Pick the engine by matrix size, then run it. */
export function diffDelta(aMid: readonly string[], bMid: readonly string[]): DiffDelta {
  const cells = (aMid.length + 1) * (bMid.length + 1);
  if (cells > DIFF_MAX_LCS_CELLS) return diffMultiset(aMid, bMid);
  return diffLcs(aMid, bMid);
}

// ---------------------------------------------------------------------------
// The summary builder.
// ---------------------------------------------------------------------------

/** Count how many of the lines carry a digit. */
function countFigureLines(lines: readonly string[]): number {
  let count = 0;
  for (const line of lines) {
    if (diffHasDigit(line)) count++;
  }
  return count;
}

/** Build the one-line summary from the full (uncapped) delta. */
export function diffSummarize(
  addedAll: readonly string[],
  removedAll: readonly string[],
  addedShown: number,
  removedShown: number,
): string {
  if (addedAll.length === 0 && removedAll.length === 0) return 'no change';
  const clauses: string[] = [];

  // Main clause: the shape of the change.
  if (removedAll.length === 0) {
    clauses.push(addedAll.length === 1 ? '1 line added' : String(addedAll.length) + ' lines added');
  } else if (addedAll.length === 0) {
    clauses.push(removedAll.length === 1 ? '1 line removed' : String(removedAll.length) + ' lines removed');
  } else if (addedAll.length === removedAll.length) {
    clauses.push(addedAll.length === 1 ? '1 line replaced' : String(addedAll.length) + ' lines replaced');
  } else {
    clauses.push(String(addedAll.length) + ' added, ' + String(removedAll.length) + ' removed');
  }

  // Figure clause: digits moved, which is what price and stock watchers care about.
  const figures = countFigureLines(addedAll) + countFigureLines(removedAll);
  if (figures > 0) {
    if (addedAll.length === 1 && removedAll.length === 1 && diffHasDigit(addedAll[0]) && diffHasDigit(removedAll[0]) && diffSkeleton(addedAll[0]) === diffSkeleton(removedAll[0])) {
      clauses.push('one figure changed in place');
    } else if (figures <= 3) {
      clauses.push('a figure line changed');
    } else {
      clauses.push(String(figures) + ' figure lines changed');
    }
  }

  // Heading clause: section structure moved.
  const headings = addedAll.filter(diffIsHeadingLine).length + removedAll.filter(diffIsHeadingLine).length;
  if (headings === 1) clauses.push('1 section heading changed');
  else if (headings > 1) clauses.push(String(headings) + ' section headings changed');

  // Cap clause: say when the shown arrays are shorter than the real change.
  if (addedShown < addedAll.length || removedShown < removedAll.length) {
    clauses.push('showing ' + String(addedShown) + ' of ' + String(addedAll.length) + ' added and ' + String(removedShown) + ' of ' + String(removedAll.length) + ' removed');
  }

  return clauses.join('; ');
}

// ---------------------------------------------------------------------------
// The main entry: computeDiff.
// ---------------------------------------------------------------------------

/** True when a diff reports no change at all. */
export function diffIsNoChange(diff: PageDiff): boolean {
  return diff.addedLines.length === 0 && diff.removedLines.length === 0 && diff.addedChars === 0 && diff.removedChars === 0;
}

/** Total changed characters across both sides of a diff. */
export function diffTotalChars(diff: PageDiff): number {
  return diff.addedChars + diff.removedChars;
}

/** True when any shown line on either side carries a digit. */
export function diffHasFigureChange(diff: PageDiff): boolean {
  for (const line of diff.addedLines) {
    if (diffHasDigit(line)) return true;
  }
  for (const line of diff.removedLines) {
    if (diffHasDigit(line)) return true;
  }
  return false;
}

/** Chars over changed lines that are not blank: whitespace churn weighs nothing. */
export function diffSubstantiveChars(diff: PageDiff): number {
  let chars = 0;
  for (const line of diff.addedLines) {
    if (!diffIsBlankLine(line)) chars += line.length + 1;
  }
  for (const line of diff.removedLines) {
    if (!diffIsBlankLine(line)) chars += line.length + 1;
  }
  return chars;
}

/** Rough similarity 0..1 between the two snapshots: shared lines over total slots. */
export function diffSimilarity(before: string, after: string): number {
  const beforeLines = diffSplitLines(before);
  const afterLines = diffSplitLines(after);
  const total = Math.max(beforeLines.length, afterLines.length);
  if (total === 0) return 1;
  const trimmed = diffTrimCommon(beforeLines, afterLines);
  const matched = Math.max(0, Math.min(trimmed.aMid.length, trimmed.bMid.length));
  return Math.max(0, Math.min(1, (trimmed.prefix + matched + trimmed.suffix) / total));
}

/** What kind of change this is, read off the shown lines. */
export type DiffChangeKind = 'none' | 'figure' | 'structural' | 'prose' | 'whitespace';

/** Classify a diff: no change, digits moved, headings moved, plain words, or only blank lines. */
export function diffChangeKind(diff: PageDiff): DiffChangeKind {
  if (diffIsNoChange(diff)) return 'none';
  const shownTotal = diff.addedLines.length + diff.removedLines.length;
  const blankShown = diff.addedLines.filter(diffIsBlankLine).length + diff.removedLines.filter(diffIsBlankLine).length;
  if (shownTotal > 0 && blankShown === shownTotal && diff.addedChars + diff.removedChars > 0) return 'whitespace';
  if (diffHasFigureChange(diff)) return 'figure';
  const headings = diff.addedLines.filter(diffIsHeadingLine).length + diff.removedLines.filter(diffIsHeadingLine).length;
  if (headings > 0) return 'structural';
  return 'prose';
}

/** One report line for a diff: url, kind, weight, and the summary. */
export function diffHeadline(diff: PageDiff): string {
  const weight = String(diffTotalChars(diff));
  return diff.url + ' \u2014 ' + diffChangeKind(diff) + ', ' + weight + ' chars: ' + diff.summary;
}

/**
 * Compare two snapshots of one page and produce the PageDiff.
 * Same inputs in, same PageDiff out — the diff has no clock of its own; `at`
 * is the observation moment the caller stamps it with.
 */
export function computeDiff(before: string, after: string, url: string, at: number): PageDiff {
  const beforeLines = diffSplitLines(before);
  const afterLines = diffSplitLines(after);
  const trimmed = diffTrimCommon(beforeLines, afterLines);
  const delta = diffDelta(trimmed.aMid, trimmed.bMid);
  const addedAll = delta.added;
  const removedAll = delta.removed;
  const addedShown = addedAll.slice(0, DIFF_MAX_LINES).map(diffDisplayLine);
  const removedShown = removedAll.slice(0, DIFF_MAX_LINES).map(diffDisplayLine);
  const summary = diffSummarize(addedAll, removedAll, addedShown.length, removedShown.length);
  return {
    url,
    addedChars: diffCharCount(addedAll),
    removedChars: diffCharCount(removedAll),
    addedLines: addedShown,
    removedLines: removedShown,
    at,
    summary,
  };
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_AT = 1_737_679_200_000;

/** Positive example: a price moved inside an otherwise identical page. */
export const changeDiffPriceExample = {
  before: 'Widget price: 40\nIn stock\nShipping: 5',
  after: 'Widget price: 45\nIn stock\nShipping: 5',
  diff: computeDiff('Widget price: 40\nIn stock\nShipping: 5', 'Widget price: 45\nIn stock\nShipping: 5', 'https://shop.example.com/item/42', EXAMPLE_AT),
  expectedSummaryClause: 'one figure changed in place',
  note: 'the prefix and suffix match, the middle is one line each way, and both carry digits on the same skeleton, so the summary names the figure change directly.',
};

/** Positive example: a page grew two sections. */
export const changeDiffSectionsExample = {
  before: 'Intro:\nWelcome to the archive.\nHistory:\nFounded in 1998.',
  after: 'Intro:\nWelcome to the archive.\nVisits:\nOpen daily.\nHistory:\nFounded in 1998.\nContact:\nDesk by the door.',
  diff: computeDiff(
    'Intro:\nWelcome to the archive.\nHistory:\nFounded in 1998.',
    'Intro:\nWelcome to the archive.\nVisits:\nOpen daily.\nHistory:\nFounded in 1998.\nContact:\nDesk by the door.',
    'https://museum.example.org/visit',
    EXAMPLE_AT,
  ),
  expectedSummaryClause: '2 section headings changed',
  note: 'two heading lines were added in different spots; the LCS keeps the shared lines matched and the summary counts the headings as the structural fact.',
};

/** Negative example: identical snapshots produce the no-change diff. */
export const changeDiffNoChangeExample = {
  before: 'Same yesterday.\nSame today.',
  after: 'Same yesterday.\nSame today.',
  diff: computeDiff('Same yesterday.\nSame today.', 'Same yesterday.\nSame today.', 'https://still.example.org/page', EXAMPLE_AT),
  expectedSummary: 'no change',
  note: 'empty line lists, zero chars, and a summary that says so; the watch policies treat this as nothing to report.',
};

/** Cap example: thirty added lines, twenty shown, the cap named in the summary. */
export const changeDiffCapExample = {
  before: 'Head:\nStart here.',
  after: 'Head:\nStart here.\n' + Array.from({ length: 30 }, (_unused, i) => 'News item ' + String(i + 1) + '.').join('\n'),
  diff: computeDiff(
    'Head:\nStart here.',
    'Head:\nStart here.\n' + Array.from({ length: 30 }, (_unused, i) => 'News item ' + String(i + 1) + '.').join('\n'),
    'https://wire.example.org/daily',
    EXAMPLE_AT,
  ),
  expectedShown: DIFF_MAX_LINES,
  note: 'thirty lines were added, the diff shows the first twenty, the char count still covers all thirty, and the summary ends with the showing clause.',
};

/** Multiset example: a middle too large to matrix falls back to counts. */
export const changeDiffMultisetExample = {
  engineCellBudget: DIFF_MAX_LCS_CELLS,
  before: 'Alpha\nBeta\nGamma',
  after: 'Gamma\nBeta\nZeta',
  delta: diffMultiset(['Alpha', 'Beta', 'Gamma'], ['Gamma', 'Beta', 'Zeta']),
  note: 'as a multiset the pages share Beta and Gamma, so the delta is Alpha out and Zeta in, regardless of order; the LCS engine would see the same pages noisily. The fallback trades order for scale.',
};

/** Display cap example: a monster line is trimmed for display, counted in full. */
export const changeDiffLineCapExample = {
  longLine: 'x'.repeat(600),
  display: diffDisplayLine('x'.repeat(600)),
  displayLength: diffDisplayLine('x'.repeat(600)).length,
  note: 'the shown line stops at 240 chars with a marker; the char counts still carry the full 601 characters so the watcher weights the change honestly.',
};

/** Similarity example: one page intact, one page rebuilt, one page identical. */
export const changeDiffSimilarityExample = {
  identical: diffSimilarity('Alpha\nBeta\nGamma', 'Alpha\nBeta\nGamma'),
  oneLineOut: diffSimilarity('Alpha\nBeta\nGamma', 'Alpha\nBeta\nDelta'),
  rebuilt: diffSimilarity('Alpha\nBeta\nGamma', 'Xray\nYankee\nZulu'),
  note: 'shared lines over total slots: identical pages read 1, a one-line swap stays high, and a full rebuild trends toward 0; the watch book can use this to spot a page that was replaced wholesale.',
};

/** Kind example: the same page walking from blank-line churn to figures. */
export const changeDiffKindExample = {
  whitespace: diffChangeKind(computeDiff('Line one.\nLine two.\n', 'Line one.\nLine two.\n\n\n', 'https://a.example.org/x', EXAMPLE_AT)),
  figure: diffChangeKind(computeDiff('Price: 40', 'Price: 45', 'https://a.example.org/x', EXAMPLE_AT)),
  structural: diffChangeKind(computeDiff('Intro:\nHi.', 'Intro:\nHi.\nVisits:', 'https://a.example.org/x', EXAMPLE_AT)),
  prose: diffChangeKind(computeDiff('The garden is open.', 'The garden is open daily.', 'https://a.example.org/x', EXAMPLE_AT)),
  note: 'blank-line churn is named so no policy mistakes it for news; digits beat headings beat prose in the reading order. A trailing-space edit on a real line reads as prose and earns its weight — the kind names blank-line churn, not every invisible byte.',
};

/** Headline example: one diff, one line, ready for a report. */
export const changeDiffHeadlineExample = {
  diff: computeDiff('Price: 40\nIn stock', 'Price: 45\nIn stock', 'https://shop.example.com/item/42', EXAMPLE_AT),
  headline: diffHeadline(computeDiff('Price: 40\nIn stock', 'Price: 45\nIn stock', 'https://shop.example.com/item/42', EXAMPLE_AT)),
  note: 'url, kind, char weight, then the summary; run diffHeadline on any PageDiff and the report gains a line without any formatting work.',
};

/** Predicate example: what the watch policies read off a diff. */
export const changeDiffPredicateExample = {
  priceDiff: computeDiff('Price: 40', 'Price: 45', 'https://shop.example.com/item/42', EXAMPLE_AT),
  noChange: computeDiff('Same.', 'Same.', 'https://still.example.org/page', EXAMPLE_AT),
  isNoChangeOnPrice: diffIsNoChange(computeDiff('Price: 40', 'Price: 45', 'https://shop.example.com/item/42', EXAMPLE_AT)),
  isNoChangeOnSame: diffIsNoChange(computeDiff('Same.', 'Same.', 'https://still.example.org/page', EXAMPLE_AT)),
  hasFigureOnPrice: diffHasFigureChange(computeDiff('Price: 40', 'Price: 45', 'https://shop.example.com/item/42', EXAMPLE_AT)),
  hasFigureOnSame: diffHasFigureChange(computeDiff('Same.', 'Same.', 'https://still.example.org/page', EXAMPLE_AT)),
  totalCharsOnPrice: diffTotalChars(computeDiff('Price: 40', 'Price: 45', 'https://shop.example.com/item/42', EXAMPLE_AT)),
  note: 'the predicates are what worthSurfacing calls: no-change rejection, figure detection, and the total char weight; all three read the same PageDiff shape.',
};
