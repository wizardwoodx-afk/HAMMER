import { describe, expect, it } from 'vitest'
import { SelfImpulseError } from '@shared/contracts'
import { MerkleTree, merkleLeaf, merkleNode, verifyMerkleProof } from './merkle'
import { utf8 } from './crypto'

const leaves = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map((word) => merkleLeaf(utf8(word)))

describe('MerkleTree', () => {
  it('is deterministic and order-sensitive', () => {
    const a = new MerkleTree(leaves)
    const b = new MerkleTree(leaves)
    expect(Buffer.from(a.root).toString('hex')).toBe(Buffer.from(b.root).toString('hex'))
    const reordered = new MerkleTree([...leaves].reverse())
    expect(Buffer.from(reordered.root).toString('hex')).not.toBe(Buffer.from(a.root).toString('hex'))
  })

  it('a single leaf is its own root', () => {
    const tree = new MerkleTree([leaves[0]!])
    expect(Buffer.from(tree.root).toString('hex')).toBe(Buffer.from(leaves[0]!).toString('hex'))
  })

  it('every leaf has a verifying inclusion proof', () => {
    const tree = new MerkleTree(leaves)
    for (let index = 0; index < leaves.length; index++) {
      const proof = tree.proof(index)
      expect(proof.index).toBe(index)
      expect(verifyMerkleProof(proof)).toBe(true)
    }
  })

  it('rejects a proof with a tampered sibling', () => {
    const proof = new MerkleTree(leaves).proof(2)
    const tampered = {
      ...proof,
      steps: proof.steps.map((step, i) =>
        i === 0 ? { ...step, hash: merkleLeaf(utf8('forged')) } : step
      )
    }
    expect(verifyMerkleProof(tampered)).toBe(false)
  })

  it('rejects a genuine proof replayed at another index', () => {
    const tree = new MerkleTree(leaves)
    const proof = tree.proof(1)
    expect(verifyMerkleProof({ ...proof, index: 2 })).toBe(false)
  })

  it('refuses empty input and bad leaves', () => {
    expect(() => new MerkleTree([])).toThrow(SelfImpulseError)
    expect(() => new MerkleTree([new Uint8Array(0)])).toThrow(SelfImpulseError)
    expect(() => new MerkleTree(leaves).proof(-1)).toThrow(SelfImpulseError)
  })

  it('domain-separates leaf and node hashing', () => {
    const node = merkleNode(leaves[0]!, leaves[1]!)
    const leaf = merkleLeaf(leaves[0]!)
    expect(Buffer.from(node).toString('hex')).not.toBe(Buffer.from(leaf).toString('hex'))
  })
})
