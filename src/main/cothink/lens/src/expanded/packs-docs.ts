/**
 * Six site packs for the pages people read to learn a thing: developer docs,
 * API references, wikis, changelogs, man-page mirrors, and standards bodies.
 * Each pack tunes pacing, breadth, depth, reader profile, and the extra
 * screening this class of site needs.
 */

import type { LensSitePack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const docsPacksName: string = 'Documentation Site Packs';

/** What this file contributes, in one sentence. */
export const docsPacksPurpose: string =
  'Tunes lens for the six site classes people read to learn: docs, API references, wikis, changelogs, man pages, and standards.';

/** Operator note. */
export const docsPacksNote: string =
  'Documentation sites are the safest reads on the web and the easiest to over-fetch. The packs pace politely and read shallow, because the answer is usually one page away.';

/** How pacing values in these packs are meant to be read. */
export const docsPacingNote: string =
  'Pace is requests per minute the gather loop may spend on hosts matching the pack. Six is a walk, twelve is a brisk one; nothing here sprints.';

/** How host hints are matched, in one line. */
export const docsHintMatchingNote: string =
  'A hint matches when it appears anywhere in the lowercased host. Hints are shapes, not verdicts; the screen still judges every URL.';

/** How readerProfileId values relate to the reader family. */
export const docsReaderAlignmentNote: string =
  'Each readerProfileId names a profile in the reader family registry. A host that renames a profile updates these packs in the same commit.';

// ---------------------------------------------------------------------------
// Shared vocabulary.
// ---------------------------------------------------------------------------

/** Screening terms these packs reuse, defined once so packs stay short. */
export const DOC_SCREENING_VOCABULARY: readonly string[] = [
  'version skew — the page describes a different major or minor than the one in use',
  'mirror farm — an SEO farm republishing docs, often older, sometimes rewritten',
  'cookie wall — an interstitial that trades reading for consent',
  'sign-in bait — content-shaped pages that resolve to a login form',
  'ticket rot — links into issue trackers that have been closed, moved, or purged',
  'locale drift — auto-redirects that change the language or region under the reader',
];

/** The depth ladder these packs climb, in prose. */
export const DOC_DEPTH_LADDER: readonly string[] = [
  'depth 1 — the page itself, links recorded but not followed',
  'depth 2 — follow links into sibling sections and referenced entries',
  'depth 3 — follow one more hop, for wikis and standards with cross-referenced structure',
];

/** What each pace band means when a doc pack carries it. */
export const DOC_PACE_BANDS: readonly string[] = [
  'pace 6 — standards bodies: public goods, read slowly, quote carefully',
  'pace 8 — changelogs: small hosts, small pages, no reason to hurry',
  'pace 10 — API references: generated sites with many near-identical pages',
  'pace 12 — wikis and developer docs: the everyday reading class, still a walk, never a sprint',
];

/** How hosts in this family are shaped, for hint review. */
export const DOC_HOST_SHAPE_NOTES: readonly string[] = [
  'Docs subdomains lead with the class word: docs., developer., reference. — the strongest hints in the family.',
  'Wikis announce themselves in the host or in the platform word; both forms are hints here.',
  'Changelogs live at named paths on product hosts, so the hint matches the class word wherever it sits in the host.',
  'Man-page mirrors reuse the section name in the host; the mirror word is the hint, not the section.',
  'Standards bodies keep short hosts with the body name; the hint list favors body names over path shapes.',
];

/** One line on why the pack's depth is what it is. Pure. */
export function docPackDepthLine(pack: LensSitePack): string {
  if (pack.depth === 1) return pack.id + ' reads at depth 1 — the answers live on single pages, and links are recorded, not chased.';
  if (pack.depth === 2) return pack.id + ' reads at depth 2 — sibling sections and referenced entries answer the follow-up questions.';
  return pack.id + ' reads at depth 3 — cross-referenced structure is the content, and one more hop pays for itself.';
}

/** One line on why the pack's pace is what it is. Pure. */
export function docPackPaceLine(pack: LensSitePack): string {
  if (pack.pacePerMinute <= 6) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — the host is a public good or a small one.';
  if (pack.pacePerMinute <= 8) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — small pages, small hosts, no hurry.';
  if (pack.pacePerMinute <= 10) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — many similar pages reward steady reading.';
  return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — the everyday reading class, brisk but polite.';
}

// ---------------------------------------------------------------------------
// The packs.
// ---------------------------------------------------------------------------

/** The six documentation site packs. */
export const docsSitePacks: readonly LensSitePack[] = [
  {
    id: 'docs-developer',
    name: 'Developer Documentation',
    siteClass: 'docs',
    hostHints: ['docs.', 'developer.', 'documentation', 'learn.', 'guides.', 'handbook'],
    purpose: 'Reads product documentation: guides, tutorials, how-to pages, and concept overviews.',
    readerProfileId: 'lens-reader-docs',
    pacePerMinute: 12,
    breadth: 8,
    depth: 2,
    screening: [
      'version skew — the guide may describe last year’s major; note the version the page names before trusting a step',
      'mirror farm — content farms republish docs with subtle edits; prefer the host the product itself links to',
      'cookie wall — some doc hosts interleave consent gates; the bridge records the wall, it does not click through it',
      'sign-in bait — a guide that resolves to a login form is a failed fetch, not empty content',
      'generated filler — AI-written doc farms repeat sentences across pages; repetition across breadth is a screening signal',
      'tracking parameters — cross-links carry session and campaign parameters; strip them before caching',
      'locale drift — path-based locales redirect mid-read; the finalUrl is the truth the cache keeps',
      'stale quickstarts — quickstart pages age fastest; check the last-updated line when one contradicts the reference',
      'closed-ticket links — guides that lean on issue threads cite things that may be gone',
    ],
    notes: [
      'Left navigation and footers are boilerplate; the reader profile drops them and keeps the outline.',
      'Code blocks are content here, unlike almost anywhere else; extraction keeps fences intact.',
      'Version selectors live in URLs; cache per version, never per host.',
      'Search-result URLs carry session state; normalize before the cache key.',
      'Tables of contents extract cleanly; they make the best outlines for long guides.',
      'Print stylesheets, when offered, produce the cleanest text and the fewest interstitials.',
    ],
  },
  {
    id: 'docs-api-reference',
    name: 'API Reference',
    siteClass: 'api-reference',
    hostHints: ['api.', 'reference.', 'apidocs', 'api-reference', 'developers.', 'openapi'],
    purpose: 'Reads endpoint references, schema pages, and generated API documentation.',
    readerProfileId: 'lens-reader-docs',
    pacePerMinute: 10,
    breadth: 6,
    depth: 2,
    screening: [
      'version skew — v1 and v2 paths interleave; the pack reads the version the caller asked for, not the newest one',
      'deprecation banners — extraction can strip banners the caller needs; screening keeps the deprecated flag with the page',
      'schema drift — documented fields and real responses disagree; screening records the doc date, the caller verifies the rest',
      '401 dressed as content — auth-required endpoints answer with prose-shaped error pages; status wins over text',
      'rate-limit interstitials — some API doc hosts gate depth behind keys; the bridge declines keys it was not given',
      'sandbox-key lures — query strings offering demo keys are credential bait; the screen refuses them',
      'generated empties — fully generated pages with zero prose still cost a fetch; breadth stays low for this reason',
      'SDK lookalikes — a reference domain that is one letter off the product domain is a lookalike until proven otherwise',
      'stale examples — response examples older than the endpoint’s current major are noise the notes should flag',
    ],
    notes: [
      'Endpoint pages read best as outlines: method, path, parameters, response.',
      'Generated sites interleave navigation with content; the boilerplate hints carry the weight here.',
      'Schema tables extract as dense blocks; the reference reader keeps them tabular.',
      'Cache per endpoint version; a schema page is a fact about a version, not about the API.',
      'Breadth stays at six because reference sites link sideways more than they link deeper.',
      'Error-code pages are worth their fetches; they answer the questions callers actually have.',
    ],
  },
  {
    id: 'docs-wiki',
    name: 'Wiki',
    siteClass: 'wiki',
    hostHints: ['wiki.', 'wikis.', 'fandom', 'wikia', 'mediawiki'],
    purpose: 'Reads community-maintained wikis: topic pages, disambiguation pages, and revision histories.',
    readerProfileId: 'lens-reader-wikitext',
    pacePerMinute: 12,
    breadth: 10,
    depth: 3,
    screening: [
      'fan edits — community wikis mix maintained pages with abandoned ones; recency of the last edit is a screening fact',
      'ads between sections — heavy ad hosts split the article with ad blocks; the reader drops them, screening counts them',
      'spam farms — wiki-shaped farms generated in bulk; breadth across the host exposes the repetition',
      'citation-needed density — pages with many unsourced claims read weaker; screening records the banner count',
      'mobile-desktop drift — mobile variants differ in structure; cache one canonical form per page',
      'edit-war churn — pages edited many times a day change under the watcher; note the churn before quoting',
      'orphaned stubs — stubs reached by breadth cost fetches and answer nothing; depth 3 exists despite them, not for them',
      'license footers — quote-bearing reads need the license line; screening keeps it with the text',
    ],
    notes: [
      'Wikitext extraction keeps headings and lists; infoboxes flatten into key-value blocks.',
      'History tabs are separate URLs; the watch family owns them, not the gather loop.',
      'Disambiguation pages are link lists by design; breadth handles them without depth.',
      'Talk pages are different pages with different trust; never cache one under the article key.',
      'Interlanguage links multiply breadth; pick one language edition per session unless asked.',
      'Wikis reward polite pacing; the same host often serves every page in the session.',
    ],
  },
  {
    id: 'docs-changelog',
    name: 'Changelog and Release Notes',
    siteClass: 'changelog',
    hostHints: ['changelog', 'releases', 'release-notes', 'whatsnew', 'history.'],
    purpose: 'Reads changelogs, release notes, and upgrade guides, newest first.',
    readerProfileId: 'lens-reader-docs',
    pacePerMinute: 8,
    breadth: 5,
    depth: 1,
    screening: [
      'marketing drift — release notes that advertise rather than describe hide breaking changes between adjectives',
      'version sort traps — lexicographic sorting puts 10 before 9; screening records the parsed version, not the string order',
      'dateless entries — entries without dates cannot anchor a timeline; screening flags them for the watcher',
      'trunk notes — untagged entries describe builds that may never ship; quote them as trunk, not as releases',
      'ticket rot — notes that lean on ticket links cite things that close or move; keep the summary text with the link',
      'rewritten history — re-releases silently edit old entries; the cache TTL for changelogs earns its keep here',
      'tag mismatch — release notes for tags that do not exist upstream are artifacts, not releases',
      'deprecation churn — features deprecated and undeprecated within two releases make the notes a rumor mill; note both',
    ],
    notes: [
      'Newest-first is the reading order; the gather loop collects newest pages first for the same reason.',
      'Breaking-change lines are the payload; extraction keeps list structure so they survive.',
      'Upgrade guides live one hop away; depth 1 records them without spending fetches.',
      'A changelog is a watch target more than a gather target; the packs feed the watcher the URL shape.',
      'Version anchors in URLs make stable cache keys; strip nothing but tracking parameters.',
    ],
  },
  {
    id: 'docs-man-pages',
    name: 'Man-Page Mirrors',
    siteClass: 'man-pages',
    hostHints: ['man.', 'manpages', 'man7', 'manpage', 'manx'],
    purpose: 'Reads manual pages: options, exit codes, environment, and examples, as mirrored on the web.',
    readerProfileId: 'lens-reader-monospace',
    pacePerMinute: 10,
    breadth: 6,
    depth: 2,
    screening: [
      'distro mismatch — a page for another distro or version documents different defaults; record the source project',
      'troff artifacts — mirrors that failed conversion leave roff requests in the text; screening rejects artifact-heavy pages',
      'stale mirrors — a mirror can lag upstream by years; prefer the page that names the newest revision',
      'ad-injected mirrors — some mirrors wrap sections in ads; the reader drops them, screening counts them',
      'section drift — casing and spacing of section names varies; outlines normalize them',
      'see-also rot — cross-references into other sections may 404 on thin mirrors; breadth checks the targets cheaply',
      'option normalization — long and short options render differently per converter; keep both forms',
      'flavor divergence — BSD and GNU pages of the same name disagree; cache per flavor, never per page name',
    ],
    notes: [
      'Monospace reading fits options and exit codes; prose in man pages is the exception.',
      'The NAME section is the identity; screening keeps it with the page even in summaries.',
      'Option tables extract as dense blocks; the monospace reader preserves alignment.',
      'Section pages (intro, conventions) are cheap breadth and rarely needed depth.',
      'Mirrors differ in charset hygiene; pages with mojibake score down before caching.',
    ],
  },
  {
    id: 'docs-standards',
    name: 'Standards Bodies',
    siteClass: 'standards',
    hostHints: ['rfc', 'spec.', 'standards.', 'whatwg', 'ietf', 'tc39', 'w3'],
    purpose: 'Reads specifications, drafts, and notes from standards bodies, with status lines kept intact.',
    readerProfileId: 'lens-reader-docs',
    pacePerMinute: 6,
    breadth: 4,
    depth: 3,
    screening: [
      'draft status — a draft is not a standard; the status line travels with every quote the session keeps',
      'obsoleted-by headers — specs that supersede others are history; screening records the chain, the reader skips it',
      'paywalled copies — some bodies sell the final text; the bridge declines paywalls rather than quoting summaries',
      'errata sheets — published errata change normative text; cache errata beside the spec, never merged into it',
      'normative-informative mixing — examples are not requirements; outlines keep the sections labeled',
      'multi-part drift — parts of a suite cite drafts of each other; depth 3 follows the citations across drafts',
      'updated markers — living standards change daily; the watcher owns them, the gather loop quotes once',
      'fork speculations — unofficial mirrors of drafts drift silently; prefer the body’s own host',
    ],
    notes: [
      'Status lines are content: draft, candidate, recommendation, obsoleted.',
      'Terminology sections are the best first read; they anchor every later quote.',
      'Anchors in spec URLs are stable; they make the best deep links and the best cache keys.',
      'Breadth stays low because spec suites cross-link exhaustively; pacing stays low because hosts are public goods.',
      'Quotes from living standards get dates; the watcher can then prove what changed and when.',
    ],
  },
];

// ---------------------------------------------------------------------------
// Lookup and matching helpers. Deterministic, pure.
// ---------------------------------------------------------------------------

/** All pack ids in file order. */
export const DOC_PACK_IDS: readonly string[] = docsSitePacks.map((pack) => pack.id);

/** Pack count derived from the array. */
export const DOC_PACK_COUNT: number = docsSitePacks.length;

/** Find one pack by id. Pure. */
export function docPackById(id: string): LensSitePack | undefined {
  return docsSitePacks.find((pack) => pack.id === id);
}

/** Which pack's hints match a host; first match wins. Pure. */
export function docPackForHost(host: string): LensSitePack | undefined {
  const lowered = host.toLowerCase();
  return docsSitePacks.find((pack) => pack.hostHints.some((hint) => lowered.includes(hint)));
}

/** Which hints from a pack matched a host, for explanations. Pure. */
export function docPackMatchedHints(pack: LensSitePack, host: string): readonly string[] {
  const lowered = host.toLowerCase();
  return pack.hostHints.filter((hint) => lowered.includes(hint));
}

/** One summary line for a pack, for panels. */
export function docPackSummaryLine(pack: LensSitePack): string {
  return pack.id + ' — pace ' + String(pack.pacePerMinute) + '/min, breadth ' + String(pack.breadth) +
    ', depth ' + String(pack.depth) + ', reader ' + pack.readerProfileId;
}

/** The whole family as summary lines, in file order. */
export function docPackSummaryLines(): readonly string[] {
  return docsSitePacks.map((pack) => docPackSummaryLine(pack));
}

/** Every screening line across the family, for review. */
export function docPackScreeningLines(): readonly string[] {
  const lines: string[] = [];
  for (const pack of docsSitePacks) {
    for (const line of pack.screening) lines.push(pack.id + ': ' + line);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked host match with the expected pack and why. */
export interface DocPackExample {
  readonly host: string;
  readonly expectPackId: string | null;
  readonly why: string;
}

/** Worked examples for host matching, positive and negative. */
export const docPackExamples: readonly DocPackExample[] = [
  {
    host: 'docs.example.org',
    expectPackId: 'docs-developer',
    why: 'The "docs." hint matches the host prefix; the developer pack reads guides with code fences kept.',
  },
  {
    host: 'developer.example.com',
    expectPackId: 'docs-developer',
    why: 'The "developer." hint matches; portal hosts get the same polite pacing as docs subdomains.',
  },
  {
    host: 'api.reference.example.net',
    expectPackId: 'docs-api-reference',
    why: 'The "reference." hint matches inside the host; endpoint pages read shallow with low breadth.',
  },
  {
    host: 'gamepedia-wiki.example.org',
    expectPackId: 'docs-wiki',
    why: 'The "wiki" hint appears in the host; community wikis read with the widest breadth in this family.',
  },
  {
    host: 'changelog.example.io',
    expectPackId: 'docs-changelog',
    why: 'The "changelog" hint matches the host head; release notes read newest-first at depth 1.',
  },
  {
    host: 'man7.example.org',
    expectPackId: 'docs-man-pages',
    why: 'The "man7" hint matches; mirrored manual pages read in monospace with flavor awareness.',
  },
  {
    host: 'rfc-editor.example.org',
    expectPackId: 'docs-standards',
    why: 'The "rfc" hint matches; standards read slowly with status lines kept intact.',
  },
  {
    host: 'shop.example.com',
    expectPackId: null,
    why: 'No documentation hint matches a shop host; other families own commerce pacing and screening.',
  },
  {
    host: 'DEVELOPER.EXAMPLE.NET',
    expectPackId: 'docs-developer',
    why: 'Matching lowercases the host first; uppercase hosts match the same hints and cache under the same shape.',
  },
  {
    host: 'wikidocs.example.org',
    expectPackId: 'docs-developer',
    why: 'First match wins in file order: the developer pack precedes the wiki pack, so a compound host reads as docs until a host says otherwise.',
  },
];

// ---------------------------------------------------------------------------
// Selection notes.
// ---------------------------------------------------------------------------

/** When a host should reach for this family of packs. */
export const WHEN_TO_USE_DOC_PACKS: readonly string[] = [
  'The session reads pages to learn or decide, not to buy or to track; documentation is the home ground.',
  'The gather plan needs breadth across a doc host without depth escalation; these packs read shallow on purpose.',
  'The caller quotes definitions and steps; doc packs keep outlines and code fences intact for exactly that.',
  'The watcher tracks a changelog or a living standard; the changelog and standards packs feed it well-shaped targets.',
  'The session mixes hosts of several doc classes; matching per host keeps pacing polite where hosts are public goods.',
];

/** What this family deliberately does not do. */
export const DOC_PACK_LIMITS: readonly string[] = [
  'These packs do not pace commerce or news hosts; a shop host matches nothing here and falls through to other families.',
  'They do not decide safety; the screen judges every URL regardless of which pack matched.',
  'They do not rename reader profiles; the reader family owns ids, and mismatches are build errors to fix in both places.',
  'They do not cache; the bridge owns the cache, and packs only shape what the gather loop asks for.',
  'They do not escalate depth to escape a thin page; a thin page is a fact the notes record, not a problem to solve with fetches.',
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function docsPacksDiagnostics(): {
  readonly name: string;
  readonly packCount: number;
  readonly vocabularyLines: number;
  readonly depthRungs: number;
  readonly paceBands: number;
  readonly hostShapeNotes: number;
  readonly examples: number;
  readonly ready: boolean;
} {
  const ids = docsSitePacks.map((pack) => pack.id);
  const uniqueIds = new Set(ids);
  const readerIds = new Set(docsSitePacks.map((pack) => pack.readerProfileId));
  const ready =
    ids.length === 6 &&
    uniqueIds.size === 6 &&
    docsSitePacks.every((pack) => pack.hostHints.length > 0 && pack.screening.length >= 8 && pack.notes.length >= 5) &&
    docsSitePacks.every((pack) => pack.pacePerMinute >= 4 && pack.breadth >= 4 && pack.depth >= 1) &&
    readerIds.size >= 4 &&
    docPackForHost('docs.example.org') !== undefined &&
    docPackForHost('shop.example.com') === undefined &&
    docPackExamples.every((example) => (docPackForHost(example.host)?.id ?? null) === example.expectPackId) &&
    docPackSummaryLines().length === 6 &&
    docPackScreeningLines().length === docsSitePacks.reduce((sum, pack) => sum + pack.screening.length, 0);
  return {
    name: docsPacksName,
    packCount: DOC_PACK_COUNT,
    vocabularyLines: DOC_SCREENING_VOCABULARY.length,
    depthRungs: DOC_DEPTH_LADDER.length,
    paceBands: DOC_PACE_BANDS.length,
    hostShapeNotes: DOC_HOST_SHAPE_NOTES.length,
    examples: docPackExamples.length,
    ready,
  };
}
