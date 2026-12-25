/**
 * Six site packs for the pages people read to spend money: shopping, price
 * trackers, marketplaces, review sites, travel, and ticketing. Heavier
 * screening than any other family — credential bait, trackers, drip pricing,
 * and dark patterns live here.
 */

import type { LensSitePack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const commercePacksName: string = 'Commerce Site Packs';

/** What this file contributes, in one sentence. */
export const commercePacksPurpose: string =
  'Tunes lens for the six site classes where pages are built to sell, with the heaviest screening in the expanded family.';

/** Operator note. */
export const commercePacksNote: string =
  'Commerce pages are adversaries by default. The packs read slowly, quote prices with timestamps, and treat every countdown and every login wall as a pattern to name, not a fact to accept.';

/** Why commerce screening runs heavier than any other family. */
export const commerceScreeningNote: string =
  'Commerce pages test more tricks than news or docs ever do: credential bait, drip pricing, session price inflation, review laundering. The screening lists are longer because the pages are busier.';

/** How pacing values in these packs are meant to be read. */
export const commercePacingNote: string =
  'Pace is requests per minute the gather loop may spend on hosts matching the pack. Commerce hosts get the slowest paces in the expanded family; their trackers are the busiest.';

/** How host hints are matched, in one line. */
export const commerceHintMatchingNote: string =
  'A hint matches when it appears anywhere in the lowercased host. Hints are shapes, not verdicts; the screen still judges every URL.';

/** How readerProfileId values relate to the reader family. */
export const commerceReaderAlignmentNote: string =
  'Each readerProfileId names a profile in the reader family registry. A host that renames a profile updates these packs in the same commit.';

// ---------------------------------------------------------------------------
// Shared vocabulary.
// ---------------------------------------------------------------------------

/** Screening terms these packs reuse, defined once so packs stay short. */
export const COMMERCE_SCREENING_VOCABULARY: readonly string[] = [
  'credential bait — a page that invents a login, signup, or card field the task never asked for',
  'tracker payload — link parameters that carry the reader’s identity to ad networks',
  'drip pricing — the real total appearing late, assembled from fees the listing hid',
  'dark pattern — interface designed to make the wrong choice the easy one',
  'fake scarcity — countdowns and counters that reset per visitor',
  'session price inflation — prices that rise after repeat visits on the same session',
  'checkout redirect chains — payment domains three hops from where the item was shown',
  'review laundering — reviews moved between products or written by the seller',
];

/** What each pace band means when a commerce pack carries it. */
export const COMMERCE_PACE_BANDS: readonly string[] = [
  'pace 5 — shopping, travel, ticketing: the slowest in the family, because these hosts track the hardest',
  'pace 6 — marketplaces: listing pages are cheap but sellers watch for scraping',
  'pace 8 — price trackers and review sites: table and entry pages, steady passes',
  'no commerce pack paces above 8 — nothing on a shop host is worth a sprint',
];

/** How hosts in this family are shaped, for hint review. */
export const COMMERCE_HOST_SHAPE_NOTES: readonly string[] = [
  'Shops lead with the sale: shop., store., outlet., mall. — the classic retail shapes.',
  'Trackers keep the price in the name: price, tracker, deals.',
  'Marketplaces carry the crowd words: market, seller, listing, auction, classified.',
  'Review hosts carry the judgment: review, ratings, consumer, opinions.',
  'Travel and ticketing name the inventory: travel, hotels, flights, stay, ticket, event, venue.',
];

// ---------------------------------------------------------------------------
// The packs.
// ---------------------------------------------------------------------------

/** The six commerce site packs. */
export const commerceSitePacks: readonly LensSitePack[] = [
  {
    id: 'com-shopping',
    name: 'Shopping',
    siteClass: 'shopping',
    hostHints: ['shop.', 'store.', 'boutique.', 'outlet.', 'mall.'],
    purpose: 'Reads product pages, category listings, and search results on retail hosts.',
    readerProfileId: 'lens-reader-listing',
    pacePerMinute: 5,
    breadth: 6,
    depth: 1,
    screening: [
      'credential bait — invented login walls and card fields before showing a price; the bridge declines and names the wall',
      'drip pricing — the listing price and the payable total disagree; the notes keep both numbers and the gap',
      'dark-pattern timers — countdowns that reset per visitor; quote them as patterns, never as facts',
      'fake scarcity — stock counters tuned to hurry the reader; screening marks the counter, not the stock',
      'checkout redirect chains — payment domains three hops from the product; the screen walks the chain before anything moves',
      'tracker payload — every link carries identity parameters; strip them before caching, always',
      'review gating — only the delighted get surveyed; the rating is a fact about the survey, not the product',
      'currency switches — locale tricks reprice the same page; the session pins one currency and says so',
      'gift-card phishing — card fields asking for codes on product pages; the screen refuses and the note records it',
      'session inflation — prices rising across repeat visits on one session; the cache TTL is the defense, the notes are the receipt',
      'price testing — A/B prices per cookie jar; quote the price with its fetch time or quote nothing',
      'shipping decoys — bundles that bury a shipping fee the item page hid; totals come from the checkout path or not at all',
    ],
    notes: [
      'The listing reader keeps name, price, timestamp, and seller; the page can keep the rest.',
      'Prices are events, not attributes; every quoted price carries its fetch time.',
      'Depth stays at 1 because the product page is the fact; the checkout is the user’s road, not the engine’s.',
      'Breadth covers the category, not the catalog; six links names the shape of the shelf.',
      'The watcher tracks price pages; session inflation is the exact reason it fetches fresh.',
      'Commerce hosts pace at five; their trackers collect enough at that speed.',
    ],
  },
  {
    id: 'com-price-tracker',
    name: 'Price Tracker',
    siteClass: 'price-tracker',
    hostHints: ['price', 'tracker', 'deals', 'pricehistory', 'watcher.'],
    purpose: 'Reads price histories, deal listings, and tracker tables for one product across stores.',
    readerProfileId: 'lens-reader-table',
    pacePerMinute: 8,
    breadth: 5,
    depth: 1,
    screening: [
      'affiliate bias — trackers earn on clicks; the recommended store is a sponsor until the notes say otherwise',
      'stale cache as live — history pages cached beyond their freshness quote yesterday’s price as today’s; screening keeps the quote time',
      'currency mismatch — histories in mixed currencies plot lies; the table reader normalizes and names the currency',
      'promo mislabeled — coupon windows drawn as price drops; the notes separate list price from promotion',
      'api-page disagreement — the chart and the table on one page disagree; the table is the record, the chart is a drawing',
      'alert credential bait — price alerts that want account passwords; the screen refuses and the note records it',
      'smoothing — averaged histories hide spikes; the raw series outranks the smoothed one',
      'referrer personalization — pages that reprice by where the reader came from; strip the referrer parameters',
      'wrong-store attribution — histories that price the wrong variant; the sku travels with the series',
      'fake baselines — inflated list prices making discounts look deeper; the baseline gets dated or ignored',
    ],
    notes: [
      'The table reader keeps store, price, timestamp, and currency; a row without a timestamp is a rumor.',
      'Series ids and skus make the cache keys; product names are not identities.',
      'The watcher is the natural client here; this pack shapes targets the watcher can trust.',
      'Pace 8 fits small table pages; trackers rarely mind steady readers.',
      'Deals listings churn hourly; read them fresh through the research policy, never from cache.',
    ],
  },
  {
    id: 'com-marketplace',
    name: 'Marketplace',
    siteClass: 'marketplace',
    hostHints: ['market', 'marketplace', 'seller', 'listing', 'auction', 'classified'],
    purpose: 'Reads marketplace listings: items, seller pages, and auction states.',
    readerProfileId: 'lens-reader-listing',
    pacePerMinute: 6,
    breadth: 8,
    depth: 2,
    screening: [
      'seller impersonation — shops imitating real sellers one letter off; the seller id travels with every quote',
      'review laundering — reviews carried from other products or sellers; screening keeps the review’s own product id',
      'off-platform payment bait — sellers steering to wire transfers or gift cards; the screen refuses, the note records the steer',
      'escrow lookalikes — fake protection services branded like the host’s; the real escrow is named by the host, in writing',
      'image hotlink traps — listing photos that watermarked servers; extract text, leave the images alone',
      'regional spoofing — listings that change country per session; the session pins one region',
      'account walls — listing counts after N items; the wall is a fact, not a challenge',
      'hijacked listings — real listings with changed sellers; the seller-history line is a screening fact',
      'drop-ship duplicates — one item across forty sellers with forty prices; breadth counts them once',
      'shipping opacity — shipping costs that appear after the region selector; the total comes from the checkout path or not at all',
      'payment-method tells — gift cards and crypto as the only options; that is not a sale, that is bait',
      'too-good pricing — prices far under the market band; the band gets quoted with the listing',
    ],
    notes: [
      'The listing reader keeps item id, seller id, price, timestamp, and shipping rule; marketplaces are records, not stories.',
      'Seller pages read as history: joined date, ratings trend, dispute stats.',
      'Auction states are events; bid counts and closings carry their fetch time always.',
      'Depth 2 reaches the seller page, which is where trust facts live.',
      'Breadth 8 exposes duplicate and drop-ship listings faster than any single fetch could.',
      'Marketplaces pace at six; scraping shows in their logs and sellers notice.',
    ],
  },
  {
    id: 'com-review-site',
    name: 'Review Site',
    siteClass: 'review-site',
    hostHints: ['review', 'ratings', 'consumer', 'opinions', 'stars.'],
    purpose: 'Reads review pages: aggregate scores, individual reviews, and ranking tables.',
    readerProfileId: 'lens-reader-entry',
    pacePerMinute: 8,
    breadth: 6,
    depth: 1,
    screening: [
      'pay-to-play rankings — placement sold to the reviewed; the advertising line travels with the ranking',
      'incentivized reviews — free products for stars; the incentive line, when present, is content',
      'time bursts — review clusters inside days; the burst shape is a screening fact about the page, not the product',
      'smear waves — competitor bombing campaigns; the burst shape cuts both ways',
      'native ads — editor picks that are placements; the label travels with the text',
      'scale mixing — five-star and ten-star scales interleaved; normalize before quoting',
      'no-purchase floods — reviews without verified purchase marks; the mark is content',
      'gating surveys — post-purchase surveys that only the happy finish; the aggregate hides its funnel',
      'localized injection — reviews written per region to move averages; the region line travels with the review',
      'ai-written cadence — reviews with interchangeable prose; breadth exposes the template',
      'astroturf identity — reviewer accounts with single reviews; the account age is a screening fact',
      'ownership conflicts — review hosts owned by the industry reviewed; the masthead line is content here',
    ],
    notes: [
      'The entry reader keeps score, scale, count, and date range; a score without a count is a mood.',
      'Individual reviews are the evidence; aggregates are the marketing.',
      'Ranking tables read as claims; the pay-to-play line decides how much they weigh.',
      'Pace 8 and depth 1: review pages are records, and the records are the whole story.',
      'The watcher tracks score pages, which move when campaigns move.',
    ],
  },
  {
    id: 'com-travel',
    name: 'Travel',
    siteClass: 'travel',
    hostHints: ['travel', 'hotels', 'flights', 'stay.', 'voyage', 'tours.'],
    purpose: 'Reads travel listings: fares, room rates, itineraries, and availability pages.',
    readerProfileId: 'lens-reader-listing',
    pacePerMinute: 5,
    breadth: 6,
    depth: 2,
    screening: [
      'drip pricing — resort fees and taxes appearing at checkout; the listing price and the total both travel, with the gap',
      'session inflation — fares rising on repeat searches; the cache TTL is the defense, the notes are the receipt',
      'metasearch chains — prices three redirects from the seller; the screen walks the chain, the notes name the end host',
      'fake urgency — rooms-left counters tuned per visitor; quote them as patterns, never as facts',
      'login walls before totals — totals that need an account; the bridge declines and names the wall',
      'card-fee gaps — payment surcharges disclosed after the card picker; the fee line travels with the fare',
      'timeshare bait — ads offering stays for a tour; the offer line is content, the tour is the price',
      'currency presentation — fares shown in the flattering currency; the session pins one and says so',
      'photo drift — property photos that outrank the property; the address is the fact, the gallery is the ad',
      'refund opacity — cancellation rules written in footnotes; the rule line travels with the rate',
      'package unbundling — bundles that unbundle mid-checkout; quote the bundle or nothing',
      'dynamic packaging — totals recomputed per request; every total carries its fetch time',
    ],
    notes: [
      'The listing reader keeps fare, currency, timestamp, and refund rule; travel prices are weather, not facts.',
      'Fare quotes expire in hours; the cache TTL here is honesty, not efficiency.',
      'Depth 2 reaches the property or fare-rule page, where the fine print lives.',
      'The watcher tracks fare pages with min-change thresholds tuned for currency noise.',
      'Travel hosts pace at five; their dynamic pricing is watching the watcher.',
    ],
  },
  {
    id: 'com-ticketing',
    name: 'Ticketing',
    siteClass: 'ticketing',
    hostHints: ['ticket', 'tickets', 'boxoffice', 'seatmap', 'event.', 'venue.'],
    purpose: 'Reads event pages, seat maps, and ticket listings across primary and resale.',
    readerProfileId: 'lens-reader-listing',
    pacePerMinute: 5,
    breadth: 5,
    depth: 1,
    screening: [
      'resale confusion — resale listings dressed as primary; the seller class travels with every quote',
      'dynamic pricing opacity — prices moving per demand with no history shown; quote the price with its time or quote nothing',
      'queue credential bait — waiting rooms that harvest logins; the bridge declines and names the room',
      'resale upsells — verified-platinum steering; the upsell line is content',
      'seatmap traps — maps that show availability only after payment starts; a seatmap without prices is an ad',
      'invoice scams — follow-up mails selling invoices; the engine never answers, the note records the attempt',
      'token rot — timed sessions expiring mid-read; the token age is a screening fact',
      'checkout drip — fees assembled at the last step; the listing total and the checkout total both travel',
      'fake queues — interstitials that perform a queue while selling ad impressions; quote them as patterns',
      'rescheduled events — dates that move without clearing sold tickets; the date line is content, always',
      'licensed lookalikes — unofficial sellers borrowing the venue name; the license line outranks the logo',
      'drop-currency pricing — totals that change currency at the payment step; the session pins one currency',
    ],
    notes: [
      'The listing reader keeps event date, venue, seller class, price, and timestamp; ticketing is the most time-sensitive class here.',
      'Primary and resale are different facts; the pack never blends them.',
      'Seat maps read as claims about availability, not as facts about the room.',
      'The watcher tracks price pages on sale days; dynamic pricing makes the watcher the only honest client.',
      'Ticketing hosts pace at five; queues and tokens punish hurry.',
    ],
  },
];

// ---------------------------------------------------------------------------
// Lookup and matching helpers. Deterministic, pure.
// ---------------------------------------------------------------------------

/** All pack ids in file order. */
export const COMMERCE_PACK_IDS: readonly string[] = commerceSitePacks.map((pack) => pack.id);

/** Pack count derived from the array. */
export const COMMERCE_PACK_COUNT: number = commerceSitePacks.length;

/** Find one pack by id. Pure. */
export function commercePackById(id: string): LensSitePack | undefined {
  return commerceSitePacks.find((pack) => pack.id === id);
}

/** Which pack's hints match a host; first match wins. Pure. */
export function commercePackForHost(host: string): LensSitePack | undefined {
  const lowered = host.toLowerCase();
  return commerceSitePacks.find((pack) => pack.hostHints.some((hint) => lowered.includes(hint)));
}

/** Which hints from a pack matched a host, for explanations. Pure. */
export function commercePackMatchedHints(pack: LensSitePack, host: string): readonly string[] {
  const lowered = host.toLowerCase();
  return pack.hostHints.filter((hint) => lowered.includes(hint));
}

/** One summary line for a pack, for panels. */
export function commercePackSummaryLine(pack: LensSitePack): string {
  return pack.id + ' — pace ' + String(pack.pacePerMinute) + '/min, breadth ' + String(pack.breadth) +
    ', depth ' + String(pack.depth) + ', reader ' + pack.readerProfileId;
}

/** The whole family as summary lines, in file order. */
export function commercePackSummaryLines(): readonly string[] {
  return commerceSitePacks.map((pack) => commercePackSummaryLine(pack));
}

/** Every screening line across the family, for review. */
export function commercePackScreeningLines(): readonly string[] {
  const lines: string[] = [];
  for (const pack of commerceSitePacks) {
    for (const line of pack.screening) lines.push(pack.id + ': ' + line);
  }
  return lines;
}

/** Heaviest screening count in the family, for the posture panel. Pure. */
export function commerceHeaviestScreening(): LensSitePack | undefined {
  return commerceSitePacks.reduce((heaviest, pack) => (pack.screening.length > heaviest.screening.length ? pack : heaviest));
}

/** One line on why the pack's pace is what it is. Pure. */
export function commercePackPaceLine(pack: LensSitePack): string {
  if (pack.pacePerMinute <= 5) return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — the host tracks the hardest, the pack reads the slowest.';
  return pack.id + ' paces at ' + String(pack.pacePerMinute) + '/min — record pages, steady passes, nothing worth a sprint.';
}

/** One line on why the pack's depth is what it is. Pure. */
export function commercePackDepthLine(pack: LensSitePack): string {
  if (pack.depth === 1) return pack.id + ' reads at depth 1 — the listing is the record, and deeper pages are the user’s road, not the engine’s.';
  return pack.id + ' reads at depth 2 — the seller or fare-rule page is where the trust facts live.';
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked host match with the expected pack and why. */
export interface CommercePackExample {
  readonly host: string;
  readonly expectPackId: string | null;
  readonly why: string;
}

/** Worked examples for host matching, positive and negative. */
export const commercePackExamples: readonly CommercePackExample[] = [
  {
    host: 'shop.example.com',
    expectPackId: 'com-shopping',
    why: 'The "shop." hint matches the retail shape; product pages read at the family’s slowest pace with full tracker screening.',
  },
  {
    host: 'outlet.example.net',
    expectPackId: 'com-shopping',
    why: 'The "outlet." hint matches; retail is retail, whatever the banner says.',
  },
  {
    host: 'pricewatch.example.org',
    expectPackId: 'com-price-tracker',
    why: 'The "price" hint matches; history tables read with quote times kept on every row.',
  },
  {
    host: 'marketplace.example.com',
    expectPackId: 'com-marketplace',
    why: 'The "marketplace" hint matches; listings read as records with seller ids and payment-method tells screened.',
  },
  {
    host: 'consumerreviews.example.org',
    expectPackId: 'com-review-site',
    why: 'The "review" hint matches; scores read with counts, scales, and ownership lines.',
  },
  {
    host: 'hotels.example.com',
    expectPackId: 'com-travel',
    why: 'The "hotels" hint matches; fares read with drip-pricing screening and pinned currency.',
  },
  {
    host: 'tickets.example.net',
    expectPackId: 'com-ticketing',
    why: 'The "ticket" hint matches; event listings read with seller class and date lines kept.',
  },
  {
    host: 'docs.example.com',
    expectPackId: null,
    why: 'No commerce hint matches a documentation host; the docs family owns that pacing.',
  },
  {
    host: 'TICKETS.EXAMPLE.NET',
    expectPackId: 'com-ticketing',
    why: 'Matching lowercases the host first; uppercase retail hosts match the same hints.',
  },
];

// ---------------------------------------------------------------------------
// Selection notes.
// ---------------------------------------------------------------------------

/** When a host should reach for this family of packs. */
export const WHEN_TO_USE_COMMERCE_PACKS: readonly string[] = [
  'The session reads pages that exist to sell; these packs are built for pages that lie to sell.',
  'The caller compares prices; the packs quote every price with its fetch time or refuse the quote.',
  'The watcher tracks a fare, a price, or an availability page; the commerce packs shape honest targets for it.',
  'The session touches marketplaces or ticketing; seller class and resale class are facts these packs keep.',
  'The fetch budget is small; commerce paces are the slowest in the family, and the budget stretches accordingly.',
];

/** What this family deliberately does not do. */
export const COMMERCE_PACK_LIMITS: readonly string[] = [
  'These packs never fill a login form, a card field, or an account wall; credential bait is refused and recorded, never answered.',
  'They do not complete checkouts; the buy button belongs to the user, always.',
  'They do not trust countdowns, counters, or queues; those are patterns to name, not facts to keep.',
  'They do not blend seller classes; primary, resale, and drop-ship read as different facts.',
  'They do not chase dynamic pricing by refetching; the watcher decides when a price page earns a second look.',
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for panels and drills. */
export function commercePacksDiagnostics(): {
  readonly name: string;
  readonly packCount: number;
  readonly vocabularyLines: number;
  readonly paceBands: number;
  readonly hostShapeNotes: number;
  readonly examples: number;
  readonly heaviestScreeningPack: string | null;
  readonly ready: boolean;
} {
  const ids = commerceSitePacks.map((pack) => pack.id);
  const uniqueIds = new Set(ids);
  const heaviest = commerceHeaviestScreening();
  const readerIds = new Set(commerceSitePacks.map((pack) => pack.readerProfileId));
  const ready =
    ids.length === 6 &&
    uniqueIds.size === 6 &&
    commerceSitePacks.every((pack) => pack.hostHints.length > 0 && pack.screening.length >= 10 && pack.notes.length >= 5) &&
    commerceSitePacks.every((pack) => pack.pacePerMinute <= 8 && pack.breadth >= 5 && pack.depth >= 1) &&
    readerIds.size >= 2 &&
    commercePackForHost('shop.example.com') !== undefined &&
    commercePackForHost('docs.example.com') === undefined &&
    commercePackExamples.every((example) => (commercePackForHost(example.host)?.id ?? null) === example.expectPackId) &&
    commercePackSummaryLines().length === 6 &&
    commercePackScreeningLines().length === commerceSitePacks.reduce((sum, pack) => sum + pack.screening.length, 0);
  return {
    name: commercePacksName,
    packCount: COMMERCE_PACK_COUNT,
    vocabularyLines: COMMERCE_SCREENING_VOCABULARY.length,
    paceBands: COMMERCE_PACE_BANDS.length,
    hostShapeNotes: COMMERCE_HOST_SHAPE_NOTES.length,
    examples: commercePackExamples.length,
    heaviestScreeningPack: heaviest === undefined ? null : heaviest.id,
    ready,
  };
}
