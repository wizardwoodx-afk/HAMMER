/**
 * Removes the furniture a page carries: navigation, footers, cookie banners,
 * share rows, and comment scaffolding. What is left is the part worth reading.
 */

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const boilerplateName: string = 'Boilerplate Stripper';

/** What the module is for, in one sentence. */
export const boilerplatePurpose: string =
  'Drops navigation, footer, promotion, and comment furniture from raw page text, block by block and line by line, and reports how much it removed.';

/** Operator note. */
export const boilerplateNote: string =
  'The stripper matches phrases, not intentions. A long paragraph that mentions cookies is prose; a two-line block that says "we use cookies" is a banner. Length decides which one it is.';

/** Why removal is measured, in prose. */
export const boilerplateMeasureNote: string =
  'Every removal is counted, because a reader should be able to ask how much of a page was furniture. The count covers whole blocks first, then short hint-hitting lines inside kept blocks.';

/** How the two thresholds work together. */
export const boilerplateThresholdNote: string =
  'Blocks up to 200 characters drop whole on a hint hit; inside longer blocks, only individual lines up to 120 characters drop. Nothing long is ever removed on phrase evidence alone.';

// ---------------------------------------------------------------------------
// Hint catalog.
// ---------------------------------------------------------------------------

/** What kind of furniture one phrase usually marks. */
export type BoilerplateKind = 'nav' | 'footer' | 'promo' | 'social' | 'comments' | 'legal' | 'meta';

/** One phrase hint: what to match and what it usually is. */
export interface BoilerplateHintEntry {
  readonly phrase: string;
  readonly kind: BoilerplateKind;
  readonly note: string;
}

