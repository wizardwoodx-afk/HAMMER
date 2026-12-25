/**
 * Three ways to read one web page: an article, a document, a conversation.
 * Each profile carries its own hints and thresholds and composes the same
 * pipeline with different settings.
 */

import type { LensReaderProfile, ReadableView } from '../types';
import { stripBoilerplateWithHints } from './boilerplate';
import { meanDensity, selectMainContentWithThreshold } from './density';
import { buildOutline } from './outline';
import { countWords, guessViewTitle, readingMinutes } from './reading-time';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const readerProfilesName: string = 'Reader Profiles';

/** What the family is for, in one sentence. */
export const readerProfilesPurpose: string =
  'Selects how a page is read: three profiles with their own host hints, density floors, and boilerplate hints, all composing the same strip, select, outline, and pace pipeline.';

/** Operator note. */
export const readerProfilesNote: string =
  'A profile is a set of tuning choices, not a different engine. The article profile hunts a single body of prose; the docs profile tolerates structure; the forum profile keeps every voice in the thread.';

/** Why the forum profile keeps everything, in prose. */
export const readerForumNote: string =
  'On a forum the comments are the content. Selecting the densest run there would throw away the thread, so the forum profile strips furniture and keeps the conversation whole.';

/** Why the docs profile raises the floor, in prose. */
export const readerDocsNote: string =
  'Documentation is dense with headings and lists that carry meaning; a higher floor keeps short structural blocks from diluting the pick, and the outline matters more than the selection.';

/** How host hints match, in prose. */
export const readerHostHintNote: string =
  'A host matches a hint by substring, so "docs." matches docs.python.org and "medium.com" matches www.medium.com. First profile in order wins; no match means the article settings run as the default.';

// ---------------------------------------------------------------------------
// Shared composition.
// ---------------------------------------------------------------------------

/**
 * The pipeline every profile composes: strip furniture with the profile's
 * hints, guess the title from what survived, keep either the selected dense
 * run or everything, build the outline from the stripped blocks, and count
 * the words that are actually shown. Pure.
 */
function composeView(raw: string, extraHints: readonly string[], threshold: number, keepAll: boolean): ReadableView {
  const stripped = stripBoilerplateWithHints(raw, extraHints);
  const strippedBlocks = stripped.blocks;
  const title = guessViewTitle(strippedBlocks.join('\n\n'));
  const outline = buildOutline(strippedBlocks);
  let blocks = strippedBlocks;
  let density = meanDensity(strippedBlocks);
  if (!keepAll) {
    const selection = selectMainContentWithThreshold(strippedBlocks, threshold);
    blocks = selection.blocks;
    density = selection.density;
  }
  const words = blocks.reduce((total, block) => total + countWords(block), 0);
  return {
    title,
    blocks,
    outline,
    wordCount: words,
    readingMinutes: readingMinutes(words),
    density,
    boilerplateRemoved: stripped.removed,
  };
}

// ---------------------------------------------------------------------------
// Article profile.
// ---------------------------------------------------------------------------

/** Extra furniture the article profile strips, beyond the base catalog. */
export const ARTICLE_BOILERPLATE_HINTS: readonly string[] = [
  'share this article',
  'subscribe to read',
  'already a subscriber',
  'sign in to read',
  'gift link',
  'listen to this article',
  'save this story',
  'related stories',
  'in this article',
  'more from',
  'was this article helpful',
  'most read',
  'trending',
  'paywall',
  'continue reading',
];

/** Hosts that usually serve articles. */
export const ARTICLE_HOST_HINTS: readonly string[] = [
  'medium.com',
  'substack.com',
  'nytimes.com',
  'theguardian.com',
  'theatlantic.com',
  'wired.com',
  'arstechnica.com',
  'theverge.com',
  'economist.com',
  'ft.com',
  'bloomberg.com',
  'reuters.com',
  'apnews.com',
  'npr.org',
  'bbc.com',
];

/** The article reader: one body of prose, selected out of a noisy page. */
export const articleProfile: LensReaderProfile = {
  id: 'article',
  name: 'Article Reader',
  purpose: 'Strips the magazine furniture, then selects the densest prose run as the article body and reports the reading time for it.',
  hostHints: ARTICLE_HOST_HINTS,
  densityThreshold: 14,
  boilerplateHints: ARTICLE_BOILERPLATE_HINTS,
  extract: (raw: string) => composeView(raw, ARTICLE_BOILERPLATE_HINTS, 14, false),
};

// ---------------------------------------------------------------------------
// Docs profile.
// ---------------------------------------------------------------------------

