/**
 * SelfImpulse anti-tamper - Merkle tree over file entries.
 *
 * Each manifest entry is a leaf; pairs are hashed under a node domain so a
 * node can never be mistaken for a leaf (second-preimage hardening). The tree
 * is deterministic: leaves keep their input order (manifest entries are sorted
 * by path before they get here), an odd node at the end of a layer is promoted
 * unchanged, and inclusion proofs carry the leaf index so a proof cannot be
 * replayed at a different position.
 */

import { SelfImpulseError } from '@shared/contracts'
import { constantTimeEqual, domainHash } from './crypto'

export const MERKLE_LEAF_DOMAIN = 'selfimpulse/v1/merkle-leaf'
export const MERKLE_NODE_DOMAIN = 'selfimpulse/v1/merkle-node'

export type MerkleSide = 'left' | 'right'

export interface MerkleProofStep {
  /** Sibling hash at this level. */
  readonly hash: Uint8Array
  /** Which side of the pair the sibling sits on. */
  readonly side: MerkleSide
  /** Tree level of this step (0 = leaves); levels without a sibling are skipped. */
  readonly level: number
}

export interface MerkleProof {
  readonly leaf: Uint8Array
  readonly index: number
  readonly root: Uint8Array
  readonly steps: readonly MerkleProofStep[]
}

/** Hashes one leaf under the leaf domain (callers may pre-hash their entry). */
export function merkleLeaf(data: Uint8Array): Uint8Array {
  return domainHash(MERKLE_LEAF_DOMAIN, data)
}

/** Hashes a pair of child nodes under the node domain. */
export function merkleNode(left: Uint8Array, right: Uint8Array): Uint8Array {
  return domainHash(MERKLE_NODE_DOMAIN, left, right)
}

export class MerkleTree {
  /** `layers[0]` is the leaves; the last layer is `[root]`. */
  private readonly layers: Uint8Array[][]

  constructor(leaves: readonly Uint8Array[]) {
    if (leaves.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'MerkleTree needs at least one leaf')
    }
    for (const leaf of leaves) {
      if (!(leaf instanceof Uint8Array) || leaf.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'Merkle leaf must be a non-empty Uint8Array')
      }
    }
    // Clone so a caller mutating its buffers later cannot change the tree.
    const base = leaves.map((leaf) => Uint8Array.from(leaf))
    const layers: Uint8Array[][] = [base]
    for (;;) {
      const prev = layers[layers.length - 1] as Uint8Array[]
      if (prev.length === 1) break
      const next: Uint8Array[] = []
      for (let i = 0; i < prev.length; i += 2) {
        const left = prev[i] as Uint8Array
        const right = prev[i + 1]
        next.push(right === undefined ? left : merkleNode(left, right))
      }
      layers.push(next)
    }
    this.layers = layers
  }

  get root(): Uint8Array {
    const top = this.layers[this.layers.length - 1] as Uint8Array[]
    return top[0] as Uint8Array
  }

  get leafCount(): number {
    return (this.layers[0] as Uint8Array[]).length
  }

  /** Inclusion proof for the leaf at `index`. */
  proof(index: number): MerkleProof {
    const leafCount = this.leafCount
    if (!Number.isSafeInteger(index) || index < 0 || index >= leafCount) {
      throw new SelfImpulseError('INVALID_INPUT', 'Merkle proof index out of range', {
        details: { index, leafCount }
      })
    }
    const steps: MerkleProofStep[] = []
    let cursor = index
    for (let level = 0; level < this.layers.length - 1; level++) {
      const layer = this.layers[level] as Uint8Array[]
      const sibling = cursor ^ 1
      const siblingHash = layer[sibling]
      if (siblingHash !== undefined) {
        steps.push({
          hash: siblingHash,
          side: sibling === cursor - 1 ? 'left' : 'right',
          level
        })
      }
      cursor = cursor >> 1
    }
    return {
      leaf: (this.layers[0] as Uint8Array[])[index] as Uint8Array,
      index,
      root: this.root,
      steps
    }
  }
}

/**
 * Recomputes the root from a proof and compares in constant time. The index
 * is checked against every step's side, so a proof lifted from another
 * position of the same tree fails even though its hashes are genuine.
 */
export function verifyMerkleProof(proof: MerkleProof): boolean {
  if (!Number.isSafeInteger(proof.index) || proof.index < 0) return false
  let cursor = proof.leaf
  for (const step of proof.steps) {
    if (!Number.isSafeInteger(step.level) || step.level < 0) return false
    const expectedSide: MerkleSide = ((proof.index >> step.level) & 1) === 0 ? 'right' : 'left'
    if (step.side !== expectedSide) return false
    cursor = step.side === 'left' ? merkleNode(step.hash, cursor) : merkleNode(cursor, step.hash)
  }
  return constantTimeEqual(cursor, proof.root)
}
