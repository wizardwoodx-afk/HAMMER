/**
 * Portable memory contract: export maps engine facts and observations to
 * model-neutral records under a checksummed manifest, serialize/parse
 * round-trips losslessly, the reader tolerates foreign field spellings and
 * shapes, invalid lines are rejected while valid ones survive, semantic
 * duplicates are counted and dropped, a checksum mismatch refuses the
 * whole bundle, and accepted records land as import-sourced candidates.
 */
import { describe, expect, it } from 'vitest'
import {
  PORTABLE_MEMORY_FORMAT,
  PORTABLE_MEMORY_VERSION,
  PortableMemoryError,
  exportBundle,
  parseBundle,
  portableRecordChecksum,
  serializeBundle,
  toMemoryCandidates,
  verifyBundle
} from './portableMemory'
import type { PortableMemoryRecord } from './portableMemory'
import type { MemoryFact, MemoryObservation } from './memoryEngine/types'

const EXPORTED_AT = '2026-02-01T10:00:00.000Z'

function makeFact(overrides: Partial<MemoryFact> = {}): MemoryFact {
  return {
    id: 'fact-1',
    bank: 'workspace',
    vault: 'work',
    type: 'world',
    text: 'The release train leaves on Tuesday',
    quote: 'release train leaves Tuesday',
    entities: ['release train'],
    tags: ['schedule'],
    sourceKind: 'manual',
    sourceRef: 'ops-note-1',
    mentionedAt: '2026-01-20T09:00:00.000Z',
    accessCount: 0,
    createdAt: '2026-01-20T09:00:00.000Z',
    updatedAt: '2026-01-21T09:00:00.000Z',
    ...overrides
  }
}

function makeObservation(overrides: Partial<MemoryObservation> = {}): MemoryObservation {
  return {
    id: 'observation-1',
    bank: 'workspace',
    vault: 'work',
    text: 'The index rebuild fixed the crash pattern',
    subjects: ['index', 'crash'],
    evidenceIds: ['fact-9', 'fact-10'],
    evidenceQuotes: ['rebuild fixed the crash', 'second supporting quote'],
    proofCount: 2,
    history: [],
    createdAt: '2026-01-22T08:00:00.000Z',
    updatedAt: '2026-01-23T08:00:00.000Z',
    ...overrides
  }
}

function makeRecord(overrides: Partial<PortableMemoryRecord> = {}): PortableMemoryRecord {
  return {
    id: 'record-1',
    content: 'The ferry leaves at six',
    kind: 'semantic',
    bank: 'personal',
    tags: ['travel'],
    entities: ['ferry'],
    source: { kind: 'manual', ref: 'note-1', quote: 'ferry at six' },
    createdAt: '2026-01-10T07:00:00.000Z',
    updatedAt: '2026-01-11T07:00:00.000Z',
    ...overrides
  }
}

