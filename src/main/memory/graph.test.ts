/**
 * SelfImpulse — memory Layer 3 (entity & link graph) tests: node/link dedup
 * with weight merging, pure BFS algorithms (neighbors with cycle guard,
 * shortest path, capped subgraph, degree stats), alias-aware merges and
 * dangling-link hygiene.
 */

import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  EntityGraph,
  graphDegreeStats,
  graphNeighbors,
  graphShortestPath,
  graphSubgraph,
  linkKey,
  normalizeEntityName
} from './graph'
import type { GraphLink } from './graph'
import { makeTmpDir, testClock, expectReject } from './memory-test-env'
import type { EntityNode } from '@shared/sovereign'

/** Build a node map fixture from entries. */
function nodes(...entries: Array<[string, EntityNode]>): Map<string, EntityNode> {
  return new Map(entries)
}

/** A bare node fixture. */
function node(id: string, name = id): EntityNode {
  return { id, kind: 'person', name, attrs: {}, firstSeenAt: '2026-01-01T00:00:00.000Z' }
}

/** A bare link fixture. */
function link(from: string, to: string, rel: string, weight = 1): GraphLink {
  return { from, to, rel, weight }
}

// ---------------------------------------------------------------------------
// Normalization + link keys
// ---------------------------------------------------------------------------

describe('normalizeEntityName + linkKey', () => {
  it('trims, collapses whitespace and lowercases names', () => {
    expect(normalizeEntityName('  Alice   vander  Berg ')).toBe('alice vander berg')
    expect(normalizeEntityName('K8s')).toBe('k8s')
  })

  it('linkKey is the (from, to, rel) identity with case-folded rel', () => {
    expect(linkKey('a', 'b', ' works_on ')).toBe(linkKey('a', 'b', 'works_on'))
    expect(linkKey('a', 'b', 'works_on')).not.toBe(linkKey('b', 'a', 'works_on'))
    expect(linkKey('a', 'b', 'works_on')).not.toBe(linkKey('a', 'b', 'owns'))
  })
})

// ---------------------------------------------------------------------------
// Pure algorithms
// ---------------------------------------------------------------------------

