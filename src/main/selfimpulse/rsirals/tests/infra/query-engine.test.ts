/** Query engine: filter DSL, sorting, paging, projection, aggregation. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonlStore } from '../../src/infra/persistence/jsonl-store.js';
import { DocumentStore } from '../../src/infra/persistence/document-store.js';
import { queryStore, matchesFilter, getPath, assertPaging } from '../../src/infra/persistence/query-engine.js';

interface Doc {
  id: string;
  layer: string;
  tokens: number;
  score: number;
  tags: { label: string };
  meta?: { owner?: string };
}

const sample = (): Doc[] => [
  { id: 'a', layer: 'l1', tokens: 100, score: 0.9, tags: { label: 'reflection' }, meta: { owner: 'u1' } },
  { id: 'b', layer: 'l2', tokens: 500, score: 0.5, tags: { label: 'training' } },
  { id: 'c', layer: 'l3', tokens: 200, score: 0.7, tags: { label: 'distill' }, meta: { owner: 'u1' } },
  { id: 'd', layer: 'l3', tokens: 300, score: 0.1, tags: { label: 'distill' }, meta: { owner: 'u2' } },
];

describe('filter DSL', () => {
  it('dot-path extraction', () => {
    expect(getPath(sample()[0]!, 'tags.label')).toBe('reflection');
    expect(getPath(sample()[0]!, 'meta.owner')).toBe('u1');
    expect(getPath(sample()[1]!, 'meta.owner')).toBeUndefined();
    expect(getPath(sample()[0]!, 'a.b.c')).toBeUndefined();
  });

  it('comparisons and logic combinators', () => {
    const rows = sample();
    expect(matchesFilter(rows[0]!, { field: 'layer', op: 'eq', value: 'l1' })).toBe(true);
    expect(matchesFilter(rows[0]!, { field: 'tokens', op: 'gte', value: 100 })).toBe(true);
    expect(matchesFilter(rows[1]!, { field: 'tokens', op: 'lt', value: 300 })).toBe(false);
    expect(matchesFilter(rows[0]!, { field: 'layer', op: 'in', value: ['l1', 'l2'] })).toBe(true);
    expect(matchesFilter(rows[2]!, { field: 'layer', op: 'nin', value: ['l1', 'l2'] })).toBe(true);
    expect(matchesFilter(rows[0]!, { field: 'tags.label', op: 'contains', value: 'flect' })).toBe(true);
    expect(matchesFilter(rows[1]!, { field: 'tags.label', op: 'matches', value: '^train' })).toBe(true);
    expect(matchesFilter(rows[1]!, { field: 'meta.owner', op: 'exists', value: false })).toBe(true);
    expect(
      matchesFilter(rows[0]!, {
        and: [{ field: 'layer', op: 'eq', value: 'l1' }, { or: [{ field: 'score', op: 'gt', value: 0.95 }, { field: 'score', op: 'gte', value: 0.9 }] }],
      }),
    ).toBe(true);
    expect(matchesFilter(rows[0]!, { not: { field: 'layer', op: 'eq', value: 'l1' } })).toBe(false);
  });
});

describe('queryStore', () => {
  async function withStore(): Promise<{ store: JsonlStore<Doc>; dir: string; doc: DocumentStore<Doc> }> {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-q-'));
    const store = new JsonlStore<Doc>({ file: path.join(dir, 'docs.jsonl'), fsyncPerAppend: false });
    for (const d of sample()) await store.put(d);
    const doc = new DocumentStore<Doc>({ primary: store, indexes: [{ field: 'layer' }, { field: 'tags.label' }] });
    return { store, doc, dir };
  }

  it('filters, sorts, paginates and projects over JsonlStore', async () => {
    const { store, dir } = await withStore();
    const res = await queryStore(store, { filter: { field: 'layer', op: 'eq', value: 'l3' }, sort: [{ field: 'tokens', direction: 'desc' }] });
    expect(res.rows.map((r) => r.id)).toEqual(['d', 'c']);
    expect(res.total).toBe(2);
    const paged = await queryStore(store, { sort: [{ field: 'id', direction: 'asc' }], page: 1, pageSize: 2 });
    expect(paged.rows.map((r) => r.id)).toEqual(['c', 'd']);
    expect(paged.total).toBe(4);
    const proj = await queryStore(store, { filter: { field: 'id', op: 'eq', value: 'a' }, project: ['layer', 'tags.label'] });
    expect(proj.rows[0]).toEqual({ id: 'a', layer: 'l1', tags: { label: 'reflection' } });
    // typed predicate short-circuits before the DSL filter
    const pred = await queryStore(store, { predicate: (d) => d.score > 0.6 });
    expect(pred.rows.map((r) => r.id).sort()).toEqual(['a', 'c']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('aggregates count/sum/avg/min/max with and without grouping', async () => {
    const { store, dir } = await withStore();
    const res = await queryStore(store, {
      aggregate: {
        metrics: [
          { key: 'n', fn: 'count' },
          { key: 'totalTokens', fn: 'sum', field: 'tokens' },
          { key: 'bestScore', fn: 'max', field: 'score' },
          { key: 'meanTokens', fn: 'avg', field: 'tokens' },
          { key: 'least', fn: 'min', field: 'tokens' },
        ],
      },
    });
    expect(res.aggregates![0]).toEqual({ group: '*', n: 4, totalTokens: 1100, bestScore: 0.9, meanTokens: 275, least: 100 });
    const byLayer = await queryStore(store, {
      filter: { field: 'layer', op: 'matches', value: '^l3' },
      aggregate: { groupBy: 'tags.label', metrics: [{ key: 'n', fn: 'count' }, { key: 'tok', fn: 'sum', field: 'tokens' }] },
    });
    expect(byLayer.aggregates).toEqual([{ 'tags.label': 'distill', n: 2, tok: 500 }]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('works over DocumentStore and validates paging', async () => {
    const { doc, dir } = await withStore();
    const res = await queryStore(doc, { filter: { field: 'tags.label', op: 'eq', value: 'distill' }, page: 0, pageSize: 1, sort: [{ field: 'id' }] });
    expect(res.rows.map((r) => r.id)).toEqual(['c']);
    expect(res.pageSize).toBe(1);
    expect(() => assertPaging(-1, undefined)).toThrow(/paging/);
    expect(() => assertPaging(0, 0)).toThrow(/paging/);
    expect(() => assertPaging(0, 20000)).toThrow(/paging/);
    rmSync(dir, { recursive: true, force: true });
  });
});
