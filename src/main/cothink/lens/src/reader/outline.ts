/**
 * Finds the headings a page left behind once the markup is gone: short clean
 * lines, numbering, hashes, and the shape of what follows them.
 */

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const outlineName: string = 'Outline Builder';

/** What the module is for, in one sentence. */
export const outlinePurpose: string =
  'Detects heading-like blocks in plain text, cleans them into outline entries, and returns the page structure in reading order.';

/** Operator note. */
export const outlineNote: string =
  'Headings are guessed from shape, because after sanitization that is all that survives. The guess errs toward prose: a line must earn its place with more than shortness.';

/** Why shortness alone never qualifies, in prose. */
export const outlineThresholdNote: string =
  'A short clean line scores three, three and a half with a longer block after it. The threshold is four: structure needs title case, all caps, numbering, or a hash, not just shortness.';

/** What cleaning does and does not touch, in prose. */
export const outlineCleaningNote: string =
  'Cleaning strips hashes, bullets, emphasis marks, and trailing colons. Numbering prefixes stay, because "1. Get started" is an outline entry, not noise.';

// ---------------------------------------------------------------------------
// Word and shape catalogs.
// ---------------------------------------------------------------------------

/** Small words that stay lowercase in real title case. */
export const SMALL_WORDS: readonly string[] = [
  'a', 'an', 'the', 'of', 'and', 'or', 'to', 'in', 'on', 'for',
  'with', 'at', 'by', 'from', 'as', 'is', 'was', 'via', 'per',
];

/** Is this word small enough to stay lowercase in a heading? */
export function isSmallWord(word: string): boolean {
  return SMALL_WORDS.includes(word.toLowerCase());
}

/**
 * Title case: most content words start with a capital followed by lowercase.
 * Acronyms and all-caps words do not count as capitalized; they have a
 * separate signal.
 */
export function isTitleCase(text: string): boolean {
  const words = text.split(/\s+/).filter((word) => /[A-Za-z]/.test(word));
  if (words.length === 0) return false;
  let considered = 0;
  let capitalized = 0;
  for (const word of words) {
    const lowerSmall = isSmallWord(word) && !/^[A-Z]/.test(word);
    if (lowerSmall) continue;
    considered++;
    if (/^[A-Z][a-z0-9]/.test(word)) capitalized++;
  }
  return considered > 0 && capitalized / considered >= 0.6;
}

/** All caps: no lowercase letters at all, and at least two letters present. */
export function isAllCaps(text: string): boolean {
  if (!/[A-Z]{2}/.test(text)) return false;
  return !/[a-z]/.test(text);
}

/** Markdown hash prefix, one to six hashes then a space. */
export const MARKDOWN_HEADING_PATTERN = /^#{1,6}\s+\S/;

/** Numbering prefix: arabic dotted, roman, or single-letter, then a bracket. */
export const NUMBERING_PREFIX_PATTERN = /^(\d+(\.\d+)*|[IVXLCDM]+|[A-Z])[.)]\s+\S/;

/** Bullet prefix, hyphen, asterisk, or dot. */
export const BULLET_PREFIX_PATTERN = /^[-*\u2022]\s+\S/;

// ---------------------------------------------------------------------------
// Heading signals.
// ---------------------------------------------------------------------------

/** Score at or above which a block is treated as a heading. */
export const HEADING_MIN_SCORE = 4;

/** Longest line that can be a heading. */
export const HEADING_MAX_CHARS = 80;

/** Most words a heading may carry. */
export const HEADING_MAX_WORDS = 12;

/** The scored evidence that a block is a heading. */
export interface HeadingSignal {
  /** Sum of the component scores. */
  readonly score: number;
  /** Which components fired, in order, for display. */
  readonly reasons: readonly string[];
}

/**
 * Score one block as a heading candidate, with the block that follows it.
 * Pure: same blocks, same signal.
 */
