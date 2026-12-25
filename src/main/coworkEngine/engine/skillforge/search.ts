/**
 * @cowork/engine — skillforge: tf-idf ranked skill search.
 *
 * Field-weighted retrieval (name ×3, tags ×2.5, description ×1.5, body ×1)
 * over live versions, with facet filters applied before scoring and a full
 * per-term/per-field explanation returned for each hit. The index is a plain
 * value built from an explicit document list; the clock is injected so
 * recency scoring is deterministic.
 */

import type {
  PublishedVersion,
  ScoreComponent,
  SearchFacets,
  SearchHit,
  SearchResponse,
  SkillKind,
  PublishStage,
} from "./types";
import { buildSnippet, tokenize, tokenizeIdentifier, trigramSimilarity } from "./text";
import { DEFAULT_SKILLFORGE_CONFIG, MS_PER_DAY, type SkillForgeConfig } from "./config";

interface IndexedDoc {
  readonly versionId: string;
  readonly skillId: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly kind: SkillKind;
  readonly stage: PublishStage;
  readonly author: string;
  readonly tags: readonly string[];
  readonly permissions: readonly string[];
  readonly compatEngine: string;
  readonly publishedAt: number;
  readonly uses: number;
  readonly fields: Readonly<Record<"name" | "tags" | "description" | "body", readonly string[]>>;
  readonly bodyText: string;
}

/** A built search index (a plain value). */
export interface SearchIndex {
  readonly docs: readonly IndexedDoc[];
  readonly df: ReadonlyMap<string, number>;
}

function toDoc(version: PublishedVersion): IndexedDoc {
  const bodyText = version.body.map((section) => `${section.heading} ${section.markdown}`).join("\n");
  return {
    versionId: version.id,
    skillId: version.skillId,
    name: version.manifest.name,
    title: version.manifest.title,
    version: version.manifest.version,
    kind: version.manifest.kind,
    stage: version.stage,
    author: version.manifest.author.name,
    tags: [...version.manifest.tags],
    permissions: [...version.manifest.permissions],
    compatEngine: version.manifest.compat.engine,
    publishedAt: version.publishedAt,
    uses: version.uses,
    fields: {
      name: [...tokenizeIdentifier(version.manifest.name), ...tokenize(version.manifest.title)],
      tags: version.manifest.tags.flatMap((tag) => tokenizeIdentifier(tag)),
      description: tokenize(version.manifest.description),
      body: tokenize(bodyText),
    },
    bodyText,
  };
}

/** Build a search index from live versions (retired versions are skipped). */
export function buildSearchIndex(versions: readonly PublishedVersion[]): SearchIndex {
  const docs = versions.filter((version) => version.stage !== "retired").map(toDoc);
  const df = new Map<string, number>();
  for (const doc of docs) {
    const terms = new Set<string>();
    for (const tokens of Object.values(doc.fields)) for (const token of tokens) terms.add(token);
    for (const term of terms) df.set(term, (df.get(term) ?? 0) + 1);
  }
  return { docs, df };
}