describe('graphNeighbors — BFS with a cycle guard', () => {
  const map = nodes(
    ['a', node('a', 'Alice')],
    ['b', node('b', 'Bob')],
    ['c', node('c', 'Carol')],
    ['d', node('d', 'Dave')]
  )
  // Triangle a-b-c-a plus a tail c-d.
  const links = [link('a', 'b', 'knows'), link('b', 'c', 'knows'), link('c', 'a', 'knows'), link('c', 'd', 'knows')]

  it('returns the seed at distance 0 and expands hop by hop', () => {
    const depth1 = graphNeighbors(map, links, 'a', 1)
    expect(depth1.map((n) => [n.node.id, n.distance])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 1]
    ])
    const depth2 = graphNeighbors(map, links, 'a', 2)
    expect(depth2.map((n) => n.node.id).sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(depth2.find((n) => n.node.id === 'd')?.distance).toBe(2)
  })

  it('the cycle a-b-c-a does not loop forever or duplicate visits', () => {
    const all = graphNeighbors(map, links, 'a', 10)
    expect(all).toHaveLength(4)
    expect(new Set(all.map((n) => n.node.id)).size).toBe(4)
  })

  it('depth 0 is just the seed; unknown seeds and negative depth are empty', () => {
    expect(graphNeighbors(map, links, 'a', 0)).toEqual([{ node: map.get('a') as EntityNode, distance: 0 }])
    expect(graphNeighbors(map, links, 'zzz', 2)).toEqual([])
    expect(graphNeighbors(map, links, 'a', -1)).toEqual([])
  })

  it('links to unknown endpoints are ignored during traversal', () => {
    const withGhost = [...links, link('a', 'ghost', 'knows')]
    const result = graphNeighbors(map, withGhost, 'a', 2)
    expect(result.map((n) => n.node.id).sort()).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('graphShortestPath', () => {
  const map = nodes(
    ['a', node('a')],
    ['b', node('b')],
    ['c', node('c')],
    ['d', node('d')],
    ['e', node('e')]
  )

  it('finds the shortest of two unequal routes (BFS optimality)', () => {
    // Long route a-b-c-d and a shortcut a-d.
    const links = [link('a', 'b', 'x'), link('b', 'c', 'x'), link('c', 'd', 'x'), link('a', 'd', 'x')]
    expect(graphShortestPath(map, links, 'a', 'd')).toEqual(['a', 'd'])
    expect(graphShortestPath(map, links, 'a', 'c')).toEqual(['a', 'b', 'c'])
  })

  it('returns null when no path exists; endpoints are validated', () => {
    const links = [link('a', 'b', 'x'), link('d', 'e', 'x')]
    expect(graphShortestPath(map, links, 'a', 'e')).toBeNull()
    expect(graphShortestPath(map, links, 'a', 'zzz')).toBeNull()
    expect(graphShortestPath(map, links, 'zzz', 'a')).toBeNull()
  })

  it('the same start and end is the single-node path', () => {
    expect(graphShortestPath(map, [], 'a', 'a')).toEqual(['a'])
  })
})

describe('graphSubgraph — BFS growth with a node cap', () => {
  const map = nodes(
    ['a', node('a')],
    ['b', node('b')],
    ['c', node('c')],
    ['d', node('d')]
  )
  // Chain a-b, a-c, b-d (BFS order from a: b, c then d).
  const links = [
    link('a', 'b', 'x'),
    link('a', 'c', 'x'),
    link('b', 'd', 'x'),
    link('c', 'd', 'x')
  ]

  it('collects the seed first, then BFS order, until the cap', () => {
    const { nodes: got, links: kept } = graphSubgraph(map, links, 'a', 3)
    expect(got.map((n) => n.id)).toEqual(['a', 'b', 'c'])
    // Only links with BOTH endpoints inside the collected set survive.
    expect(kept).toEqual([links[0], links[1]])
  })

  it('the full cap returns every reachable node and internal link', () => {
    const { nodes: got, links: kept } = graphSubgraph(map, links, 'a', 10)
    expect(got.map((n) => n.id).sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(kept).toHaveLength(4)
  })

  it('a zero cap or an unknown seed yields an empty subgraph', () => {
    expect(graphSubgraph(map, links, 'a', 0)).toEqual({ nodes: [], links: [] })
    expect(graphSubgraph(map, links, 'zzz', 5)).toEqual({ nodes: [], links: [] })
  })
})

describe('graphDegreeStats', () => {
  it('counts incident links both ways, plus isolated nodes', () => {
    const map = nodes(['a', node('a')], ['b', node('b')], ['c', node('c')], ['l', node('l')])
    const links = [link('a', 'b', 'x'), link('b', 'c', 'x'), link('b', 'a', 'y')]
    const stats = graphDegreeStats(map, links)
    // Degrees: a=2 (knows b twice? no — two distinct links a-b and b-a-y:
    // a is incident to both), b=3, c=1, l=0.
    expect(stats).toEqual({ nodes: 4, links: 3, avgDegree: 1.5, maxDegree: 3, isolated: 1 })
  })

  it('an empty graph reports zeros without dividing by zero', () => {
    expect(graphDegreeStats(new Map(), [])).toEqual({
      nodes: 0,
      links: 0,
      avgDegree: 0,
      maxDegree: 0,
      isolated: 0
    })
  })
})

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

describe('EntityGraph — addNode dedup and merge', () => {
  it('merges on (kind, normalized name): attrs shallow-merge, firstSeenAt holds', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const graph = new EntityGraph({ file: join(dir, 'graph.json'), now: clock.now })
    const first = await graph.addNode('person', '  Alice  VanderBerg ', { team: 'core' })
    expect(first.created).toBe(true)
    clock.advance(60_000)
    const again = await graph.addNode('person', 'alice vanderberg', { role: 'eng' })
    expect(again.created).toBe(false)
    expect(again.node.id).toBe(first.node.id)
    expect(again.node.attrs).toEqual({ team: 'core', role: 'eng' }) // new wins
    expect(again.node.firstSeenAt).toBe(first.node.firstSeenAt) // never regresses
    expect(again.node.name).toBe('Alice VanderBerg') // display name normalized whitespace only
    expect(await graph.stats()).toMatchObject({ nodes: 1, links: 0, aliases: 0 })
  })

  it('the same name under a different kind is a distinct node', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const person = await graph.addNode('person', 'Phoenix')
    const project = await graph.addNode('project', 'Phoenix')
    expect(person.node.id).not.toBe(project.node.id)
    expect(await graph.stats()).toMatchObject({ nodes: 2 })
  })

  it('rejects empty and over-long names', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    await expectReject(graph.addNode('person', '   '), 'INVALID_INPUT')
    await expectReject(graph.addNode('person', 'x'.repeat(201)), 'INVALID_INPUT')
  })

  it('findNode matches by kind + normalized name; listNodes filters by kind', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    await graph.addNode('person', 'Alice')
    await graph.addNode('project', 'Phoenix')
    expect((await graph.findNode('person', '  alice '))?.name).toBe('Alice')
    expect(await graph.findNode('project', 'alice')).toBeNull()
    expect((await graph.listNodes('person')).map((n) => n.name)).toEqual(['Alice'])
    expect((await graph.listNodes()).length).toBe(2)
  })
})

