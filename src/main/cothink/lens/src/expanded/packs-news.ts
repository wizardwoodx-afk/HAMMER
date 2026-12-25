/**
 * Six site packs for the pages people read to know what happened:
 * newspapers, aggregators, newsletter archives, press wires, blogs, and
 * regional outlets. Each pack tunes pacing, breadth, depth, reader profile,
 * and the extra screening this class of site needs.
 */

import type { LensSitePack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const newsPacksName: string = 'News Site Packs';

/** What this file contributes, in one sentence. */
export const newsPacksPurpose: string =
  'Tunes lens for the six site classes people read to know what happened, with screening for the tricks news-shaped pages pull.';

/** Operator note. */
export const newsPacksNote: string =
  'News pages change under the reader. The packs read shallow, pace politely, and treat timestamps and bylines as content, not chrome.';

/** How pacing values in these packs are meant to be read. */
export const newsPacingNote: string =
  'Pace is requests per minute the gather loop may spend on hosts matching the pack. News wants breadth over depth; the pacing reflects that.';

/** How host hints are matched, in one line. */
export const newsHintMatchingNote: string =
  'A hint matches when it appears anywhere in the lowercased host. Hints are shapes, not verdicts; the screen still judges every URL.';

/** How readerProfileId values relate to the reader family. */
export const newsReaderAlignmentNote: string =
  'Each readerProfileId names a profile in the reader family registry. A host that renames a profile updates these packs in the same commit.';

// ---------------------------------------------------------------------------
// Shared vocabulary.
// ---------------------------------------------------------------------------

/** Screening terms these packs reuse, defined once so packs stay short. */
export const NEWS_SCREENING_VOCABULARY: readonly string[] = [
  'paywall meter — a counter that cuts the article off after N reads',
  'consent wall — an interstitial that trades reading for tracking consent',
  'sponsored shape — content that borrows the reporting layout without the reporting rules',
  'wire dressing — a press release presented as staff reporting, byline replaced by attribution',
  'live churn — a page that rewrites itself during the reading, common with live blogs',
  'stealth edit — a change made without a correction note; the watcher, not the cache, is the answer',
];

/** What each pace band means when a news pack carries it. */
export const NEWS_PACE_BANDS: readonly string[] = [
  'pace 6 — newsletters and regional outlets: small archives, thin pipes, no reason to hurry',
  'pace 8 — newspapers and blogs: the everyday reading class, one page at a time',
  'pace 10 — press wires: many short items that cost little and repeat a lot',
  'pace 12 — aggregators: link lists reward wide breadth, not deep digging',
];

/** How hosts in this family are shaped, for hint review. */
export const NEWS_HOST_SHAPE_NOTES: readonly string[] = [
  'Newspapers wear their masthead in the host: times., post., herald, gazette — the classic shapes.',
  'Aggregators name the function: feed., aggregator, digest — hosts that promise links, not reporting.',
  'Newsletter archives keep the medium in the host: newsletter, bulletin, letters.',
  'Wires keep the trade in the host: wire, newswire, press. — hosts that distribute, not report.',
  'Regional outlets carry the place or the courier word; small hosts, small staffs, real communities.',
];

// ---------------------------------------------------------------------------
// The packs.
// ---------------------------------------------------------------------------

/** The six news site packs. */
export const newsSitePacks: readonly LensSitePack[] = [
  {
    id: 'news-newspaper',
    name: 'Newspaper',
    siteClass: 'newspaper',
    hostHints: ['news.', 'times.', 'post.', 'herald', 'gazette', 'tribune', 'journal.'],
    purpose: 'Reads staff reporting: articles, investigations, and section fronts.',
    readerProfileId: 'lens-reader-article',
    pacePerMinute: 8,
    breadth: 6,
    depth: 1,
    screening: [
      'paywall meter — reading past the meter is a decision for the user; the bridge records the meter, not the workaround',
      'consent wall — some hosts gate the article behind consent; the wall is recorded, not clicked through',
      'affiliate links — commerce links inside reporting change what the sentence is for; screening keeps them visible',
      'live churn — live blogs rewrite under the reader; the watcher owns them, not the gather loop',
      'wire dressing — attribution instead of a byline means the piece is a wire story; quote it as distribution, not reporting',
      'sponsored shape — advertiser content in the article layout; screening keeps the label with the text',
      'native-adjacent sections — some sections are vendor content wholesale; breadth across sections exposes the seams',
      'refresh noise — auto-refresh and infinity scrolls poison extraction; section fronts read as link lists',
      'correction lag — articles corrected after publication drift from cached copies; timestamps are content',
    ],
    notes: [
      'Byline, dateline, and update timestamps are content; the article reader keeps them in the outline.',
      'Section fronts are link lists; breadth collects them, depth stays home.',
      'Article URLs carry slugs that survive rewrites; they make the best cache keys.',
      'Comments are never cached as article text; they are a different page with different trust.',
      'Metered hosts pace at eight a minute; politeness buys goodwill the next session spends.',
      'Quote checks go through the research policy; newspapers edit, and the cache lies at the margin.',
    ],
  },
  {
    id: 'news-aggregator',
    name: 'Aggregator',
    siteClass: 'aggregator',
    hostHints: ['aggregator', 'feed.', 'digest.', 'newswatch', 'poplinks'],
    purpose: 'Reads link lists: front pages, topic feeds, and ranked lists of other people’s reporting.',
    readerProfileId: 'lens-reader-list',
    pacePerMinute: 12,
    breadth: 12,
    depth: 1,
    screening: [
      'headline mismatch — aggregator headlines exaggerate the article; the destination is the fact, the headline is a claim',
      'repost loops — the same story cycles through mirrors; clustering by slug exposes the loop',
      'vote storms — rank shifts within minutes signal manipulation; screening records the rank time, not the rank faith',
      'comments as sources — discussion threads are not reporting; the list reader keeps them out of the text',
      'shortener chains — links that hop through shorteners hide destinations; resolve before caching, the screen demands it',
      'recency bias — feeds bury day-old corrections; the pack reads the front page and the topic page, then stops',
      'engagement bait — items shaped for clicks rather than reading; breadth exposes repetition faster than depth',
      'summary sites — AI-written rewrites of reporting; prefer the linked original for facts and the summary for nothing',
      'duplicate hosts — one story across five hosts is one fact; breadth counts them once',
    ],
    notes: [
      'The list reader keeps rank, title, host, and link; everything else is chrome.',
      'Depth stays at 1 because the aggregator is a map, not a destination.',
      'Breadth is the widest in the family; the value of a feed is the spread.',
      'Resolve shorteners at the screen; caching a shortener URL caches the wrong fact.',
      'Rank volatility is watchable; the watcher tracks the feed page, not each item.',
      'Aggregators pace at twelve but the same host rarely repeats; politeness rarely binds here.',
    ],
  },
  {
    id: 'news-newsletter-archive',
    name: 'Newsletter Archive',
    siteClass: 'newsletter-archive',
    hostHints: ['newsletter', 'bulletin', 'letters.', 'issues.', 'mailings'],
    purpose: 'Reads archived newsletter issues: analysis pieces, curated links, and author commentary.',
    readerProfileId: 'lens-reader-article',
    pacePerMinute: 6,
    breadth: 4,
    depth: 1,
    screening: [
      'subscription gates — mid-archive paywalls appear without warning; a gated issue is a fact, not an error to bypass',
      'sponsored sections — paid slots sit between paragraphs with thin labels; screening keeps the labels visible',
      'send vs archive drift — the archived copy can differ from what subscribers got; note the archive date as the fact',
      'tracking pixels — links carry per-reader tokens; strip them before caching, the screen refuses some outright',
      'unsubscribe bait — layouts that bury the reader in signup chrome; the reader drops it, screening counts it',
      'list churn — authors move platforms and old archives vanish; breadth across issues beats deep reads of one',
      'republished drift — issues republished on other hosts drift; prefer the author’s own archive',
      'commentary vs reporting — analysis pieces are opinion with sources; keep the framing in the notes',
    ],
    notes: [
      'The send date is the publication date; the archive page often hides it, and screening recovers it.',
      'Curated links are the payload; the list of links extracts cleanly from most archives.',
      'Author voice is the value here; the article reader keeps paragraphs whole.',
      'One issue per fetch; pacing at six reflects small hosts that remember politeness.',
      'The watcher tracks the archive index, which is where new issues appear first.',
    ],
  },
  {
    id: 'news-press-wire',
    name: 'Press Wire',
    siteClass: 'press-wire',
    hostHints: ['wire', 'newswire', 'press.', 'pressroom', 'releases.', 'media.'],
    purpose: 'Reads wire items and press releases: announcements, statements, and distributed bulletins.',
    readerProfileId: 'lens-reader-release',
    pacePerMinute: 10,
    breadth: 8,
    depth: 1,
    screening: [
      'claims not facts — a release asserts; screening keeps the attribution verbs so quotes stay attributed',
      'boilerplate blocks — company-description paragraphs repeat across releases; screening marks them for skipping',
      'forward-looking language — projections wear tenses; the release reader keeps them tagged as projection',
      'embargo timestamps — items dated ahead or behind publication; the timestamp travels with the text',
      'distribution duplication — one release across many outlets is one fact; breadth counts hosts, depth counts nothing',
      'quoted-executive bias — every quote is selected; screening keeps the attribution so notes can say who said what',
      'launch puffery — product releases grade their own homework; the notes record the claims, not the grades',
      'correction lag — wires correct slowly and quietly; the watcher owns the item URL after the first read',
    ],
    notes: [
      'The release reader keeps headline, dateline, attribution, and body; boilerplate drops out.',
      'A wire item is a primary source for what an organization said, never for what is true.',
      'Cross-outpost dedupe happens at the slug and dateline; breadth gathers, the notes collapse.',
      'Embargo lines are content; a future-dated item quotes differently than a live one.',
      'Pacing at ten suits short items; the same host serves dozens in one pass.',
    ],
  },
  {
    id: 'news-blog',
    name: 'Blog',
    siteClass: 'blog',
    hostHints: ['blog.', 'blogs.', 'weblog', 'notes.', 'journal.'],
    purpose: 'Reads individual and organizational blogs: posts, essays, and long-form commentary.',
    readerProfileId: 'lens-reader-article',
    pacePerMinute: 8,
    breadth: 6,
    depth: 2,
    screening: [
      'undated posts — posts without dates cannot anchor claims; screening flags them for the notes',
      'stealth edits — posts edited without correction notes; the watcher owns the post URL after first read',
      'farm cadence — content farms publish on schedule with interchangeable prose; breadth exposes the template',
      'affiliate gaps — posts monetizing links without disclosure; screening keeps the links visible with their targets',
      'comment bait — titles shaped for argument rather than reading; the text outlives the title, quote the text',
      'theme noise — extraction fights decorative themes; the boilerplate hints earn their keep on blog hosts',
      'abandoned claims — dead blogs still rank; the last-post date is a screening fact before any quote',
      'ghostwritten vendor posts — corporate voice in a personal frame; the about page tells, breadth confirms',
    ],
    notes: [
      'Post dates and update lines are content; the article reader keeps them in the outline.',
      'Blogroll and tag clouds are chrome; the boilerplate hints drop them.',
      'Series posts link sideways; depth 2 follows a series without escalation.',
      'Personal hosts pace politely; they are often someone’s one server.',
      'Comment sections are separate trust; never cached under the post key.',
    ],
  },
  {
    id: 'news-regional',
    name: 'Regional Outlet',
    siteClass: 'regional',
    hostHints: ['local.', 'county.', 'city.', 'region.', 'community.', 'courier'],
    purpose: 'Reads local reporting: civic news, community notices, and regional coverage the wires skip.',
    readerProfileId: 'lens-reader-article',
    pacePerMinute: 6,
    breadth: 5,
    depth: 1,
    screening: [
      'thin verification — two-reporter newsrooms verify differently than bureaus; screening records the byline facts',
      'chumplex layouts — ad boxes around every paragraph; the reader drops them, screening counts them',
      'auto-refresh slots — ad slots reload mid-read; extraction keeps the text, screening notes the churn',
      'community submissions — unverified notices published as items; the submit line travels with the text',
      'wire double counting — regional hosts run wire stories; dedupe by slug so the fact counts once',
      'ownership opacity — thin mastheads hide who owns the voice; the masthead line is a screening fact',
      'notice scams — paid notices imitating news; the paid-label travels with the text',
      'score errors — box scores scraped wrong and never fixed; numbers get sourced before quoted',
    ],
    notes: [
      'Local reporting is primary for civic facts; the article reader keeps council and docket names whole.',
      'Masthead and ownership lines are content here, not chrome.',
      'Pacing at six: small hosts, small pipes, real neighbors.',
      'Notices and news live at different paths; breadth keeps them apart by URL shape.',
      'The watcher tracks council and school pages, which change slowly and matter locally.',
    ],
  },
];

/** How breadth behaves across this family, in prose. */
export const NEWS_BREADTH_NOTES: readonly string[] = [
  'Breadth 6 — newspapers and blogs: a section front and a topic page cover the day.',
  'Breadth 4 — newsletter archives: the index page is the real target; issues follow from it.',
  'Breadth 5 — regional outlets: the civic index plus the wire section covers the town.',
  'Breadth 8 — press wires: dozens of short items share one host; breadth is cheap there.',
  'Breadth 12 — aggregators: the widest in the family, because a feed is only as good as its spread.',
];

// ---------------------------------------------------------------------------
// Lookup and matching helpers. Deterministic, pure.
// ---------------------------------------------------------------------------

/** All pack ids in file order. */
export const NEWS_PACK_IDS: readonly string[] = newsSitePacks.map((pack) => pack.id);

/** Pack count derived from the array. */
export const NEWS_PACK_COUNT: number = newsSitePacks.length;

/** Find one pack by id. Pure. */
export function newsPackById(id: string): LensSitePack | undefined {
  return newsSitePacks.find((pack) => pack.id === id);
}

/** Which pack's hints match a host; first match wins. Pure. */
export function newsPackForHost(host: string): LensSitePack | undefined {
  const lowered = host.toLowerCase();
  return newsSitePacks.find((pack) => pack.hostHints.some((hint) => lowered.includes(hint)));
}

/** Which hints from a pack matched a host, for explanations. Pure. */
export function newsPackMatchedHints(pack: LensSitePack, host: string): readonly string[] {
  const lowered = host.toLowerCase();
  return pack.hostHints.filter((hint) => lowered.includes(hint));
}

/** One summary line for a pack, for panels. */
export function newsPackSummaryLine(pack: LensSitePack): string {
  return pack.id + ' — pace ' + String(pack.pacePerMinute) + '/min, breadth ' + String(pack.breadth) +
    ', depth ' + String(pack.depth) + ', reader ' + pack.readerProfileId;
}

/** The whole family as summary lines, in file order. */
export function newsPackSummaryLines(): readonly string[] {
  return newsSitePacks.map((pack) => newsPackSummaryLine(pack));
}

/** Every screening line across the family, for review. */
export function newsPackScreeningLines(): readonly string[] {
  const lines: string[] = [];
  for (const pack of newsSitePacks) {
    for (const line of pack.screening) lines.push(pack.id + ': ' + line);
  }
  return lines;
}

/** One line on why the pack's depth is what it is. Pure. */
export function newsPackDepthLine(pack: LensSitePack): string {
  if (pack.depth === 1) return pack.id + ' reads at depth 1 — news is a stream, and streams read one page at a time.';
  return pack.id + ' reads at depth 2 — series and sidebars answer the follow-up questions without escalation.';
}

/** One line on why the pack's pace is what it is. Pure. */
export function newsPackPaceLine(pack: LensSitePack): string {
  if (pack.pacePerMinute <= 6) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — small hosts, thin pipes, real neighbors.';
  if (pack.pacePerMinute <= 8) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — the everyday reading class, one page at a time.';
  if (pack.pacePerMinute <= 10) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — short items that repeat reward steady passes.';
  return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — link lists reward breadth, not patience.';
}

/** One line on why the pack's breadth is what it is. Pure. */
export function newsPackBreadthLine(pack: LensSitePack): string {
  if (pack.breadth <= 5) return pack.id + ' reads with breadth ' + String(pack.breadth) + ' — the index page targets the reads that matter.';
  if (pack.breadth <= 8) return pack.id + ' reads with breadth ' + String(pack.breadth) + ' — a front page and a section cover the day.';
  return pack.id + ' reads with breadth ' + String(pack.breadth) + ' — lists and wires reward spread over patience.';
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked host match with the expected pack and why. */
export interface NewsPackExample {
  readonly host: string;
  readonly expectPackId: string | null;
  readonly why: string;
}

/** Worked examples for host matching, positive and negative. */
export const newsPackExamples: readonly NewsPackExample[] = [
  {
    host: 'times.example.com',
    expectPackId: 'news-newspaper',
    why: 'The "times." hint matches the masthead shape; staff reporting reads with timestamps kept as content.',
  },
  {
    host: 'herald.example.net',
    expectPackId: 'news-newspaper',
    why: 'The "herald" hint matches; same pack, same polite meter-aware pacing.',
  },
  {
    host: 'feed.example.org',
    expectPackId: 'news-aggregator',
    why: 'The "feed." hint matches; link lists read at the widest breadth and depth 1.',
  },
  {
    host: 'newsletter.example.io',
    expectPackId: 'news-newsletter-archive',
    why: 'The "newsletter" hint matches; archived issues read with send dates recovered.',
  },
  {
    host: 'presswire.example.com',
    expectPackId: 'news-press-wire',
    why: 'The "wire" and "press" class words sit in the host; distributed bulletins read as claims with attribution.',
  },
  {
    host: 'blog.example.dev',
    expectPackId: 'news-blog',
    why: 'The "blog." hint matches; posts read with dates kept and theme noise dropped.',
  },
  {
    host: 'courier.example.org',
    expectPackId: 'news-regional',
    why: 'The "courier" hint matches; local reporting reads slowly with masthead facts recorded.',
  },
  {
    host: 'docs.example.com',
    expectPackId: null,
    why: 'No news hint matches a documentation host; the docs family owns that pacing.',
  },
  {
    host: 'TIMES.EXAMPLE.COM',
    expectPackId: 'news-newspaper',
    why: 'Matching lowercases the host first; uppercase mastheads match the same hints.',
  },
  {
    host: 'city.digest.example.org',
    expectPackId: 'news-aggregator',
    why: 'The "digest." hint matches inside a compound host; first match wins, and the aggregator precedes the regional pack in file order.',
  },
];

// ---------------------------------------------------------------------------
// Selection notes.
// ---------------------------------------------------------------------------

/** When a host should reach for this family of packs. */
export const WHEN_TO_USE_NEWS_PACKS: readonly string[] = [
  'The session reads to know what happened; reporting, wires, and feeds are the home ground.',
  'The gather plan wants breadth across many hosts in one pass; news packs pace for exactly that.',
  'The caller quotes claims; wire and newspaper packs keep attribution verbs and timestamps intact.',
  'The watcher tracks a live blog or a feed; the aggregator and newspaper packs feed it well-shaped targets.',
  'The session mixes classes; matching per host keeps the wire dedupe and the meter awareness separate.',
];

/** What this family deliberately does not do. */
export const NEWS_PACK_LIMITS: readonly string[] = [
  'These packs do not bypass paywalls or consent walls; a wall is recorded as a fact and the user decides.',
  'They do not decide truth; a wire item and a staff report read with the same reader and different notes.',
  'They do not rank sources; the screen judges structure and the notes record provenance.',
  'They do not chase live pages; the watcher owns churn, and the gather loop reads once.',
  'They do not cache under headline text; headlines change, slugs and URLs are the stable keys.',
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function newsPacksDiagnostics(): {
  readonly name: string;
  readonly packCount: number;
  readonly vocabularyLines: number;
  readonly paceBands: number;
  readonly hostShapeNotes: number;
  readonly examples: number;
  readonly ready: boolean;
} {
  const ids = newsSitePacks.map((pack) => pack.id);
  const uniqueIds = new Set(ids);
  const readerIds = new Set(newsSitePacks.map((pack) => pack.readerProfileId));
  const ready =
    ids.length === 6 &&
    uniqueIds.size === 6 &&
    newsSitePacks.every((pack) => pack.hostHints.length > 0 && pack.screening.length >= 8 && pack.notes.length >= 5) &&
    newsSitePacks.every((pack) => pack.pacePerMinute >= 4 && pack.breadth >= 4 && pack.depth >= 1) &&
    readerIds.size >= 3 &&
    newsPackForHost('times.example.com') !== undefined &&
    newsPackForHost('docs.example.com') === undefined &&
    newsPackExamples.every((example) => (newsPackForHost(example.host)?.id ?? null) === example.expectPackId) &&
    newsPackSummaryLines().length === 6 &&
    newsPackScreeningLines().length === newsSitePacks.reduce((sum, pack) => sum + pack.screening.length, 0);
  return {
    name: newsPacksName,
    packCount: NEWS_PACK_COUNT,
    vocabularyLines: NEWS_SCREENING_VOCABULARY.length,
    paceBands: NEWS_PACE_BANDS.length,
    hostShapeNotes: NEWS_HOST_SHAPE_NOTES.length,
    examples: newsPackExamples.length,
    ready,
  };
}