export function headingSignalFor(block: string, next: string | undefined): HeadingSignal {
  const trimmed = block.trim();
  const reasons: string[] = [];
  let score = 0;
  if (MARKDOWN_HEADING_PATTERN.test(trimmed)) {
    score += 2;
    reasons.push('markdown-hash');
  } else if (NUMBERING_PREFIX_PATTERN.test(trimmed)) {
    score += 1.5;
    reasons.push('numbering-prefix');
  } else if (BULLET_PREFIX_PATTERN.test(trimmed) && trimmed.length <= 60) {
    score += 0.5;
    reasons.push('bullet');
  }
  if (trimmed.length > 0 && trimmed.length <= HEADING_MAX_CHARS) {
    score += 1;
    reasons.push('short-line');
  }
  const words = trimmed.split(/\s+/).filter((word) => word.length > 0);
  if (words.length >= 1 && words.length <= HEADING_MAX_WORDS) {
    score += 1;
    reasons.push('few-words');
  }
  if (!/[.!?,;:]$/.test(trimmed)) {
    score += 1;
    reasons.push('no-terminal-punctuation');
  }
  if (isTitleCase(trimmed)) {
    score += 1;
    reasons.push('title-case');
  } else if (isAllCaps(trimmed)) {
    score += 1;
    reasons.push('all-caps');
  }
  if (next !== undefined && next.trim().length > trimmed.length * 2) {
    score += 0.5;
    reasons.push('followed-by-longer-block');
  }
  return { score, reasons };
}

/** Would this block, with this next block, be read as a heading? */
export function isHeadingLike(block: string, next: string | undefined): boolean {
  return headingSignalFor(block, next).score >= HEADING_MIN_SCORE;
}

// ---------------------------------------------------------------------------
// Cleaning and assembly.
// ---------------------------------------------------------------------------

/** Shortest text an outline entry may carry. */
export const OUTLINE_MIN_CHARS = 3;

/** Most entries one outline keeps. */
export const OUTLINE_CAP = 48;

