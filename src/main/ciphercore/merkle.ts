/**
 * SelfImpulse — Merkle trees with inclusion proofs.
 *
 * An integrity manifest or audit snapshot commits to a list of records with
 * one root; any record can later prove membership without revealing its
 * siblings, and a proof is O(log n) bytes instead of the whole list.
 *
 * Construction rules:
 *
 * - Leaves are hashed as `H("merkle/leaf" ‖ leaf)` and internal nodes as
 *   `H("merkle/node" ‖ left ‖ right)` through {@link domainHash256}, so a
 *   leaf hash can never be reinterpreted as an internal node (the classic
 *   second-preimage confusion) and node order is part of the input.
 * - An odd node is promoted unchanged to the next level (no artificial
 *   duplication), which keeps the tree shape a pure function of the leaf
 *   count.
 * - An empty tree has a fixed non-zero root so "no records" is a distinct,
 *   predictable commitment.
 *
 * Public surface: `MerkleTree`, `MerkleProof`, `merkleRootHex`.
 */

import { SelfImpulseError } from '@shared/sovereign'
import { constantTimeEqual, toHex } from './bytes'
import { domainHash256 } from './hash'

const EMPTY_LEAF = domainHash256('merkle/empty')

/** One inclusion proof: the path of sibling hashes from leaf to root. */
export interface MerkleProof {
  readonly leafIndex: number
  readonly leafCount: number
  /** Sibling hashes from the leaf level upward; each 32 bytes. */
  readonly siblings: readonly Uint8Array[]
}

/**
 * Immutable Merkle tree over a snapshot of leaves. Construction hashes
 * every level once; {@link proof} then reads the stored levels.
 */
export class MerkleTree {
  readonly leafCount: number
  readonly root: Uint8Array
  readonly #levels: Uint8Array[][]

  constructor(leaves: readonly Uint8Array[]) {
    if (!Array.isArray(leaves)) {
      throw new SelfImpulseError('INVALID_INPUT', 'merkle: leaves must be an array')
    }
    for (const leaf of leaves) {
      if (!(leaf instanceof Uint8Array)) {
        throw new SelfImpulseError('INVALID_INPUT', 'merkle: every leaf must be a Uint8Array')
      }
    }
    if (leaves.length === 0) {
      this.leafCount = 0
      this.#levels = [[EMPTY_LEAF]]
      this.root = EMPTY_LEAF
      return
    }
    this.leafCount = leaves.length
    let level = leaves.map((leaf) => domainHash256('merkle/leaf', leaf))
    const levels: Uint8Array[][] = [level]
    while (level.length > 1) {
      const next: Uint8Array[] = []
      for (let i = 0; i < level.length; i += 2) {
        const left = level[i]!
        const right = i + 1 < level.length ? level[i + 1]! : left
        next.push(domainHash256('merkle/node', left, right))
      }
      levels.push(next)
      level = next
    }
    this.#levels = levels
    this.root = level[0]!
  }

  /** Inclusion proof for the leaf at `index`; throws when out of bounds. */
  proof(index: number): MerkleProof {
    if (!Number.isInteger(index) || index < 0 || index >= this.leafCount) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `merkle: leaf index ${index} out of range 0..${this.leafCount - 1}`
      )
    }
    const siblings: Uint8Array[] = []
    let idx = index
    for (let level = 0; level < this.#levels.length - 1; level++) {
      const current = this.#levels[level]!
      const siblingIndex = idx ^ 1
      // A promoted odd node is its own sibling.
      const sibling = siblingIndex < current.length ? current[siblingIndex]! : current[idx]!
      siblings.push(sibling.slice())
      idx >>>= 1
    }
    return { leafIndex: index, leafCount: this.leafCount, siblings }
  }

  /** Lowercase hex root for logs and manifests. */
  rootHex(): string {
    return toHex(this.root)
  }

  /**
   * Recompute the root from one leaf and its proof and compare in constant
   * time. Returns false (never throws) for a malformed proof.
   */
  static verifyRoot(leaf: Uint8Array, proof: MerkleProof, expectedRoot: Uint8Array): boolean {
    if (!(leaf instanceof Uint8Array)) return false
    if (!(expectedRoot instanceof Uint8Array) || expectedRoot.length !== 32) return false
    if (!proof || !Number.isInteger(proof.leafIndex) || proof.leafCount < 1) return false
    if (proof.leafIndex < 0 || proof.leafIndex >= proof.leafCount) return false
    if (!Array.isArray(proof.siblings)) return false
    let acc = domainHash256('merkle/leaf', leaf)
    let idx = proof.leafIndex
    for (const sibling of proof.siblings) {
      if (!(sibling instanceof Uint8Array) || sibling.length !== 32) return false
      acc = (idx & 1) === 1 ? domainHash256('merkle/node', sibling, acc) : domainHash256('merkle/node', acc, sibling)
      idx >>>= 1
    }
    return constantTimeEqual(acc, expectedRoot)
  }

  /** Convenience constructor from pre-split parts. */
  static fromConcat(parts: readonly Uint8Array[]): MerkleTree {
    return new MerkleTree(parts)
  }

  /** The fixed root of the empty tree (a fresh copy). */
  static emptyRoot(): Uint8Array {
    return EMPTY_LEAF.slice()
  }
}

/** Hex root for a leaf list, for logs and manifests. */
export function merkleRootHex(leaves: readonly Uint8Array[]): string {
  return new MerkleTree(leaves).rootHex()
}
