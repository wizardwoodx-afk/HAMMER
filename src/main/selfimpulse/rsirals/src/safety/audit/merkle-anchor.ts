/**
 * Merkle anchoring of audit-log segments. Every N events the log seals the
 * segment into a Merkle root; roots (and per-event inclusion proofs) are
 * stored in a separate AnchorStore so an attacker rewriting the log cannot
 * also rewrite the anchors. Includes coverage verification and per-event
 * inclusion proofs for third-party attestation.
 */
import { MerkleTree } from '../../core/utils/index.js';

/** One sealed segment with cached inclusion proofs. */
export interface AuditAnchor {
  /** First event seq included. */
  fromSeq: number;
  /** Last event seq included (inclusive). */
  upToSeq: number;
  /** Merkle root over canonical payloads. */
  root: string;
  /** Anchor creation time. */
  at: number;
  /** Leaf count. */
  leaves: number;
  /** Inclusion proofs indexed by offset within the segment. */
  proofs: Record<number, Array<{ sibling: string; side: 'left' | 'right' }>>;
}

/** Anchor input payload (what gets committed). */
export interface AnchorInput {
  upToSeq: number;
  at: number;
  payloads: readonly unknown[];
}

/** Out-of-band anchor storage port. */
export interface AnchorStore {
  put(anchor: AuditAnchor): Promise<void>;
  all(): Promise<AuditAnchor[]>;
}

/** In-memory anchor store (tests); prod binds a separate file/DB. */
export class MemoryAnchorStore implements AnchorStore {
  private readonly anchors: AuditAnchor[] = [];
  async put(anchor: AuditAnchor): Promise<void> {
    this.anchors.push(anchor);
  }
  async all(): Promise<AuditAnchor[]> {
    return [...this.anchors].sort((a, b) => a.fromSeq - b.fromSeq);
  }
}

/**
 * MerkleAnchorStore: builds anchors from segment payloads, verifies coverage
 * (no gaps/overlaps), and yields inclusion proofs for individual events.
 */
export class MerkleAnchorStore {
  constructor(private readonly backing: AnchorStore = new MemoryAnchorStore()) {}

  /** Seal a segment; anchors must tile [0, ∞) without gaps. */
  async append(input: AnchorInput): Promise<AuditAnchor> {
    if (input.payloads.length === 0) throw new Error('cannot anchor an empty segment');
    const existing = await this.backing.all();
    const fromSeq = existing.length === 0 ? 0 : existing[existing.length - 1]!.upToSeq + 1;
    const tree = new MerkleTree(input.payloads);
    const proofs: Record<number, Array<{ sibling: string; side: 'left' | 'right' }>> = {};
    input.payloads.forEach((_p, i) => {
      proofs[i] = tree.proof(i);
    });
    const anchor: AuditAnchor = { fromSeq, upToSeq: input.upToSeq, root: tree.root, at: input.at, leaves: input.payloads.length, proofs };
    await this.backing.put(anchor);
    return anchor;
  }

  /** All anchors ordered by coverage. */
  async all(): Promise<AuditAnchor[]> {
    return this.backing.all();
  }

  /** Latest root ('' when nothing anchored). */
  async latestRoot(): Promise<string> {
    const anchors = await this.backing.all();
    return anchors.length > 0 ? anchors[anchors.length - 1]!.root : '';
  }

  /** Find the anchor covering a sequence number. */
  async anchorFor(seq: number): Promise<AuditAnchor | null> {
    const anchors = await this.backing.all();
    return anchors.find((a) => seq >= a.fromSeq && seq <= a.upToSeq) ?? null;
  }

  /** Verify an event payload's inclusion proof against its anchor. */
  verifyInclusion(anchor: AuditAnchor, offset: number, payload: unknown): boolean {
    const proof = anchor.proofs[offset];
    if (!proof) return false;
    return MerkleTree.verifyProof(payload, offset, proof, anchor.root);
  }

  /** Verify anchor coverage tiling and leaf counts. */
  async verifyCoverage(): Promise<{ ok: boolean; error?: string }> {
    const anchors = await this.backing.all();
    let expectedFrom = 0;
    for (const a of anchors) {
      if (a.fromSeq !== expectedFrom) return { ok: false, error: `anchor gap: expected fromSeq ${expectedFrom}, got ${a.fromSeq}` };
      if (a.upToSeq < a.fromSeq) return { ok: false, error: `anchor inversion at ${a.fromSeq}` };
      if (a.leaves !== a.upToSeq - a.fromSeq + 1) return { ok: false, error: `leaf count mismatch at anchor ${a.fromSeq}..${a.upToSeq}` };
      expectedFrom = a.upToSeq + 1;
    }
    return { ok: true };
  }
}