describe('exportBundle', () => {
  it('maps facts and observations under a verified manifest', () => {
    const bundle = exportBundle({
      exportedAt: EXPORTED_AT,
      facts: [
        makeFact(),
        makeFact({
          id: 'fact-experience',
          bank: 'agent',
          type: 'experience',
          text: 'I rebuilt the index after the crash',
          quote: 'rebuilt the index',
          tags: ['index'],
          entities: ['index'],
          sourceKind: 'task-outcome',
          sourceRef: 'task-7'
        }),
        makeFact({
          id: 'fact-opinion',
          bank: 'personal',
          type: 'opinion',
          text: 'Prefers quiet mornings for deep work',
          quote: 'quiet mornings',
          tags: ['routine'],
          entities: [],
          confidence: 0.8,
          sourceKind: 'user-message'
        })
      ],
      observations: [makeObservation()]
    })

    expect(bundle.manifest.format).toBe(PORTABLE_MEMORY_FORMAT)
    expect(bundle.manifest.version).toBe(PORTABLE_MEMORY_VERSION)
    expect(bundle.manifest.exportedAt).toBe(EXPORTED_AT)
    expect(bundle.manifest.recordCount).toBe(4)
    expect(bundle.manifest.checksum).toBe(portableRecordChecksum(bundle.records))
    expect(verifyBundle(bundle)).toEqual({ ok: true })

    const byId = new Map(bundle.records.map((record) => [record.id, record]))
    expect(byId.get('fact-1')).toMatchObject({ content: 'The release train leaves on Tuesday', kind: 'semantic', bank: 'workspace' })
    expect(byId.get('fact-1')?.source).toEqual({ kind: 'manual', ref: 'ops-note-1', quote: 'release train leaves Tuesday' })

    const experience = byId.get('fact-experience')!
    expect(experience.kind).toBe('episodic')
    expect(experience.source.kind).toBe('task-outcome')

    const opinion = byId.get('fact-opinion')!
    expect(opinion.kind).toBe('procedural')
    expect(opinion.tags).toContain('opinion')
    expect(opinion.tags).toContain('routine')
    expect(opinion.confidence).toBe(0.8)

    const observation = byId.get('observation-1')!
    expect(observation.kind).toBe('observation')
    expect(observation.entities).toEqual(['index', 'crash'])
    expect(observation.source.quote).toBe('rebuild fixed the crash')
    expect(observation.source.kind).toBe('local-memory-engine')
  })

  it('deduplicates by normalized content and kind, first wins', () => {
    const bundle = exportBundle({
      exportedAt: EXPORTED_AT,
      facts: [
        makeFact({ id: 'first' }),
        makeFact({ id: 'copy', text: '  the RELEASE train   leaves on Tuesday ' }),
        makeFact({ id: 'other-kind', type: 'experience', text: 'The release train leaves on Tuesday' })
      ]
    })
    expect(bundle.records.map((record) => record.id)).toEqual(['first', 'other-kind'])
    expect(bundle.manifest.recordCount).toBe(2)
  })

  it('exports an empty bundle that still verifies', () => {
    const bundle = exportBundle({ exportedAt: EXPORTED_AT })
    expect(bundle.records).toEqual([])
    expect(bundle.manifest.recordCount).toBe(0)
    expect(bundle.manifest.checksum).toBe(portableRecordChecksum([]))
    expect(verifyBundle(bundle)).toEqual({ ok: true })

    const lines = serializeBundle(bundle).trimEnd().split('\n')
    expect(lines).toHaveLength(1)
    const parsed = parseBundle(serializeBundle(bundle))
    expect(parsed.bundle?.records).toEqual([])
    expect(parsed.rejected).toEqual([])
  })

  it('throws PortableMemoryError only on non-object input', () => {
    let caught: unknown
    try {
      exportBundle(null as unknown as Parameters<typeof exportBundle>[0])
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(PortableMemoryError)
    expect((caught as Error).name).toBe('PortableMemoryError')
    expect(() => exportBundle(undefined as unknown as Parameters<typeof exportBundle>[0])).toThrow(PortableMemoryError)
    expect(() => exportBundle([] as unknown as Parameters<typeof exportBundle>[0])).toThrow(PortableMemoryError)
  })
})

describe('portableRecordChecksum', () => {
  it('is stable across key order', () => {
    const recordA: PortableMemoryRecord = {
      id: 'record-1',
      content: 'The ferry leaves at six',
      kind: 'semantic',
      bank: 'personal',
      tags: ['travel'],
      entities: ['ferry'],
      source: { kind: 'manual', ref: 'note-1', quote: 'ferry at six' },
      createdAt: '2026-01-10T07:00:00.000Z',
      updatedAt: '2026-01-11T07:00:00.000Z',
      confidence: 0.9
    }
    const recordB: PortableMemoryRecord = {
      confidence: 0.9,
      updatedAt: '2026-01-11T07:00:00.000Z',
      createdAt: '2026-01-10T07:00:00.000Z',
      source: { quote: 'ferry at six', ref: 'note-1', kind: 'manual' },
      entities: ['ferry'],
      tags: ['travel'],
      bank: 'personal',
      kind: 'semantic',
      content: 'The ferry leaves at six',
      id: 'record-1'
    }
    expect(portableRecordChecksum([recordA])).toBe(portableRecordChecksum([recordB]))
    expect(portableRecordChecksum([recordA])).not.toBe(portableRecordChecksum([{ ...recordA, content: 'The ferry leaves at seven' }]))
  })
})

describe('serialize + parse roundtrip', () => {
  it('serializes as manifest-line NDJSON and parses back to the same records', () => {
    const bundle = exportBundle({
      exportedAt: EXPORTED_AT,
      facts: [makeFact(), makeFact({ id: 'fact-opinion', type: 'opinion', confidence: 0.75 })],
      observations: [makeObservation()]
    })
    const text = serializeBundle(bundle)
    expect(text.endsWith('\n')).toBe(true)

    const lines = text.trimEnd().split('\n')
    expect(lines).toHaveLength(bundle.records.length + 1)
    const manifestLine = JSON.parse(lines[0]!) as Record<string, unknown>
    expect(manifestLine.format).toBe(PORTABLE_MEMORY_FORMAT)
    expect(manifestLine.checksum).toBe(bundle.manifest.checksum)
    expect(manifestLine.recordCount).toBe(bundle.records.length)

    const parsed = parseBundle(text)
    expect(parsed.bundle).not.toBeNull()
    expect(parsed.bundle?.records).toEqual(bundle.records)
    expect(parsed.accepted).toEqual(bundle.records)
    expect(parsed.bundle?.manifest).toEqual(bundle.manifest)
    expect(parsed.rejected).toEqual([])
    expect(parsed.duplicates).toBe(0)
    expect(verifyBundle(parsed.bundle!)).toEqual({ ok: true })
  })

  it('accepts a single JSON bundle object with a manifest', () => {
    const bundle = exportBundle({ exportedAt: EXPORTED_AT, facts: [makeFact()] })
    const parsed = parseBundle(JSON.stringify(bundle))
    expect(parsed.bundle?.records).toEqual(bundle.records)
    expect(parsed.bundle?.manifest).toEqual(bundle.manifest)
    expect(parsed.rejected).toEqual([])
  })
})

describe('parseBundle tolerant shapes', () => {
  it('accepts a bare JSON array with text/type spellings and coerced arrays', () => {
    const text = JSON.stringify([
      {
        id: 'a',
        text: 'Loved the pilot episode',
        type: 'experience',
        tags: ['media', 42, null, 'pilot'],
        entities: 'pilot',
        createdAt: '2026-01-05T20:00:00.000Z'
      },
      { content: 'The ferry leaves at six', kind: 'world', updatedAt: '2026-01-06T07:00:00.000Z' },
      { content: 'Always label the crates', type: 'opinion' },
      { content: 'Maple syrup grades by color', type: 'mystery-kind' }
    ])
    const parsed = parseBundle(text)
    expect(parsed.bundle).not.toBeNull()
    expect(parsed.rejected).toEqual([])
    expect(parsed.accepted.map((record) => record.kind)).toEqual(['episodic', 'semantic', 'procedural', 'semantic'])

    const [first, second, third] = parsed.accepted
    expect(first?.tags).toEqual(['media', 'pilot'])
    expect(first?.entities).toEqual(['pilot'])
    expect(first?.createdAt).toBe('2026-01-05T20:00:00.000Z')
    expect(first?.updatedAt).toBe('2026-01-05T20:00:00.000Z')

    // Missing createdAt falls back to updatedAt.
    expect(second?.createdAt).toBe('2026-01-06T07:00:00.000Z')
    expect(second?.updatedAt).toBe('2026-01-06T07:00:00.000Z')

    // Missing both stamps falls back to the epoch without a manifest.
    expect(third?.createdAt).toBe('1970-01-01T00:00:00.000Z')
    expect(third?.updatedAt).toBe('1970-01-01T00:00:00.000Z')
    expect(third?.source.kind).toBe('local-memory-engine')
    expect(verifyBundle(parsed.bundle!)).toEqual({ ok: true })
  })

  it('accepts {memories} and {records} wrappers', () => {
    const memories = parseBundle(JSON.stringify({ memories: [{ content: 'Watched the pilot episode', kind: 'episodic' }] }))
    expect(memories.accepted).toHaveLength(1)
    expect(memories.accepted[0]?.kind).toBe('episodic')
    expect(memories.bundle).not.toBeNull()

    const records = parseBundle(JSON.stringify({ records: [{ content: 'Stored the winter tires', type: 'experience' }] }))
    expect(records.accepted).toHaveLength(1)
    expect(records.accepted[0]?.content).toBe('Stored the winter tires')
    expect(records.accepted[0]?.kind).toBe('episodic')
  })

  it('defaults record timestamps to the manifest exportedAt', () => {
    const text = JSON.stringify({
      manifest: { format: PORTABLE_MEMORY_FORMAT, version: 1, exportedAt: '2026-03-01T00:00:00.000Z' },
      records: [{ content: 'Arrived before sunrise', kind: 'semantic' }]
    })
    const parsed = parseBundle(text)
    expect(parsed.accepted).toHaveLength(1)
    expect(parsed.accepted[0]?.createdAt).toBe('2026-03-01T00:00:00.000Z')
    expect(parsed.accepted[0]?.updatedAt).toBe('2026-03-01T00:00:00.000Z')
    expect(parsed.bundle?.manifest.exportedAt).toBe('2026-03-01T00:00:00.000Z')
  })

  it('treats a foreign manifest format line as records', () => {
    const bundle = exportBundle({ exportedAt: EXPORTED_AT, facts: [makeFact()], observations: [makeObservation()] })
    const lines = serializeBundle(bundle).trimEnd().split('\n')
    const manifestLine = JSON.parse(lines[0]!) as Record<string, unknown>
    manifestLine.format = 'some-other-format'
    lines[0] = JSON.stringify(manifestLine)

    const parsed = parseBundle(`${lines.join('\n')}\n`)
    expect(parsed.bundle).not.toBeNull()
    expect(parsed.accepted).toEqual(bundle.records)
    expect(parsed.rejected).toHaveLength(1)
    expect(parsed.rejected[0]?.reason).toMatch(/content/)
    expect(verifyBundle(parsed.bundle!)).toEqual({ ok: true })
  })
})

describe('parseBundle rejection and dedupe', () => {
  it('rejects invalid lines with reasons while valid records survive', () => {
    const valid = makeRecord({ id: 'valid-1', content: 'First surviving memory' })
    const validSecond = makeRecord({ id: 'valid-2', content: 'Second surviving memory' })
    const text = [
      JSON.stringify(valid),
      '{bad json',
      JSON.stringify({ id: 'empty', content: '   ', kind: 'semantic' }),
      JSON.stringify(validSecond)
    ].join('\n')

    const parsed = parseBundle(text)
    expect(parsed.bundle).not.toBeNull()
    expect(parsed.accepted.map((record) => record.content)).toEqual(['First surviving memory', 'Second surviving memory'])
    expect(parsed.rejected).toHaveLength(2)
    expect(parsed.rejected.map((entry) => entry.reason).join(' ')).toMatch(/invalid JSON/)
    expect(parsed.rejected.map((entry) => entry.reason).join(' ')).toMatch(/content/)
  })

  it('returns bundle null with one rejected entry on invalid JSON overall', () => {
    const parsed = parseBundle('{"records": [')
    expect(parsed.bundle).toBeNull()
    expect(parsed.accepted).toEqual([])
    expect(parsed.duplicates).toBe(0)
    expect(parsed.rejected).toHaveLength(1)
    expect(parsed.rejected[0]?.reason).toMatch(/invalid JSON/)

    const blank = parseBundle('   ')
    expect(blank.bundle).toBeNull()
    expect(blank.rejected).toHaveLength(1)
    expect(blank.rejected[0]?.reason).toMatch(/invalid JSON/)
  })

  it('counts duplicates by content plus kind and by id, first wins', () => {
    const text = JSON.stringify([
      { id: 'first', content: 'Same memory twice', kind: 'semantic' },
      { id: 'second', content: '  same   MEMORY twice ', kind: 'semantic' },
      { id: 'first', content: 'Different text under a reused id', kind: 'episodic' },
      { id: 'fourth', content: 'Same memory twice', kind: 'episodic' }
    ])
    const parsed = parseBundle(text)
    expect(parsed.duplicates).toBe(2)
    expect(parsed.accepted.map((record) => record.id)).toEqual(['first', 'fourth'])
    expect(parsed.accepted[0]?.content).toBe('Same memory twice')
  })
})

describe('checksum integrity', () => {
  it('refuses the whole bundle on checksum mismatch', () => {
    const bundle = exportBundle({ exportedAt: EXPORTED_AT, facts: [makeFact()], observations: [makeObservation()] })
    const lines = serializeBundle(bundle).trimEnd().split('\n')
    const manifestLine = JSON.parse(lines[0]!) as Record<string, unknown>
    manifestLine.checksum = '0'.repeat(64)
    lines[0] = JSON.stringify(manifestLine)

    const parsed = parseBundle(`${lines.join('\n')}\n`)
    expect(parsed.bundle).toBeNull()
    expect(parsed.accepted).toEqual([])
    expect(parsed.rejected[0]?.reason).toBe('checksum mismatch')
  })

  it('verifyBundle catches checksum and record-count tampering', () => {
    const bundle = exportBundle({ exportedAt: EXPORTED_AT, facts: [makeFact()] })

    const badChecksum = { ...bundle, manifest: { ...bundle.manifest, checksum: '0'.repeat(64) } }
    expect(verifyBundle(badChecksum)).toEqual({ ok: false, reason: 'checksum mismatch' })

    const badCount = { ...bundle, manifest: { ...bundle.manifest, recordCount: 99 } }
    expect(verifyBundle(badCount)).toEqual({ ok: false, reason: 'record count mismatch' })

    const tamperedRecord = { ...bundle, records: [{ ...bundle.records[0]!, content: 'Tampered content' }] }
    expect(verifyBundle(tamperedRecord).ok).toBe(false)
  })
})

describe('toMemoryCandidates', () => {
  it('maps kinds, banks, provenance, tags and confidence for the engine', () => {
    const records: PortableMemoryRecord[] = [
      {
        id: 'episodic-1',
        content: 'Rode the dawn ferry to the island',
        kind: 'episodic',
        bank: 'workspace',
        tags: ['travel'],
        entities: ['ferry'],
        source: { kind: 'manual', ref: 'diary-1', quote: 'dawn ferry ride' },
        createdAt: '2026-01-10T07:00:00.000Z',
        updatedAt: '2026-01-10T07:00:00.000Z',
        confidence: 0.9
      },
      {
        id: 'semantic-1',
        content: 'The ferry leaves at six',
        kind: 'semantic',
        bank: 'nowhere',
        tags: [],
        entities: ['ferry'],
        source: { kind: 'manual' },
        createdAt: '2026-01-10T07:00:00.000Z',
        updatedAt: '2026-01-10T07:00:00.000Z'
      },
      {
        id: 'procedural-1',
        content: 'Label each crate twice before shipping',
        kind: 'procedural',
        bank: 'organizational',
        tags: ['howto'],
        entities: ['crate'],
        source: { kind: 'manual', quote: 'label crates twice' },
        createdAt: '2026-01-10T07:00:00.000Z',
        updatedAt: '2026-01-10T07:00:00.000Z'
      },
      {
        id: 'observation-1',
        content: 'Dawn ferries run reliably in winter',
        kind: 'observation',
        bank: 'agent',
        tags: [],
        entities: ['ferry'],
        source: { kind: 'manual', ref: 'belief-1' },
        createdAt: '2026-01-10T07:00:00.000Z',
        updatedAt: '2026-01-10T07:00:00.000Z'
      }
    ]

    const candidates = toMemoryCandidates(records)
    expect(candidates).toHaveLength(4)
    expect(candidates.map((candidate) => candidate.type)).toEqual(['experience', 'world', 'world', 'world'])
    expect(candidates.every((candidate) => candidate.sourceKind === 'import')).toBe(true)

    const [episodic, semantic, procedural, observation] = candidates
    expect(episodic).toMatchObject({
      bank: 'workspace',
      text: 'Rode the dawn ferry to the island',
      quote: 'dawn ferry ride',
      entities: ['ferry'],
      tags: ['travel'],
      confidence: 0.9,
      sourceRef: 'diary-1'
    })

    // Unknown bank falls back to personal; quote and ref fall back to
    // content and id; missing confidence defaults to 0.7.
    expect(semantic).toMatchObject({
      bank: 'personal',
      quote: 'The ferry leaves at six',
      confidence: 0.7,
      sourceRef: 'semantic-1'
    })

    expect(procedural).toMatchObject({ bank: 'organizational', quote: 'label crates twice', confidence: 0.7 })
    expect(procedural?.tags).toEqual(['howto', 'procedural'])

    expect(observation).toMatchObject({ bank: 'agent', quote: 'Dawn ferries run reliably in winter', sourceRef: 'belief-1' })
    expect(observation?.tags).toEqual(['observation'])
  })
})

describe('circular records', () => {
  it('checksums circular records instead of recursing forever', () => {
    const circular = {
      id: 'loop-1',
      content: 'A record that references itself',
      kind: 'semantic',
      tags: [],
      entities: [],
      source: { kind: 'test' },
      createdAt: EXPORTED_AT,
      updatedAt: EXPORTED_AT
    } as unknown as PortableMemoryRecord
    ;(circular.source as unknown as Record<string, unknown>).self = circular

    expect(portableRecordChecksum([circular])).toMatch(/^[0-9a-f]{64}$/)
    expect(portableRecordChecksum([circular])).toBe(portableRecordChecksum([circular]))

    const bundle = exportBundle({ exportedAt: EXPORTED_AT, facts: [makeFact()] })
    const tampered = { ...bundle, records: [circular] }
    expect(() => verifyBundle(tampered)).not.toThrow()
    expect(verifyBundle(tampered).ok).toBe(false)
  })

  it('refuses to serialize a circular record with a typed error', () => {
    const bundle = exportBundle({ exportedAt: EXPORTED_AT, facts: [makeFact()] })
    const circular = { ...bundle.records[0]! } as unknown as PortableMemoryRecord
    ;(circular as unknown as Record<string, unknown>).loop = circular
    expect(() => serializeBundle({ ...bundle, records: [circular] })).toThrow(PortableMemoryError)
  })
})
