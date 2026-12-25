/**
 * Scores how much a block reads like writing and how little it reads like
 * furniture, then picks the densest run of blocks as the main content.
 */

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const densityName: string = 'Text Density Scorer';

/** What the module is for, in one sentence. */
export const densityPurpose: string =
  'Scores each text block for how much it reads like writing rather than navigation, and selects the densest contiguous run of blocks as the main content.';

/** Operator note. */
export const densityNote: string =
  'Density is a ratio, not a judgment of quality. A forum thread scores high because comments are content there; a nav bar scores low anywhere it appears.';

/** The exact formula, stated once, so the number is never mysterious. */
export const DENSITY_FORMULA: string =
  'density = (non-whitespace chars / max(1, link-proxy words)) * (0.4 + 0.6 * punctuation balance) * (0.5 + 0.5 * min(1, stopword ratio / 0.3)); punctuation balance is sentence enders over all punctuation, and the result rounds to two decimals.';

/** Why length dominates the base term, stated plainly. */
export const densityLengthNote: string =
  'With no link-proxy words the base term is simply the character count, so the selector favors the longest clean prose run; with link words present, each one divides. That asymmetry is the point.';

/** Why a floor exists instead of a hard pick, in prose. */
export const densityFloorNote: string =
  'If nothing reaches the threshold, the whole text is kept. A page of short comments beats a wrong pick, and the profile can lower the floor to say so.';

// ---------------------------------------------------------------------------
// Word catalogs.
// ---------------------------------------------------------------------------

/** Common English function words; prose is full of them, menus are not. */
export const STOPWORDS: readonly string[] = [
  'the', 'of', 'and', 'a', 'to', 'in', 'is', 'that', 'it', 'for',
  'as', 'with', 'was', 'on', 'are', 'by', 'this', 'be', 'from', 'or',
  'an', 'which', 'one', 'had', 'not', 'but', 'what', 'all', 'were', 'when',
  'we', 'there', 'can', 'been', 'more', 'if', 'will', 'would', 'about', 'their',
  'other', 'new', 'some', 'could', 'time', 'these', 'two', 'may', 'then', 'do',
  'they', 'i',
];

/** Words that mostly show up in navigation, share rows, and widget labels. */
export const LINK_PROXY_WORDS: readonly string[] = [
  'home', 'about', 'contact', 'faq', 'search', 'menu', 'login', 'sign', 'signout', 'subscribe',
  'share', 'tweet', 'facebook', 'twitter', 'instagram', 'linkedin', 'youtube', 'reddit', 'email', 'print',
  'comment', 'comments', 'reply', 'next', 'previous', 'read', 'click', 'here', 'download', 'tags',
  'posted', 'permalink', 'archive', 'category', 'author', 'related', 'popular', 'recent', 'back', 'top',
  'skip', 'privacy', 'terms', 'cookie', 'cookies', 'sponsor', 'shop', 'cart', 'checkout',
];

/** Is this word a common function word? */
export function isStopword(word: string): boolean {
  return STOPWORDS.includes(word.toLowerCase());
}

/** Is this word a navigation proxy? */
export function isLinkProxyWord(word: string): boolean {
  return LINK_PROXY_WORDS.includes(word.toLowerCase());
}

// ---------------------------------------------------------------------------
// Formula constants.
// ---------------------------------------------------------------------------

/** Stopword ratio treated as full prose. */
export const DENSITY_STOPWORD_PIVOT = 0.3;

/** Weight floor for the punctuation-balance factor. */
export const DENSITY_BALANCE_FLOOR = 0.4;

/** Default density floor when a profile does not name one. */
export const DEFAULT_DENSITY_FLOOR = 14;

/** Largest contiguous run the selector will pick. */
export const MAIN_WINDOW_MAX = 10;

// ---------------------------------------------------------------------------
// Scoring helpers.
// ---------------------------------------------------------------------------

