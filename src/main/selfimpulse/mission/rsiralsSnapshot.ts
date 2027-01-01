import type { RsiralsSnapshot } from '../../../shared/rsirals'
import { loadLessons, type Lesson } from './lessons'
import { loadLearningReceipts } from './learningReceipt'
import { adoptedVersion, loadImprovement } from './selfImprove'
import { loadExperimentRuns, RSIRALS_ACCEPTANCE_RULE } from './selfEvolveRuntime'
import { loadSkills } from './skillEvolution'
import { RsiralsEngine } from '../rsirals/rsiralsEngine'
import { RSIRALS_PROPRIETARY_MANIFEST } from '../rsirals/proprietary'
import { learnedPanelSync } from '../rsirals/evolve/evolutionStore'

/**
 * A lesson whose evidence is not a list cannot be attributed to anything, so it
 * is skipped. One damaged row must never take down the whole Learning snapshot.
 */
function isRenderableLesson(lesson: Lesson): boolean {
  return Array.isArray(lesson.evidence)
}

/** Read-only product view over the actual stores used by mission execution. */
export function rsiralsSnapshot(): RsiralsSnapshot {
  const improvement = loadImprovement()
  const adopted = adoptedVersion(improvement)
  const candidate = improvement.versions.find((version) => version.status === 'candidate') ?? null
  const skills = loadSkills()
  const octa = RsiralsEngine.getInstance().getOctaStatus()
  return {
    mode: 'non-parametric-runtime-learning',
    proprietary: {
      version: RSIRALS_PROPRIETARY_MANIFEST.version,
      license: RSIRALS_PROPRIETARY_MANIFEST.license,
      classification: RSIRALS_PROPRIETARY_MANIFEST.classification,
      securityFingerprint: RSIRALS_PROPRIETARY_MANIFEST.securityFingerprint
    },
    octa,
    adopted: adopted
      ? {
          id: adopted.id,
          gen: adopted.gen,
          score: adopted.score,
          evaluatedOn: adopted.evaluatedOn,
          note: adopted.note,
          params: { ...adopted.params }
        }
      : null,
    candidate: candidate
      ? {
          id: candidate.id,
          gen: candidate.gen,
          score: candidate.score,
          evaluatedOn: candidate.evaluatedOn,
          note: candidate.note
        }
      : null,
    runs: loadExperimentRuns()
      .slice(-16)
      .reverse()
      .map((run) => ({
        strategyId: run.strategyId,
        verified: run.verified,
        simulated: run.simulated,
        heldOut: run.heldOut === true,
        evidenceLeak: run.evidenceLeak === true,
        costUsd: run.costUsd ?? null,
        policyTokens: run.policyTokens ?? null
      })),
    lessons: loadLessons()
      .filter(isRenderableLesson)
      .sort(
        (left, right) =>
          (right.utilityCount ?? 0) - (left.utilityCount ?? 0) || right.strength - left.strength
      )
      .slice(0, 8)
      .map((lesson) => ({
        id: lesson.id,
        kind: lesson.kind,
        text: lesson.text,
        strength: lesson.strength,
        utility: lesson.utility ?? 0.5,
        utilityCount: lesson.utilityCount ?? 0,
        retrievalCount: lesson.retrievalCount ?? 0,
        evidence: [...lesson.evidence]
      })),
    skills: {
      proposed: skills.filter((skill) => skill.status === 'proposed').length,
      approved: skills.filter((skill) => skill.status === 'approved').length,
      discarded: skills.filter((skill) => skill.status === 'discarded').length
    },
    learned: learnedPanelSync(),
    receipts: loadLearningReceipts()
      .slice(-10)
      .reverse()
      .map((receipt) => ({
        id: receipt.id,
        at: receipt.at,
        missionId: receipt.missionId,
        strategyChange: receipt.strategyChange,
        evidenceDigest: receipt.evidenceDigest,
        signed: Boolean(receipt.signature),
        memoryCredit: receipt.memoryCredit ?? null,
        evaluation: receipt.evaluation ?? null
      })),
    acceptanceRule: RSIRALS_ACCEPTANCE_RULE,
    boundaries: [
      'Learns harness strategies, organizational memory, and human-approved skills from measured mission outcomes.',
      'Does not train model weights, rewrite SelfImpulse source, or bypass approval and verification gates.',
      'Simulated and contaminated runs are retained as evidence context but excluded from performance posteriors.',
      'Held-out transfer checks reduce selection overfitting; they do not turn small samples into a guarantee of future performance.',
      'Self-evolution only turns its own bounded knobs: every learned item is shown as a plain list you can switch off, a learning wave that breaks a golden safety decision is reverted automatically, and the last wave can always be undone.'
    ]
  }
}
