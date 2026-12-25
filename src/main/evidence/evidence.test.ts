import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ArtifactRegistry,
  EvidenceRecordSchema,
  PolicyRecordSchema,
  PrincipleRecordSchema,
  RegistryConflictError,
  ReviewGateError,
  approvePrinciple,
  promoteToPolicy,
  renderPrincipleContext,
  resolvePolicyConflict,
  selectPrinciples,
} from './index'
import type { PolicyRecord, PrincipleRecord } from './index'

const AT = '2026-12-23T10:00:00Z'

const evidence = (id: string) =>
  EvidenceRecordSchema.parse({
    kind: 'evidence',
    id,
    version: 1,
    source: { title: 'A paper', year: 2026, licence: 'CC-BY-4.0' },
    design: 'RCT',
    findings: 'Something measurable.',
    extractedSummary: 'Short summary.',
    createdAt: AT,
  })

const principle = (id: string, overrides: Partial<PrincipleRecord> = {}) =>
  PrincipleRecordSchema.parse({
    kind: 'principle',
    id,
    version: 1,
    statement: 'State uncertainty plainly.',
    evidenceIds: ['ev-paper-1'],
    contexts: { modes: ['personal'], capabilityFamilies: ['Think'] },
    strength: 'moderate',
    createdAt: AT,
    ...overrides,
  })

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'si-evidence-'))
}

describe('artifact schemas', () => {
  it('rejects an evidence record with a bad id or missing licence', () => {
    expect(() => evidence('paper-1')).toThrow()
    expect(() =>
      EvidenceRecordSchema.parse({
        kind: 'evidence',
        id: 'ev-ok',
        version: 1,
        source: { title: 'x', year: 2026 },
        design: 'RCT',
        findings: 'f',
        extractedSummary: 's',
        createdAt: AT,
      }),
    ).toThrow()
  })

  it('requires at least one evidence reference on a principle', () => {
    expect(() => principle('bp-x', { evidenceIds: [] })).toThrow()
  })
})

describe('ArtifactRegistry', () => {
  it('round-trips artifacts and enforces version bumps', async () => {
    const dir = await tempDir()
    const registry = new ArtifactRegistry<PrincipleRecord>(join(dir, 'principles.json'), PrincipleRecordSchema)
    await registry.upsert(principle('bp-one'))
    expect((await registry.list()).map((p) => p.id)).toEqual(['bp-one'])
    await expect(registry.upsert(principle('bp-one'))).rejects.toBeInstanceOf(RegistryConflictError)
    await registry.upsert(principle('bp-one', { version: 2 }))
    expect((await registry.get('bp-one'))?.version).toBe(2)
  })

  it('quarantines a corrupt file instead of overwriting it', async () => {
    const dir = await tempDir()
    const file = join(dir, 'principles.json')
    await writeFile(file, '{ not json', 'utf8')
    const registry = new ArtifactRegistry<PrincipleRecord>(file, PrincipleRecordSchema)
    expect(await registry.list()).toEqual([])
    await registry.upsert(principle('bp-fresh'))

    const quarantined = (await readdir(dir)).filter((name) => name.startsWith('principles.json.corrupt-'))
    expect(quarantined).toHaveLength(1)
    expect(await readFile(join(dir, quarantined[0]), 'utf8')).toBe('{ not json')

    const stored = JSON.parse(await readFile(file, 'utf8'))
    expect(stored.items.map((p: PrincipleRecord) => p.id)).toEqual(['bp-fresh'])
  })
})

describe('the review gate', () => {
  it('refuses approval without a named reviewer or rationale', async () => {
    const dir = await tempDir()
    const registry = new ArtifactRegistry<PrincipleRecord>(join(dir, 'principles.json'), PrincipleRecordSchema)
    await registry.upsert(principle('bp-gate'))
    await expect(approvePrinciple(registry, 'bp-gate', { reviewer: '', rationale: 'r', at: AT })).rejects.toBeInstanceOf(ReviewGateError)
    await expect(approvePrinciple(registry, 'bp-gate', { reviewer: 'me', rationale: ' ', at: AT })).rejects.toBeInstanceOf(ReviewGateError)
  })

  it('records the review in history and only promotes approved principles', async () => {
    const dir = await tempDir()
    const principles = new ArtifactRegistry<PrincipleRecord>(join(dir, 'principles.json'), PrincipleRecordSchema)
    const policies = new ArtifactRegistry<PolicyRecord>(join(dir, 'policies.json'), PolicyRecordSchema)
    await principles.upsert(principle('bp-review'))

    const policyInput = {
      principleId: 'bp-review',
      policyId: 'pol-review' as PolicyRecord['id'],
      scope: 'personal' as const,
      rule: 'behavioural' as const,
      decision: { reviewer: 'lead', rationale: 'evidence is moderate', at: AT },
    }
    await expect(promoteToPolicy(principles, policies, policyInput)).rejects.toBeInstanceOf(ReviewGateError)

    const approved = await approvePrinciple(principles, 'bp-review', { reviewer: 'lead', rationale: 'evidence is moderate', at: AT })
    expect(approved.reviewStatus).toBe('approved')
    expect(approved.history).toHaveLength(1)

    const policy = await promoteToPolicy(principles, policies, policyInput)
    expect(policy.principleIds).toEqual(['bp-review'])
    expect((await policies.list()).map((p) => p.id)).toEqual(['pol-review'])
  })

  it('refuses to resolve equal-precedence policy conflicts', () => {
    const base = {
      kind: 'policy' as const,
      version: 1,
      scope: 'global' as const,
      rule: 'behavioural' as const,
      precedence: 50,
      createdAt: AT,
      history: [],
    }
    const a = { ...base, id: 'pol-a', statement: 'a', reviewStatus: 'approved' as const }
    const b = { ...base, id: 'pol-b', statement: 'b', reviewStatus: 'approved' as const }
    expect(() => resolvePolicyConflict(a, b)).toThrow(ReviewGateError)
    expect(resolvePolicyConflict({ ...a, precedence: 60 }, b).id).toBe('pol-a')
  })
})

describe('progressive disclosure', () => {
  const principles = [
    principle('bp-weak', { strength: 'weak', reviewStatus: 'approved' }),
    principle('bp-strong', { strength: 'strong', reviewStatus: 'approved' }),
    principle('bp-work', { contexts: { modes: ['work'], capabilityFamilies: [] }, reviewStatus: 'approved' }),
    principle('bp-family', { contexts: { modes: [], capabilityFamilies: ['Manage'] }, reviewStatus: 'approved' }),
    principle('bp-candidate', { reviewStatus: 'candidate' }),
  ]

  it('selects only approved, mode-relevant principles, strongest first, capped', () => {
    const selected = selectPrinciples(principles, { mode: 'personal', maxItems: 2 })
    expect(selected.map((p) => p.id)).toEqual(['bp-strong', 'bp-family'])
  })

  it('filters by capability family and keeps general principles', () => {
    const selected = selectPrinciples(principles, { mode: 'personal', capabilityFamily: 'Manage' })
    expect(selected.map((p) => p.id)).toContain('bp-family')
    expect(selected.map((p) => p.id)).not.toContain('bp-work')
  })

  it('renders a character-capped hint with whole lines only', () => {
    const rendered = renderPrincipleContext([principle('bp-a'), principle('bp-b')], 40)
    expect(rendered.split('\n').length).toBe(1)
    expect(rendered.length).toBeLessThanOrEqual(40)
  })
})
