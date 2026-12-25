import { describe, expect, it } from 'vitest'
import { EvidenceRecordSchema } from '../../evidence/types'
import { validateOperationalization } from '../../evidence/operationalization'
import { CapabilityRegistry } from '../registry'
import {
  capabilitiesForProfile,
  workCapabilities,
  workCapabilityProfiles,
  workOperationalizations
} from './index'

import b08 from './evidence/ev-scientific-entrepreneurial-decision-making.json'
import h02 from './evidence/ev-personnel-selection-validity.json'
import s04 from './evidence/ev-psychological-safety-meta-analysis.json'
import d01 from './evidence/ev-intuitive-expertise-conditions.json'
import o03 from './evidence/ev-working-capital-profitability.json'

const fixtures = [b08, h02, s04, d01, o03]

describe('work evidence fixtures', () => {
  it('are valid candidate EvidenceRecords with real corpus metadata', () => {
    const records = fixtures.map((fixture) => EvidenceRecordSchema.parse(fixture))
    expect(new Set(records.map((record) => record.id)).size).toBe(fixtures.length)
    for (const record of records) {
      expect(record.kind).toBe('evidence')
      expect(record.reviewStatus).toBe('candidate')
      expect(record.source.licence).toBe('Publisher/DOI landing page; verify full-text licence')
      expect(record.source.doi).toMatch(/^10\.\d{4,9}\//)
      expect(record.source.url).toMatch(/^https:\/\//)
      expect(record.limitations.length).toBeGreaterThan(0)
    }
    const byId = new Map(records.map((record) => [record.id, record]))
    expect(byId.get('ev-scientific-entrepreneurial-decision-making')?.source.year).toBe(2020)
    expect(byId.get('ev-personnel-selection-validity')?.source.year).toBe(2022)
    expect(byId.get('ev-psychological-safety-meta-analysis')?.source.year).toBe(2017)
    expect(byId.get('ev-intuitive-expertise-conditions')?.source.year).toBe(2009)
    expect(byId.get('ev-working-capital-profitability')?.source.year).toBe(2017)
  })
})

describe('work operationalizations', () => {
  it('validate against the evidence registry with unique ids and research ids', () => {
    const evidenceIds = fixtures.map((fixture) => EvidenceRecordSchema.parse(fixture).id)
    expect(new Set(workOperationalizations.map((record) => record.researchId)).size).toBe(workOperationalizations.length)
    for (const record of workOperationalizations) {
      expect(() => validateOperationalization(record, evidenceIds)).not.toThrow()
      expect(record.executableFeatures.length).toBeGreaterThan(0)
      for (const feature of record.executableFeatures) {
        expect(feature.validationTests.length).toBeGreaterThan(0)
        expect(feature.sourceFindingIds.length).toBeGreaterThan(0)
      }
    }
  })
})

describe('work capabilities', () => {
  it('register in a local CapabilityRegistry with unique ids and ev-* provenance', () => {
    const registry = new CapabilityRegistry()
    for (const capability of workCapabilities) registry.register(capability)
    const provenance = registry.provenance()
    expect(provenance).toHaveLength(workCapabilities.length)
    expect(new Set(provenance.map((entry) => entry.capabilityId)).size).toBe(workCapabilities.length)
    for (const entry of provenance) {
      expect(entry.researchId).toMatch(/^ev-[a-z0-9][a-z0-9-]*$/)
      expect(registry.get(entry.capabilityId)?.validationTests.length).toBeGreaterThan(0)
      expect(registry.get(entry.capabilityId)?.modes.length).toBeGreaterThan(0)
    }
  })

  it('trace every capability to an operationalization feature with matching provenance and type', () => {
    const capabilitiesById = new Map(workCapabilities.map((capability) => [capability.id, capability]))
    const featureIds = new Set(workOperationalizations.flatMap((record) => record.executableFeatures.map((feature) => feature.id)))
    for (const record of workOperationalizations) {
      for (const feature of record.executableFeatures) {
        const capability = capabilitiesById.get(feature.id)
        expect(capability).toBeDefined()
        expect(capability?.researchId).toBe(record.researchId)
        expect(capability?.implementationType).toBe(feature.implementationType)
      }
    }
    for (const capability of workCapabilities) expect(featureIds.has(capability.id)).toBe(true)
  })

  it('serves both work profiles', () => {
    expect(capabilitiesForProfile('business_operator').length).toBeGreaterThan(0)
    expect(capabilitiesForProfile('professional_coworker').length).toBeGreaterThan(0)
    for (const capability of workCapabilities) {
      expect(Object.keys(workCapabilityProfiles)).toContain(capability.id)
    }
  })

  it('offers a capability only when its execution condition appears in the request', () => {
    const registry = new CapabilityRegistry()
    for (const capability of workCapabilities) registry.register(capability)
    const selected = registry.select({ mode: 'work', requestText: 'Help me test a pricing hypothesis', now: 1 })
    expect(selected.map((capability) => capability.id)).toContain('feat-hypothesis-experiment')
    expect(registry.select({ mode: 'work', requestText: 'Tell me a joke', now: 1 })).toEqual([])
  })
})
