/**
 * Turns words into minutes at an honest pace, and turns raw page text into
 * the one readable view the reader pane shows: title, blocks, outline, and
 * the receipts for what was removed.
 */

import type { ReadableView } from '../types';
import { stripBoilerplate } from './boilerplate';
import { selectMainContent, countWordsOf } from './density';
import { buildOutline } from './outline';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const readingTimeName: string = 'Reading Time and View Assembly';

/** What the module is for, in one sentence. */
export const readingTimePurpose: string =
  'Converts word counts into minutes at a stated pace, and assembles the ReadableView the reader pane shows from raw page text.';

/** Operator note. */
export const readingTimeNote: string =
  'The pace is a published constant, not a personality trait: 220 words per minute, dropping to 190 past the sustained-attention line, rounded to a tenth of a minute.';

/** Why the pace drops, in prose. */
export const readingTimePaceNote: string =
  'The first fifteen hundred words ride on fresh attention; after that, comprehension slows and the estimate should say so instead of flattering the page.';

/** Why short pieces round up, in prose. */
export const readingTimeFloorNote: string =
  'One minute is the floor for any non-empty text. A forty-word note still costs a click, a scroll, and a moment of context, and the number should admit that.';

/** What the view keeps, in prose. */
export const readingTimeViewNote: string =
  'The view carries the selected main content, the outline from the stripped blocks, the word count of what is shown, and the count of furniture removed. Every number traces back to a step.';

// ---------------------------------------------------------------------------
// Pace constants.
// ---------------------------------------------------------------------------

/** Baseline reading pace, words per minute. */
export const READING_WPM = 220;

/** Words before the sustained-attention slowdown begins. */
export const SUSTAINED_THRESHOLD_WORDS = 1500;

/** Pace after the sustained-attention line, words per minute. */
export const SUSTAINED_WPM = 190;

/** Smallest non-zero estimate, in minutes. */
export const MIN_MINUTES = 1;

/** Longest title a view carries. */
export const VIEW_TITLE_MAX = 120;

/** Title used when the text offers nothing better. */
export const DEFAULT_VIEW_TITLE = 'Untitled';

// ---------------------------------------------------------------------------
// Word counts and pace.
// ---------------------------------------------------------------------------

/** Words in one text unit: lowercase letters, digits, and inner apostrophes. */
export function countWords(text: string): number {
  return countWordsOf(text).length;
}

/**
 * Reading minutes for a word count. Zero words cost zero minutes; the first
 * 1500 words run at the baseline pace, the rest at the sustained pace, and
 * any non-zero estimate rounds up to the floor. Pure.
 */
export function readingMinutes(words: number): number {
  const total = Math.max(0, Math.round(words));
  if (total === 0) return 0;
  const fastWords = Math.min(total, SUSTAINED_THRESHOLD_WORDS);
  const slowWords = Math.max(0, total - SUSTAINED_THRESHOLD_WORDS);
  const rawMinutes = fastWords / READING_WPM + slowWords / SUSTAINED_WPM;
  const rounded = Math.round(rawMinutes * 10) / 10;
  return Math.max(MIN_MINUTES, rounded);
}

/** Inverse: words needed for a target number of minutes. Pure. */
export function wordsForMinutes(minutes: number): number {
  const target = Math.max(0, minutes);
  if (target === 0) return 0;
  const fastCapacity = SUSTAINED_THRESHOLD_WORDS / READING_WPM;
  if (target <= fastCapacity) return Math.round(target * READING_WPM);
  const slowMinutes = target - fastCapacity;
  return SUSTAINED_THRESHOLD_WORDS + Math.round(slowMinutes * SUSTAINED_WPM);
}

/** One-line prose summary of the pace for a word count. */
export function paceBrief(words: number): string {
  const minutes = readingMinutes(words);
  if (words <= 0) return 'No words to read; no minutes charged.';
  if (words <= SUSTAINED_THRESHOLD_WORDS) {
    return String(words) + ' words; about ' + minutes.toFixed(1) + ' min at ' + String(READING_WPM) + ' wpm.';
  }
  const fastMinutes = SUSTAINED_THRESHOLD_WORDS / READING_WPM;
  return (
    String(words) + ' words; about ' + minutes.toFixed(1) + ' min (' + fastMinutes.toFixed(1) +
    ' min at the baseline, the rest at ' + String(SUSTAINED_WPM) + ' wpm past the attention line).'
  );
}