/** Clean one heading candidate into an outline entry. Pure. */
export function cleanHeadingText(block: string): string {
  let work = block.trim();
  work = work.replace(/^#{1,6}\s+/, '');
  work = work.replace(/^[-*\u2022]\s+/, '');
  work = work.replace(/\*\*(.+?)\*\*/g, '$1');
  work = work.replace(/__(.+?)__/g, '$1');
  work = work.replace(/`([^`]*)`/g, '$1');
  work = work.replace(/\s+/g, ' ');
  work = work.trim();
  if (work.endsWith(':')) work = work.slice(0, -1).trim();
  return work;
}

/**
 * Build the outline: heading-like blocks in order, cleaned, deduplicated by
 * case-folded text, capped. Pure.
 */
export function buildOutline(blocks: readonly string[]): readonly string[] {
  const outline: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    const next = index + 1 < blocks.length ? blocks[index + 1] : undefined;
    if (headingSignalFor(block, next).score < HEADING_MIN_SCORE) continue;
    const heading = cleanHeadingText(block);
    if (heading.length < OUTLINE_MIN_CHARS) continue;
    const key = heading.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    outline.push(heading);
    if (outline.length >= OUTLINE_CAP) break;
  }
  return outline;
}

/**
 * Outline with the page title as the first entry, when the title is real.
 * The title never appears twice. Pure.
 */
export function outlineWithTitle(blocks: readonly string[], title: string): readonly string[] {
  const outline = buildOutline(blocks);
  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) return outline;
  const rest = outline.filter((entry) => entry.toLowerCase() !== trimmedTitle.toLowerCase());
  return [trimmedTitle, ...rest];
}

// ---------------------------------------------------------------------------
// Prose reporting.
// ---------------------------------------------------------------------------

/** One-line prose summary of an outline, for the reader pane. */
export function outlineBrief(blocks: readonly string[]): string {
  const outline = buildOutline(blocks);
  if (outline.length === 0) {
    return blocks.length === 0
      ? 'No blocks, so no outline.'
      : 'No headings detected in ' + String(blocks.length) + ' block(s); the page reads as one flow.';
  }
  return String(outline.length) + ' heading(s); first: ' + outline[0] + (outline.length > 1 ? '; last: ' + outline[outline.length - 1] : '');
}

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the outline builder. */
export interface OutlineExample {
  readonly name: string;
  readonly blocks: readonly string[];
  readonly expectedOutline: readonly string[];
  readonly why: string;
}

/** Filler paragraph used by the examples; long enough to feed the next-block signal. */
export const OUTLINE_EXAMPLE_PARAGRAPH: string =
  'Install the tool first, then read the ledger once before changing anything. The first week is about watching, not fixing, and the notes you take while watching are the ones that pay off later when something finally breaks.';

/** Examples the console and the drill harness render; expectations are exact. */
export const outlineExamples: readonly OutlineExample[] = [
  {
    name: 'markdown headings',
    blocks: [
      '# Setup Guide',
      OUTLINE_EXAMPLE_PARAGRAPH,
      '## Requirements',
      OUTLINE_EXAMPLE_PARAGRAPH,
      '1. Get started',
      OUTLINE_EXAMPLE_PARAGRAPH,
      '## Verification',
      OUTLINE_EXAMPLE_PARAGRAPH,
    ],
    expectedOutline: ['Setup Guide', 'Requirements', '1. Get started', 'Verification'],
    why: 'Hash prefixes score highest, the numbered line earns its prefix, and cleaning strips the hashes while keeping the number; each heading sits before a longer paragraph.',
  },
  {
    name: 'bare title-case headings',
    blocks: [
      'Introduction',
      OUTLINE_EXAMPLE_PARAGRAPH,
      'Setup',
      OUTLINE_EXAMPLE_PARAGRAPH,
      'Anyone tried it',
      OUTLINE_EXAMPLE_PARAGRAPH,
      'Costs',
      OUTLINE_EXAMPLE_PARAGRAPH,
    ],
    expectedOutline: ['Introduction', 'Setup', 'Costs'],
    why: 'Single-word title-case lines reach exactly four and qualify; the conversational fragment reaches three and a half with the next-block bonus and stays prose where it belongs.',
  },
  {
    name: 'numbered and lettered sections',
    blocks: [
      '1. Get started',
      OUTLINE_EXAMPLE_PARAGRAPH,
      '2. Set the budget',
      OUTLINE_EXAMPLE_PARAGRAPH,
      'A. Weekly review',
      OUTLINE_EXAMPLE_PARAGRAPH,
    ],
    expectedOutline: ['1. Get started', '2. Set the budget', 'A. Weekly review'],
    why: 'Numbering prefixes plus shortness, word count, and the missing period carry the four line on their own; title case is absent and not needed.',
  },
  {
    name: 'deduplication',
    blocks: [
      'Introduction',
      OUTLINE_EXAMPLE_PARAGRAPH,
      'Introduction',
      OUTLINE_EXAMPLE_PARAGRAPH,
    ],
    expectedOutline: ['Introduction'],
    why: 'The same heading appears twice in the source; the outline keeps it once, because structure is a set of places, not a tally.',
  },
  {
    name: 'all-caps section labels',
    blocks: [
      'QUICK START',
      OUTLINE_EXAMPLE_PARAGRAPH,
      'TROUBLESHOOTING',
      OUTLINE_EXAMPLE_PARAGRAPH,
    ],
    expectedOutline: ['QUICK START', 'TROUBLESHOOTING'],
    why: 'Caps words are not title case by the strict definition, so the all-caps signal carries them; the text stays as written because shouting is the page style here.',
  },
  {
    name: 'prose only',
    blocks: [
      'The ledger works, and this week it survived a holiday and a server move without losing a single entry.',
      OUTLINE_EXAMPLE_PARAGRAPH,
    ],
    expectedOutline: [],
    why: 'Both blocks end in punctuation and run long; nothing short and clean exists, so the outline is empty rather than invented.',
  },
  {
    name: 'empty input',
    blocks: [],
    expectedOutline: [],
    why: 'Nothing in, nothing out; the builder does not invent structure for an empty page.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function outlineDiagnostics(): {
  readonly module: string;
  readonly threshold: number;
  readonly cap: number;
  readonly smallWords: number;
  readonly ready: boolean;
} {
  const hashProbe = headingSignalFor('# Setup Guide', OUTLINE_EXAMPLE_PARAGRAPH);
  const proseProbe = headingSignalFor(
    'The ledger works, and this week it survived a holiday and a server move without losing a single entry.',
    OUTLINE_EXAMPLE_PARAGRAPH,
  );
  const outlineProbe = buildOutline(['Introduction', OUTLINE_EXAMPLE_PARAGRAPH]);
  const ready =
    hashProbe.score >= HEADING_MIN_SCORE &&
    proseProbe.score < HEADING_MIN_SCORE &&
    outlineProbe.length === 1 &&
    outlineProbe[0] === 'Introduction' &&
    isTitleCase('Setup Guide') &&
    !isTitleCase('QUICK START') &&
    isAllCaps('QUICK START');
  return {
    module: 'outline',
    threshold: HEADING_MIN_SCORE,
    cap: OUTLINE_CAP,
    smallWords: SMALL_WORDS.length,
    ready,
  };
}
