/**
 * Personal Intelligence evidence fixtures.
 *
 * Each JSON fixture is one corpus paper with its real bibliographic metadata.
 * They are parsed by EvidenceRecordSchema at module load, so a malformed or
 * incomplete fixture fails loudly instead of reaching a capability.
 *
 * Every record is `candidate` and none is stronger than `moderate`: a corpus
 * selection tier is a priority, not an assessment, and no reviewer has signed
 * any of these off yet.
 */
import { EvidenceRecordSchema } from '../../evidence'
import type { EvidenceRecord } from '../../evidence'
import p10 from './evidence/ev-p10-implementation-intentions.json'
import p14 from './evidence/ev-p14-effective-learning-techniques.json'
import p15 from './evidence/ev-p15-distributed-practice.json'
import p23 from './evidence/ev-p23-heuristics-and-biases.json'
import p24 from './evidence/ev-p24-financial-literacy.json'
import p27 from './evidence/ev-p27-behaviour-change-wheel.json'

export const personalEvidenceRecords: EvidenceRecord[] = [p10, p14, p15, p23, p24, p27].map((fixture) =>
  EvidenceRecordSchema.parse(fixture),
)

export const personalEvidenceIds: string[] = personalEvidenceRecords.map((record) => record.id)

export const personalEvidenceById: ReadonlyMap<string, EvidenceRecord> = new Map(
  personalEvidenceRecords.map((record) => [record.id, record]),
)
