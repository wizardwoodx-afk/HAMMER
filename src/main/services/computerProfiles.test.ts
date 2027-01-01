/**
 * Computer profile registry + snapshot/action builders contract.
 *
 * Registry: create is get-or-create on (coworkerId, engine, label), CRUD and
 * persistence round-trip across instances under a temp root, `recordLaunch`
 * stamps count/page/error (a later success clears the error), `remove` is
 * record-only (the on-disk profile dir is the caller's to delete), load is
 * tolerant, and `profileDir` derivation cannot escape the profiles root.
 *
 * Snapshot: AX/DOM/walk builders assign dense document-order refs stable per
 * snapshot, honor the node/depth caps with honest truncation counts, carry
 * caller-supplied bounds, and render the line-oriented text form.
 *
 * Actions: `validateComputerAction` normalizes the action set
 * (canonical refs/keys, merged fill fields, clamped scroll/wait values) and
 * refuses malformed input with a reason — including OS-quit key chords.
 * Tmp-dir backed; no profile, browser, or Electron surface is touched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ComputerProfileRegistry,
  ComputerProfileRegistryError,
  computerProfiles,
  type ComputerProfileEngine,
  type ComputerProfileRecord
} from './computerProfiles'
import { computerProfiles as computerProfilesViaAgentSystems } from './agentSystems'
import {
  SNAPSHOT_MAX_DEPTH,
  SNAPSHOT_MAX_NODES,
  buildSnapshotFromAx,
  buildSnapshotFromDom,
  buildSnapshotFromWalk,
  buildSnapshotTree,
  clampWaitTimeout,
  coerceRef,
  findNodeByRef,
  findNodesByText,
  flattenSnapshot,
  keyCodeFor,
  keyCodeString,
  normalizeScroll,
  parseRef,
  pointInsideViewport,
  quadToPoint,
  rankObserveCandidates,
  refsIn,
  renderSnapshotText,
  serializeSnapshot,
  validateComputerAction,
  validateKeyCombo,
  type CdpAxNode,
  type CdpDomNode,
  type DomWalkNode,
  type ElementSnapshot
} from './computerSnapshot'

/* ── Registry helpers ────────────────────────────────────────────────────── */

function makeService(now?: () => number) {
  const dir = mkdtempSync(join(tmpdir(), 'si-computer-profiles-'))
  const make = () =>
    now !== undefined
      ? new ComputerProfileRegistry({ rootDir: dir, now })
      : new ComputerProfileRegistry(dir)
  return {
    service: make(),
    dir,
    profilesRoot: join(dir, 'computer-profiles'),
    statePath: join(dir, 'computer-profiles', 'profiles.json'),
    reopen: make
  }
}

function readStateFile(dir: string): { version: number; profiles: ComputerProfileRecord[] } {
  return JSON.parse(
    readFileSync(join(dir, 'computer-profiles', 'profiles.json'), 'utf8')
  ) as { version: number; profiles: ComputerProfileRecord[] }
}

function createInput(overrides: {
  coworkerId?: string
  label?: string
  engine?: ComputerProfileEngine
} = {}) {
  return {
    coworkerId: 'coworker-a',
    label: 'Primary',
    engine: 'chromium-cdp' as ComputerProfileEngine,
    ...overrides
  }
}

/* ── Registry: create/get/list + persistence ─────────────────────────────── */

