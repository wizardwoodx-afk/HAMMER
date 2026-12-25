/** Append log: seq continuity, hash-chain verify, tamper detection, truncate. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonlAppendLog } from '../../src/infra/persistence/append-log.js';

interface Entry {
  seq?: number;
  kind: string;
  payload: string;
}

describe('JsonlAppendLog', () => {
  it('appends contiguous seqs and reads from offsets', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-log-'));
    const log = new JsonlAppendLog<Entry>({ file: path.join(dir, 'log.jsonl') });
    const s0 = await log.append({ kind: 'a', payload: 'x' });
    const s1 = await log.append({ kind: 'b', payload: 'y' });
    const s2 = await log.append({ kind: 'c', payload: 'z' });
    expect([s0, s1, s2]).toEqual([0, 1, 2]);
    expect(await log.latestSeq()).toBe(2);
    expect((await log.readFrom(1)).map((e) => e.kind)).toEqual(['b', 'c']);
    expect((await log.readFrom(0, 2)).length).toBe(2);
    await log.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('recovers seq counter after reopen and skips torn tails', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-log-'));
    const file = path.join(dir, 'log.jsonl');
    const log1 = new JsonlAppendLog<Entry>({ file });
    await log1.append({ kind: 'a', payload: 'x' });
    await log1.append({ kind: 'b', payload: 'y' });
    await log1.close();
    // simulate a torn write at the tail
    const raw = readFileSync(file, 'utf8');
    writeFileSync(file, raw + '{"seq":2,"h":"broken');
    const log2 = new JsonlAppendLog<Entry>({ file });
    expect(await log2.latestSeq()).toBe(1);
    const s = await log2.append({ kind: 'c', payload: 'z' });
    expect(s).toBe(2);
    await log2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('verifies the unsigned hash chain and detects tampering', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-log-'));
    const file = path.join(dir, 'log.jsonl');
    const log = new JsonlAppendLog<Entry>({ file });
    await log.append({ kind: 'a', payload: 'x' });
    await log.append({ kind: 'b', payload: 'y' });
    expect(await log.verify()).toEqual({ ok: true, checked: 2 });
    // tamper: rewrite payload of entry 0
    const raw = readFileSync(file, 'utf8').split('\n');
    const rec = JSON.parse(raw[0]!) as { e: { payload: string } };
    rec.e.payload = 'EVIL';
    raw[0] = JSON.stringify(rec);
    writeFileSync(file, raw.join('\n'));
    const log2 = new JsonlAppendLog<Entry>({ file });
    const verdict = await log2.verify();
    expect(verdict.ok).toBe(false);
    expect(verdict.error).toContain('seq 0');
    await log.close();
    await log2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('supports HMAC signing and truncateAfter', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-log-'));
    const file = path.join(dir, 'log.jsonl');
    const log = new JsonlAppendLog<Entry>({ file, signingSecret: 's3cret' });
    await log.append({ kind: 'a', payload: 'x' });
    await log.append({ kind: 'b', payload: 'y' });
    await log.append({ kind: 'c', payload: 'z' });
    expect((await log.verify()).ok).toBe(true);
    const removed = await log.truncateAfter(0);
    expect(removed).toBe(2);
    expect(await log.latestSeq()).toBe(0);
    expect((await log.readFrom(0)).map((e) => e.kind)).toEqual(['a']);
    // chain still valid post-truncation, appends continue from seq 1
    const s = await log.append({ kind: 'd', payload: 'w' });
    expect(s).toBe(1);
    expect((await log.verify()).ok).toBe(true);
    await log.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