/** Extra furniture the docs profile strips, beyond the base catalog. */
export const DOCS_BOILERPLATE_HINTS: readonly string[] = [
  'edit this page',
  'on this page',
  'table of contents',
  'last updated',
  'was this helpful',
  'give feedback',
  'improve this doc',
  'report an issue',
  'fork me on',
  'browse docs',
  'previous article',
  'next article',
  'ask the community',
  'search the docs',
];

/** Hosts that usually serve documentation. */
export const DOCS_HOST_HINTS: readonly string[] = [
  'docs.',
  'developer.',
  'readthedocs.io',
  'gitbook.io',
  'learn.',
  'doc.rust-lang.org',
  'docs.rs',
  'developer.mozilla.org',
  'wiki.',
  'api.',
  'handbook.',
  'guide.',
];

/** The docs reader: structure kept, meta-chrome dropped, floor raised. */
export const docsProfile: LensReaderProfile = {
  id: 'docs',
  name: 'Docs Reader',
  purpose: 'Strips edit and feedback chrome, raises the density floor so short structural blocks survive, and trusts the outline to carry the structure.',
  hostHints: DOCS_HOST_HINTS,
  densityThreshold: 22,
  boilerplateHints: DOCS_BOILERPLATE_HINTS,
  extract: (raw: string) => composeView(raw, DOCS_BOILERPLATE_HINTS, 22, false),
};

// ---------------------------------------------------------------------------
// Forum profile.
// ---------------------------------------------------------------------------

/** Extra furniture the forum profile strips, beyond the base catalog. */
export const FORUM_BOILERPLATE_HINTS: readonly string[] = [
  'upvote',
  'downvote',
  'karma',
  'sorted by',
  'stickied',
  'moderator',
  'crossposted',
  'submitted by',
  'save',
  'report',
  'hide',
  'share',
  'flag',
  'give award',
];

/** Hosts that usually serve conversations. */
export const FORUM_HOST_HINTS: readonly string[] = [
  'reddit.com',
  'news.ycombinator.com',
  'stackoverflow.com',
  'stackexchange.com',
  'forum.',
  'community.',
  'discourse.',
  'groups.io',
  'lobste.rs',
  'boards.',
  'lists.',
];

/** The forum reader: furniture stripped, the whole conversation kept. */
export const forumProfile: LensReaderProfile = {
  id: 'forum',
  name: 'Forum Reader',
  purpose: 'Strips vote and moderation chrome, lowers the density floor, and keeps every surviving block so the thread stays whole.',
  hostHints: FORUM_HOST_HINTS,
  densityThreshold: 8,
  boilerplateHints: FORUM_BOILERPLATE_HINTS,
  extract: (raw: string) => composeView(raw, FORUM_BOILERPLATE_HINTS, 8, true),
};

// ---------------------------------------------------------------------------
// Profile selection.
// ---------------------------------------------------------------------------

/** Profiles in selection order; first host-hint match wins. */
export const READER_PROFILE_ORDER: readonly LensReaderProfile[] = [
  articleProfile,
  docsProfile,
  forumProfile,
];

/** Does one host match one hint? Substring match, case-folded. */
export function hostMatchesHint(host: string, hint: string): boolean {
  const loweredHost = host.toLowerCase().trim();
  const loweredHint = hint.toLowerCase().trim();
  if (loweredHint.length === 0) return false;
  return loweredHost.includes(loweredHint);
}

/** Profile for one host, or undefined when no profile claims it. Pure. */
export function readerProfileForHost(host: string): LensReaderProfile | undefined {
  for (const profile of READER_PROFILE_ORDER) {
    for (const hint of profile.hostHints) {
      if (hostMatchesHint(host, hint)) return profile;
    }
  }
  return undefined;
}

/** Profile by id, or undefined. Pure. */
export function readerProfileById(id: string): LensReaderProfile | undefined {
  for (const profile of READER_PROFILE_ORDER) {
    if (profile.id === id) return profile;
  }
  return undefined;
}

/** Threshold the default (no-profile) read should use: the article floor. */
export const DEFAULT_READER_THRESHOLD = articleProfile.densityThreshold;

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example of profile selection by host. */
export interface HostSelectionExample {
  readonly host: string;
  readonly expectedProfileId: string | null;
  readonly why: string;
}

