import { describe, expect, it } from 'vitest'
import { MerkleTree, merkleRootHex, type MerkleProof } from './merkle'
import { toHex, utf8 } from './bytes'

function leaves(count: number): Uint8Array[] {
  return Array.from({ length: count }, (_, i) => utf8(`record-${i}`))
}

describe('MerkleTree', () => {
  it('has a fixed non-zero empty root and refuses proofs', () => {
    const tree = new MerkleTree([])
    expect(tree.leafCount).toBe(0)
    expect(tree.rootHex()).toBe(toHex(MerkleTree.emptyRoot()))
    expect(tree.rootHex()).not.toBe('00'.repeat(32))
    expect(() => tree.proof(0)).toThrow()
    expect(MerkleTree.verifyRoot(utf8('x'), { leafIndex: 0, leafCount: 0, siblings: [] }, tree.root)).toBe(false)
  })

  it('verifies every inclusion proof for 1..9 leaves (odd promotion included)', () => {
    for (let count = 1; count <= 9; count++) {
      const list = leaves(count)
      const tree = new MerkleTree(list)
      for (let i = 0; i < count; i++) {
        const proof = tree.proof(i)
        expect(MerkleTree.verifyRoot(list[i]!, proof, tree.root)).toBe(true)
      }
    }
  })

  it('rejects a wrong leaf, a tampered sibling and a mismatched root', () => {
    const list = leaves(5)
    const tree = new MerkleTree(list)
    const proof = tree.proof(2)
    expect(MerkleTree.verifyRoot(utf8('not a leaf'), proof, tree.root)).toBe(false)
    const tampered: MerkleProof = {
      ...proof,
      siblings: proof.siblings.map((s, i) => (i === 0 ? Uint8Array.from(s, (b, j) => (j === 0 ? b ^ 1 : b)) : s))
    }
    expect(MerkleTree.verifyRoot(list[2]!, tampered, tree.root)).toBe(false)
    const otherRoot = new MerkleTree(leaves(6)).root
    expect(MerkleTree.verifyRoot(list[2]!, proof, otherRoot)).toBe(false)
  })

  it('rejects malformed proofs without throwing', () => {
    const tree = new MerkleTree(leaves(3))
    const proof = tree.proof(0)
    expect(MerkleTree.verifyRoot(utf8('x'), { ...proof, leafIndex: 3 }, tree.root)).toBe(false)
    expect(MerkleTree.verifyRoot(utf8('x'), { ...proof, siblings: [new Uint8Array(31)] }, tree.root)).toBe(false)
    expect(MerkleTree.verifyRoot(utf8('x'), null as never, tree.root)).toBe(false)
  })

  it('changes the root when a leaf is appended or replaced', () => {
    const list = leaves(4)
    const tree = new MerkleTree(list)
    const appended = new MerkleTree([...list, utf8('extra')])
    expect(appended.rootHex()).not.toBe(tree.rootHex())
    const replaced = new MerkleTree([utf8('changed'), ...list.slice(1)])
    expect(replaced.rootHex()).not.toBe(tree.rootHex())
  })

  it('exposes the same root through the hex helper and fromConcat', () => {
    const list = leaves(7)
    expect(merkleRootHex(list)).toBe(MerkleTree.fromConcat(list).rootHex())
    expect(merkleRootHex(list)).toHaveLength(64)
  })

  it('refuses non-byte leaves and out-of-range indexes', () => {
    expect(() => new MerkleTree(['x' as never])).toThrow()
    const tree = new MerkleTree(leaves(2))
    expect(() => tree.proof(-1)).toThrow()
    expect(() => tree.proof(2)).toThrow()
    expect(() => tree.proof(0.5)).toThrow()
  })
})
