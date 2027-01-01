/**
 * Self-improving trajectory evaluator and automatic lesson extractor.
 *
 * Records run outcomes, tool-call efficiency, and user corrections, then
 * distills reusable lessons for future turns without external dependencies.
 */

export interface TrajectoryOutcome {
  runId: string
  taskKind: string
  succeeded: boolean
  toolCalls: number
  retries: number
  durationMs: number
  userCorrection?: string
  summary: string
  timestamp: string
}

export interface LearnedLesson {
  id: string
  taskKind: string
  pattern: string
  guidance: string
  confidence: number
  occurrences: number
  updatedAt: string
}

export class SelfImprovingEngine {
  private readonly outcomes: TrajectoryOutcome[] = []
  private readonly lessons = new Map<string, LearnedLesson>()
  private readonly maxOutcomes: number

  constructor(maxOutcomes = 500) {
    this.maxOutcomes = maxOutcomes
  }

  recordOutcome(outcome: TrajectoryOutcome): LearnedLesson | null {
    this.outcomes.push(outcome)
    if (this.outcomes.length > this.maxOutcomes) {
      this.outcomes.shift()
    }

    if (outcome.userCorrection && outcome.userCorrection.trim().length > 0) {
      const key = `${outcome.taskKind}:correction:${outcome.userCorrection.slice(0, 48).toLowerCase()}`
      const existing = this.lessons.get(key)
      const lesson: LearnedLesson = existing
        ? {
            ...existing,
            occurrences: existing.occurrences + 1,
            confidence: Math.min(1, existing.confidence + 0.1),
            updatedAt: outcome.timestamp
          }
        : {
            id: key,
            taskKind: outcome.taskKind,
            pattern: `User correction on ${outcome.taskKind}`,
            guidance: outcome.userCorrection.trim(),
            confidence: 0.75,
            occurrences: 1,
            updatedAt: outcome.timestamp
          }
      this.lessons.set(key, lesson)
      return lesson
    }

    if (!outcome.succeeded && outcome.retries >= 2) {
      const key = `${outcome.taskKind}:retry-failure`
      const existing = this.lessons.get(key)
      const lesson: LearnedLesson = existing
        ? {
            ...existing,
            occurrences: existing.occurrences + 1,
            confidence: Math.min(1, existing.confidence + 0.08),
            updatedAt: outcome.timestamp
          }
        : {
            id: key,
            taskKind: outcome.taskKind,
            pattern: `Repeated retries (${outcome.retries}) without success`,
            guidance: `Verify preconditions early for ${outcome.taskKind}: ${outcome.summary}`,
            confidence: 0.65,
            occurrences: 1,
            updatedAt: outcome.timestamp
          }
      this.lessons.set(key, lesson)
      return lesson
    }

    return null
  }

  getLessonsForTask(taskKind: string, limit = 5): LearnedLesson[] {
    return Array.from(this.lessons.values())
      .filter((l) => l.taskKind === taskKind || l.confidence >= 0.8)
      .sort((a, b) => b.confidence * b.occurrences - a.confidence * a.occurrences)
      .slice(0, limit)
  }

  getStats(): { totalOutcomes: number; successRate: number; lessonCount: number } {
    const total = this.outcomes.length
    const successes = this.outcomes.filter((o) => o.succeeded).length
    return {
      totalOutcomes: total,
      successRate: total === 0 ? 1 : successes / total,
      lessonCount: this.lessons.size
    }
  }
}

export const selfImprovingEngine = new SelfImprovingEngine()