// ---------------------------------------------------------------------------
// Title guessing.
// ---------------------------------------------------------------------------

/** Clean emphasis marks and leading markers off a candidate title line. */
function cleanTitleLine(line: string): string {
  let work = line.trim();
  work = work.replace(/^#{1,6}\s+/, '');
  work = work.replace(/^[-*\u2022]\s+/, '');
  work = work.replace(/\*\*(.+?)\*\*/g, '$1');
  work = work.replace(/__(.+?)__/g, '$1');
  work = work.replace(/\s+/g, ' ');
  return work.trim();
}

/**
 * Guess the view title from raw text, best evidence first: a markdown-style
 * first heading, then the first clean line, then the fallback. Pure.
 */
export function guessViewTitle(raw: string, fallback: string = DEFAULT_VIEW_TITLE): string {
  const heading = /^#\s+(.+)$/m.exec(raw);
  if (heading !== null) {
    const candidate = cleanTitleLine(heading[1]);
    if (candidate.length > 0) return candidate.slice(0, VIEW_TITLE_MAX);
  }
  for (const line of raw.split(/\r?\n/)) {
    const candidate = cleanTitleLine(line);
    if (candidate.length < 4) continue;
    if (candidate.length > VIEW_TITLE_MAX) continue;
    if (/[.!?]$/.test(candidate)) continue;
    return candidate.slice(0, VIEW_TITLE_MAX);
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// View assembly.
// ---------------------------------------------------------------------------

/**
 * Assemble the ReadableView from raw page text and a page title.
 * Pipeline: strip furniture, select main content, build the outline from the
 * stripped blocks, count the words that are actually shown. Pure.
 */
export function readableViewFrom(raw: string, title: string): ReadableView {
  const stripped = stripBoilerplate(raw);
  const selection = selectMainContent(stripped.blocks);
  const outline = buildOutline(stripped.blocks);
  const words = selection.blocks.reduce((total, block) => total + countWords(block), 0);
  return {
    title,
    blocks: selection.blocks,
    outline,
    wordCount: words,
    readingMinutes: readingMinutes(words),
    density: selection.density,
    boilerplateRemoved: stripped.removed,
  };
}

/** Assemble a view that guesses its own title from the text. Pure. */
export function readableViewGuessingTitle(raw: string): ReadableView {
  const strippedPreview = stripBoilerplate(raw);
  const title = guessViewTitle(strippedPreview.blocks.join('\n\n'));
  return readableViewFrom(raw, title);
}

/** One-line prose summary of a view, for the reader pane header. */
export function viewSummary(view: ReadableView): string {
  const outlinePart = view.outline.length === 0 ? 'no outline' : String(view.outline.length) + ' heading(s)';
  const removedPart = view.boilerplateRemoved === 0 ? 'nothing stripped' : String(view.boilerplateRemoved) + ' furniture unit(s) stripped';
  return (
    view.title + ' — ' + String(view.wordCount) + ' words, ' + view.readingMinutes.toFixed(1) +
    ' min, density ' + view.density.toFixed(2) + '; ' + outlinePart + '; ' + removedPart + '.'
  );
}

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the pace conversion. */
export interface PaceExample {
  readonly words: number;
  readonly expectedMinutes: number;
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const paceExamples: readonly PaceExample[] = [
  {
    words: 0,
    expectedMinutes: 0,
    why: 'Nothing to read, nothing charged; the estimate refuses to round up from nothing.',
  },
  {
    words: 220,
    expectedMinutes: 1,
    why: 'One minute at the baseline, exactly; the constant and the example agree by construction.',
  },
  {
    words: 440,
    expectedMinutes: 2,
    why: 'Two clean baseline minutes; doubling the words doubles the estimate.',
  },
  {
    words: 1000,
    expectedMinutes: 4.5,
    why: '1000 words at 220 wpm is 4.55 raw, rounded to a tenth; the estimate stays slightly honest about the remainder.',
  },
  {
    words: 3000,
    expectedMinutes: 14.7,
    why: 'The first 1500 words run at 220, the second 1500 at 190; the slowdown is the estimate admitting what attention does.',
  },
  {
    words: 50,
    expectedMinutes: 1,
    why: 'Short pieces round up to the floor; a note still costs the click and the context switch.',
  },
];

/** One worked example for view assembly. */
export interface ViewExample {
  readonly name: string;
  readonly title: string;
  readonly raw: string;
  readonly expectedBlocks: number;
  readonly expectedRemoved: number;
  readonly expectedOutline: readonly string[];
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const viewExamples: readonly ViewExample[] = [
  {
    name: 'article with furniture',
    title: 'Field Notes, Week 12',
    raw: [
      'Skip to content',
      '',
      'The ledger works. Twelve weeks in, the daily page holds one paragraph and one number, and the habit has stuck through two trips and one hospital week.',
      '',
      'We use cookies to improve your experience.',
      '',
      'All rights reserved.',
    ].join('\n'),
    expectedBlocks: 1,
    expectedRemoved: 3,
    expectedOutline: [],
    why: 'Three furniture blocks drop and one prose block survives; the outline is empty because a single paragraph is a flow, not a structure.',
  },
  {
    name: 'structured notes',
    title: 'Ledger Setup',
    raw: [
      '# Ledger Setup',
      '',
      'Install the tool first, then read the ledger once before changing anything, and keep the first week about watching instead of fixing.',
      '',
      'Requirements',
      '',
      'One disk, one plan, and a calm afternoon. Nothing exotic, nothing urgent.',
      '',
      'Subscribe to updates',
      '',
      'Verification',
      '',
      'Check the totals once, then stop; the point of a ledger is that it holds still while you read it.',
    ].join('\n'),
    expectedBlocks: 2,
    expectedRemoved: 1,
    expectedOutline: ['Ledger Setup', 'Requirements', 'Verification'],
    why: 'The subscription hook drops; the densest run keeps the title block and the first paragraph, and the outline comes from all stripped blocks, where the hash heading and the two title-case lines qualify.',
  },
  {
    name: 'short note',
    title: 'Reminder',
    raw: 'Water the plant by the window before Friday.',
    expectedBlocks: 1,
    expectedRemoved: 0,
    expectedOutline: [],
    why: 'One block, nothing stripped, no structure; the reading time still rounds up to the floor because the click is real.',
  },
];

/** One worked example for title guessing. */
export interface TitleExample {
  readonly raw: string;
  readonly expectedTitle: string;
  readonly why: string;
}

/** Examples for guessViewTitle; expectations are exact strings. */
export const titleExamples: readonly TitleExample[] = [
  {
    raw: '# Field Notes, Week 12\n\nThe week in one paragraph.',
    expectedTitle: 'Field Notes, Week 12',
    why: 'A markdown-style heading wins first; the emphasis marks and hashes come off and the text stays.',
  },
  {
    raw: 'The ledger, week twelve\n\nTwelve weeks in, the daily ledger holds.',
    expectedTitle: 'The ledger, week twelve',
    why: 'No heading, so the first clean line stands in; it is short, unpunctuated, and clearly a name.',
  },
  {
    raw: 'Twelve weeks in, the daily ledger holds one paragraph and one number, and the habit has stuck.',
    expectedTitle: 'Untitled',
    why: 'The only line ends with a period and runs long, so nothing qualifies; the view says Untitled rather than quoting prose.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function readingTimeDiagnostics(): {
  readonly module: string;
  readonly baselineWpm: number;
  readonly sustainedWpm: number;
  readonly thresholdWords: number;
  readonly ready: boolean;
} {
  const sample = readableViewFrom(viewExamples[1].raw, viewExamples[1].title);
  const ready =
    readingMinutes(0) === 0 &&
    readingMinutes(220) === 1 &&
    readingMinutes(3000) === 14.7 &&
    sample.blocks.length === viewExamples[1].expectedBlocks &&
    sample.boilerplateRemoved === viewExamples[1].expectedRemoved &&
    sample.outline.length === viewExamples[1].expectedOutline.length &&
    wordsForMinutes(1) === 220;
  return {
    module: 'reading-time',
    baselineWpm: READING_WPM,
    sustainedWpm: SUSTAINED_WPM,
    thresholdWords: SUSTAINED_THRESHOLD_WORDS,
    ready,
  };
}