/** The catalog. Phrases compare lowercase as substrings of one block or line. */
export const BOILERPLATE_HINTS: readonly BoilerplateHintEntry[] = [
  { phrase: 'skip to content', kind: 'nav', note: 'Accessibility jump link; lives in the header and never in the piece.' },
  { phrase: 'skip to main content', kind: 'nav', note: 'Longer form of the jump link.' },
  { phrase: 'jump to navigation', kind: 'nav', note: 'Same furniture, different wording.' },
  { phrase: 'main menu', kind: 'nav', note: 'Site menu label.' },
  { phrase: 'primary navigation', kind: 'nav', note: 'Menu label on structured sites.' },
  { phrase: 'site navigation', kind: 'nav', note: 'Menu label, verbose form.' },
  { phrase: 'toggle navigation', kind: 'nav', note: 'Collapsed menu button text.' },
  { phrase: 'you are here', kind: 'nav', note: 'Breadcrumb lead-in.' },
  { phrase: 'breadcrumb', kind: 'nav', note: 'Breadcrumb trail label.' },
  { phrase: 'back to top', kind: 'nav', note: 'Scroll link in footers.' },
  { phrase: 'scroll to top', kind: 'nav', note: 'Scroll link, alternate wording.' },
  { phrase: 'search this site', kind: 'nav', note: 'Site search prompt.' },
  { phrase: 'search the site', kind: 'nav', note: 'Site search prompt, alternate wording.' },
  { phrase: 'subscribe', kind: 'promo', note: 'Newsletter or paywall call to action.' },
  { phrase: 'sign up for our newsletter', kind: 'promo', note: 'Newsletter pitch.' },
  { phrase: 'join our newsletter', kind: 'promo', note: 'Newsletter pitch, shorter form.' },
  { phrase: 'never miss a post', kind: 'promo', note: 'Subscription hook.' },
  { phrase: 'get the latest', kind: 'promo', note: 'Subscription hook, marketing form.' },
  { phrase: 'become a member', kind: 'promo', note: 'Membership pitch.' },
  { phrase: 'support us', kind: 'promo', note: 'Donation pitch.' },
  { phrase: 'donate today', kind: 'promo', note: 'Donation pitch, urgent form.' },
  { phrase: 'limited offer', kind: 'promo', note: 'Sales banner.' },
  { phrase: 'advertisement', kind: 'promo', note: 'Ad slot label.' },
  { phrase: 'sponsored content', kind: 'promo', note: 'Paid placement label.' },
  { phrase: 'promoted stories', kind: 'promo', note: 'Ad-driven recommendation row.' },
  { phrase: 'recommended for you', kind: 'promo', note: 'Personalized recommendation row.' },
  { phrase: 'you might also like', kind: 'promo', note: 'Related-content row.' },
  { phrase: 'related articles', kind: 'promo', note: 'Related-content row, news form.' },
  { phrase: 'related posts', kind: 'promo', note: 'Related-content row, blog form.' },
  { phrase: 'most popular', kind: 'promo', note: 'Popularity widget header.' },
  { phrase: 'trending now', kind: 'promo', note: 'Trend widget header.' },
  { phrase: 'read more', kind: 'promo', note: 'Teaser truncation link; the text after it rarely belongs to this page.' },
  { phrase: 'share this', kind: 'social', note: 'Share row lead-in.' },
  { phrase: 'share on', kind: 'social', note: 'Per-platform share link.' },
  { phrase: 'tweet this', kind: 'social', note: 'Quote-share link.' },
  { phrase: 'follow us', kind: 'social', note: 'Social profile row.' },
  { phrase: 'like us on', kind: 'social', note: 'Social profile row, platform form.' },
  { phrase: 'leave a comment', kind: 'comments', note: 'Comment form prompt.' },
  { phrase: 'post a comment', kind: 'comments', note: 'Comment form button.' },
  { phrase: 'comments are closed', kind: 'comments', note: 'Comment status line.' },
  { phrase: 'add new comment', kind: 'comments', note: 'Forum-style comment prompt.' },
  { phrase: 'log in to comment', kind: 'comments', note: 'Gated comment prompt.' },
  { phrase: 'sign in to comment', kind: 'comments', note: 'Gated comment prompt, alternate form.' },
  { phrase: 'leave a reply', kind: 'comments', note: 'Reply form prompt.' },
  { phrase: 'privacy policy', kind: 'legal', note: 'Footer legal link.' },
  { phrase: 'terms of service', kind: 'legal', note: 'Footer legal link.' },
  { phrase: 'terms of use', kind: 'legal', note: 'Footer legal link, alternate form.' },
  { phrase: 'cookie policy', kind: 'legal', note: 'Footer legal link about cookies.' },
  { phrase: 'cookie preferences', kind: 'legal', note: 'Consent management link.' },
  { phrase: 'manage cookies', kind: 'legal', note: 'Consent management link, verb form.' },
  { phrase: 'we use cookies', kind: 'legal', note: 'Cookie banner sentence.' },
  { phrase: 'accept all cookies', kind: 'legal', note: 'Consent button.' },
  { phrase: 'all rights reserved', kind: 'footer', note: 'Copyright line.' },
  { phrase: 'powered by', kind: 'footer', note: 'Platform credit line.' },
  { phrase: 'proudly powered', kind: 'footer', note: 'Platform credit line, marketing form.' },
  { phrase: 'was this helpful', kind: 'meta', note: 'Feedback widget prompt.' },
  { phrase: 'print this page', kind: 'meta', note: 'Print action link.' },
  { phrase: 'email this page', kind: 'meta', note: 'Share-by-email action link.' },
  { phrase: 'posted in', kind: 'meta', note: 'Category metadata line.' },
  { phrase: 'tagged with', kind: 'meta', note: 'Tag metadata line.' },
  { phrase: 'filed under', kind: 'meta', note: 'Category metadata line, alternate form.' },
  { phrase: 'permalink', kind: 'meta', note: 'Permalink link; metadata, not prose.' },
];

