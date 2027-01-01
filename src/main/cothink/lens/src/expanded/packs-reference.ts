/**
 * Six site packs for the pages people read to check a fact: encyclopedias,
 * dictionaries, academic-abstract indexes, government portals, statistics
 * bureaus, and library catalogs. Each pack tunes pacing, breadth, depth,
 * reader profile, and the extra screening this class of site needs.
 */

import type { LensSitePack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const referencePacksName: string = 'Reference Site Packs';

/** What this file contributes, in one sentence. */
export const referencePacksPurpose: string =
  'Tunes lens for the six site classes people read to check a fact, with screening for the ways reference sources lie politely.';

/** Operator note. */
export const referencePacksNote: string =
  'Reference reads are verification reads. The packs keep provenance lines — revision dates, series vintages, access tiers — as content, because a fact without its source line is a rumor.';

/** How pacing values in these packs are meant to be read. */
export const referencePacingNote: string =
  'Pace is requests per minute the gather loop may spend on hosts matching the pack. Reference hosts are mostly public institutions; the pacing treats them that way.';

/** How host hints are matched, in one line. */
export const referenceHintMatchingNote: string =
  'A hint matches when it appears anywhere in the lowercased host. Hints are shapes, not verdicts; the screen still judges every URL.';

/** How readerProfileId values relate to the reader family. */
export const referenceReaderAlignmentNote: string =
  'Each readerProfileId names a profile in the reader family registry. A host that renames a profile updates these packs in the same commit.';

// ---------------------------------------------------------------------------
// Shared vocabulary.
// ---------------------------------------------------------------------------

/** Screening terms these packs reuse, defined once so packs stay short. */
export const REFERENCE_SCREENING_VOCABULARY: readonly string[] = [
  'vintage — the revision cycle a statistics series sits in; yesterday’s vintage answers a different question',
  'version of record — the published form a paper’s claims live in, as opposed to a preprint or a mirror',
  'access tier — the rule that decides who may read what; residency, subscription, or embargo',
  'provenance line — the revision date, series id, or catalog record that makes a fact quotable',
  'language divergence — the same document meaning different things per language edition',
  'discontinued series — a series that stopped being collected; quoting it needs the stop date',
];

/** What each pace band means when a reference pack carries it. */
export const REFERENCE_PACE_BANDS: readonly string[] = [
  'pace 6 — institutions: portals, bureaus, and libraries, read like the public goods they are',
  'pace 8 — academic indexes: many small records, steady passes',
  'pace 10 — encyclopedias: article-shaped pages that cost little and link widely',
  'pace 12 — dictionaries: tiny entries, many of them, one host',
];

/** How hosts in this family are shaped, for hint review. */
export const REFERENCE_HOST_SHAPE_NOTES: readonly string[] = [
  'Encyclopedias carry the work name; the class word in the host is the hint.',
  'Dictionaries announce the function: dictionary, thesaurus, define, glossary, lexicon.',
  'Academic indexes keep the trade words: scholar, abstract, doi, preprint.',
  'Government hosts carry the institution: gov, official., parliament, agency.',
  'Libraries and archives name the shelf: library, catalog, archive, opac, repository.',
];

// ---------------------------------------------------------------------------
// The packs.
// ---------------------------------------------------------------------------

/** The six reference site packs. */
export const referenceSitePacks: readonly LensSitePack[] = [
  {
    id: 'ref-encyclopedia',
    name: 'Encyclopedia',
    siteClass: 'encyclopedia',
    hostHints: ['encyclopedia', 'encyclopaedia', 'reference-work', 'concise.'],
    purpose: 'Reads encyclopedia articles: overviews, infoboxes, and reference lists.',
    readerProfileId: 'lens-reader-wikitext',
    pacePerMinute: 10,
    breadth: 8,
    depth: 2,
    screening: [
      'vandalism windows — popular pages get edited badly and reverted fast; the revision timestamp is a screening fact',
      'citation-needed density — banners mark unsourced claims; screening keeps the count with the text',
      'talk-page disputes — contested pages argue on talk pages; the article reads calmer than the truth, note that',
      'bot-built stubs — generated stubs on obscure topics; breadth exposes the template behind them',
      'infobox drift — summary boxes update before prose does; keep both, quote the newer one as the box',
      'language divergence — editions disagree; pick one edition per session and name it in the notes',
      'maintenance banners — in-progress banners appear and vanish; a banner is a fact about the moment, not the topic',
      'image-license lines — captions carry license facts worth keeping when images matter to the claim',
      'scrape mirrors — mirrors of encyclopedia pages lag and drift; prefer the canonical host',
    ],
    notes: [
      'Infoboxes flatten to key-value blocks; they are the fastest fact surface on the page.',
      'Reference lists extract cleanly; they are the next reads and the best breadth.',
      'Revision history is a separate URL with separate trust; the watcher owns it.',
      'Cache per language edition; the same slug answers differently across editions.',
      'Breadth across reference lists reads the neighborhood of a fact cheaply.',
      'Encyclopedias are starts, not ends; the notes should say what the citations actually cite.',
    ],
  },
  {
    id: 'ref-dictionary',
    name: 'Dictionary',
    siteClass: 'dictionary',
    hostHints: ['dictionary', 'thesaurus', 'define', 'glossary', 'lexicon'],
    purpose: 'Reads dictionary entries: definitions, pronunciations, etymology, and usage notes.',
    readerProfileId: 'lens-reader-entry',
    pacePerMinute: 12,
    breadth: 5,
    depth: 1,
    screening: [
      'popup-ad layouts — dictionary hosts are ad-dense; the reader drops the chrome, screening counts it',
      'lexicon mixing — results from multiple dictionaries interleave; screening names the lexicon per definition',
      'IPA font noise — phonetic blocks mangle in some fonts; the entry reader keeps them labeled',
      'paid-tier gates — premium entries tease and gate; a gated entry is a fact, not an invitation',
      'regional spelling — US and UK entries differ; the session picks one and says so',
      'out-of-copyright scrapes — scraped historical dictionaries present themselves as current; the imprint line is the tell',
      'homograph traps — same spelling, different words; disambiguation numbers are content',
      'etymology bleed — borrowed etymologies across languages contaminate entries; keep the language labels',
      'audio autoplay — pronunciation players fire without asking; extraction ignores them entirely',
    ],
    notes: [
      'Entries read as records: headword, part of speech, senses, etymology, first use.',
      'Sense numbering is content; quoting a definition without its sense number quotes a guess.',
      'Breadth stays low because lookup is direct; depth stays home because entries link sideways.',
      'Pace 12 fits tiny pages; the same host serves dozens of entries in a pass.',
      'Thesaurus results are neighbors, not synonyms-with-proof; the notes keep the distinction.',
    ],
  },
  {
    id: 'ref-academic-index',
    name: 'Academic Abstract Index',
    siteClass: 'academic-index',
    hostHints: ['scholar', 'abstract', 'doi', 'preprint', 'papers.', 'journals.'],
    purpose: 'Reads abstract records: titles, authors, abstracts, citation counts, and availability lines.',
    readerProfileId: 'lens-reader-abstract',
    pacePerMinute: 8,
    breadth: 8,
    depth: 2,
    screening: [
      'abstract-only — the abstract promises more than the page delivers; screening records what was actually available',
      'preprint status — a preprint is not a version of record; the status line travels with every claim',
      'predatory journals — journals that review nothing; breadth across the venue exposes the pattern',
      'citation mills — papers citing each other in circles; citation counts inflate, screening records the count as a count',
      'paywalls — full texts behind subscriptions; the bridge records the wall and works with the abstract',
      'retraction lag — retractions propagate slowly; a retraction notice outranks every citation count',
      'name disambiguation — authors with shared names merge and split across records; the id travels with the name',
      'dataset claims — data availability statements promise more than repositories hold; the claim is content',
      'version drift — preprint, published, and corrected versions disagree; cache per version, never per title',
      'index contamination — records duplicating across indexes; dedupe by DOI, not by title',
    ],
    notes: [
      'The abstract reader keeps title, authors, venue, date, and the availability line; everything else is chrome.',
      'DOI is the identity; cache and dedupe key off it.',
      'Citation counts are facts about attention, not about correctness; the notes say so.',
      'Breadth across citing works reads the conversation around a paper cheaply.',
      'Pace 8 suits record pages; the same index serves a whole literature pass.',
    ],
  },
  {
    id: 'ref-government',
    name: 'Government Portal',
    siteClass: 'government',
    hostHints: ['gov', 'official.', 'parliament', 'agency.', 'administration', 'commission.'],
    purpose: 'Reads official documents: laws, regulations, consultations, and agency pages.',
    readerProfileId: 'lens-reader-document',
    pacePerMinute: 6,
    breadth: 6,
    depth: 3,
    screening: [
      'pdf-only publishing — documents locked in PDFs; the reader works with extracted text, screening records the source format',
      'reorganization rot — agencies reorganize and links die; the archive copy outranks the dead link',
      'consultation drift — draft and final law live side by side; the status line is content',
      'language divergence — multilingual institutions publish versions that disagree; pick one and name it',
      'form walls — pages that are forms pretending to be documents; a form is not a fact',
      'archive gaps — old versions vanish without notices; superseded is a status the notes keep',
      'missing supersession — pages replaced without banners; the watcher owns the document URL',
      'subdomain sprawl — agencies split across many hosts; the hint matches the institution word, wherever it sits',
      'identity walls — some documents ask for verification to read; the bridge declines and records the wall',
      'spin separation — press offices summarize; the document outranks the summary every time',
    ],
    notes: [
      'The document reader keeps section numbers; law quotes by section or it quotes nothing.',
      'Publication and in-force dates are different facts; both travel with the text.',
      'Consultation deadlines are content; a comment window that closed is a fact worth recording.',
      'Depth 3 exists because law cites law; cross-references are the map.',
      'Pace 6 treats institutions politely; their servers answer to everyone.',
      'Cache per version and per language; a statute amends, it does not mutate.',
    ],
  },
  {
    id: 'ref-statistics',
    name: 'Statistics Bureau',
    siteClass: 'statistics',
    hostHints: ['stats.', 'statistics', 'census', 'bureau', 'observatory', 'data.'],
    purpose: 'Reads statistical tables, series descriptions, and methodology pages.',
    readerProfileId: 'lens-reader-table',
    pacePerMinute: 6,
    breadth: 5,
    depth: 2,
    screening: [
      'revision vintages — series revise; the vintage date is content, and quoting without it quotes a rumor',
      'adjustment switches — seasonal adjustments change method mid-series; screening records the break',
      'methodology separation — the method lives in a different PDF than the table; depth 2 reaches it',
      'encoding traps — CSVs in odd encodings; the table reader normalizes, screening records the trap',
      'discontinued series — series stop; the stop date travels with the last value',
      'forecast mixing — projections sit beside observations; the notes keep them apart',
      'unit changes — thousands become millions mid-series; the unit line travels with the numbers',
      'benchmark revisions — rebenchmarks rewrite history; the series id plus vintage is the only stable key',
      'boundary changes — geographies redraw; area names lie across decades',
      'dashboard-only data — live dashboards hide static tables; the watcher owns dashboards, not the gather loop',
    ],
    notes: [
      'The table reader keeps units, vintage, and source line as part of the table, not as footnotes.',
      'Series id plus vintage makes the cache key; anything less caches an accident.',
      'Methodology pages are worth their depth; a table without its method is a number without a spine.',
      'Pace 6: bureaus serve everyone, and everyone includes this session.',
      'Forecasts get dated in the notes; a forecast without its vintage date is a prediction of nothing.',
    ],
  },
  {
    id: 'ref-library',
    name: 'Library Catalog',
    siteClass: 'library',
    hostHints: ['library', 'catalog', 'archive', 'opac', 'digital-collection', 'repository'],
    purpose: 'Reads catalog records, finding aids, and digitized collection items.',
    readerProfileId: 'lens-reader-entry',
    pacePerMinute: 6,
    breadth: 6,
    depth: 2,
    screening: [
      'metadata-only records — records without digitized text; a record is a fact about a book, not the book',
      'ocr quality — scans extract badly; screening scores OCR garble before the text reaches the notes',
      'hold and embargo status — access rules travel with the record; the tier line is content',
      'edition collisions — one ISBN across editions; the record id outranks the ISBN',
      'card duplication — legacy card catalogs duplicate digital records; dedupe by record id',
      'residency tiers — some collections answer only to locals; the bridge records the tier it hit',
      'transliteration drift — names romanize differently per era; keep the original script when it appears',
      'finding-aid drift — aids update as collections get processed; the processed-until line is a fact',
      'rights statements — rights lines decide what may be quoted; they travel with the text',
    ],
    notes: [
      'The entry reader keeps record id, holdings, and rights line; the rest is catalog chrome.',
      'Record ids make stable keys; URLs drift when catalogs migrate.',
      'Digitized items read as documents; the document reader takes over past the record.',
      'Pace 6 and breadth 6 fit institution servers; their capacity is public trust.',
      'The watcher tracks collection pages, which grow as processing continues.',
    ],
  },
];

/** How breadth behaves across this family, in prose. */
export const REFERENCE_BREADTH_NOTES: readonly string[] = [
  'Breadth 5 — statistics bureaus: the series index and the method page cover the question.',
  'Breadth 5 — dictionaries: lookup is direct; the entry list is the whole neighborhood.',
  'Breadth 6 — government portals and libraries: the institution index plus one agency shelf.',
  'Breadth 8 — encyclopedias and academic indexes: reference lists and citing works are the cheap neighborhood.',
  'Breadth buys context in this family, never coverage; the fact, not the corpus, is the target.',
];

// ---------------------------------------------------------------------------
// Lookup and matching helpers. Deterministic, pure.
// ---------------------------------------------------------------------------

/** All pack ids in file order. */
export const REFERENCE_PACK_IDS: readonly string[] = referenceSitePacks.map((pack) => pack.id);

/** Pack count derived from the array. */
export const REFERENCE_PACK_COUNT: number = referenceSitePacks.length;

/** Find one pack by id. Pure. */
export function referencePackById(id: string): LensSitePack | undefined {
  return referenceSitePacks.find((pack) => pack.id === id);
}

/** Which pack's hints match a host; first match wins. Pure. */
export function referencePackForHost(host: string): LensSitePack | undefined {
  const lowered = host.toLowerCase();
  return referenceSitePacks.find((pack) => pack.hostHints.some((hint) => lowered.includes(hint)));
}

/** Which hints from a pack matched a host, for explanations. Pure. */
export function referencePackMatchedHints(pack: LensSitePack, host: string): readonly string[] {
  const lowered = host.toLowerCase();
  return pack.hostHints.filter((hint) => lowered.includes(hint));
}

/** One summary line for a pack, for panels. */
export function referencePackSummaryLine(pack: LensSitePack): string {
  return pack.id + ' — pace ' + String(pack.pacePerMinute) + '/min, breadth ' + String(pack.breadth) +
    ', depth ' + String(pack.depth) + ', reader ' + pack.readerProfileId;
}

/** The whole family as summary lines, in file order. */
export function referencePackSummaryLines(): readonly string[] {
  return referenceSitePacks.map((pack) => referencePackSummaryLine(pack));
}

/** Every screening line across the family, for review. */
export function referencePackScreeningLines(): readonly string[] {
  const lines: string[] = [];
  for (const pack of referenceSitePacks) {
    for (const line of pack.screening) lines.push(pack.id + ': ' + line);
  }
  return lines;
}

/** One line on why the pack's depth is what it is. Pure. */
export function referencePackDepthLine(pack: LensSitePack): string {
  if (pack.depth === 1) return pack.id + ' reads at depth 1 — entries answer directly and links record the shelf.';
  if (pack.depth === 2) return pack.id + ' reads at depth 2 — method and context live one hop from the table or record.';
  return pack.id + ' reads at depth 3 — law cites law, and the cross-references are the content.';
}

/** One line on why the pack's pace is what it is. Pure. */
export function referencePackPaceLine(pack: LensSitePack): string {
  if (pack.pacePerMinute <= 6) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — institutions serve everyone, including this session.';
  if (pack.pacePerMinute <= 8) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — many small records reward steady passes.';
  if (pack.pacePerMinute <= 10) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — article-shaped pages cost little and link widely.';
  return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — tiny entries, many of them, one host.';
}

/** One line on why the pack's breadth is what it is. Pure. */
export function referencePackBreadthLine(pack: LensSitePack): string {
  if (pack.breadth <= 5) return pack.id + ' reads with breadth ' + String(pack.breadth) + ' — the index page targets the record that answers.';
  if (pack.breadth <= 6) return pack.id + ' reads with breadth ' + String(pack.breadth) + ' — one shelf of the institution covers the question.';
  return pack.id + ' reads with breadth ' + String(pack.breadth) + ' — reference lists and citations are the cheap neighborhood of a fact.';
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked host match with the expected pack and why. */
export interface ReferencePackExample {
  readonly host: string;
  readonly expectPackId: string | null;
  readonly why: string;
}

/** Worked examples for host matching, positive and negative. */
export const referencePackExamples: readonly ReferencePackExample[] = [
  {
    host: 'encyclopedia.example.org',
    expectPackId: 'ref-encyclopedia',
    why: 'The "encyclopedia" hint matches the host head; articles read with revision timestamps kept as content.',
  },
  {
    host: 'dictionary.example.net',
    expectPackId: 'ref-dictionary',
    why: 'The "dictionary" hint matches; entries read as records with sense numbers intact.',
  },
  {
    host: 'scholar.example.org',
    expectPackId: 'ref-academic-index',
    why: 'The "scholar" hint matches; abstract records read with status and availability lines kept.',
  },
  {
    host: 'parliament.example.gov',
    expectPackId: 'ref-government',
    why: 'The "parliament" hint matches; official documents read with section numbers and status lines.',
  },
  {
    host: 'census.example.gov',
    expectPackId: 'ref-statistics',
    why: 'The "census" hint matches; tables read with units, vintage, and method one hop away.',
  },
  {
    host: 'catalog.example.org',
    expectPackId: 'ref-library',
    why: 'The "catalog" hint matches; records read with ids, holdings, and rights lines.',
  },
  {
    host: 'times.example.com',
    expectPackId: null,
    why: 'No reference hint matches a newspaper host; the news family owns that pacing.',
  },
  {
    host: 'doi.example.org',
    expectPackId: 'ref-academic-index',
    why: 'The "doi" hint matches; identifier hosts are index-shaped by definition.',
  },
];

// ---------------------------------------------------------------------------
// Selection notes.
// ---------------------------------------------------------------------------

/** When a host should reach for this family of packs. */
export const WHEN_TO_USE_REFERENCE_PACKS: readonly string[] = [
  'The session checks facts; reference hosts are where checking happens.',
  'The caller quotes definitions, numbers, or legal text; these packs keep the provenance lines quotes need.',
  'The gather plan walks institutional hosts; pacing here treats public servers as public.',
  'The watcher tracks series or collections; the statistics and library packs feed it stable record shapes.',
  'The session mixes classes; matching per host keeps vintages, editions, and access tiers separate.',
];

/** What this family deliberately does not do. */
export const REFERENCE_PACK_LIMITS: readonly string[] = [
  'These packs do not bypass access tiers; a tier is recorded as a fact, and the user decides what it means.',
  'They do not judge sources; a predatory journal and a bureau read with different screenings and the same honesty.',
  'They do not merge vintages or editions; the cache keys keep them apart, and the notes say which was read.',
  'They do not treat dashboards as tables; the watcher owns live views, the gather loop reads records.',
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function referencePacksDiagnostics(): {
  readonly name: string;
  readonly packCount: number;
  readonly vocabularyLines: number;
  readonly paceBands: number;
  readonly hostShapeNotes: number;
  readonly examples: number;
  readonly ready: boolean;
} {
  const ids = referenceSitePacks.map((pack) => pack.id);
  const uniqueIds = new Set(ids);
  const readerIds = new Set(referenceSitePacks.map((pack) => pack.readerProfileId));
  const ready =
    ids.length === 6 &&
    uniqueIds.size === 6 &&
    referenceSitePacks.every((pack) => pack.hostHints.length > 0 && pack.screening.length >= 9 && pack.notes.length >= 5) &&
    referenceSitePacks.every((pack) => pack.pacePerMinute >= 4 && pack.breadth >= 4 && pack.depth >= 1) &&
    readerIds.size >= 4 &&
    referencePackForHost('encyclopedia.example.org') !== undefined &&
    referencePackForHost('times.example.com') === undefined &&
    referencePackExamples.every((example) => (referencePackForHost(example.host)?.id ?? null) === example.expectPackId) &&
    referencePackSummaryLines().length === 6 &&
    referencePackScreeningLines().length === referenceSitePacks.reduce((sum, pack) => sum + pack.screening.length, 0);
  return {
    name: referencePacksName,
    packCount: REFERENCE_PACK_COUNT,
    vocabularyLines: REFERENCE_SCREENING_VOCABULARY.length,
    paceBands: REFERENCE_PACE_BANDS.length,
    hostShapeNotes: REFERENCE_HOST_SHAPE_NOTES.length,
    examples: referencePackExamples.length,
    ready,
  };
}