describe('ComputerProfileRegistry create/get/list', () => {
  it('creates a bpf_ record under the profiles root and persists it across instances', async () => {
    const { service, dir, profilesRoot, reopen } = makeService()
    const record = await service.create(createInput({ label: '  Work   browsing  ' }))
    expect(record.id.startsWith('bpf_')).toBe(true)
    expect(record).toMatchObject({
      coworkerId: 'coworker-a',
      label: 'Work browsing',
      engine: 'chromium-cdp',
      profileDir: join(profilesRoot, record.id),
      launchCount: 0
    })
    expect(record.createdAt).toBe(record.updatedAt)
    expect(Number.isFinite(Date.parse(record.createdAt))).toBe(true)
    expect(record.lastLaunchedAt).toBeUndefined()
    expect(record.lastPage).toBeUndefined()
    expect(record.lastError).toBeUndefined()
    // The registry records the directory; it does not create it (launch does).
    expect(existsSync(record.profileDir)).toBe(false)

    const onDisk = readStateFile(dir)
    expect(onDisk.version).toBe(1)
    expect(onDisk.profiles).toHaveLength(1)
    expect(onDisk.profiles[0]?.id).toBe(record.id)

    const fresh = reopen()
    expect(await fresh.get(record.id)).toEqual(record)
    expect(await fresh.get('bpf_missing')).toBeNull()
    expect(await fresh.list()).toEqual([record])
    expect((await fresh.listForCoworker('coworker-a')).map((entry) => entry.id)).toEqual([
      record.id
    ])
    expect(await fresh.listForCoworker('coworker-z')).toEqual([])
  })

  it('is get-or-create on (coworkerId, engine, label): the same triple returns the same record', async () => {
    let tick = Date.parse('2026-01-05T12:00:00.000Z')
    const { service } = makeService(() => tick)
    const first = await service.create(createInput())
    tick += 60_000
    const again = await service.create(createInput({ label: ' Primary ' }))
    expect(again.id).toBe(first.id)
    expect(again).toEqual(first)
    expect(again.updatedAt).toBe(first.updatedAt)
    expect(await service.list()).toHaveLength(1)
  })

  it('allows multiple profiles per coworker when the label differs, and per engine', async () => {
    const { service } = makeService()
    const primary = await service.create(createInput())
    const labelled = await service.create(createInput({ label: 'Shopping' }))
    const camoufox = await service.create(createInput({ engine: 'camoufox' }))
    const otherCoworker = await service.create(createInput({ coworkerId: 'coworker-b' }))
    const ids = [primary.id, labelled.id, camoufox.id, otherCoworker.id]
    expect(new Set(ids).size).toBe(4)
    expect((await service.list()).map((entry) => entry.id).sort()).toEqual([...ids].sort())
    expect((await service.listForCoworker('coworker-a')).map((entry) => entry.id)).toEqual([
      primary.id,
      labelled.id,
      camoufox.id
    ])
    expect((await service.listForCoworker('coworker-b')).map((entry) => entry.id)).toEqual([
      otherCoworker.id
    ])
  })

  it('serializes concurrent creates: a shared triple dedupes and distinct profiles are not lost', async () => {
    const { service, reopen } = makeService()
    const other = reopen()
    const [first, second, firstAgain] = await Promise.all([
      service.create(createInput({ label: 'One' })),
      other.create(createInput({ label: 'Two' })),
      service.create(createInput({ label: 'One' }))
    ])
    expect(firstAgain.id).toBe(first.id)
    expect(second.id).not.toBe(first.id)
    expect(await reopen().list()).toHaveLength(2)
  })

  it('rejects empty coworker/label, over-long labels, and unknown engines without persisting', async () => {
    const { service, statePath } = makeService()
    await expect(service.create(createInput({ coworkerId: '   ' }))).rejects.toThrow(
      ComputerProfileRegistryError
    )
    await expect(service.create(createInput({ label: '' }))).rejects.toThrow(/Label is required/)
    await expect(service.create(createInput({ label: 'x'.repeat(121) }))).rejects.toThrow(
      /at most 120/
    )
    await expect(
      service.create({
        ...createInput(),
        engine: 'webkit' as unknown as ComputerProfileEngine
      })
    ).rejects.toThrow(/Engine must be one of/)
    await expect(
      service.create({
        coworkerId: 42 as unknown as string,
        label: 'Primary',
        engine: 'chromium-cdp'
      })
    ).rejects.toThrow(/Coworker id/)
    expect(await service.list()).toEqual([])
    expect(existsSync(statePath)).toBe(false)
  })

  it('hands back copies: mutating a returned record does not change the stored one', async () => {
    const { service } = makeService()
    const record = await service.create(createInput())
    record.label = 'Tampered'
    record.launchCount = 99
    const stored = await service.get(record.id)
    expect(stored?.label).toBe('Primary')
    expect(stored?.launchCount).toBe(0)
  })

  it('derives profileDir canonically and refuses ids that escape the profiles root', async () => {
    const { service, profilesRoot } = makeService()
    expect(service.profilesRoot()).toBe(profilesRoot)
    expect(service.profileDir('bpf_abc')).toBe(join(profilesRoot, 'bpf_abc'))
    expect(() => service.profileDir('../escape')).toThrow(/single directory segment/)
    expect(() => service.profileDir('a/b')).toThrow(/single directory segment/)
    expect(() => service.profileDir('')).toThrow(/single directory segment/)
  })
})

/* ── Registry: recordLaunch ──────────────────────────────────────────────── */

describe('ComputerProfileRegistry recordLaunch', () => {
  it('stamps a successful launch: count, timestamps, and page', async () => {
    let tick = Date.parse('2026-01-05T12:00:00.000Z')
    const { service, reopen } = makeService(() => tick)
    const created = await service.create(createInput())
    tick += 60_000
    const launched = await service.recordLaunch(created.id, {
      page: 'Example Domain — https://example.com/'
    })
    expect(launched.launchCount).toBe(1)
    expect(launched.lastLaunchedAt).toBe('2026-01-05T12:01:00.000Z')
    expect(launched.updatedAt).toBe(launched.lastLaunchedAt)
    expect(launched.createdAt).toBe(created.createdAt)
    expect(launched.lastPage).toBe('Example Domain — https://example.com/')
    expect(launched.lastError).toBeUndefined()
    expect(await reopen().get(created.id)).toEqual(launched)
  })

  it('records a failure, keeps the last page when omitted, and a later success clears the error', async () => {
    const { service } = makeService()
    const created = await service.create(createInput())
    await service.recordLaunch(created.id, { page: 'https://example.com/' })

    const failed = await service.recordLaunch(created.id, { error: 'binary missing' })
    expect(failed.launchCount).toBe(2)
    expect(failed.lastError).toBe('binary missing')
    expect(failed.lastPage).toBe('https://example.com/')

    const recovered = await service.recordLaunch(created.id, {})
    expect(recovered.launchCount).toBe(3)
    expect(recovered.lastError).toBeUndefined()
    expect('lastError' in recovered).toBe(false)
    expect(recovered.lastPage).toBe('https://example.com/')
  })

  it('caps page/error text and clears the page only when an empty page is given explicitly', async () => {
    const { service } = makeService()
    const created = await service.create(createInput())
    const long = await service.recordLaunch(created.id, {
      page: 'p'.repeat(2_500),
      error: 'e'.repeat(2_500)
    })
    expect(long.lastPage).toHaveLength(2_000)
    expect(long.lastError).toHaveLength(2_000)

    const cleared = await service.recordLaunch(created.id, { page: '   ' })
    expect(cleared.lastPage).toBeUndefined()
    expect(cleared.launchCount).toBe(2)
  })

  it('throws for an unknown or empty id and for non-string page/error', async () => {
    const { service } = makeService()
    const created = await service.create(createInput())
    await expect(service.recordLaunch('bpf_missing', {})).rejects.toThrow(/No computer profile/)
    await expect(service.recordLaunch('  ', {})).rejects.toThrow(/Profile id is required/)
    await expect(
      service.recordLaunch(created.id, { page: 42 as unknown as string })
    ).rejects.toThrow(/page must be a string/)
    await expect(
      service.recordLaunch(created.id, { error: null as unknown as string })
    ).rejects.toThrow(/error must be a string/)
    expect((await service.get(created.id))?.launchCount).toBe(0)
  })
})

