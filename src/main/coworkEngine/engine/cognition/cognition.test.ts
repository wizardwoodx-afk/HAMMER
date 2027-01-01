// Behavioral tests for the pure cognition algorithms.

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COGNITION_CONFIG,
  baseStabilityMs,
  clamp01,
  createIdfTable,
  mergeCognitionConfig,
  roundTo,
  tokenizeForEmbedding,
  containsCjk,
  hashToken,
  bucketFor,
  idfWeight,
  sublinearTf,
  embedText,
  cosineSimilarity,
  serializeVector,
  parseVector,
  LexicalEmbedder,
  normalizeSalienceWeights,
  emotionalIntensity,
  extractEntities,
  extractEntityKeySet,
  recencyFactor,
  goalRelevance,
  scoreSalience,
  explainSalience,
  retention,
  elapsedForRetention,
  stabilityAfterReinforcement,
  reviewDelayMs,
  classifyNode,
  statusForVerdict,
  triggerSignature,
  wilsonLowerBound,
  successRateOf,
  classifySkill,
  splitSentences,
  splitParagraphs,
  scoreSentences,
  jaccardSimilarity,
  temporalWeight,
  cooccurrenceWeight,
  entityWeight,
  associationOptionsFrom,
  edgesForPair,
  compressContext,
  estimateTokens,
  isCompressionStrategy,
  ContextCompressor,
  type CognitionNode,
} from './index';

describe('shared helpers and configuration', () => {
  it('clamps, rounds and merges config patches with bounded values', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(roundTo(1.23456, 2)).toBe(1.23);
    const config = mergeCognitionConfig({ embedDim: 128, decay: { weakenRetention: 0.5 } });
    expect(config.embedDim).toBe(128);
    expect(config.decay.weakenRetention).toBe(0.5);
    expect(config.decay.archiveRetention).toBe(DEFAULT_COGNITION_CONFIG.decay.archiveRetention);
    expect(baseStabilityMs('semantic', config)).toBe(config.decay.semanticBaseStabilityMs);
    expect(mergeCognitionConfig({ embedDim: -5 }).embedDim).toBe(2);
  });
});

describe('lexical embeddings', () => {
  it('tokenizes latin identifiers and CJK bigrams deterministically', () => {
    expect([...tokenizeForEmbedding('The quick brown fox')]).toEqual(['quick', 'brown', 'fox']);
    expect([...tokenizeForEmbedding('foo.bar v1.2')]).toContain('foo.bar');
    expect([...tokenizeForEmbedding('人工知能')]).toEqual(['人工', '工知', '知能']);
    expect(containsCjk('人工')).toBe(true);
    expect(containsCjk('plain')).toBe(false);
    expect(tokenizeForEmbedding('')).toHaveLength(0);
  });

  it('hashes tokens, folds buckets and weights terms', () => {
    expect(hashToken('abc', 1)).toBe(hashToken('abc', 1));
    expect(hashToken('abc', 1)).not.toBe(hashToken('abc', 2));
    const bucket = bucketFor('term', 64, DEFAULT_COGNITION_CONFIG.embedSeeds);
    expect(bucket.index).toBeGreaterThanOrEqual(0);
    expect(bucket.index).toBeLessThan(64);
    expect([1, -1]).toContain(bucket.sign);
    expect(idfWeight(10, 1)).toBeGreaterThan(idfWeight(10, 5));
    expect(sublinearTf(0)).toBe(0);
    expect(sublinearTf(1)).toBe(1);
  });

  it('embeds, round-trips and compares sparse vectors', () => {
    const idf = createIdfTable();
    idf.bumpDocFreq(['alpha', 'beta']);
    idf.bumpDocFreq(['alpha', 'gamma']);
    const a = embedText('alpha beta', idf, 64);
    const b = embedText('alpha beta', idf, 64);
    expect(a).not.toBeNull();
    expect(a?.entries.length).toBeGreaterThan(0);
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 3);
    expect(cosineSimilarity(a, null)).toBe(0);
    expect(embedText('the and', idf, 64)).toBeNull();
    const serialized = serializeVector(a);
    expect(parseVector(serialized)?.entries).toEqual(a?.entries);
    expect(parseVector('{bad')).toBeNull();
    const embedder = new LexicalEmbedder(idf, 64);
    embedder.embed('alpha beta');
    embedder.embed('alpha beta');
    expect(embedder.cacheSize()).toBe(1);
    embedder.clearCache();
    expect(embedder.cacheSize()).toBe(0);
  });
});