function passesFacets(doc: IndexedDoc, facets: SearchFacets | undefined): boolean {
  if (facets === undefined) return true;
  if (facets.tags !== undefined && facets.tags.length > 0 && !facets.tags.some((tag) => doc.tags.includes(tag.toLowerCase()))) return false;
  if (facets.kinds !== undefined && facets.kinds.length > 0 && !facets.kinds.includes(doc.kind)) return false;
  if (facets.stages !== undefined && facets.stages.length > 0 && !facets.stages.includes(doc.stage)) return false;
  if (facets.author !== undefined && facets.author.length > 0 && doc.author.toLowerCase() !== facets.author.toLowerCase()) return false;
  if (facets.permission !== undefined && !doc.permissions.includes(facets.permission)) return false;
  if (facets.compatEngine !== undefined && facets.compatEngine.length > 0) {
    const major = facets.compatEngine.split(".")[0] ?? "";
    if (!doc.compatEngine.includes(major)) return false;
  }
  return true;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function scoreDoc(
  doc: IndexedDoc,
  terms: readonly string[],
  index: SearchIndex,
  now: number,
  config: SkillForgeConfig,
): { readonly score: number; readonly components: readonly ScoreComponent[] } {
  const components: ScoreComponent[] = [];
  let score = 0;
  for (const term of terms) {
    const globalDf = index.df.get(term) ?? 0;
    const idf = globalDf === 0 || index.docs.length === 0
      ? 1.5
      : Math.log((index.docs.length + 1) / (globalDf + 1)) + 1;
    for (const [field, weight] of Object.entries(config.searchWeights)) {
      const tokens = doc.fields[field as keyof typeof config.searchWeights] ?? [];
      const tf = tokens.filter((token) => token === term).length;
      if (tf === 0) continue;
      const contribution = weight * idf * Math.log(1 + tf);
      score += contribution;
      components.push({ field, term, tf, idf: round3(idf), weight, contribution: round3(contribution) });
    }
  }
  const queryText = terms.join(" ");
  if (queryText.length >= 4) {
    const similarity = trigramSimilarity(queryText, doc.name);
    if (similarity >= 0.55) {
      const fuzzy = similarity * config.searchWeights.name * 0.5;
      score += fuzzy;
      components.push({ field: "name-fuzzy", term: queryText, tf: 1, idf: round3(similarity), weight: config.searchWeights.name, contribution: round3(fuzzy) });
    }
  }
  if (doc.uses > 0) {
    const usage = config.searchUsageBonus * Math.log1p(doc.uses);
    score += usage;
    components.push({ field: "usage", term: "", tf: doc.uses, idf: 1, weight: config.searchUsageBonus, contribution: round3(usage) });
  }
  const ageDays = (now - doc.publishedAt) / MS_PER_DAY;
  if (ageDays <= config.searchRecencyDays) {
    const recency = config.searchRecencyBonus * (1 - ageDays / config.searchRecencyDays);
    score += recency;
    components.push({ field: "recency", term: "", tf: 1, idf: 1, weight: config.searchRecencyBonus, contribution: round3(recency) });
  }
  return { score: round3(score), components };
}

function toHit(doc: IndexedDoc, score: number, components: readonly ScoreComponent[]): SearchHit {
  return {
    skillId: doc.skillId,
    name: doc.name,
    title: doc.title,
    version: doc.version,
    kind: doc.kind,
    stage: doc.stage,
    score,
    components,
    matchedTags: doc.tags.filter((tag) => tokenize(tag).length > 0),
    snippet: buildSnippet(doc.bodyText, doc.fields.description.slice(0, 8), 160) || doc.title,
  };
}

function sortedCounts(counts: ReadonlyMap<string, number>): readonly { readonly value: string; readonly count: number }[] {
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

function facetsFor(docs: readonly IndexedDoc[]): SearchResponse["facets"] {
  const tags = new Map<string, number>();
  const kinds = new Map<string, number>();
  const authors = new Map<string, number>();
  for (const doc of docs) {
    for (const tag of doc.tags) tags.set(tag, (tags.get(tag) ?? 0) + 1);
    kinds.set(doc.kind, (kinds.get(doc.kind) ?? 0) + 1);
    authors.set(doc.author, (authors.get(doc.author) ?? 0) + 1);
  }
  return [
    { facet: "tags", values: sortedCounts(tags) },
    { facet: "kinds", values: sortedCounts(kinds) },
    { facet: "authors", values: sortedCounts(authors) },
  ];
}

/** Query an index. An empty query browses by usage + recency. */
export function searchSkills(
  index: SearchIndex,
  query: string,
  options: {
    readonly facets?: SearchFacets;
    readonly limit?: number;
    readonly now: number;
    readonly config?: SkillForgeConfig;
  },
): SearchResponse {
  const config = options.config ?? DEFAULT_SKILLFORGE_CONFIG;
  const now = options.now;
  const limit = Math.min(config.searchMaxHits, Math.max(1, Math.round(options.limit ?? config.searchMaxHits)));
  const trimmed = query.trim();
  const terms = tokenize(trimmed);
  const candidates = index.docs.filter((doc) => passesFacets(doc, options.facets));

  const hits: SearchHit[] = terms.length === 0
    ? candidates
        .map((doc) => {
          const ageDays = (now - doc.publishedAt) / MS_PER_DAY;
          const usage = config.searchUsageBonus * Math.log1p(doc.uses);
          const recency = ageDays <= config.searchRecencyDays ? config.searchRecencyBonus * (1 - ageDays / config.searchRecencyDays) : 0;
          return toHit(doc, round3(usage + recency), [
            { field: "usage", term: "", tf: doc.uses, idf: 1, weight: config.searchUsageBonus, contribution: round3(usage) },
            { field: "recency", term: "", tf: 1, idf: 1, weight: config.searchRecencyBonus, contribution: round3(recency) },
          ]);
        })
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
        .slice(0, limit)
    : candidates
        .map((doc) => {
          const scored = scoreDoc(doc, terms, index, now, config);
          return toHit(doc, scored.score, scored.components);
        })
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
        .slice(0, limit);

  return {
    query: trimmed,
    total: hits.length,
    hits,
    facets: facetsFor(candidates),
    tookMs: 0,
  };
}

/** Facet vocabulary over an index. */
export function facetValues(
  index: SearchIndex,
): readonly { readonly facet: string; readonly values: readonly { readonly value: string; readonly count: number }[] }[] {
  return facetsFor(index.docs);
}
