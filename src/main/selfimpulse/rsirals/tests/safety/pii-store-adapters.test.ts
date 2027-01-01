/** PII store adapters + erasure certificate chain. */
import { describe, expect, it } from 'vitest';
import { jsonlErasableAdapter, MemoryMutableRecordStore, ErasureCertificateChain } from '../../src/safety/pii/store-adapters.js';
import { ErasurePipeline } from '../../src/safety/pii/erasure.js';

describe('jsonlErasableAdapter', () => {
  function store() {
    const records = new Map<string, Record<string, unknown>>([
      ['e1', { prompt: 'user 42 asked about cats', reply: 'cats are nice' }],
      ['e2', { prompt: 'weather today', reply: 'sunny' }],
      ['e3', { author: 'user 42', note: 'ok' }],
    ]);
    return new MemoryMutableRecordStore(records);
  }

  it('locates subject records across scannable fields', async () => {
    const adapter = jsonlErasableAdapter(store(), { name: 'episodes' });
    expect(await adapter.locate('user 42')).toEqual(['e1', 'e3']);
    expect(await adapter.locate('nobody')).toEqual([]);
  });

  it('honors fieldsToScan (data minimization: not every field is scanned)', async () => {
    const adapter = jsonlErasableAdapter(store(), { name: 'episodes', fieldsToScan: ['prompt', 'author'] });
    expect(await adapter.locate('sunny')).toEqual([]); // 'reply' not scanned
    expect(await adapter.locate('user 42')).toEqual(['e1', 'e3']);
  });

  it('full purge empties matching fields', async () => {
    const records = store();
    const adapter = jsonlErasableAdapter(records, { name: 'episodes' });
    const r = await adapter.purge('e1', 'user 42');
    expect(r).toEqual({ purged: true, fields: ['prompt'] });
    expect((await records.get('e1'))!.prompt).toBe('');
    expect((await records.get('e1'))!.reply).toBe('cats are nice');
    expect(await adapter.purge('e2', 'user 42')).toEqual({ purged: false, fields: [] });
  });

  it('tag purge pseudonymizes while keeping record linkage', async () => {
    const records = store();
    const adapter = jsonlErasableAdapter(records, { name: 'episodes', strategy: 'tag' });
    const r = await adapter.purge('e3', 'user 42');
    expect(r.fields).toEqual(['author']);
    expect((await records.get('e3'))!.author).toMatch(/^\[ERASED\]:[0-9a-f]{12}$/);
    // The subject string is gone from the record.
    expect(JSON.stringify(await records.get('e3'))).not.toContain('user 42');
  });
});

describe('ErasurePipeline + adapter integration', () => {
  it('produces a signed certificate over adapted stores', async () => {
    const records = new MemoryMutableRecordStore(new Map([['s1', { email: 'a@corp.io', owner: 'subject-7' }]]));
    const pipeline = new ErasurePipeline('k');
    pipeline.register(jsonlErasableAdapter(records, { name: 'profiles' }));
    const locations = await pipeline.locate('subject-7');
    expect(locations).toEqual([{ store: 'profiles', recordIds: ['s1'] }]);
    const cert = await pipeline.erase('subject-7', locations, 42);
    expect(cert.results[0]).toMatchObject({ store: 'profiles', purged: 1, fields: ['owner'] });
    expect(pipeline.verifyCertificate(cert)).toBe(true);
    expect((await records.get('s1'))!.owner).toBe('');
  });
});

describe('ErasureCertificateChain', () => {
  it('links certificates and detects removal/reorder', () => {
    const chain = new ErasureCertificateChain('k');
    const c1 = chain.append({ subjectHash: 'a'.repeat(64), completedAt: 1, registeredStores: ['episodes'] }, 100);
    const c2 = chain.append({ subjectHash: 'b'.repeat(64), completedAt: 2, registeredStores: ['skills'] }, 200);
    expect(chain.verify()).toEqual({ ok: true, length: 2 });
    expect(chain.getHead()).toBe(c2.hash);
    expect(c1.prevHash).toBeNull();
    expect(c2.prevHash).toBe(c1.hash);
  });

  it('fails verification when an entry is tampered', () => {
    const chain = new ErasureCertificateChain('k');
    chain.append({ subjectHash: 'a'.repeat(64), completedAt: 1 }, 100);
    chain.append({ subjectHash: 'b'.repeat(64), completedAt: 2 }, 200);
    // Tamper with the first entry's committed subject.
    (chain.all()[0] as { subjectHash: string }).subjectHash = 'f'.repeat(64);
    const v = chain.verify();
    expect(v.ok).toBe(false);
    expect(v.error).toMatch(/signature invalid|chain broken/);
  });

  it('empty chain verifies trivially with head null', () => {
    const chain = new ErasureCertificateChain('k');
    expect(chain.getHead()).toBeNull();
    expect(chain.verify()).toEqual({ ok: true, length: 0 });
  });
});