/** Examples for the host selector; expectations are exact ids or null. */
export const hostSelectionExamples: readonly HostSelectionExample[] = [
  {
    host: 'www.nytimes.com',
    expectedProfileId: 'article',
    why: 'The www prefix changes nothing; the hint matches by substring and the article profile claims the host.',
  },
  {
    host: 'docs.python.org',
    expectedProfileId: 'docs',
    why: 'The "docs." hint fires on the first label; documentation structure is what the docs profile is tuned for.',
  },
  {
    host: 'news.ycombinator.com',
    expectedProfileId: 'forum',
    why: 'A thread list is a conversation in disguise; the forum profile keeps every comment.',
  },
  {
    host: 'some-random.test',
    expectedProfileId: null,
    why: 'No profile claims the host; the caller falls back to the article floor, which is the honest default for an unknown page.',
  },
];

/** One worked example of profile extraction. */
export interface ExtractExample {
  readonly name: string;
  readonly profileId: string;
  readonly raw: string;
  readonly expectedBlocks: number;
  readonly expectedRemoved: number;
  readonly why: string;
}

/** Examples for extract(); expectations are exact counts. */
export const extractExamples: readonly ExtractExample[] = [
  {
    name: 'article wrapped in magazine chrome',
    profileId: 'article',
    raw: [
      'Skip to content',
      '',
      'The ledger works. Twelve weeks in, the daily page holds one paragraph and one number, and the habit has stuck through two trips and one hospital week.',
      '',
      'Share this article',
      '',
      'More from this series',
      '',
      'All rights reserved.',
    ].join('\n'),
    expectedBlocks: 1,
    expectedRemoved: 4,
    why: 'Two profile hints join the base catalog; the header link and the footer drop on base hints, the share row and series row drop on profile hints, and one prose block survives.',
  },
  {
    name: 'docs page with edit chrome',
    profileId: 'docs',
    raw: [
      'Edit this page',
      '',
      'On this page',
      '',
      'Install the tool first, then read the ledger once before changing anything, and keep the first week about watching instead of fixing.',
      '',
      'Last updated on the twelfth.',
      '',
      'Was this helpful?',
    ].join('\n'),
    expectedBlocks: 1,
    expectedRemoved: 4,
    why: 'All four chrome blocks hit profile hints and drop whole; the one content paragraph stays, and the raised floor never gets the chance to be wrong about it.',
  },
  {
    name: 'forum thread, conversation kept whole',
    profileId: 'forum',
    raw: [
      'Sorted by: best',
      '',
      'I tried the ledger trick last month and the change held through two busy weeks.',
      '',
      'Submitted by u/reader · 42 points',
      '',
      'The second week was where it stuck for me, after the first one failed quietly.',
    ].join('\n'),
    expectedBlocks: 2,
    expectedRemoved: 2,
    why: 'Sort control and score line drop on profile hints; both comments stay, because selecting a densest run in a thread would throw the conversation away.',
  },
  {
    name: 'empty page, any profile',
    profileId: 'article',
    raw: '',
    expectedBlocks: 0,
    expectedRemoved: 0,
    why: 'No profile invents content for an empty page; the view reports zero blocks, zero removed, and an Untitled title.',
  },
];

// ---------------------------------------------------------------------------
// Prose reporting.
// ---------------------------------------------------------------------------

/** One-line prose description of a profile, for the reader pane picker. */
export function profileBrief(profile: LensReaderProfile): string {
  return (
    profile.name + ' [' + profile.id + ']: floor ' + String(profile.densityThreshold) +
    ', ' + String(profile.hostHints.length) + ' host hint(s), ' + String(profile.boilerplateHints.length) + ' extra furniture hint(s).'
  );
}

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function readerProfilesDiagnostics(): {
  readonly module: string;
  readonly profiles: number;
  readonly ids: readonly string[];
  readonly thresholds: Readonly<Record<string, number>>;
  readonly ready: boolean;
} {
  const articleProbe = articleProfile.extract(extractExamples[0].raw);
  const forumProbe = forumProfile.extract(extractExamples[2].raw);
  const ready =
    READER_PROFILE_ORDER.length === 3 &&
    readerProfileForHost('docs.python.org') === docsProfile &&
    readerProfileForHost('some-random.test') === undefined &&
    articleProbe.blocks.length === extractExamples[0].expectedBlocks &&
    articleProbe.boilerplateRemoved === extractExamples[0].expectedRemoved &&
    forumProbe.blocks.length === extractExamples[2].expectedBlocks &&
    DEFAULT_READER_THRESHOLD === 14;
  return {
    module: 'reader-profiles',
    profiles: READER_PROFILE_ORDER.length,
    ids: READER_PROFILE_ORDER.map((profile) => profile.id),
    thresholds: {
      article: articleProfile.densityThreshold,
      docs: docsProfile.densityThreshold,
      forum: forumProfile.densityThreshold,
    },
    ready,
  };
}
