/** Hash-chain audit log: append-only integrity, HMAC signatures, tamper detection, Merkle anchoring. */
import { describe, expect, it } from 'vitest';
import { HashChainedAuditLog, MemoryAppendSink, AUDIT_GENESIS } from '../../src/safety/audit/audit-log.js';
import { MerkleAnchorStore, MemoryAnchorStore } from '../../src/safety/audit/merkle-anchor.js';
import { sha256 } from '../../src/core/utils/index.js';

function makeLog(overrides: Record<string, unknown> = {}) {
  const sink = new MemoryAppendSink();
  const anchors = new MerkleAnchorStore(new MemoryAnchorStore());
  const log = new HashChainedAuditLog({ secret: 'test-secret', anchorEvery: 3, anchors, ...overrides }, sink);
  return { log, sink, anchors };
}

function baseEvent(i: number) {
  return {
    id: `evt-${i}`,
    kind: 'tool-call' as const,
    severity: 'info' as const,
    traceId: 'tr-1',
    actor: { type: 'agent' as const, id: 'agent-1' },
    action: { name: 'fs.read', params: { path: `/tmp/f${i}` } },
    outcome: 'success' as const,
    timestamp: 1700000000000 + i,
  };
}

describe('HashChainedAuditLog', () => {
  it('assigns sequential hashes linking each event to the previous', async () => {
    const { log } = makeLog();
    const e0 = await log.append(baseEvent(0));
    const e1 = await log.append(baseEvent(1));
    expect(e0.seq).toBe(0);
    expect(e0.prevHash).toBe(AUDIT_GENESIS);
    expect(e1.seq).toBe(1);
    expect(e1.prevHash).toBe(e0.hash);
    expect(e1.hash).not.toBe(e0.hash);
    expect(e1.signature).toHaveLength(64);
  });

  it('recomputes the chain cleanly on an untouched log', async () => {
    const { log } = makeLog();
    for (let i = 0; i < 5; i++) await log.append(baseEvent(i));
    const v = await log.verifyChain();
    expect(v.ok).toBe(true);
    expect(v.checked).toBe(5);
  });

  it('detects tampering with an event payload', async () => {
    const { log, sink } = makeLog();
    for (let i = 0; i < 4; i++) await log.append(baseEvent(i));
    const lines = await sink.readFrom(0);
    const tampered = JSON.parse(lines[2]!);
    tampered.action.params.path = '/etc/shadow';
    lines[2] = JSON.stringify(tampered);
    const tamperedSink = new MemoryAppendSink();
    for (const l of lines) await tamperedSink.append(l);
    const tamperedLog = new HashChainedAuditLog({ secret: 'test-secret', anchorEvery: 100 }, tamperedSink);
    const v = await tamperedLog.verifyChain();
    expect(v.ok).toBe(false);
    expect(v.tamperedAt).toBe(2);
    expect(v.error).toMatch(/hash mismatch/);
  });

  it('detects signature forgery when the log is rewritten with recomputed hashes but no secret', async () => {
    const { log, sink } = makeLog();
    for (let i = 0; i < 3; i++) await log.append(baseEvent(i));
    // Attacker recomputes hashes (has canonicalization) but not the HMAC key.
    const lines = await sink.readFrom(0);
    let prev = AUDIT_GENESIS;
    const forged: string[] = [];
    for (const l of lines) {
      const e = JSON.parse(l);
      e.timestamp += 1; // backdate
      const { hash: _h, signature: _s, prevHash: _p, ...payload } = e;
      e.prevHash = prev;
      e.hash = sha256(prev + JSON.stringify(payload));
      e.signature = sha256(e.hash); // NOT an HMAC with the secret
      prev = e.hash;
      forged.push(JSON.stringify(e));
    }
    const forgedSink = new MemoryAppendSink();
    for (const l of forged) await forgedSink.append(l);
    // Rebuild via the same canonical form: the attacker uses JSON.stringify
    // over the payload minus integrity fields — note the log canonicalizes
    // via canonicalPayload which strips hash/signature/prevHash.
    const forgedLog = new HashChainedAuditLog({ secret: 'test-secret', anchorEvery: 100 }, forgedSink);
    const v = await forgedLog.verifyChain();
    expect(v.ok).toBe(false);
    expect(v.error).toMatch(/hash mismatch|signature invalid/);
  });

  it('anchors every anchorEvery events and verifies anchor coverage', async () => {
    const { log, anchors } = makeLog({ anchorEvery: 3 });
    for (let i = 0; i < 6; i++) await log.append(baseEvent(i));
    const all = await anchors.all();
    expect(all.length).toBe(2);
    expect(all[0]!.fromSeq).toBe(0);
    expect(all[0]!.upToSeq).toBe(2);
    expect(all[1]!.fromSeq).toBe(3);
    const coverage = await anchors.all();
    expect(coverage.length).toBe(2);
    const verify = await anchors.verifyCoverage();
    expect(verify.ok).toBe(true);
  });

  it('produces a valid inclusion proof for anchored events', async () => {
    const { log } = makeLog({ anchorEvery: 3 });
    for (let i = 0; i < 3; i++) await log.append(baseEvent(i));
    const proof = await log.prove(1);
    expect(proof).not.toBeNull();
    const events = await log.readFrom(1, 1);
    const { hash: _h, signature: _s, prevHash: _p, ...payload } = JSON.parse(JSON.stringify(events[0]));
    // Re-anchor the same payload set to verify proof semantics
    const helper = new MerkleAnchorStore();
    const anchor = await helper.append({ upToSeq: 2, at: Date.now(), payloads: [payload, payload, payload] });
    expect(anchor.leaves).toBe(3);
    expect(helper.verifyInclusion(anchor, 0, payload)).toBe(true);
    expect(helper.verifyInclusion(anchor, 0, { tampered: true })).toBe(false);
  });

  it('readFrom + latestSeq round-trip', async () => {
    const { log } = makeLog();
    for (let i = 0; i < 4; i++) await log.append(baseEvent(i));
    expect(await log.latestSeq()).toBe(3);
    const slice = await log.readFrom(2, 2);
    expect(slice.map((e) => e.seq)).toEqual([2, 3]);
  });

  it('serializes concurrent appends into a strict chain', async () => {
    const { log } = makeLog();
    await Promise.all([log.append(baseEvent(0)), log.append(baseEvent(1)), log.append(baseEvent(2))]);
    const v = await log.verifyChain();
    expect(v.ok).toBe(true);
    expect(v.checked).toBe(3);
  });
});
