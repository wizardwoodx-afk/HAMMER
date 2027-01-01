/**
 * Research shared vocabulary.
 *
 * Research decomposes a question into a dependency-ordered query tree, scores
 * the sources it may draw on, extracts falsifiable claims with spans, builds
 * a corroboration graph with stance and conflict detection, and compiles a
 * cited dossier and markdown report. Every record is plain JSON-safe data so
 * it can be persisted or transported without transformation.
 */

/** Wall-clock milliseconds since the epoch. */
export type Millis = number;

/** A JSON-safe object. */
export type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------------- */
/* Questions and plans                                                       */
/* ------------------------------------------------------------------------- */

export type QuestionKind =
  | "definitional"
  | "causal"
  | "comparative"
  | "temporal"
  | "quantitative"
  | "procedural"
  | "evaluative"
  | "factual";

export const QUESTION_KINDS: readonly QuestionKind[] = Object.freeze([
  "definitional",
  "causal",
  "comparative",
  "temporal",
  "quantitative",
  "procedural",
  "evaluative",
  "factual",
]);

/** When a plan node is considered satisfied while gathering. */
export interface StopCondition {
  readonly minSources: number;
  readonly minCredibility: number;
  readonly coverageFloor: number;
  readonly minDistinctDomains: number;
}

export type NodeStatus = "pending" | "gathering" | "satisfied" | "starved" | "cancelled";

/** One aspect of a research question, with its queries and dependencies. */
export interface PlanNode {
  readonly id: string;
  readonly planId: string;
  readonly parentId: string | null;
  readonly aspect: string;
  readonly kind: QuestionKind;
  readonly question: string;
  readonly queries: readonly string[];
  readonly depth: number;
  readonly orderIndex: number;
  readonly dependsOn: readonly string[];
  readonly stop: StopCondition;
  readonly status: NodeStatus;
  readonly createdAt: Millis;
}

/** An immutable plan revision. Replans create new rows, never edits. */
export interface ResearchPlan {
  readonly id: string;
  readonly revision: number;
  readonly question: string;
  readonly kind: QuestionKind;
  readonly breadth: number;
  readonly depth: number;
  readonly nodeCount: number;
  readonly isReplan: boolean;
  readonly reason: string | null;
  readonly createdAt: Millis;
}

/* ------------------------------------------------------------------------- */
/* Sources and credibility                                                   */
/* ------------------------------------------------------------------------- */

export type SourceKind = "web" | "document" | "paste" | "dataset" | "transcript";

export const SOURCE_KINDS: readonly SourceKind[] = Object.freeze([
  "web",
  "document",
  "paste",
  "dataset",
  "transcript",
]);

/** Input for registering a source. */
export interface SourceInput {
  readonly text: string;
  readonly title?: string;
  readonly url?: string;
  readonly author?: string;
  readonly publishedAt?: Millis;
  readonly kind?: SourceKind;
  readonly tags?: readonly string[];
  readonly metadata?: JsonObject;
}

/** Coarse trust class of a web domain or source kind. */
export type DomainTier =
  | "primary_official"
  | "academic"
  | "reference"
  | "press_major"
  | "press_regional"
  | "industry"
  | "blog"
  | "community"
  | "unknown";

export const DOMAIN_TIERS: readonly DomainTier[] = Object.freeze([
  "primary_official",
  "academic",
  "reference",
  "press_major",
  "press_regional",
  "industry",
  "blog",
  "community",
  "unknown",
]);

/** One explainable component of a credibility score. */
export interface CredibilityComponent {
  readonly code: string;
  readonly label: string;
  readonly value: number;
  readonly weight: number;
  readonly detail: string;
}

/** A 0..1 credibility score with its explanation. */
export interface CredibilityScore {
  readonly score: number;
  readonly tier: DomainTier | null;
  readonly components: readonly CredibilityComponent[];
  readonly explanation: string;
  readonly computedAt: Millis;
}

/** A registered source. Body text is held separately by the caller. */
export interface SourceRecord {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly kind: SourceKind;
  readonly author: string | null;
  readonly publishedAt: Millis | null;
  readonly ingestedAt: Millis;
  readonly tags: readonly string[];
  readonly textLength: number;
  readonly credibility: CredibilityScore;
  readonly retracted: boolean;
  readonly corroborations: number;
}