describe('EntityGraph — addLink dedup + weight merge', () => {
  it('re-observing a link takes the max weight, never duplicates', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const alice = await graph.addNode('person', 'Alice')
    const phoenix = await graph.addNode('project', 'Phoenix')
    const first = await graph.addLink(alice.node.id, phoenix.node.id, 'Works_On', 0.6)
    // rel is trimmed + lowercased for identity.
    expect(first.rel).toBe('works_on')
    const again = await graph.addLink(alice.node.id, phoenix.node.id, 'works on', 0.9)
    expect(again.rel).toBe('works on') // returned verbatim-normalized for the NEW rel spelling
    // The identity folded 'works on' to 'works on'… but the FIRST was
    // 'Works_On' → 'works_on'. Different rel identities → two links.
    const stats = await graph.stats()
    expect(stats.links).toBe(2)
    const third = await graph.addLink(alice.node.id, phoenix.node.id, 'works_on', 0.3)
    // Same identity as the first → merged, max(0.6, 0.3) = 0.6.
    expect(third.weight).toBe(0.6)
    expect((await graph.stats()).links).toBe(2)
  })

  it('rejects unknown endpoints, bad rels and weights out of [0, 1]', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const alice = await graph.addNode('person', 'Alice')
    await expectReject(graph.addLink(alice.node.id, 'ent_missing00000', 'rel'), 'NOT_FOUND')
    await expectReject(graph.addLink('ent_missing00000', alice.node.id, 'rel'), 'NOT_FOUND')
    await expectReject(graph.addLink(alice.node.id, alice.node.id, '  '), 'INVALID_INPUT')
    await expectReject(graph.addLink(alice.node.id, alice.node.id, 'r'.repeat(65)), 'INVALID_INPUT')
    await expectReject(graph.addLink(alice.node.id, alice.node.id, 'rel', 1.5), 'INVALID_INPUT')
    await expectReject(graph.addLink(alice.node.id, alice.node.id, 'rel', -0.1), 'INVALID_INPUT')
  })

  it('linksOf returns both directions; byRelation filters; degreeOf counts both', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const alice = await graph.addNode('person', 'Alice')
    const bob = await graph.addNode('person', 'Bob')
    const carol = await graph.addNode('person', 'Carol')
    await graph.addLink(alice.node.id, bob.node.id, 'knows')
    await graph.addLink(carol.node.id, alice.node.id, 'reports_to')

    expect((await graph.linksOf(alice.node.id)).length).toBe(2)
    expect((await graph.linksOf(bob.node.id)).length).toBe(1)
    expect((await graph.byRelation('KNOWS')).length).toBe(1)
    expect((await graph.byRelation('nope')).length).toBe(0)
    expect(await graph.degreeOf(alice.node.id)).toBe(2)
    expect(await graph.degreeOf(bob.node.id)).toBe(1)
    expect(await graph.degreeOf('ent_missing00000')).toBe(0)
  })
})