/** Words in one text unit, lowercase, letters and digits and inner apostrophes. */
export function countWordsOf(text: string): readonly string[] {
  const match = text.toLowerCase().match(/[a-z0-9']+/g);
  return match === null ? [] : match;
}

/** Link-proxy words found in one text unit. */
export function linkProxyWordsOf(text: string): readonly string[] {
  return countWordsOf(text).filter((word) => isLinkProxyWord(word));
}

/** Share of words that are common function words, 0 to 1. */
export function stopwordRatioOf(text: string): number {
  const words = countWordsOf(text);
  if (words.length === 0) return 0;
  const stopCount = words.filter((word) => isStopword(word)).length;
  return stopCount / words.length;
}

/** Sentence enders over all punctuation, 0 to 1; 1 when there is no punctuation at all. */
export function punctuationBalanceOf(text: string): number {
  const all = text.match(/[.,;:!?()[\]{}"'-]/g);
  if (all === null || all.length === 0) return 1;
  const enders = text.match(/[.!?]/g);
  const enderCount = enders === null ? 0 : enders.length;
  return enderCount / all.length;
}

/** Non-whitespace character count of one text unit. */
export function compactCharsOf(text: string): number {
  return text.replace(/\s+/g, '').length;
}

// ---------------------------------------------------------------------------
// Block density.
// ---------------------------------------------------------------------------

/**
 * Density score of one block under DENSITY_FORMULA. Zero for empty blocks.
 * Pure: same block, same number.
 */
export function blockDensity(block: string): number {
  const chars = compactCharsOf(block);
  if (chars === 0) return 0;
  const words = countWordsOf(block);
  if (words.length === 0) return 0;
  const linkWords = linkProxyWordsOf(block).length;
  const base = chars / Math.max(1, linkWords);
  const balance = punctuationBalanceOf(block);
  const balanceFactor = DENSITY_BALANCE_FLOOR + (1 - DENSITY_BALANCE_FLOOR) * balance;
  const stopFactor = 0.5 + 0.5 * Math.min(1, stopwordRatioOf(block) / DENSITY_STOPWORD_PIVOT);
  const density = base * balanceFactor * stopFactor;
  return Math.round(density * 100) / 100;
}

/** Mean density across blocks, rounded to two decimals; 0 for no blocks. */
export function meanDensity(blocks: readonly string[]): number {
  if (blocks.length === 0) return 0;
  const sum = blocks.reduce((total, block) => total + blockDensity(block), 0);
  return Math.round((sum / blocks.length) * 100) / 100;
}

/** Highest and lowest density across blocks, for a quick spread check. */
export function densitySpread(blocks: readonly string[]): { readonly max: number; readonly min: number; readonly spread: number } {
  if (blocks.length === 0) return { max: 0, min: 0, spread: 0 };
  const scores = blocks.map((block) => blockDensity(block));
  const max = Math.round(Math.max(...scores) * 100) / 100;
  const min = Math.round(Math.min(...scores) * 100) / 100;
  return { max, min, spread: Math.round((max - min) * 100) / 100 };
}

// ---------------------------------------------------------------------------
// Block classes.
// ---------------------------------------------------------------------------

/** Bands for a single block, decided by density and link share. */
export type BlockClass = 'empty' | 'nav' | 'thin' | 'list' | 'prose';

/** Density at or above which a block reads as prose. */
export const PROSE_BAND = 60;

/** Density at or above which a block reads as list-like content. */
export const LIST_BAND = 25;

/** Link share at or above which a block reads as navigation. */
export const NAV_LINK_SHARE = 0.25;

/** Classify one block. Pure. */
export function classifyBlock(block: string): BlockClass {
  const words = countWordsOf(block);
  if (words.length === 0) return 'empty';
  const density = blockDensity(block);
  if (density >= PROSE_BAND) return 'prose';
  const linkShare = linkProxyWordsOf(block).length / words.length;
  if (linkShare >= NAV_LINK_SHARE) return 'nav';
  if (density >= LIST_BAND) return 'list';
  return 'thin';
}

// ---------------------------------------------------------------------------
// Main-content selection.
// ---------------------------------------------------------------------------

/** Result of main-content selection. */
export interface MainContentSelection {
  /** The chosen blocks, in order. */
  readonly blocks: readonly string[];
  /** Mean density of the chosen blocks. */
  readonly density: number;
  /** Whether the fallback to all-blocks ran because nothing cleared the floor. */
  readonly fellBack: boolean;
}

/**
 * Select the densest contiguous run of blocks under a threshold.
 * Runs run from 2 to 10 blocks; the highest mean wins, ties prefer the
 * longer run, then the earlier start. Below the floor, keep everything.
 * Pure.
 */
export function selectMainContentWithThreshold(blocks: readonly string[], threshold: number): MainContentSelection {
  if (blocks.length === 0) return { blocks: [], density: 0, fellBack: true };
  const scores = blocks.map((block) => blockDensity(block));
  if (blocks.length <= 2) {
    return { blocks, density: meanDensity(blocks), fellBack: false };
  }
  const maxSize = Math.min(MAIN_WINDOW_MAX, blocks.length);
  let bestAvg = -1;
  let bestSize = 0;
  let bestStart = 0;
  for (let size = 2; size <= maxSize; size++) {
    for (let start = 0; start + size <= blocks.length; start++) {
      let sum = 0;
      for (let index = start; index < start + size; index++) sum += scores[index];
      const avg = sum / size;
      if (avg > bestAvg + 0.0001 || (Math.abs(avg - bestAvg) <= 0.0001 && size > bestSize)) {
        bestAvg = avg;
        bestSize = size;
        bestStart = start;
      }
    }
  }
  const density = Math.round(bestAvg * 100) / 100;
  if (density < threshold) {
    return { blocks, density: meanDensity(blocks), fellBack: true };
  }
  return { blocks: blocks.slice(bestStart, bestStart + bestSize), density, fellBack: false };
}

/** Select main content with the default floor. Pure. */
export function selectMainContent(blocks: readonly string[]): MainContentSelection {
  return selectMainContentWithThreshold(blocks, DEFAULT_DENSITY_FLOOR);
}

// ---------------------------------------------------------------------------
// Prose reporting.
// ---------------------------------------------------------------------------

/** One-line prose summary of a selection, for the reader pane. */
export function densityBrief(blocks: readonly string[]): string {
  const spread = densitySpread(blocks);
  if (blocks.length === 0) return 'No blocks to score.';
  const selection = selectMainContent(blocks);
  const pick = selection.fellBack
    ? 'nothing cleared the floor, so all blocks are kept'
    : 'main content is a run of ' + String(selection.blocks.length) + ' block(s)';
  return (
    String(blocks.length) + ' block(s), density ' + selection.density.toFixed(2) +
    ', spread ' + spread.min.toFixed(2) + ' to ' + spread.max.toFixed(2) + '; ' + pick + '.'
  );
}

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the density scorer. */
export interface DensityExample {
  readonly name: string;
  readonly block: string;
  readonly expectedClass: BlockClass;
  readonly why: string;
}

/** Examples the console and the drill harness render; class expectations are exact. */
export const densityExamples: readonly DensityExample[] = [
  {
    name: 'navigation row',
    block: 'Home About Contact Search Login Subscribe',
    expectedClass: 'nav',
    why: 'Every word is a link proxy; six link words against thirty-six characters lands the density near the floor and the link share at 1.0.',
  },
  {
    name: 'plain paragraph',
    block: 'The daily ledger holds one number and one sentence. The habit is the point, not the output. Four weeks in, the streak survived a holiday.',
    expectedClass: 'prose',
    why: 'No link-proxy words, a healthy stopword share, and balanced sentence punctuation carry it past the prose band with room to spare.',
  },
  {
    name: 'heading list',
    block: 'Chapter one: setup. Chapter two: install. Chapter three: verify.',
    expectedClass: 'list',
    why: 'Short lines with punctuation but few function words land between the bands; list-like content, not prose, not navigation.',
  },
  {
    name: 'cookie banner',
    block: 'We use cookies. Accept all cookies or manage cookies in cookie preferences.',
    expectedClass: 'nav',
    why: 'Cookie and cookies are link proxies four times over in a short block; the link share clears the nav line and the banner cannot hide behind its own grammar.',
  },
  {
    name: 'empty block',
    block: '   ',
    expectedClass: 'empty',
    why: 'Whitespace only; there is nothing to score and the scorer says so with a zero instead of a guess.',
  },
  {
    name: 'forum comment',
    block: 'I tried this last month and the change held. The setup took one evening, and the second week was where the habit finally stuck for me.',
    expectedClass: 'prose',
    why: 'Comments are prose by density; the forum profile keeps them by lowering its floor, not by changing the formula.',
  },
];

/** One worked example for main-content selection. */
export interface SelectionExample {
  readonly name: string;
  readonly blocks: readonly string[];
  readonly expectedSelectedCount: number;
  readonly why: string;
}

/** Examples for the selector; expectations are exact counts. */
export const selectionExamples: readonly SelectionExample[] = [
  {
    name: 'article with nav and footer',
    blocks: [
      'Home About Contact Search Login Subscribe',
      'The ledger works. Twelve weeks in, the daily page holds one paragraph and one number, and the habit has stuck through two trips and one hospital week.',
      'The number this week is four, and four is the whole point of the exercise so far, because a ledger that cannot survive one plain sentence is decoration.',
      'Next week the ledger meets a calendar, and the calendar loses, because entries that cannot survive being read aloud are not entries.',
      'All rights reserved. Privacy policy. Powered by Static.',
    ],
    expectedSelectedCount: 2,
    why: 'The two longest prose paragraphs form the densest run; the shorter third paragraph and the footer never join a winning window at any size from two to ten.',
  },
  {
    name: 'short thread, everything kept',
    blocks: [
      'Anyone tried the ledger trick?',
      'Tried it last month; the change held through two busy weeks and one holiday.',
    ],
    expectedSelectedCount: 2,
    why: 'Two blocks or fewer skip the window search entirely; the selector keeps both rather than pretending one comment is the whole thread.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function densityDiagnostics(): {
  readonly module: string;
  readonly stopwords: number;
  readonly linkProxyWords: number;
  readonly formula: string;
  readonly defaultFloor: number;
  readonly ready: boolean;
} {
  const navProbe = classifyBlock('Home About Contact Search Login');
  const proseProbe = classifyBlock('The daily ledger holds one number and one sentence. The habit is the point, not the output. Four weeks in, the streak survived a holiday.');
  const ready =
    navProbe === 'nav' &&
    proseProbe === 'prose' &&
    blockDensity('') === 0 &&
    STOPWORDS.length >= 40 &&
    LINK_PROXY_WORDS.length >= 30;
  return {
    module: 'density',
    stopwords: STOPWORDS.length,
    linkProxyWords: LINK_PROXY_WORDS.length,
    formula: DENSITY_FORMULA,
    defaultFloor: DEFAULT_DENSITY_FLOOR,
    ready,
  };
}