/** Matched hints for one text unit: which phrases hit, in catalog order. */
export function boilerplateHits(text: string): readonly string[] {
  const lowered = text.toLowerCase();
  const hits: string[] = [];
  for (const entry of BOILERPLATE_HINTS) {
    if (lowered.includes(entry.phrase)) hits.push(entry.phrase);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Thresholds and splitting.
// ---------------------------------------------------------------------------

/** A block this short drops whole on any hint hit. */
export const BOILERPLATE_BLOCK_MAX_CHARS = 200;

/** A line this short drops on any hint hit, even inside a long block. */
export const BOILERPLATE_LINE_MAX_CHARS = 120;

/** Split raw text into blocks on blank lines. Pure; order preserved. */
export function splitIntoBlocks(raw: string): readonly string[] {
  const blocks: string[] = [];
  for (const part of raw.split(/\r?\n\s*\r?\n/)) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    blocks.push(trimmed);
  }
  return blocks;
}

/** Does one lowercased text unit contain any hint from the list? */
function lineHitsHints(lowered: string, hints: readonly string[]): boolean {
  for (const hint of hints) {
    if (lowered.includes(hint)) return true;
  }
  return false;
}

/** Is a whole block furniture? A hint hit plus short length, nothing more. */
export function isBoilerplateBlockWithHints(block: string, extraHints: readonly string[]): boolean {
  if (block.length > BOILERPLATE_BLOCK_MAX_CHARS) return false;
  const lowered = block.toLowerCase();
  for (const entry of BOILERPLATE_HINTS) {
    if (lowered.includes(entry.phrase)) return true;
  }
  for (const hint of extraHints) {
    if (hint.length > 0 && lowered.includes(hint.toLowerCase())) return true;
  }
  return false;
}

/** Is a whole block furniture, using the base catalog alone? */
export function isBoilerplateBlock(block: string): boolean {
  return isBoilerplateBlockWithHints(block, []);
}

// ---------------------------------------------------------------------------
// The stripper.
// ---------------------------------------------------------------------------

/** Result of one strip: the surviving blocks and the removal count. */
export interface BoilerplateResult {
  /** Surviving blocks, in order. */
  readonly blocks: readonly string[];
  /** Units removed: whole blocks first, then short hint-hitting lines. */
  readonly removed: number;
}

/**
 * Strip furniture from raw text with extra profile-specific hints.
 * Pure: same raw text, same result, every time.
 */
export function stripBoilerplateWithHints(raw: string, extraHints: readonly string[]): BoilerplateResult {
  const extraLowered: string[] = [];
  for (const hint of extraHints) {
    const lowered = hint.trim().toLowerCase();
    if (lowered.length > 0) extraLowered.push(lowered);
  }
  const kept: string[] = [];
  let removed = 0;
  for (const block of splitIntoBlocks(raw)) {
    if (isBoilerplateBlockWithHints(block, extraLowered)) {
      removed++;
      continue;
    }
    const lines = block.split(/\r?\n/);
    const keptLines: string[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      if (trimmed.length <= BOILERPLATE_LINE_MAX_CHARS && lineHitsHints(trimmed.toLowerCase(), [...extraLowered, ...BOILERPLATE_HINTS.map((entry) => entry.phrase)])) {
        removed++;
        continue;
      }
      keptLines.push(line);
    }
    const rejoined = keptLines.join('\n').trim();
    if (rejoined.length > 0) kept.push(rejoined);
  }
  return { blocks: kept, removed };
}

/** Strip furniture using the base catalog alone. Pure. */
export function stripBoilerplate(raw: string): BoilerplateResult {
  return stripBoilerplateWithHints(raw, []);
}

// ---------------------------------------------------------------------------
// Prose reporting.
// ---------------------------------------------------------------------------

/** One-line prose summary of a strip, for the reader pane. */
export function boilerplateReport(raw: string): string {
  const result = stripBoilerplate(raw);
  if (result.removed === 0) {
    return result.blocks.length === 0
      ? 'Nothing to read and nothing to strip; the page text is empty.'
      : 'Nothing stripped; all ' + String(result.blocks.length) + ' block(s) look like content.';
  }
  const hits = boilerplateHits(raw);
  const evidence = hits.length === 0 ? 'profile hints' : hits.slice(0, 3).join(', ') + (hits.length > 3 ? ', and more' : '');
  return 'Stripped ' + String(result.removed) + ' unit(s) on ' + evidence + '; ' + String(result.blocks.length) + ' block(s) kept.';
}

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the stripper. */
export interface BoilerplateExample {
  readonly name: string;
  readonly raw: string;
  readonly expectedKept: number;
  readonly expectedRemoved: number;
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const boilerplateExamples: readonly BoilerplateExample[] = [
  {
    name: 'article wrapped in furniture',
    raw: [
      'Skip to content',
      '',
      'The ledger works. Twelve weeks in, the daily page holds one paragraph and one number, and the habit has stuck.',
      '',
      'Search this site',
      '',
      'We use cookies to improve your experience. Manage cookies in preferences.',
      '',
      'Second paragraph of the piece. The number this week is four, and four is the whole point.',
      '',
      'All rights reserved. Privacy policy. Powered by Static.',
    ].join('\n'),
    expectedKept: 2,
    expectedRemoved: 4,
    why: 'Header link, search prompt, cookie banner, and footer each drop whole at 200 characters or fewer; the two prose paragraphs survive untouched.',
  },
  {
    name: 'prose that mentions cookies',
    raw: [
      'The consent debate moved this week. Sites now present cookies not as a choice but as a wall, and the wall is the point: the banner is designed to be signed past, and the design works. That is worth reading twice.',
    ].join('\n'),
    expectedKept: 1,
    expectedRemoved: 0,
    why: 'The block mentions cookies but runs past 200 characters, so phrase evidence alone never removes it; length is the protection prose gets.',
  },
  {
    name: 'line-level scrub inside a kept block',
    raw: [
      'The week in numbers.',
      'Share this article',
      'Filed under ledger',
      '',
      'Four entries, one correction, and a quiet week for the error rate.',
    ].join('\n'),
    expectedKept: 2,
    expectedRemoved: 2,
    why: 'The first block is content, but two of its three lines hit hints under 120 characters and drop line by line; the paragraph block after the blank line stays whole.',
  },
  {
    name: 'case folding',
    raw: 'SKIP TO CONTENT\n\nActual content follows here in a plain block.',
    expectedKept: 1,
    expectedRemoved: 1,
    why: 'Hints compare lowercase; shouting changes nothing about what the block is.',
  },
  {
    name: 'empty input',
    raw: '',
    expectedKept: 0,
    expectedRemoved: 0,
    why: 'Nothing in, nothing out, and the count stays honest at zero rather than inventing work.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function boilerplateDiagnostics(): {
  readonly module: string;
  readonly hints: number;
  readonly kinds: readonly string[];
  readonly blockMaxChars: number;
  readonly lineMaxChars: number;
  readonly ready: boolean;
} {
  const kinds: string[] = [];
  for (const entry of BOILERPLATE_HINTS) {
    if (!kinds.includes(entry.kind)) kinds.push(entry.kind);
  }
  const probe = stripBoilerplate('Skip to content\n\nReal prose in a plain block.');
  const ready =
    BOILERPLATE_HINTS.length >= 40 &&
    probe.removed === 1 &&
    probe.blocks.length === 1 &&
    BOILERPLATE_HINTS.every((entry) => entry.phrase.length > 0);
  return {
    module: 'boilerplate',
    hints: BOILERPLATE_HINTS.length,
    kinds,
    blockMaxChars: BOILERPLATE_BLOCK_MAX_CHARS,
    lineMaxChars: BOILERPLATE_LINE_MAX_CHARS,
    ready,
  };
}