describe('EntityGraph — neighbors / path / subgraph through the store', () => {
  it('serves the pure algorithms over persisted state (alias-resolved)', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const alice = await graph.addNode('person', 'Alice')
    const bob = await graph.addNode('person', 'Bob')
    const carol = await graph.addNode('person', 'Carol')
    await graph.addLink(alice.node.id, bob.node.id, 'knows')
    await graph.addLink(bob.node.id, carol.node.id, 'knows')

    const neighbors = await graph.neighbors(alice.node.id, 2)
    expect(neighbors.map((n) => n.node.id).sort()).toEqual(
      [alice.node.id, bob.node.id, carol.node.id].sort()
    )
    expect(await graph.path(alice.node.id, carol.node.id)).toEqual([
      alice.node.id,
      bob.node.id,
      carol.node.id
    ])
    const sub = await graph.subgraph(alice.node.id, 2)
    expect(sub.nodes.map((n) => n.id).sort()).toEqual([alice.node.id, bob.node.id])
    expect(sub.links).toHaveLength(1)
    expect(await graph.neighbors('ent_missing00000', 2)).toEqual([])
    expect(await graph.path(alice.node.id, 'ent_missing00000')).toBeNull()
  })
})

describe('EntityGraph — mergeEntities', () => {
  it('moves links to the survivor, re-merges weights, records the alias', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const keep = await graph.addNode('person', 'Alice')
    const drop = await graph.addNode('person', 'Alicia')
    const bob = await graph.addNode('person', 'Bob')
    const project = await graph.addNode('project', 'Phoenix')
    await graph.addLink(drop.node.id, bob.node.id, 'knows', 0.5)
    await graph.addLink(keep.node.id, bob.node.id, 'knows', 0.7)
    await graph.addLink(drop.node.id, project.node.id, 'works_on')
    await graph.addLink(project.node.id, drop.node.id, 'mentions')

    const merged = await graph.mergeEntities(keep.node.id, drop.node.id)
    expect(merged.id).toBe(keep.node.id)

    // Colliding (from,to,rel) re-merged by max weight.
    const knows = (await graph.byRelation('knows')).find(
      (l) => l.from === keep.node.id && l.to === bob.node.id
    )
    expect(knows?.weight).toBe(0.7)
    // The dropped node is gone; its links moved. A lookup by the dropped
    // id resolves through the alias table to the survivor.
    expect((await graph.node(drop.node.id))?.id).toBe(keep.node.id)
    expect((await graph.linksOf(bob.node.id)).length).toBe(1)
    const worksOn = await graph.byRelation('works_on')
    expect(worksOn[0]?.from).toBe(keep.node.id)
    expect((await graph.byRelation('mentions'))[0]?.to).toBe(keep.node.id)

    // The alias table resolves the dropped id forever.
    const aliases = await graph.listAliases()
    expect(aliases).toEqual([{ alias: drop.node.id, canonical: keep.node.id }])
    expect((await graph.node(drop.node.id))?.id).toBe(keep.node.id)
  })

  it('follows transitive alias chains (a→b, b→c resolves a to c)', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const a = await graph.addNode('person', 'Al')
    const b = await graph.addNode('person', 'Big Al')
    const c = await graph.addNode('person', 'Albert')
    await graph.mergeEntities(b.node.id, a.node.id) // a → b
    await graph.mergeEntities(c.node.id, b.node.id) // b → c
    expect((await graph.node(a.node.id))?.id).toBe(c.node.id)
    expect((await graph.node(b.node.id))?.id).toBe(c.node.id)
  })

  it('a merge that would create a self-edge drops it', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const keep = await graph.addNode('person', 'Alice')
    const drop = await graph.addNode('person', 'Alicia')
    await graph.addLink(keep.node.id, drop.node.id, 'knows')
    await graph.mergeEntities(keep.node.id, drop.node.id)
    expect((await graph.byRelation('knows')).length).toBe(0) // self-edge dropped
  })

  it('rejects self-merges and unknown ids', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const alice = await graph.addNode('person', 'Alice')
    await expectReject(graph.mergeEntities(alice.node.id, alice.node.id), 'INVALID_INPUT')
    await expectReject(graph.mergeEntities(alice.node.id, 'ent_missing00000'), 'NOT_FOUND')
    await expectReject(graph.mergeEntities('ent_missing00000', alice.node.id), 'NOT_FOUND')
  })
})

