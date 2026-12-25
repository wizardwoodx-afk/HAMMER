/** Tests for Merkle trees, hash chains, and BitSet. */
import { describe, expect, it } from 'vitest';
import { MerkleTree, HashChain, leafHash } from '../../src/core/utils/merkle.js';
import { BitSet } from '../../src/core/utils/bitset.js';

describe('MerkleTree', () => {
  it('produces a stable root for the same payload', () => {
    const t1 = new MerkleTree(['a', 'b', 'c']);
    const t2 = new MerkleTree(['a', 'b', 'c']);
    expect(t1.root).toBe(t2.root);
    expect(t1.size).toBe(3);
  });

  it('changes the root when any leaf changes', () => {
    const base = new MerkleTree(['a', 'b', 'c', 'd']);
    const mutated = new MerkleTree(['a', 'b', 'x', 'd']);
    expect(base.root).not.toBe(mutated.root);
  });

  it('verifies inclusion proofs for every leaf', () => {
    const payloads = ['e1', 'e2', 'e3', 'e4', 'e5'];
    const tree = new MerkleTree(payloads);
    payloads.forEach((p, i) => {
      const proof = tree.proof(i);
      expect(MerkleTree.verifyProof(p, i, proof, tree.root)).toBe(true);
    });
  });

  it('rejects proofs of other payloads', () => {
    const tree = new MerkleTree(['a', 'b']);
    const proof = tree.proof(0);
    expect(MerkleTree.verifyProof('tampered', 0, proof, tree.root)).toBe(false);
  });

  it('supports empty trees', () => {
    const tree = new MerkleTree([]);
    expect(tree.size).toBe(1);
    expect(tree.root).toBe(leafHash(null));
  });

  it('throws on out-of-range proofs', () => {
    const tree = new MerkleTree(['a']);
    expect(() => tree.proof(5)).toThrow(RangeError);
  });
});

describe('HashChain', () => {
  it('links entries transitively', () => {
    const chain = new HashChain();
    const h1 = chain.append({ seq: 1 });
    const h2 = chain.append({ seq: 2 });
    expect(chain.head).toBe(h2);
    expect(h1).not.toBe(h2);
    expect(chain.verify()).toBeNull();
    expect(chain.length).toBe(2);
  });

  it('starts from genesis for empty chains', () => {
    expect(new HashChain().head).toBe(HashChain.GENESIS);
    expect(new HashChain().verify()).toBeNull();
  });
});

describe('BitSet', () => {
  it('sets, gets, and clears bits beyond capacity', () => {
    const bs = new BitSet(8);
    expect(bs.get(0)).toBe(false);
    bs.set(0).set(700);
    expect(bs.get(0)).toBe(true);
    expect(bs.get(700)).toBe(true);
    bs.clear(0);
    expect(bs.get(0)).toBe(false);
    expect(bs.popcount()).toBe(1);
    expect(bs.length()).toBe(701);
  });

  it('supports set operations', () => {
    const a = new BitSet().set(1).set(2);
    const b = new BitSet().set(2).set(3);
    expect(a.or(b).toArray()).toEqual([1, 2, 3]);
    expect(a.and(b).toArray()).toEqual([2]);
    expect(a.xor(b).toArray()).toEqual([1, 3]);
    expect(a.disjoint(b)).toBe(false);
    expect(new BitSet().set(5).disjoint(a)).toBe(true);
    expect(a.or(b).supersetOf(a)).toBe(true);
    expect(a.supersetOf(new BitSet().set(9))).toBe(false);
  });

  it('round-trips through hex', () => {
    const bs = new BitSet().set(3).set(70).set(100);
    const restored = BitSet.fromHex(bs.toHex());
    expect(restored.toArray()).toEqual(bs.toArray());
  });
});
