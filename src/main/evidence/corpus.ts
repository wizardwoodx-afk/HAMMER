/**
 * Research corpus ingestion.
 *
 * Parses the SelfImpulse research workbook export (one record per selected
 * paper) into candidate evidence drafts. Two deliberate rules:
 *
 * - A workbook tier (S/A/B) is a *selection priority*, not an evidence
 *   strength. It is preserved as a note and never copied into `strength`.
 * - Imported records are `candidate`, never approved. Bibliographic metadata
 *   and the "agent behaviour / use" column are author suggestions, not
 *   findings; they are kept as summaries and limitations until a reviewer
 *   operationalizes them.
 */
import { z } from 'zod'

/** The workbook columns exactly as exported. */
export const CorpusRecordSchema = z.object({
  'Paper ID': z.string().regex(/^[PWSG]?\d{1,3}$/),
  Mode: z.enum(['Personal', 'Work', 'Shared']),
  Discipline: z.string(),
  'Research Theme': z.string(),
  'Paper Title': z.string().min(1),
  Authors: z.string(),
  Year: z.union([z.number().int(), z.string()]),
  'Evidence Type': z.string(),
  'Scope / Study Base': z.string(),
  'Why Selected': z.string(),
  'Agent Behaviour / Use': z.string(),
  'Limits / Cautions': z.string(),
  Tier: z.enum(['S', 'A', 'B']),
  DOI: z.string(),
  'Source URL': z.string(),
  'Access / Licence Note': z.string(),
  'Screening Status': z.string(),
})
export type CorpusRecord = z.infer<typeof CorpusRecordSchema>

export interface EvidenceDraft {
  paperId: string
  modes: Array<'personal' | 'work' | 'shared'>
  title: string
  authors: string[]
  year: number | null
  doi: string | null
  url: string | null
  licenceNote: string
  evidenceType: string
  scope: string
  /** Author-suggested agent use - labelled as a suggestion, never as a finding. */
  suggestedUse: string
  limitations: string[]
  tier: 'S' | 'A' | 'B'
  screeningStatus: string
  /** Always 'insufficient' on import: strength needs a real assessment. */
  strength: 'insufficient'
  reviewStatus: 'candidate'
}

const MODE_MAP: Record<CorpusRecord['Mode'], EvidenceDraft['modes'][number]> = {
  Personal: 'personal',
  Work: 'work',
  Shared: 'shared',
}

function parseYear(value: CorpusRecord['Year']): number | null {
  const year = typeof value === 'number' ? value : Number.parseInt(value, 10)
  return Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : null
}

export function toEvidenceDraft(record: CorpusRecord): EvidenceDraft {
  const doi = record.DOI.trim()
  const url = record['Source URL'].trim()
  return {
    paperId: record['Paper ID'],
    modes: [MODE_MAP[record.Mode]],
    title: record['Paper Title'].trim(),
    authors: record.Authors.split(';').map((author) => author.trim()).filter(Boolean),
    year: parseYear(record.Year),
    doi: /^10\.\d{4,9}\//.test(doi) ? doi : null,
    url: /^https:\/\//.test(url) ? url : null,
    licenceNote: record['Access / Licence Note'],
    evidenceType: record['Evidence Type'],
    scope: record['Scope / Study Base'],
    suggestedUse: record['Agent Behaviour / Use'],
    limitations: record['Limits / Cautions'] ? [record['Limits / Cautions']] : [],
    tier: record.Tier,
    screeningStatus: record['Screening Status'],
    strength: 'insufficient',
    reviewStatus: 'candidate',
  }
}

export interface CorpusAudit {
  total: number
  byMode: Record<string, number>
  byTier: Record<string, number>
  missingDoi: string[]
  duplicateDois: Array<{ doi: string; paperIds: string[] }>
  invalidYears: string[]
}

/** Integrity checks over an exported corpus before anything is operationalized. */
export function auditCorpus(records: readonly CorpusRecord[]): CorpusAudit {
  const byMode: Record<string, number> = {}
  const byTier: Record<string, number> = {}
  const missingDoi: string[] = []
  const invalidYears: string[] = []
  const byDoi = new Map<string, string[]>()

  for (const record of records) {
    byMode[record.Mode] = (byMode[record.Mode] ?? 0) + 1
    byTier[record.Tier] = (byTier[record.Tier] ?? 0) + 1
    const doi = record.DOI.trim()
    if (!/^10\.\d{4,9}\//.test(doi)) missingDoi.push(record['Paper ID'])
    else byDoi.set(doi, [...(byDoi.get(doi) ?? []), record['Paper ID']])
    if (parseYear(record.Year) === null) invalidYears.push(record['Paper ID'])
  }

  const duplicateDois = [...byDoi.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([doi, paperIds]) => ({ doi, paperIds }))

  return { total: records.length, byMode, byTier, missingDoi, duplicateDois, invalidYears }
}
