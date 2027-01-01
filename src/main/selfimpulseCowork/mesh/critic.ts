/**
 * SelfImpulse Enterprise Critic & Verifier: Independent Output Verification.
 */

export interface CriticVerificationResult {
  passed: boolean
  criteriaResults: Array<{ criterion: string; satisfied: boolean; evidence?: string }>
  citationsVerified: boolean
  confidence: number
  rejectionReason?: string
}

export class SelfImpulseCriticVerifier {
  public verify(
    objective: string,
    successCriteria: string[],
    resultOutput: string,
    citations: string[] = []
  ): CriticVerificationResult {
    const lowerOutput = resultOutput.toLowerCase()
    const criteriaResults: Array<{ criterion: string; satisfied: boolean; evidence?: string }> = []

    for (const criterion of successCriteria) {
      const lowerCriterion = criterion.toLowerCase()
      const words = lowerCriterion.split(/\s+/).filter((w) => w.length > 3)
      const matches = words.filter((w) => lowerOutput.includes(w))
      const matchRatio = words.length > 0 ? matches.length / words.length : 1.0

      const satisfied = matchRatio >= 0.3
      criteriaResults.push({
        criterion,
        satisfied,
        evidence: satisfied ? `Output matches criteria keywords: ${matches.join(', ')}` : undefined
      })
    }

    const allSatisfied = criteriaResults.every((c) => c.satisfied)
    const citationsVerified = citations.length === 0 || citations.every((c) => c.length > 0)
    const confidence = allSatisfied && citationsVerified ? 0.95 : 0.4

    let rejectionReason: string | undefined
    if (!allSatisfied) {
      const failed = criteriaResults.filter((c) => !c.satisfied).map((c) => c.criterion)
      rejectionReason = `Critic rejected: Unsatisfied criteria: ${failed.join('; ')}`
    } else if (!citationsVerified) {
      rejectionReason = 'Critic rejected: Invalid or empty citations'
    }

    return {
      passed: allSatisfied && citationsVerified,
      criteriaResults,
      citationsVerified,
      confidence,
      rejectionReason
    }
  }
}