/* ── Registry: remove + tolerant load ────────────────────────────────────── */

describe('ComputerProfileRegistry remove', () => {
  it('removes the record only: returns it, keeps siblings, and leaves the profile directory to the caller', async () => {
    const { service } = makeService()
    const first = await service.create(createInput())
    const second = await service.create(createInput({ label: 'Second' }))
    // Simulate a launched profile directory the caller owns.
    mkdirSync(first.profileDir, { recursive: true })
    writeFileSync(join(first.profileDir, 'marker.txt'), 'profile data', 'utf8')

    const removed = await service.remove(first.id)
    expect(removed).toEqual(first)
    expect(await service.get(first.id)).toBeNull()
    expect((await service.list()).map((entry) => entry.id)).toEqual([second.id])
    // Record-only removal: the directory survives for the caller to delete.
    expect(existsSync(join(first.profileDir, 'marker.txt'))).toBe(true)

    expect(await service.remove(first.id)).toBeNull()
    expect(await service.remove('   ')).toBeNull()
  })
})

describe('ComputerProfileRegistry tolerant load', () => {
  it('treats a corrupt (unparseable) state file as empty and creates afresh', async () => {
    const { service, profilesRoot, reopen } = makeService()
    mkdirSync(profilesRoot, { recursive: true })
    writeFileSync(join(profilesRoot, 'profiles.json'), '{{{ not json', 'utf8')
    expect(await service.list()).toEqual([])
    const record = await service.create(createInput())
    expect(await reopen().get(record.id)).toEqual(record)
  })

  it('skips malformed entries, keeps the first duplicate id, and recomputes profileDir canonically', async () => {
    const { service, profilesRoot } = makeService()
    const valid: ComputerProfileRecord = {
      id: 'bpf_valid',
      coworkerId: 'coworker-a',
      label: 'Stored',
      engine: 'stagehand',
      // Tampered path: must never survive load; the derivation wins.
      profileDir: join(profilesRoot, '..', 'escape', 'bpf_valid'),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      launchCount: 2
    }
    mkdirSync(profilesRoot, { recursive: true })
    writeFileSync(
      join(profilesRoot, 'profiles.json'),
      JSON.stringify({
        version: 1,
        profiles: [
          { id: 'bpf_broken' },
          valid,
          { ...valid, label: 'Duplicate id loses' },
          { ...valid, id: 'bpf_badengine', engine: 'webkit' },
          { ...valid, id: '../bpf_escape' }
        ]
      }),
      'utf8'
    )
    const listed = await service.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.label).toBe('Stored')
    expect(listed[0]?.engine).toBe('stagehand')
    expect(listed[0]?.launchCount).toBe(2)
    expect(listed[0]?.profileDir).toBe(join(profilesRoot, 'bpf_valid'))
  })
})

describe('computerProfiles singleton', () => {
  it('exports one lazily-resolved shared instance, re-exported identically by agentSystems', () => {
    expect(computerProfiles).toBeInstanceOf(ComputerProfileRegistry)
    expect(new ComputerProfileRegistry()).toBeInstanceOf(ComputerProfileRegistry)
    expect(computerProfilesViaAgentSystems).toBe(computerProfiles)
  })
})

/* ── Snapshot builders ───────────────────────────────────────────────────── */

function axNode(
  id: string,
  overrides: Partial<CdpAxNode> & { children?: string[] } = {}
): CdpAxNode {
  return {
    nodeId: id,
    ignored: false,
    backendDOMNodeId: Number(id.replace(/\D/g, '')) || 1,
    ...overrides
  }
}

function exampleAxTree(): CdpAxNode[] {
  return [
    axNode('n1', {
      role: { value: 'WebArea' },
      name: { value: 'Example Domain' },
      backendDOMNodeId: 11,
      childIds: ['n2', 'n3']
    }),
    axNode('n2', {
      role: { value: 'heading' },
      name: { value: 'Example Domain' },
      backendDOMNodeId: 12
    }),
    axNode('n3', {
      role: { value: 'paragraph' },
      value: { value: 'Hello world' },
      backendDOMNodeId: 13,
      childIds: ['n4']
    }),
    axNode('n4', {
      role: { value: 'link' },
      name: { value: 'More information...' },
      backendDOMNodeId: 14
    })
  ]
}