describe('EntityGraph — dangling cleanup + persistence', () => {
  it('removing a node leaves dangling links; cleanupDangling prunes and reports', async () => {
    const dir = await makeTmpDir()
    const graph = new EntityGraph({ file: join(dir, 'graph.json') })
    const alice = await graph.addNode('person', 'Alice')
    const bob = await graph.addNode('person', 'Bob')
    const carol = await graph.addNode('person', 'Carol')
    await graph.addLink(alice.node.id, bob.node.id, 'knows')
    await graph.addLink(alice.node.id, carol.node.id, 'knows')
    await graph.removeNode(alice.node.id)
    expect((await graph.stats()).links).toBe(2) // dangling on purpose
    const removed = await graph.cleanupDangling()
    expect(removed).toBe(2)
    expect((await graph.stats()).links).toBe(0)
    expect(await graph.cleanupDangling()).toBe(0)
    await expectReject(graph.removeNode('ent_missing00000'), 'NOT_FOUND')
  })

  it('loads a damaged document defensively: dangling links pruned at boot', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'graph.json')
    const graph = new EntityGraph({ file })
    const alice = await graph.addNode('person', 'Alice')
    const bob = await graph.addNode('person', 'Bob')
    await graph.addLink(alice.node.id, bob.node.id, 'knows')
    await graph.removeNode(bob.node.id) // leaves one dangling link on disk

    const reopened = new EntityGraph({ file })
    await reopened.initialize()
    expect(await reopened.cleanupDangling()).toBe(0) // healed at load
    expect((await reopened.stats()).links).toBe(0)
    expect((await reopened.stats()).nodes).toBe(1)
  })

  it('round trips nodes, links, weights and aliases through disk', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'graph.json')
    const clock = testClock()
    const first = new EntityGraph({ file, now: clock.now })
    const alice = await first.addNode('person', 'Alice', { team: 'core' })
    const bob = await first.addNode('person', 'Bob')
    const phoenix = await first.addNode('project', 'Phoenix')
    await first.addLink(alice.node.id, phoenix.node.id, 'works_on', 0.8)
    await first.addLink(bob.node.id, phoenix.node.id, 'reviews', 0.4)
    const ghost = await first.addNode('person', 'Alicia')
    await first.mergeEntities(alice.node.id, ghost.node.id)

    const reopened = new EntityGraph({ file, now: clock.now })
    const stats = await reopened.stats()
    expect(stats).toEqual(await first.stats())
    expect(stats.nodes).toBe(3)
    expect(stats.links).toBe(2)
    expect(stats.aliases).toBe(1)
    const worksOn = await reopened.byRelation('works_on')
    expect(worksOn[0]?.weight).toBe(0.8)
    expect((await reopened.node(ghost.node.id))?.id).toBe(alice.node.id)
    const neighbors = await reopened.neighbors(alice.node.id, 2)
    expect(neighbors.map((n) => n.node.name).sort()).toEqual(['Alice', 'Bob', 'Phoenix'])
  })

  it('quarantines a corrupt document and boots empty', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'graph.json')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, '{{{ broken', 'utf8')
    const graph = new EntityGraph({ file })
    await graph.initialize()
    expect(await graph.stats()).toMatchObject({ nodes: 0, links: 0, aliases: 0 })
    // Still usable after quarantine.
    const fresh = await graph.addNode('person', 'Alice')
    expect(fresh.created).toBe(true)
  })
})