describe('salience scoring', () => {
  it('normalizes weights and detects emphasis and entities', () => {
    const weights = normalizeSalienceWeights({ novelty: 1, goal: 1 });
    const sum = Object.values(weights).reduce((acc, value) => acc + value, 0);
    expect(sum).toBeCloseTo(1, 5);
    expect(emotionalIntensity('CRITICAL error! OUTAGE')).toBeGreaterThan(emotionalIntensity('a routine note'));
    expect(emotionalIntensity('')).toBe(0);
    const spans = extractEntities('See /tmp/a.txt and https://example.io now');
    expect(spans.some((span) => span.kind === 'path')).toBe(true);
    expect(spans.some((span) => span.kind === 'url')).toBe(true);
    expect(extractEntityKeySet('x /tmp/a.txt').size).toBeGreaterThan(0);
  });

  it('computes recency, goal relevance and an explainable score', () => {
    expect(recencyFactor(0, 1_000, 1_000)).toBeCloseTo(Math.exp(-1), 6);
    expect(recencyFactor(100, 0, 1_000)).toBe(1);
    expect(goalRelevance('alpha beta', null)).toBe(0.5);
    expect(goalRelevance('alpha beta', 'alpha beta')).toBe(1);
    const result = scoreSalience({
      text: 'CRITICAL error in /tmp/a.txt about alpha beta',
      createdAt: 0,
      now: 0,
      goalText: 'alpha beta',
    });
    const contributions = result.breakdown.reduce((acc, row) => acc + row.contribution, 0);
    expect(result.score).toBeCloseTo(contributions, 3);
    expect(result.breakdown).toHaveLength(5);
    expect(explainSalience(result)[0]).toContain('=');
  });
});

describe('retention and decay', () => {
  it('inverts retention and grows stability with reinforcement', () => {
    expect(retention(1_000, 0, 1_000)).toBeCloseTo(Math.exp(-1), 6);
    expect(elapsedForRetention(Math.exp(-1), 1_000)).toBeCloseTo(1_000, 3);
    expect(elapsedForRetention(0, 1_000)).toBe(Number.POSITIVE_INFINITY);
    const base = stabilityAfterReinforcement(1_000, 500, 0, 0.6, 4, 0.05);
    expect(stabilityAfterReinforcement(1_000, 2_000, 3, 0.6, 4, 0.05)).toBeGreaterThan(base);
    expect(reviewDelayMs(1_000, 0.7)).toBeCloseTo(357, 0);
  });

  it('classifies nodes against decay thresholds and respects pins', () => {
    const config = DEFAULT_COGNITION_CONFIG;
    const node = (overrides: Partial<CognitionNode> = {}): CognitionNode => ({
      id: 'm1',
      kind: 'episodic',
      status: 'active',
      text: 'note',
      salience: 0.5,
      stabilityMs: 1_000,
      retentionAt: 0,
      createdAt: 0,
      updatedAt: 0,
      accessCount: 0,
      meta: {},
      ...overrides,
    });
    expect(classifyNode(node(), 10_000, config)).toBe('forget');
    expect(classifyNode(node({ meta: { pinned: true } }), 10_000, config)).toBe('weaken');
    expect(classifyNode(node({ status: 'archived', updatedAt: 0 }), 10_000, config)).toBe('keep');
    expect(classifyNode(node({ status: 'forgotten' }), 10_000, config)).toBe('keep');
    expect(statusForVerdict('archive', 'active')).toBe('archived');
    expect(statusForVerdict('keep', 'active')).toBeNull();
  });
});