describe('buildSnapshotFromAx', () => {
  it('builds a nested tree with dense document-order refs and a ref→backend table', () => {
    const built = buildSnapshotFromAx(exampleAxTree())
    expect(built).not.toBeNull()
    if (!built) return
    expect(built.fromDomFallback).toBe(false)
    expect(built.truncatedNodes).toBe(0)
    expect(flattenSnapshot(built.root).map((node) => node.ref)).toEqual([1, 2, 3, 4])
    expect(flattenSnapshot(built.root).map((node) => node.role)).toEqual([
      'webarea',
      'heading',
      'paragraph',
      'link'
    ])
    expect([...built.refToBackendNodeId.entries()]).toEqual([
      [1, 11],
      [2, 12],
      [3, 13],
      [4, 14]
    ])
    expect(findNodeByRef(built.root, 3)).toMatchObject({ role: 'paragraph', text: 'Hello world' })
    expect(findNodeByRef(built.root, 99)).toBeNull()
    expect(findNodesByText(built.root, 'more info').map((node) => node.ref)).toEqual([4])
  })

  it('assigns the same refs for the same tree regardless of input array order (stable per snapshot)', () => {
    const forward = buildSnapshotFromAx(exampleAxTree())
    const reversed = buildSnapshotFromAx([...exampleAxTree()].reverse())
    expect(forward).not.toBeNull()
    expect(reversed).not.toBeNull()
    if (!forward || !reversed) return
    expect(renderSnapshotText(reversed.root)).toBe(renderSnapshotText(forward.root))
    expect([...reversed.refToBackendNodeId.entries()]).toEqual(
      [...forward.refToBackendNodeId.entries()]
    )
    const rebuilt = buildSnapshotFromAx(exampleAxTree())
    expect(rebuilt?.root).toEqual(forward.root)
  })

  it('folds an ignored nameless single-child wrapper without consuming a ref', () => {
    const built = buildSnapshotFromAx([
      axNode('n1', {
        role: { value: 'webarea' },
        name: { value: 'Page' },
        backendDOMNodeId: 21,
        childIds: ['wrap']
      }),
      axNode('wrap', { ignored: true, backendDOMNodeId: 22, childIds: ['n2'] }),
      axNode('n2', {
        role: { value: 'button' },
        name: { value: 'Save' },
        backendDOMNodeId: 23
      })
    ])
    expect(built).not.toBeNull()
    if (!built) return
    expect(flattenSnapshot(built.root).map((node) => [node.ref, node.role])).toEqual([
      [1, 'webarea'],
      [2, 'button']
    ])
    expect(built.refToBackendNodeId.get(2)).toBe(23)
  })

  it('returns null for an empty/unusable AX payload so callers can fall back', () => {
    expect(buildSnapshotFromAx([])).toBeNull()
    expect(
      buildSnapshotFromAx([axNode('n1', { role: { value: 'webarea' }, name: { value: 'X' } })])
    ).not.toBeNull()
    // No backend mapping anywhere: the tree cannot drive input, so null.
    const unmapped = axNode('n1', { role: { value: 'webarea' }, name: { value: 'X' } })
    delete unmapped.backendDOMNodeId
    expect(buildSnapshotFromAx([unmapped])).toBeNull()
  })

  it('carries caller-supplied bounds onto nodes and renders them; invalid bounds are dropped', () => {
    const built = buildSnapshotFromAx([
      axNode('n1', {
        role: { value: 'webarea' },
        name: { value: 'Page' },
        backendDOMNodeId: 31,
        childIds: ['n2'],
        bounds: { x: 0, y: 0, width: 800, height: 600 }
      }),
      axNode('n2', {
        role: { value: 'button' },
        name: { value: 'Go' },
        backendDOMNodeId: 32,
        bounds: { x: -1, y: Number.NaN, width: 10, height: 10 }
      })
    ])
    expect(built).not.toBeNull()
    if (!built) return
    expect(built.root.bounds).toEqual({ x: 0, y: 0, width: 800, height: 600 })
    expect(findNodeByRef(built.root, 2)?.bounds).toBeUndefined()
    expect(renderSnapshotText(built.root)).toContain('bounds=0,0,800x600')
  })

  it('honors the max-nodes cap and reports truncation honestly', () => {
    const childIds = Array.from({ length: SNAPSHOT_MAX_NODES + 5 }, (_, i) => `c${i}`)
    const nodes: CdpAxNode[] = [
      axNode('root', {
        role: { value: 'webarea' },
        name: { value: 'Big' },
        backendDOMNodeId: 1,
        childIds
      }),
      ...childIds.map((id, i) =>
        axNode(id, {
          role: { value: 'button' },
          name: { value: `B${i}` },
          backendDOMNodeId: 100 + i
        })
      )
    ]
    const built = buildSnapshotFromAx(nodes)
    expect(built).not.toBeNull()
    if (!built) return
    expect(flattenSnapshot(built.root)).toHaveLength(SNAPSHOT_MAX_NODES)
    expect(built.root.children).toHaveLength(SNAPSHOT_MAX_NODES - 1)
    expect(built.truncatedNodes).toBeGreaterThan(0)
  })
})

function domNode(
  overrides: Partial<CdpDomNode> & Pick<CdpDomNode, 'backendNodeId' | 'localName'>
): CdpDomNode {
  return {
    nodeId: overrides.backendNodeId,
    nodeType: 1,
    nodeName: overrides.localName.toUpperCase(),
    nodeValue: '',
    ...overrides
  }
}

