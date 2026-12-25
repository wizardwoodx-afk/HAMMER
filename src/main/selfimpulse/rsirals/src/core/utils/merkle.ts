/**
 * Merkle tree + tamper-evident hash chain over audit events. The audit log
 * (safety/audit) appends events and periodically seals them into a Merkle
 * root; the chain form gives O(1) append with per-event inclusion proofs.
 */
import { sha256 } from '../utils/crypto.js';
import { canonicalize } from './canonical.js';

/** Canonical leaf hash of an arbitrary payload: H("leaf" || canonicalJson). */
export function leafHash(payload: unknown): string {
  return sha256('leaf' + canonicalize(payload));
}

/** Internal node hash: H("node" || left || right) (domain-separated). */
function nodeHash(left: string, right: string): string {
  return sha256('node' + left + right);
}

/** A node of the Merkle tree with its index and hash. */
export interface MerkleLeaf {
  index: number;
  hash: string;
}

/** Merkle tree over an ordered list of payloads. */
export class MerkleTree {
  private levels: string[][] = [];

  /**
   * Build from payloads. Odd node counts duplicate the last node at each
   * level (Bitcoin-style). Empty input yields a defined empty root
   * (sha256 of the empty string domain tag).
   */
  constructor(payloads: readonly unknown[]) {
    if (payloads.length === 0) {
      this.levels = [[sha256('leaf' + canonicalize(null))]];
      return;
    }
    let level = payloads.map((p) => leafHash(p));
    this.levels.push(level);
    while (level.length > 1) {
      const next: string[] = [];
      for (let i = 0; i < level.length; i += 2) {
        const left = level[i]!;
        const right = i + 1 < level.length ? level[i + 1]! : left;
        next.push(nodeHash(left, right));
      }
      level = next;
      this.levels.push(level);
    }
  }

  /** Root hash (top of the tree). */
  get root(): string {
    return this.levels[this.levels.length - 1]![0]!;
  }

  /** Number of leaves. */
  get size(): number {
    return this.levels[0]!.length;
  }

  /** Leaf hashes in order. */
  leaves(): string[] {
    return [...this.levels[0]!];
  }

  /**
   * Inclusion proof for leaf `index`: sibling hashes bottom-up with a
   * side flag per step. Verifiable against `root`.
   */
  proof(index: number): Array<{ sibling: string; side: 'left' | 'right' }> {
    if (index < 0 || index >= this.size) throw new RangeError(`leaf index ${index} out of range (size ${this.size})`);
    const steps: Array<{ sibling: string; side: 'left' | 'right' }> = [];
    let idx = index;
    for (let level = 0; level < this.levels.length - 1; level++) {
      const nodes = this.levels[level]!;
      const siblingIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
      const sibling = siblingIdx < nodes.length ? nodes[siblingIdx]! : nodes[idx]!;
      steps.push({ sibling, side: idx % 2 === 0 ? 'right' : 'left' });
      idx = Math.floor(idx / 2);
    }
    return steps;
  }

  /** Verify an inclusion proof against a root and leaf payload. */
  static verifyProof(
    payload: unknown,
    index: number,
    proof: Array<{ sibling: string; side: 'left' | 'right' }>,
    expectedRoot: string,
  ): boolean {
    let hash = leafHash(payload);
    let idx = index;
    for (const step of proof) {
      hash = step.side === 'right' ? nodeHash(hash, step.sibling) : nodeHash(step.sibling, hash);
      idx = Math.floor(idx / 2);
    }
    return hash === expectedRoot;
  }
}

/**
 * Tamper-evident event chain: each record commits to the previous record's
 * hash, giving append-only integrity with O(1) appends. Verifying the whole
 * chain is a single linear scan.
 */
export class HashChain {
  private entries: Array<{ payload: unknown; hash: string }> = [];

  /** Genesis hash for the empty chain. */
  static readonly GENESIS = sha256('rsirals-hashchain-genesis');

  /** Append a payload; returns its chain hash. */
  append(payload: unknown): string {
    const prev = this.entries.length === 0 ? HashChain.GENESIS : this.entries[this.entries.length - 1]!.hash;
    const hash = sha256(prev + '|' + canonicalize(payload));
    this.entries.push({ payload, hash });
    return hash;
  }

  /** Chain head hash (or GENESIS for an empty chain). */
  get head(): string {
    return this.entries.length === 0 ? HashChain.GENESIS : this.entries[this.entries.length - 1]!.hash;
  }

  /** Number of entries. */
  get length(): number {
    return this.entries.length;
  }

  /** All chain hashes in order (entry 0 links from GENESIS). */
  hashes(): string[] {
    return this.entries.map((e) => e.hash);
  }

  /** Verify chain integrity; returns the first bad index or null. */
  verify(): number | null {
    let prev = HashChain.GENESIS;
    for (let i = 0; i < this.entries.length; i++) {
      const expected = sha256(prev + '|' + canonicalize(this.entries[i]!.payload));
      if (expected !== this.entries[i]!.hash) return i;
      prev = expected;
    }
    return null;
  }
}