describe('procedural learning', () => {
  it('normalizes trigger signatures and computes conservative confidence', () => {
    expect(triggerSignature('FS.Read', { path: 'a', attempt: 1 })).toBe(
      triggerSignature('fs.read', { path: 'a', attempt: 9 }),
    );
    expect(triggerSignature('fs.read', { path: 'a' })).not.toBe(triggerSignature('fs.read', { path: 'b' }));
    expect(wilsonLowerBound(0, 5)).toBe(0);
    expect(wilsonLowerBound(5, 5)).toBeGreaterThan(wilsonLowerBound(3, 5));
    expect(successRateOf(2, 4)).toBe(0.5);
    expect(successRateOf(1, 0)).toBe(0);
  });

  it('classifies procedure lifecycles from evidence', () => {
    const config = DEFAULT_COGNITION_CONFIG;
    const base = { status: 'candidate' as const, successes: 5, observations: 5, confidence: 0.8 };
    expect(classifySkill(base, config)).toBe('active');
    expect(classifySkill({ ...base, observations: 10, confidence: 0.95 }, config)).toBe('mastered');
    expect(classifySkill({ ...base, successes: 1, observations: 5, confidence: 0.1 }, config)).toBe('demoted');
    expect(classifySkill({ ...base, status: 'retired' }, config)).toBe('retired');
  });
});

describe('association edges', () => {
  const node = (id: string, text: string, createdAt: number): CognitionNode => ({
    id,
    kind: 'episodic',
    status: 'active',
    text,
    salience: 0.5,
    stabilityMs: 1_000,
    retentionAt: createdAt,
    createdAt,
    updatedAt: createdAt,
    accessCount: 0,
    meta: {},
  });

  it('computes similarity and bounded edge weights', () => {
    expect(jaccardSimilarity(new Set(['a', 'b']), new Set(['b', 'c']))).toBeCloseTo(1 / 3, 5);
    expect(jaccardSimilarity(new Set<string>(), new Set(['a']))).toBe(0);
    expect(temporalWeight(0, 100, 25)).toBe(1);
    expect(temporalWeight(101, 100, 25)).toBe(0);
    expect(cooccurrenceWeight(0.5, 0.2)).toBeGreaterThan(cooccurrenceWeight(0.3, 0.2));
    expect(entityWeight(2)).toBeGreaterThan(entityWeight(1));
    expect(entityWeight(0)).toBe(0);
    expect(associationOptionsFrom(DEFAULT_COGNITION_CONFIG).maxPerNode).toBe(24);
  });

  it('drafts entity, co-occurrence and temporal edges only for related nodes', () => {
    const options = associationOptionsFrom(DEFAULT_COGNITION_CONFIG);
    const a = node('a', 'alpha beta in /tmp/shared.txt', 0);
    const b = node('b', 'alpha beta near /tmp/shared.txt', 1_000);
    const edges = edgesForPair(a, b, options);
    expect(new Set(edges.map((edge) => edge.kind))).toEqual(
      new Set(['entity', 'co_occurrence', 'temporal']),
    );
    expect(edgesForPair(a, a, options)).toHaveLength(0);
    const distant = edgesForPair(a, node('c', 'alpha beta', 86_400_000), options);
    expect(distant.some((edge) => edge.kind === 'temporal')).toBe(false);
  });
});

describe('context compression', () => {
  it('segments and scores sentences, then compresses within budget', () => {
    expect(splitSentences('One. Two! Three?')).toHaveLength(3);
    expect(splitParagraphs('Alpha\n\nBeta\n\nGamma')).toHaveLength(3);
    expect(scoreSentences('Alpha is here. Beta is there.').length).toBe(2);
    expect(isCompressionStrategy('head')).toBe(true);
    expect(isCompressionStrategy('nope')).toBe(false);
    const text = `${'Alpha sentence with detail. '.repeat(30)}${'Beta sentence with other detail. '.repeat(30)}`;
    for (const strategy of ['head', 'tail', 'extractive', 'hierarchical'] as const) {
      const result = compressContext(text, { strategy, tokenBudget: 60, query: 'Beta' });
      expect(result.tokensAfter).toBeLessThanOrEqual(65);
      expect(result.tokensBefore).toBeGreaterThan(60);
      expect(result.strategy).toBe(strategy);
    }
    const short = compressContext('small', { tokenBudget: 512 });
    expect(short.unchanged).toBe(true);
    expect(estimateTokens('abcd')).toBe(1);
    const compressor = new ContextCompressor(mergeCognitionConfig({ compressionDefaultBudget: 20 }));
    expect(compressor.compress(text).tokensAfter).toBeLessThanOrEqual(25);
  });
});