function textNode(backendNodeId: number, value: string): CdpDomNode {
  return {
    nodeId: backendNodeId,
    backendNodeId,
    nodeType: 3,
    nodeName: '#text',
    localName: '',
    nodeValue: value
  }
}

describe('buildSnapshotFromDom (fallback) and buildSnapshotTree dispatch', () => {
  const domRoot = domNode({
    backendNodeId: 1,
    localName: 'html',
    documentURL: 'https://example.com/',
    children: [
      domNode({
        backendNodeId: 2,
        localName: 'body',
        children: [
          domNode({
            backendNodeId: 3,
            localName: 'h1',
            children: [textNode(4, 'Example Domain')]
          }),
          domNode({
            backendNodeId: 5,
            localName: 'button',
            attributes: ['aria-label', 'Save changes'],
            children: [textNode(6, 'Save')]
          })
        ]
      })
    ]
  })

  it('derives roles/names from tags and attributes when the AX tree is unusable', () => {
    const built = buildSnapshotFromDom(domRoot)
    expect(built.fromDomFallback).toBe(true)
    const flat = flattenSnapshot(built.root)
    expect(flat.map((node) => node.role)).toContain('heading')
    expect(flat.map((node) => node.role)).toContain('button')
    expect(flat.find((node) => node.role === 'button')?.name).toBe('Save changes')
    // No aria-label/alt/etc.: the DOM builder folds own text into the name.
    expect(flat.find((node) => node.role === 'heading')?.name).toBe('Example Domain')
    expect(built.refToBackendNodeId.size).toBeGreaterThan(0)
  })

  it('dispatches array → AX, DOM-shaped object → DOM, walk-shaped object → walk', () => {
    const fromAx = buildSnapshotTree(exampleAxTree())
    expect(fromAx?.fromDomFallback).toBe(false)
    expect(fromAx?.root.role).toBe('webarea')

    const fromDom = buildSnapshotTree(domRoot)
    expect(fromDom?.fromDomFallback).toBe(true)

    const walk: DomWalkNode = {
      tag: 'main',
      name: 'Content',
      children: [domWalkButton()]
    }
    const fromWalk = buildSnapshotTree(walk)
    expect(fromWalk?.root.role).toBe('main')
    expect(fromWalk?.root.children[0]?.role).toBe('button')

    expect(buildSnapshotTree(null)).toBeNull()
    expect(buildSnapshotTree(42)).toBeNull()
    expect(buildSnapshotTree({ unrelated: true })).toBeNull()
  })
})

function domWalkButton(): DomWalkNode {
  return {
    tag: 'button',
    name: 'Submit',
    selector: '#submit',
    bounds: { x: 10, y: 20, width: 120, height: 32 }
  }
}

describe('buildSnapshotFromWalk', () => {
  it('assigns pre-order refs, carries selectors and bounds, and drops invalid bounds', () => {
    const { snapshot, refToSelector } = buildSnapshotFromWalk({
      tag: 'main',
      name: 'Content',
      children: [
        domWalkButton(),
        {
          tag: 'a',
          role: 'link',
          name: 'Docs',
          text: 'Read the docs',
          selector: 'a.docs',
          bounds: { x: 0, y: 0, width: -5, height: 10 }
        }
      ]
    })
    expect(flattenSnapshot(snapshot.root).map((node) => [node.ref, node.role])).toEqual([
      [1, 'main'],
      [2, 'button'],
      [3, 'link']
    ])
    expect(refToSelector.get(2)).toBe('#submit')
    expect(refToSelector.get(3)).toBe('a.docs')
    expect(findNodeByRef(snapshot.root, 2)?.bounds).toEqual({ x: 10, y: 20, width: 120, height: 32 })
    expect(findNodeByRef(snapshot.root, 3)?.bounds).toBeUndefined()
    expect(findNodeByRef(snapshot.root, 3)?.text).toBe('Read the docs')
  })

  it('honors the max-depth cap on a deeply nested walk', () => {
    let node: DomWalkNode = { tag: 'div', role: 'generic', name: 'leaf' }
    for (let i = 0; i < SNAPSHOT_MAX_DEPTH + 8; i++) {
      node = { tag: 'div', role: 'generic', name: `level-${i}`, children: [node] }
    }
    const { snapshot } = buildSnapshotFromWalk(node)
    const flat = flattenSnapshot(snapshot.root)
    expect(flat).toHaveLength(SNAPSHOT_MAX_DEPTH + 1)
    expect(flat.map((entry) => entry.ref)).toEqual(
      Array.from({ length: SNAPSHOT_MAX_DEPTH + 1 }, (_, i) => i + 1)
    )
    expect(renderSnapshotText(snapshot.root).split('\n')).toHaveLength(SNAPSHOT_MAX_DEPTH + 1)
  })
})