/* ------------------------------------------------------------------------- */
/* Extraction                                                                */
/* ------------------------------------------------------------------------- */

/** A sentence with absolute offsets into its source text. */
export interface SentenceSpan {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Raw falsifiability signals for a sentence. */
export interface FalsifiabilitySignals {
  readonly numbers: number;
  readonly comparatives: number;
  readonly causal: number;
  readonly hedges: number;
  readonly namedEntities: number;
  readonly absolutes: number;
  readonly quotes: number;
}

export type ClaimKind =
  | "numeric"
  | "causal"
  | "comparative"
  | "temporal"
  | "definitional"
  | "attributive"
  | "factual";

export const CLAIM_KINDS: readonly ClaimKind[] = Object.freeze([
  "numeric",
  "causal",
  "comparative",
  "temporal",
  "definitional",
  "attributive",
  "factual",
]);

/** One entity mention with absolute offsets. */
export interface EntityMention {
  readonly text: string;
  readonly type: "named" | "org" | "place" | "person" | "product" | "term" | "date";
  readonly start: number;
  readonly end: number;
}

/** A parsed quantity mention with absolute offsets. */
export interface QuantityCapture {
  readonly raw: string;
  readonly value: number | null;
  readonly unit: string | null;
  readonly kind: "count" | "percent" | "currency" | "duration" | "year" | "measure" | "ordinal";
  readonly start: number;
  readonly end: number;
}

/** A scored, attributed claim candidate. */
export interface ClaimRecord {
  readonly id: string;
  readonly sourceId: string;
  readonly text: string;
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly sentenceIndex: number;
  readonly score: number;
  readonly kind: ClaimKind;
  readonly signals: FalsifiabilitySignals;
  readonly entities: readonly EntityMention[];
  readonly quantities: readonly QuantityCapture[];
  readonly keywords: readonly string[];
  readonly createdAt: Millis;
}

/* ------------------------------------------------------------------------- */
/* Verification                                                              */
/* ------------------------------------------------------------------------- */

export type Stance = "support" | "refute" | "neutral";

export const STANCES: readonly Stance[] = Object.freeze(["support", "refute", "neutral"]);

export type EdgeBasis = "lexical" | "numeric" | "duplicate" | "retraction";

/** A directed support/refute edge in the corroboration graph. */
export interface SupportEdge {
  readonly id: string;
  readonly claimId: string;
  readonly sourceId: string;
  readonly otherClaimId: string | null;
  readonly stance: Stance;
  readonly weight: number;
  readonly cues: readonly string[];
  readonly basis: EdgeBasis;
  readonly createdAt: Millis;
}

export type ConflictKind = "numeric" | "predicate" | "temporal" | "attribution";

/** A detected contradiction between two claims of different sources. */
export interface ConflictRecord {
  readonly id: string;
  readonly kind: ConflictKind;
  readonly claimAId: string;
  readonly claimBId: string;
  readonly sourceAId: string;
  readonly sourceBId: string;
  readonly subject: string;
  readonly detail: string;
  readonly explanation: string;
  readonly severity: "low" | "medium" | "high";
  readonly resolutionHint: string;
  readonly detectedAt: Millis;
}

/** Post-verification consistency verdict for one claim. */
export interface ConsistencyScore {
  readonly claimId: string;
  readonly sourceId: string;
  readonly support: number;
  readonly refute: number;
  readonly corroboration: number;
  readonly consistency: number;
  readonly verdict: "corroborated" | "single_source" | "disputed" | "unverified";
}

/* ------------------------------------------------------------------------- */
/* Coverage                                                                  */
/* ------------------------------------------------------------------------- */

/** One aspect x source cell of the coverage matrix. */
export interface CoverageCell {
  readonly aspect: string;
  readonly sourceId: string;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

/** Per-aspect coverage rollup. */
export interface CoverageRow {
  readonly aspect: string;
  readonly nodeId: string | null;
  readonly coveredBy: readonly string[];
  readonly best: number;
  readonly coverage: number;
  readonly gap: boolean;
}

/** The full aspect x source matrix. */
export interface CoverageMatrix {
  readonly aspects: readonly string[];
  readonly sourceIds: readonly string[];
  readonly cells: readonly CoverageCell[];
  readonly rows: readonly CoverageRow[];
  readonly overall: number;
  readonly computedAt: Millis;
}

/** Minimal source shape needed for coverage matching. */
export interface CoverageSource {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
}

/** Inputs for building a coverage matrix. */
export interface CoverageInput {
  readonly aspects: readonly string[];
  readonly nodes: readonly PlanNode[];
  readonly sources: readonly CoverageSource[];
  readonly gapThreshold: number;
  readonly cellsPerAspect: number;
  readonly now: Millis;
}

/** Gaps and thin aspects derived from a matrix. */
export interface GapReport {
  readonly gaps: readonly CoverageRow[];
  readonly thin: readonly CoverageRow[];
  readonly usefulSourceIds: readonly string[];
  readonly singleDomain: readonly CoverageRow[];
  readonly overall: number;
}

/** One coverage-driven replan suggestion. */
export interface ReplanSuggestion {
  readonly aspect: string;
  readonly action: "add_node" | "expand_queries" | "broaden_domains";
  readonly reason: string;
  readonly seedTerms: readonly string[];
}

/* ------------------------------------------------------------------------- */
/* Budgets and degradation                                                   */
/* ------------------------------------------------------------------------- */

/** Hard ceilings for one research project. */
export interface ResearchBudget {
  readonly maxSources: number;
  readonly maxClaims: number;
  readonly maxEdges: number;
  readonly maxWallMs: number;
  readonly maxReportChars: number;
  readonly maxReplans: number;
}

export type SpendKind =
  | "sources"
  | "claims"
  | "edges"
  | "time"
  | "report_chars"
  | "replans";

export const SPEND_KINDS: readonly SpendKind[] = Object.freeze([
  "sources",
  "claims",
  "edges",
  "time",
  "report_chars",
  "replans",
]);

/** One audited spend entry. */
export interface SpendEntry {
  readonly id: string;
  readonly kind: SpendKind;
  readonly amount: number;
  readonly limit: number;
  readonly within: boolean;
  readonly note: string;
  readonly at: Millis;
}

export type DropKind = "source" | "claim" | "edge" | "section" | "query" | "replan";

/** One recorded degradation drop. */
export interface DropRecord {
  readonly id: string;
  readonly kind: DropKind;
  readonly refId: string | null;
  readonly reason: string;
  readonly rank: number;
  readonly at: Millis;
}

/* ------------------------------------------------------------------------- */
/* Synthesis and reporting                                                   */
/* ------------------------------------------------------------------------- */

export type SectionKind =
  | "background"
  | "evidence"
  | "contradictions"
  | "open_questions"
  | "methodology";

export const SECTION_KINDS: readonly SectionKind[] = Object.freeze([
  "background",
  "evidence",
  "contradictions",
  "open_questions",
  "methodology",
]);

/** One compiled dossier section. */
export interface DossierSection {
  readonly kind: SectionKind;
  readonly title: string;
  readonly aspect: string | null;
  readonly body: readonly string[];
  readonly citations: readonly string[];
  readonly claimIds: readonly string[];
  readonly confidence: number;
  readonly coverage: number;
  readonly notes: readonly string[];
}

/** The synthesized dossier. */
export interface Dossier {
  readonly question: string;
  readonly planId: string | null;
  readonly sections: readonly DossierSection[];
  readonly coverage: CoverageMatrix;
  readonly overallConfidence: number;
  readonly claimCount: number;
  readonly sourceCount: number;
  readonly conflictCount: number;
  readonly openQuestions: readonly string[];
  readonly degraded: boolean;
  readonly generatedAt: Millis;
}

export type ReferenceStyle = "numeric" | "apa-lite" | "inline-link";

export const REFERENCE_STYLES: readonly ReferenceStyle[] = Object.freeze([
  "numeric",
  "apa-lite",
  "inline-link",
]);

/** One compiled reference with its footnote mapping. */
export interface ReferenceEntry {
  readonly key: string;
  readonly index: number;
  readonly inline: string;
  readonly footnote: string;
  readonly sourceId: string;
  readonly title: string;
  readonly credibility: number;
}

/** Compiled reference list. */
export interface ReferenceList {
  readonly style: ReferenceStyle;
  readonly entries: readonly ReferenceEntry[];
  readonly bySource: Readonly<Record<string, number>>;
}

/** One changelog entry between two report revisions. */
export interface ChangelogEntry {
  readonly field: string;
  readonly from: string;
  readonly to: string;
  readonly detail: string;
}
