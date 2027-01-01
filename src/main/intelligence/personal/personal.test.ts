import { describe, expect, it } from 'vitest'
import { CapabilityRegistry, CapabilityRegistryError } from '../registry'
import { ResearchOperationalizationSchema, featuresForResearch, validateOperationalization } from '../../evidence'
import { personalCapabilities, personalEvidenceIds, personalEvidenceRecords, personalOperationalizations } from './index'

const EXPECTED_DOIS: Readonly<Record<string, string>> = {
  'ev-p10-implementation-intentions': '10.1016/S0065-2601(06)38002-1',
  'ev-p14-effective-learning-techniques': '10.1111/j.1539-6053.2013.01007.x',
  'ev-p15-distributed-practice': '10.1111/j.1467-9280.2006.01684.x',
  'ev-p23-heuristics-and-biases': '10.1126/science.185.4157.1124',
  'ev-p24-financial-literacy': '10.1257/jel.52.1.5',
  'ev-p27-behaviour-change-wheel': '10.1186/1748-5908-6-42',
}

describe('Personal Intelligence subtree integrity', () => {
  it('carries six candidate evidence fixtures with real bibliographic metadata and honest strength', () => {
    expect(personalEvidenceIds).toEqual(Object.keys(EXPECTED_DOIS))
    for (const record of personalEvidenceRecords) {
      expect(record.kind).toBe('evidence')
      expect(record.source.doi).toBe(EXPECTED_DOIS[record.id])
      expect(record.source.url).toMatch(/^https:\/\//)
      expect(record.source.authors.length).toBeGreaterThan(0)
      expect(record.source.year).toBeGreaterThanOrEqual(1900)
      expect(record.source.licence.length).toBeGreaterThan(0)
      expect(record.reviewStatus).toBe('candidate')
      expect(['moderate', 'weak']).toContain(record.strength)
      expect(record.effectSizes).toEqual([])
    }
  })

  it('registers every capability once - no duplicate ids - with provenance to a known evidence record', () => {
    const registry = new CapabilityRegistry()
    for (const capability of personalCapabilities) registry.register(capability)

    expect(registry.list('personal')).toHaveLength(5)
    expect(registry.list('work')).toEqual([])
    expect(() => registry.register(personalCapabilities[0])).toThrow(CapabilityRegistryError)

    const provenance = registry.provenance()
    expect(provenance).toHaveLength(5)
    for (const entry of provenance) expect(personalEvidenceIds).toContain(entry.researchId)
  })

  it('declares non-empty validation tests, personal-only modes and no tool permissions', () => {
    for (const capability of personalCapabilities) {
      expect(capability.validationTests.length).toBeGreaterThan(0)
      expect(capability.modes).toEqual(['personal'])
      expect(capability).not.toHaveProperty('tools')
      expect(capability).not.toHaveProperty('allowedTools')
      expect(capability).not.toHaveProperty('permissions')
    }
  })

  it('validates every operationalization against the evidence registry', () => {
    expect(personalOperationalizations).toHaveLength(5)
    for (const record of personalOperationalizations) {
      expect(ResearchOperationalizationSchema.safeParse(record).success).toBe(true)
      expect(() => validateOperationalization(record, personalEvidenceIds)).not.toThrow()
    }
  })

  it('keeps feature ids, implementation types and research ids aligned with the executable capabilities', () => {
    const features = personalOperationalizations.flatMap((record) => record.executableFeatures)
    expect(features.map((feature) => feature.id).sort()).toEqual(personalCapabilities.map((capability) => capability.id).sort())

    for (const capability of personalCapabilities) {
      const feature = features.find((entry) => entry.id === capability.id)
      expect(feature).toBeDefined()
      expect(feature?.implementationType).toBe(capability.implementationType)
      const record = personalOperationalizations.find((entry) => entry.executableFeatures.some((f) => f.id === capability.id))
      expect(record?.researchId).toBe(capability.researchId)
    }

    expect(Object.fromEntries(personalCapabilities.map((capability) => [capability.id, capability.implementationType]))).toEqual({
      'feat-if-then-plan': 'state-machine',
      'feat-spaced-review': 'deterministic-algorithm',
      'feat-decision-bias-check': 'decision-engine',
      'feat-compound-interest': 'deterministic-algorithm',
      'feat-com-diagnosis': 'decision-engine',
    })
  })

  it('answers which capability a corrected paper affects', () => {
    expect(featuresForResearch(personalOperationalizations, 'ev-p10-implementation-intentions').map((feature) => feature.id)).toEqual(['feat-if-then-plan'])
    expect(featuresForResearch(personalOperationalizations, 'ev-p15-distributed-practice').map((feature) => feature.id)).toEqual(['feat-spaced-review'])
    expect(featuresForResearch(personalOperationalizations, 'ev-unknown')).toEqual([])
  })

  it('selects a capability only when its execution condition appears', () => {
    const registry = new CapabilityRegistry()
    for (const capability of personalCapabilities) registry.register(capability)
    const base = { mode: 'personal' as const, now: 1_700_000_000_000 }
    expect(registry.select({ ...base, requestText: 'build me a spaced repetition review schedule' }).map((capability) => capability.id)).toEqual(['feat-spaced-review'])
    expect(registry.select({ ...base, requestText: 'summarize this file' })).toEqual([])
  })
})