describe('renderSnapshotText', () => {
  const tree: ElementSnapshot = {
    ref: 1,
    role: 'webarea',
    name: 'Example Domain',
    children: [
      { ref: 2, role: 'heading', name: 'Example Domain', children: [] },
      {
        ref: 3,
        role: 'paragraph',
        name: '',
        text: 'This domain is for use in illustrative examples',
        children: []
      },
      {
        ref: 4,
        role: 'link',
        name: 'Say "hi" \\ now',
        bounds: { x: 12.4, y: 40.6, width: 180.2, height: 21.9 },
        children: []
      }
    ]
  }

  it('renders the line format, escaping quotes/backslashes and printing bounds', () => {
    expect(renderSnapshotText(tree)).toBe(
      [
        '- webarea "Example Domain" [ref=1]',
        '  - heading "Example Domain" [ref=2]',
        '  - paragraph "" [ref=3] text="This domain is for use in illustrative examples"',
        '  - link "Say \\"hi\\" \\\\ now" [ref=4] bounds=12,41,180x22'
      ].join('\n')
    )
    // The alias is the same renderer object.
    expect(serializeSnapshot).toBe(renderSnapshotText)
  })

  it('clips over-long values with an honest ellipsis', () => {
    const rendered = renderSnapshotText({ ref: 1, role: 'generic', name: 'x'.repeat(300), children: [] })
    expect(rendered).toContain('…')
    expect(rendered).not.toContain('x'.repeat(300))
  })

  it('round-trips refs through parseRef / coerceRef / refsIn', () => {
    expect(parseRef('[ref=12]')).toBe(12)
    expect(parseRef('ref=3')).toBe(3)
    expect(parseRef('7')).toBe(7)
    expect(parseRef('ref=')).toBeNull()
    expect(parseRef('-1')).toBeNull()
    expect(parseRef('1.5')).toBeNull()
    expect(coerceRef(4)).toBe(4)
    expect(coerceRef('[ref=5]')).toBe(5)
    expect(coerceRef('nope')).toBeNull()
    expect(coerceRef(null)).toBeNull()
    expect(refsIn(renderSnapshotText(tree))).toEqual([1, 2, 3, 4])
  })
})

/* ── Action validation ───────────────────────────────────────────────────── */

describe('validateComputerAction accepts and normalizes', () => {
  const okCases: Array<{ name: string; input: unknown; expected: unknown }> = [
    {
      name: 'navigate trims the url',
      input: { kind: 'navigate', url: '  https://example.com/path  ' },
      expected: { kind: 'navigate', url: 'https://example.com/path' }
    },
    {
      name: 'click canonicalizes a [ref=n] token to the bare integer',
      input: { kind: 'click', ref: '[ref=3]' },
      expected: { kind: 'click', ref: '3' }
    },
    {
      name: 'type keeps submit when given',
      input: { kind: 'type', ref: 'ref=2', text: 'hello', submit: true },
      expected: { kind: 'type', ref: '2', text: 'hello', submit: true }
    },
    {
      name: 'fill_fields merges duplicate refs, last value wins, first-appearance order',
      input: {
        kind: 'fill_fields',
        fields: [
          { ref: '[ref=2]', value: 'first' },
          { ref: 'ref=3', value: 'keep' },
          { ref: '2', value: 'second' }
        ]
      },
      expected: {
        kind: 'fill_fields',
        fields: [
          { ref: '2', value: 'second' },
          { ref: '3', value: 'keep' }
        ]
      }
    },
    {
      name: 'press canonicalizes modifier order and aliases',
      // Canon: modifiers reorder/canonicalize, final key case is kept as typed.
      input: { kind: 'press', key: 'shift+ctrl+t' },
      expected: { kind: 'press', key: 'Control+Shift+t' }
    },
    {
      name: 'press accepts an optional focus ref',
      input: { action: 'press', key: 'Enter', ref: '[ref=9]' },
      expected: { kind: 'press', key: 'Enter', ref: '9' }
    },
    {
      name: 'hover via the type discriminator',
      input: { type: 'hover', ref: '4' },
      expected: { kind: 'hover', ref: '4' }
    },
    {
      name: 'scroll defaults to 3 notches',
      input: { kind: 'scroll', direction: 'down' },
      expected: { kind: 'scroll', direction: 'down', amount: 3 }
    },
    {
      name: 'scroll accepts notches and clamps into [1, 20]',
      input: { kind: 'scroll', direction: 'UP', notches: 99 },
      expected: { kind: 'scroll', direction: 'up', amount: 20 }
    },
    {
      name: 'scroll amount 0 clamps up to 1',
      input: { kind: 'scroll', direction: 'down', amount: 0 },
      expected: { kind: 'scroll', direction: 'down', amount: 1 }
    },
    {
      name: 'select_option allows an empty string value',
      input: { kind: 'select_option', ref: '2', value: '' },
      expected: { kind: 'select_option', ref: '2', value: '' }
    },
    {
      name: 'set_checked',
      input: { kind: 'set_checked', ref: '2', checked: false },
      expected: { kind: 'set_checked', ref: '2', checked: false }
    },
    {
      name: 'drag accepts from/to aliases and the camelCase kind',
      input: { kind: 'drag', from: '2', to: '[ref=5]' },
      expected: { kind: 'drag', fromRef: '2', toRef: '5' }
    },
    {
      name: 'upload_files accepts a Windows absolute path',
      input: { kind: 'uploadFiles', ref: '7', paths: ['C:\\docs\\a.txt', '/tmp/b.txt'] },
      expected: { kind: 'upload_files', ref: '7', paths: ['C:\\docs\\a.txt', '/tmp/b.txt'] }
    },
    {
      name: 'wait_for defaults the timeout to 5000ms',
      input: { kind: 'wait_for', text: 'Welcome' },
      expected: { kind: 'wait_for', text: 'Welcome', timeoutMs: 5000 }
    },
    {
      name: 'wait_for clamps the timeout into [250, 30000]',
      input: { kind: 'waitFor', selector: '#ready', timeoutMs: 10 },
      expected: { kind: 'wait_for', selector: '#ready', timeoutMs: 250 }
    },
    {
      name: 'evaluate keeps the expression untouched (wrapping is the engine step)',
      input: { kind: 'evaluate', expression: 'return document.title' },
      expected: { kind: 'evaluate', expression: 'return document.title' }
    },
    {
      name: 'screenshot needs no arguments',
      input: { kind: 'screenshot' },
      expected: { kind: 'screenshot' }
    },
    {
      name: 'extract accepts intent and passes the schema through',
      input: { kind: 'extract', intent: '  the price  ', schema: { price: 'string' } },
      expected: { kind: 'extract', instruction: 'the price', schema: { price: 'string' } }
    },
    {
      name: 'observe accepts the intent alias',
      input: { kind: 'observe', intent: 'the submit button' },
      expected: { kind: 'observe', instruction: 'the submit button' }
    },
    {
      name: 'camelCase fillFields kind via the action discriminator',
      input: { action: 'fillFields', fields: [{ ref: '1', value: 'v' }] },
      expected: { kind: 'fill_fields', fields: [{ ref: '1', value: 'v' }] }
    }
  ]

  for (const testCase of okCases) {
    it(testCase.name, () => {
      expect(validateComputerAction(testCase.input)).toEqual({ ok: true, action: testCase.expected })
    })
  }

  it('type without submit omits the field entirely', () => {
    const result = validateComputerAction({ kind: 'type', ref: '2', text: 'hi' })
    expect(result.ok).toBe(true)
    if (result.ok && result.action.kind === 'type') {
      expect('submit' in result.action).toBe(false)
    }
  })
})

