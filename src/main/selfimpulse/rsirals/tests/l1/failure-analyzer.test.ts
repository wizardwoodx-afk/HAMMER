/**
 * Tests for the FailureAnalyzer: heuristic error-signature clustering,
 * model refinement, graceful degradation, and silent-failure handling.
 */
import { describe, it, expect } from 'vitest';
import {
  FailureAnalyzer,
  normalizeError,
  failuresOf,
  analysisEnvelope,
} from '../../src/l1/reflection/failure-analyzer.js';
import { makeEpisode, FakeModelClient } from './fakes.js';

describe('FailureAnalyzer — heuristic clustering', () => {
  it('clusters identical errors across episodes', () => {
    const analyzer = new FailureAnalyzer(null, { offline: true });
    const failures = [
      makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'HTTP 429 too many requests' }] }),
      makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'HTTP 429 too many requests' }] }),
      makeEpisode({ outcome: 'failure', tools: [{ name: 'shell', error: 'exit code 1' }] }),
    ];
    const clusters = analyzer.clusterHeuristically(failures);
    expect(clusters).toHaveLength(2);
    expect(clusters[0].episodeIds).toHaveLength(2);
    expect(clusters[0].tools).toContain('http');
    expect(clusters[0].label).toContain('http');
  });

  it('separates clusters by tool', () => {
    const analyzer = new FailureAnalyzer(null, { offline: true });
    const clusters = analyzer.clusterHeuristically([
      makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'connection refused' }] }),
      makeEpisode({ outcome: 'failure', tools: [{ name: 'shell', error: 'connection refused' }] }),
    ]);
    expect(clusters).toHaveLength(2);
  });

  it('handles silent failures (no error steps)', () => {
    const analyzer = new FailureAnalyzer(null, { offline: true });
    const clusters = analyzer.clusterHeuristically([
      makeEpisode({ outcome: 'failure', tools: [] }),
      makeEpisode({ outcome: 'failure', tools: [] }),
    ]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].label).toContain('silent-failure');
    expect(clusters[0].episodeIds).toHaveLength(2);
  });

  it('normalizes ids and numbers in error text', () => {
    expect(normalizeError('timeout after 12345 ms req 0f3e91ab2233')).toBe('timeout after <n> ms req <id>');
  });
});

describe('FailureAnalyzer — full analyze()', () => {
  it('degrades gracefully to heuristic clusters when no model', async () => {
    const analyzer = new FailureAnalyzer(null, { offline: true });
    const result = await analyzer.analyze(
      'web',
      [
        makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'HTTP 429' }] }),
        makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'HTTP 429' }] }),
      ],
    );
    expect(result.analyzedEpisodes).toBe(2);
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0].frequency).toBe(1);
    expect(result.remediationCandidates).toEqual([]);
    expect(result.tokensUsed).toBe(0);
    expect(analysisEnvelope(result).id).toMatch(/^fa_/);
  });

  it('refines clusters with the model and extracts remediations', async () => {
    const model = new FakeModelClient([
      {
        contains: 'FAILED EPISODE',
        text: JSON.stringify({
          clusters: [
            {
              label: 'rate-limit retry missing',
              description: 'All failures are unhandled 429s.',
              episodeIds: [],
              remediations: ['Add exponential backoff retry on 429 responses.'],
            },
          ],
        }),
      },
    ]);
    const eps = [
      makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'HTTP 429' }] }),
      makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'HTTP 429' }] }),
    ];
    // model returns [] for episodeIds → engine passes heuristic ids via prompt; fake filters
    // (ids must be drawn from actual episodes; here we pre-assign in the JSON manually)
    model.replyWithText = JSON.stringify({
      clusters: [
        {
          label: 'rate-limit retry missing',
          description: 'All failures are unhandled 429s.',
          episodeIds: eps.map((e) => e.id),
          remediations: ['Add exponential backoff retry on 429 responses.'],
        },
      ],
    });
    const analyzer = new FailureAnalyzer(model as never, {});
    const result = await analyzer.analyze('web', eps);
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0].episodeIds).toEqual(eps.map((e) => e.id));
    expect(result.clusters[0].frequency).toBe(1);
    expect(result.remediationCandidates).toHaveLength(1);
    expect(result.remediationCandidates[0].procedure).toContain('backoff');
    expect(result.tokensUsed).toBe(320);
  });

  it('returns empty result below minEpisodes', async () => {
    const analyzer = new FailureAnalyzer(null, { minEpisodes: 3 });
    const result = await analyzer.analyze('web', [makeEpisode({ outcome: 'failure' })]);
    expect(result.analyzedEpisodes).toBe(0);
    expect(result.clusters).toEqual([]);
  });

  it('ignores model clusters referencing unknown episode ids', async () => {
    const model = new FakeModelClient();
    model.replyWithText = JSON.stringify({
      clusters: [{ label: 'ghost', description: 'x', episodeIds: ['ep_unknown'], remediations: [] }],
    });
    const analyzer = new FailureAnalyzer(model as never, {});
    const result = await analyzer.analyze('web', [makeEpisode({ outcome: 'failure' })]);
    expect(result.clusters).toHaveLength(1); // heuristic fallback cluster
    expect(result.clusters[0].label).not.toBe('ghost');
  });

  it('failuresOf filters a mixed list', () => {
    const mixed = [makeEpisode({ outcome: 'success' }), makeEpisode({ outcome: 'failure' })];
    expect(failuresOf(mixed)).toHaveLength(1);
  });
});
