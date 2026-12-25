/**
 * SelfImpulse Bounded Multi-Role Deliberation Engine.
 *
 * Runs parallel, isolated read-only checks across the three sanctioned roles
 * (`research`, `verify`, `analyze`) with strict inherited authority ceilings
 * and synthesizes a unified, low-hallucination consensus.
 */

export type CouncilRole = 'research' | 'verify' | 'analyze'

export interface CouncilTask {
  role: CouncilRole
  objective: string
  maxTokens: number
  timeoutMs: number
}

export interface CouncilFinding {
  role: CouncilRole
  summary: string
  confidence: number // 0..1
  sources: string[]
  contradictions: string[]
}

export interface CouncilSynthesis {
  consensus: string
  confidence: number
  allSources: string[]
  unresolvedContradictions: string[]
  findings: CouncilFinding[]
}

export function buildCouncilPlan(objective: string): CouncilTask[] {
  const clean = objective.trim()
  return [
    {
      role: 'research',
      objective: `Gather primary facts and sources for: ${clean}`,
      maxTokens: 4000,
      timeoutMs: 20_000
    },
    {
      role: 'analyze',
      objective: `Evaluate structure, dependencies, and tradeoffs for: ${clean}`,
      maxTokens: 4000,
      timeoutMs: 20_000
    },
    {
      role: 'verify',
      objective: `Challenge assumptions and identify edge cases or contradictions for: ${clean}`,
      maxTokens: 3000,
      timeoutMs: 20_000
    }
  ]
}

export async function runBoundedCouncil(
  tasks: CouncilTask[],
  executor: (task: CouncilTask) => Promise<CouncilFinding>,
  concurrencyLimit = 3
): Promise<CouncilSynthesis> {
  const queue = [...tasks]
  const findings: CouncilFinding[] = []
  const workers = Array.from(
    { length: Math.min(concurrencyLimit, queue.length) },
    async () => {
      while (queue.length > 0) {
        const next = queue.shift()
        if (!next) break
        const finding = await executor(next)
        findings.push(finding)
      }
    }
  )
  await Promise.all(workers)

  const allSources = [...new Set(findings.flatMap((f) => f.sources))]
  const unresolvedContradictions = [
    ...new Set(findings.flatMap((f) => f.contradictions))
  ]
  const avgConfidence =
    findings.length > 0
      ? Number(
          (
            findings.reduce((sum, f) => sum + f.confidence, 0) /
            findings.length
          ).toFixed(2)
        )
      : 0

  const consensus = findings
    .map((f) => `[${f.role}] ${f.summary}`)
    .join('\n')

  return {
    consensus,
    confidence: avgConfidence,
    allSources,
    unresolvedContradictions,
    findings
  }
}