describe('validateComputerAction refuses malformed input with a reason', () => {
  const badCases: Array<{ name: string; input: unknown; reason: RegExp }> = [
    { name: 'null', input: null, reason: /must be an object/ },
    { name: 'an array', input: ['click'], reason: /must be an object/ },
    { name: 'a bare string', input: 'click', reason: /must be an object/ },
    { name: 'missing discriminator', input: { ref: '2' }, reason: /requires a kind/ },
    { name: 'unknown kind', input: { kind: 'teleport' }, reason: /unknown computer action "teleport"/ },
    { name: 'navigate empty url', input: { kind: 'navigate', url: '  ' }, reason: /url must be a non-empty string/ },
    {
      name: 'navigate over-long url',
      input: { kind: 'navigate', url: `https://e.example/${'a'.repeat(2_100)}` },
      reason: /url exceeds 2048/
    },
    { name: 'click ref zero', input: { kind: 'click', ref: 'ref=0' }, reason: /not a positive ref/ },
    { name: 'click ref not a token', input: { kind: 'click', ref: 'abc' }, reason: /not a \[ref=n\]/ },
    { name: 'click ref not a string', input: { kind: 'click', ref: 3 }, reason: /ref must be a ref string/ },
    { name: 'type empty text', input: { kind: 'type', ref: '2', text: '' }, reason: /type text is empty/ },
    {
      name: 'type text over the cap',
      input: { kind: 'type', ref: '2', text: 'a'.repeat(5_001) },
      reason: /type text exceeds 5000/
    },
    {
      name: 'type submit not boolean',
      input: { kind: 'type', ref: '2', text: 'hi', submit: 'yes' },
      reason: /submit must be a boolean/
    },
    { name: 'fill_fields empty', input: { kind: 'fill_fields', fields: [] }, reason: /at least one/ },
    {
      name: 'fill_fields bad ref names its row',
      input: { kind: 'fill_fields', fields: [{ ref: '1', value: 'ok' }, { ref: 'x', value: 'bad' }] },
      reason: /fill_fields row 1 ref/
    },
    {
      name: 'fill_fields value not a string',
      input: { kind: 'fill_fields', fields: [{ ref: '1', value: 42 }] },
      reason: /value must be a string/
    },
    {
      name: 'fill_fields over the field cap',
      input: {
        kind: 'fill_fields',
        fields: Array.from({ length: 33 }, (_, i) => ({ ref: String(i + 1), value: 'v' }))
      },
      reason: /maximum is 32/
    },
    { name: 'press Meta+Q is a blocked OS shortcut', input: { kind: 'press', key: 'Meta+Q' }, reason: /OS-level shortcut/ },
    { name: 'press q+Meta is the same blocked chord', input: { kind: 'press', key: 'q+Meta' }, reason: /OS-level shortcut/ },
    { name: 'press Control+Alt+Delete is blocked', input: { kind: 'press', key: 'Control+Alt+Delete' }, reason: /OS-level shortcut/ },
    { name: 'press empty key', input: { kind: 'press', key: '' }, reason: /key must be a non-empty string/ },
    { name: 'press trailing +', input: { kind: 'press', key: 'Control+' }, reason: /empty segment/ },
    { name: 'press duplicate modifier', input: { kind: 'press', key: 'Control+Control+a' }, reason: /appears twice/ },
    { name: 'press two non-modifier keys', input: { kind: 'press', key: 'Enter+Tab' }, reason: /two non-modifier keys/ },
    { name: 'press modifiers only', input: { kind: 'press', key: 'Control+Shift' }, reason: /only modifiers/ },
    { name: 'press unknown key', input: { kind: 'press', key: 'Hyper' }, reason: /unknown key "Hyper"/ },
    { name: 'scroll bad direction', input: { kind: 'scroll', direction: 'sideways' }, reason: /direction must be "up" or "down"/ },
    { name: 'scroll non-numeric amount', input: { kind: 'scroll', direction: 'down', amount: 'lots' }, reason: /must be a finite number/ },
    { name: 'select_option value not a string', input: { kind: 'select_option', ref: '2', value: 42 }, reason: /value must be a string/ },
    { name: 'set_checked not boolean', input: { kind: 'set_checked', ref: '2', checked: 'yes' }, reason: /checked must be a boolean/ },
    { name: 'drag onto itself', input: { kind: 'drag', fromRef: '3', toRef: '[ref=3]' }, reason: /must be different refs/ },
    { name: 'upload_files relative path', input: { kind: 'upload_files', ref: '2', paths: ['docs/a.txt'] }, reason: /must be absolute/ },
    { name: 'upload_files empty list', input: { kind: 'upload_files', ref: '2', paths: [] }, reason: /at least one path/ },
    {
      name: 'upload_files over the file cap',
      input: {
        kind: 'upload_files',
        ref: '2',
        paths: Array.from({ length: 9 }, (_, i) => `/tmp/f${i}.txt`)
      },
      reason: /at most 8 paths/
    },
    { name: 'wait_for needs text or selector', input: { kind: 'wait_for', timeoutMs: 1000 }, reason: /requires text or selector/ },
    { name: 'wait_for empty text', input: { kind: 'wait_for', text: '  ' }, reason: /text must be a non-empty string/ },
    { name: 'evaluate empty expression', input: { kind: 'evaluate', expression: '   ' }, reason: /evaluate requires/ },
    { name: 'extract empty instruction', input: { kind: 'extract', instruction: ' ' }, reason: /non-empty instruction/ },
    { name: 'observe missing instruction', input: { kind: 'observe' }, reason: /non-empty instruction/ }
  ]

  for (const testCase of badCases) {
    it(testCase.name, () => {
      const result = validateComputerAction(testCase.input)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toMatch(testCase.reason)
    })
  }
})

