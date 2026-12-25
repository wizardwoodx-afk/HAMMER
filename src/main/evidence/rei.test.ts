import { describe, expect, it } from 'vitest'
import {
  CorpusRecordSchema,
  OperationalizationError,
  ResearchOperationalizationSchema,
  auditCorpus,
  featuresForResearch,
  toEvidenceDraft,
  validateOperationalization,
} from './index'
import type { CorpusRecord, ResearchOperationalization } from './index'

const corpusRow = (overrides: Partial<Record<keyof CorpusRecord, unknown>> = {}): CorpusRecord =>
  CorpusRecordSchema.parse({
    'Paper ID': 'P01',
    Mode: 'Personal',
    Discipline: 'Motivation',
    'Research Theme': 'Autonomy',
    'Paper Title': 'Self-determination theory',
    Authors: 'Richard M. Ryan; Edward L. Deci',
    Year: 2000,
    'Evidence Type': 'Theory',
    'Scope / Study Base': 'Integrative review',
    'Why Selected': 'Core framework',
    'Agent Behaviour / Use': 'Support autonomy',
    'Limits / Cautions': 'Theory is not a universal individual difference claim',
    Tier: 'S',
    DOI: '10.1037/0003-066X.55.1.68',
    'Source URL': 'https://doi.org/10.1037/0003-066X.55.1.68',
    'Access / Licence Note': 'DOI landing page',
    'Screening Status': 'Candidate screened',
    ...overrides,
  })

const operationalization = (overrides: Partial<ResearchOperationalization> = {}): ResearchOperationalization =>
  ResearchOperationalizationSchema.parse({
    kind: 'operationalization',
    researchId: 'ev-sdt-2000',
    paperId: 'P01',
    findings: [
      { id: 'find-autonomy-support', description: 'Autonomy support improves engagement', researchDesign: 'Meta-analysis' },
    ],
    mechanisms: [
      { id: 'mech-need-support', description: 'Satisfying autonomy, competence and relatedness needs', inputVariables: ['request'], outputVariables: ['behaviour'] },
    ],
    executableFeatures: [
      {
        id: 'feat-autonomy-hint',
        sourceFindingIds: ['find-autonomy-support'],
        capability: 'Offer choices instead of commands when the user is deciding',
        implementationType: 'decision-engine',
        validationTests: ['choosing a plan keeps the user in control'],
      },
    ],
    applicability: { personal: true, work: false, shared: true },
    evidenceQuality: { strength: 'moderate' },
    ...overrides,
  })

describe('corpus ingestion', () => {
  it('parses a workbook row and rejects an unknown mode', () => {
    expect(corpusRow()['Paper ID']).toBe('P01')
    expect(() => corpusRow({ Mode: 'Home' })).toThrow()
  })

  it('maps a row to a candidate draft without copying the tier into strength', () => {
    const draft = toEvidenceDraft(corpusRow())
    expect(draft.modes).toEqual(['personal'])
    expect(draft.authors).toEqual(['Richard M. Ryan', 'Edward L. Deci'])
    expect(draft.tier).toBe('S')
    expect(draft.strength).toBe('insufficient')
    expect(draft.reviewStatus).toBe('candidate')
    expect(draft.year).toBe(2000)
  })

  it('drops invalid DOIs and non-https URLs', () => {
    const draft = toEvidenceDraft(corpusRow({ DOI: 'not-a-doi', 'Source URL': 'http://insecure.example' }))
    expect(draft.doi).toBeNull()
    expect(draft.url).toBeNull()
  })

  it('audits counts, missing DOIs, duplicate DOIs and invalid years', () => {
    const audit = auditCorpus([
      corpusRow(),
      corpusRow({ 'Paper ID': 'W01', Mode: 'Work', Tier: 'A', DOI: '10.1037/0003-066X.55.1.68' }),
      corpusRow({ 'Paper ID': 'S01', Mode: 'Shared', Tier: 'B', DOI: '', Year: 'unknown' }),
    ])
    expect(audit.total).toBe(3)
    expect(audit.byMode).toEqual({ Personal: 1, Work: 1, Shared: 1 })
    expect(audit.missingDoi).toEqual(['S01'])
    expect(audit.duplicateDois).toEqual([{ doi: '10.1037/0003-066X.55.1.68', paperIds: ['P01', 'W01'] }])
    expect(audit.invalidYears).toEqual(['S01'])
  })
})

describe('operationalization', () => {
  it('parses a record and keeps traceability from feature to finding', () => {
    const record = operationalization()
    expect(record.executableFeatures[0].sourceFindingIds).toEqual(['find-autonomy-support'])
    expect(() => validateOperationalization(record, ['ev-sdt-2000'])).not.toThrow()
  })

  it('refuses a feature that cites an unknown finding', () => {
    const record = operationalization({
      executableFeatures: [
        {
          id: 'feat-x',
          sourceFindingIds: ['find-missing'],
          capability: 'x',
          implementationType: 'state-machine',
          validationTests: ['t'],
          requiredInputs: [],
          expectedOutputs: [],
          executionConditions: [],
          limitations: [],
        },
      ],
    })
    expect(() => validateOperationalization(record)).toThrow(OperationalizationError)
  })

  it('refuses duplicate ids across findings, mechanisms and features', () => {
    const record = operationalization({
      mechanisms: [{ id: 'mech-need-support', description: 'd', constructs: [], inputVariables: [], outputVariables: [], applicableConditions: [], knownModerators: [] }],
    })
    const duplicated = { ...record, findings: [...record.findings, { ...record.findings[0] }] }
    expect(() => validateOperationalization(duplicated)).toThrow(/Duplicate id/)
  })

  it('refuses knowledge-only features that declare execution conditions', () => {
    const record = operationalization({
      executableFeatures: [
        {
          id: 'feat-knowledge',
          sourceFindingIds: ['find-autonomy-support'],
          capability: 'cite the evidence',
          implementationType: 'knowledge-supported-mechanism',
          validationTests: ['summary cites the source'],
          requiredInputs: [],
          expectedOutputs: [],
          executionConditions: ['every turn'],
          limitations: [],
        },
      ],
    })
    expect(() => validateOperationalization(record)).toThrow(/knowledge-only/)
  })

  it('refuses a research id that is not in the evidence registry', () => {
    expect(() => validateOperationalization(operationalization(), ['ev-other'])).toThrow(/not in the evidence registry/)
  })

  it('lists the features affected when a paper is corrected', () => {
    const records = [operationalization(), operationalization({ findings: [{ id: 'find-b', description: 'b', researchDesign: 'RCT' }], executableFeatures: [] })]
    expect(featuresForResearch(records, 'ev-sdt-2000').map((feature) => feature.id)).toEqual(['feat-autonomy-hint'])
    expect(featuresForResearch(records, 'ev-unknown')).toEqual([])
  })
})