describe('action helpers', () => {
  it('validateKeyCombo canonicalizes aliases and blocks OS shortcuts case-insensitively', () => {
    expect(validateKeyCombo('ctrl+a')).toEqual({
      ok: true,
      combo: { key: 'a', modifiers: ['Control'], canonical: 'Control+a' }
    })
    expect(validateKeyCombo('cmd+q').ok).toBe(false)
    expect(validateKeyCombo('alt+f4').ok).toBe(false)
    expect(validateKeyCombo('F5')).toMatchObject({ ok: true, combo: { canonical: 'F5' } })
  })

  it('normalizeScroll signs deltas and clamps units', () => {
    expect(normalizeScroll('up', 2)).toEqual({ deltaX: 0, deltaY: -240, units: 2 })
    expect(normalizeScroll('down')).toEqual({ deltaX: 0, deltaY: 360, units: 3 })
    expect(normalizeScroll('down', 100).units).toBe(20)
  })

  it('clampWaitTimeout defaults on invalid input and clamps the window', () => {
    expect(clampWaitTimeout(Number.NaN)).toBe(5000)
    expect(clampWaitTimeout(0)).toBe(5000)
    expect(clampWaitTimeout(100)).toBe(250)
    expect(clampWaitTimeout(60_000)).toBe(30_000)
    expect(clampWaitTimeout(1_234)).toBe(1_234)
  })

  it('quadToPoint centers a valid quad and refuses degenerate ones', () => {
    expect(quadToPoint([0, 0, 100, 0, 100, 50, 0, 50])).toEqual({ x: 50, y: 25 })
    expect(quadToPoint([0, 0, 0, 0, 0, 0, 0, 0])).toBeNull()
    expect(quadToPoint([1, 2, 3])).toBeNull()
    expect(quadToPoint([0, 0, Number.NaN, 0, 10, 10, 0, 10])).toBeNull()
  })

  it('pointInsideViewport refuses points outside the live viewport', () => {
    expect(pointInsideViewport({ x: 5, y: 5 }, { width: 800, height: 600 }).ok).toBe(true)
    expect(pointInsideViewport({ x: 900, y: 5 }, { width: 800, height: 600 }).ok).toBe(false)
    expect(pointInsideViewport({ x: 5, y: 5 }, { width: 0, height: 0 }).ok).toBe(false)
  })

  it('key codes cover the non-printable set and printable fallbacks', () => {
    expect(keyCodeFor('Enter')).toBe(13)
    expect(keyCodeFor('F5')).toBe(116)
    expect(keyCodeFor('a')).toBe(65)
    expect(keyCodeString('Control')).toBe('ControlLeft')
    expect(keyCodeString('a')).toBe('KeyA')
    expect(keyCodeString('7')).toBe('Digit7')
  })

  it('rankObserveCandidates ranks interactive matches first, deterministically', () => {
    const ranked = rankObserveCandidates(
      [
        { ref: 1, role: 'paragraph', name: '', text: 'submit it now' },
        { ref: 2, role: 'button', name: 'Submit form' }
      ],
      'submit the form'
    )
    expect(ranked.map((entry) => entry.ref)).toEqual(['2', '1'])
    expect(rankObserveCandidates([], 'anything')).toEqual([])
  })
})
