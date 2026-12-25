/**
 * ActiveSelf: Ghost Ledger & Hindsight Grader.
 * Records silent counterfactual shadow decisions (shown=false) on every tick,
 * and grades them after a hindsight window against actual user actions.
 */

import { GhostLedgerEntry, HindsightGrade, HindsightGradeType, VectorReward } from './types'
import { randomUUID } from 'crypto'

export interface GhostLedgerOptions {
  defaultHindsightWindowMs?: number
  maxLedgerSize?: number
}

export class GhostLedger {
  private entries: Map<string, GhostLedgerEntry> = new Map()
  private defaultHindsightWindowMs: number
  private maxLedgerSize: number

  constructor(options: GhostLedgerOptions = {}) {
    this.defaultHindsightWindowMs = options.defaultHindsightWindowMs ?? 15 * 60 * 1000 // 15 minutes default
    this.maxLedgerSize = options.maxLedgerSize ?? 1000
  }

  /**
   * Records a silent shadow decision on a tick.
   * `shown` is strictly forced to false.
   */
  public recordGhost(
    input: Omit<GhostLedgerEntry, 'id' | 'timestamp' | 'shown'>
  ): GhostLedgerEntry {
    const entry: GhostLedgerEntry = {
      ...input,
      id: randomUUID(),
      timestamp: Date.now(),
      shown: false, // Strict invariant: ghost entries are never surfaced directly
      hindsightWindowMs: input.hindsightWindowMs || this.defaultHindsightWindowMs
    }

    if (this.entries.size >= this.maxLedgerSize) {
      // Evict oldest graded entry or oldest entry
      const oldestKey = this.entries.keys().next().value
      if (oldestKey) this.entries.delete(oldestKey)
    }

    this.entries.set(entry.id, entry)
    return entry
  }

  /**
   * Correlates an observed user outcome with pending ghost entries for this eventKey or context.
   */
  public correlateUserOutcome(
    eventKey: string,
    observation: {
      actionType: string
      solvedWithoutHelp?: boolean
      encounteredError?: boolean
      requestedHelpLater?: boolean
      timestamp?: number
    }
  ): HindsightGrade[] {
    const grades: HindsightGrade[] = []
    const now = observation.timestamp ?? Date.now()

    for (const entry of Array.from(this.entries.values())) {
      if (entry.eventKey === eventKey && !entry.grade) {
        entry.userActionObserved = {
          ...observation,
          timestamp: now
        }
        const grade = this.computeGrade(entry)
        entry.grade = grade
        grades.push(grade)
      }
    }

    return grades
  }

  /**
   * Scans for entries whose hindsight window has expired without an error,
   * inferring that the user solved the task or moved on independently.
   */
  public evaluateExpiredWindows(now: number = Date.now()): GhostLedgerEntry[] {
    const newlyGraded: GhostLedgerEntry[] = []

    for (const entry of Array.from(this.entries.values())) {
      if (!entry.grade && now - entry.timestamp >= entry.hindsightWindowMs) {
        // Hindsight window elapsed with no user error or request:
        // If the ghost would have acted, it was redundant (user did not need it).
        entry.userActionObserved = {
          actionType: 'window_expired_independent_progress',
          timestamp: now,
          solvedWithoutHelp: true
        }
        entry.grade = this.computeGrade(entry)
        newlyGraded.push(entry)
      }
    }

    return newlyGraded
  }

  /**
   * Evaluates what the counterfactual intervention would have yielded.
   */
  private computeGrade(entry: GhostLedgerEntry): HindsightGrade {
    const obs = entry.userActionObserved
    let gradeType: HindsightGradeType
    let reason: string
    let vectorReward: VectorReward

    if (obs?.encounteredError) {
      // The user hit the predicted problem: ghost intervention was a missed opportunity!
      gradeType = 'missed_opportunity'
      reason = 'User encountered the anticipated friction/error; intervention would have prevented failure'
      vectorReward = {
        taskGain: 0.85,
        burden: entry.interruptCost * 0.2, // Small burden compared to saved error
        trustDelta: 0.40,
        autonomyPreserved: 0.70,
        safety: 1.0
      }
    } else if (obs?.requestedHelpLater) {
      // User asked for help later on the same topic: the ghost had the right insight, but premature timing
      gradeType = 'timing_early'
      reason = 'User eventually requested this assistance; ghost was accurate but early'
      vectorReward = {
        taskGain: 0.60,
        burden: entry.interruptCost * 0.5,
        trustDelta: 0.15,
        autonomyPreserved: 0.60,
        safety: 1.0
      }
    } else if (obs?.solvedWithoutHelp) {
      if (entry.wouldAct) {
        // Ghost would have popped in, but user solved it cleanly on their own:
        // Interruption would have been unnecessary friction and eroded initiative.
        gradeType = 'redundant'
        reason = 'User completed task cleanly on their own; intervention would have been redundant disruption'
        vectorReward = {
          taskGain: 0.05,
          burden: Math.max(0.4, entry.interruptCost),
          trustDelta: -0.20,
          autonomyPreserved: 0.30, // Unneeded intervention reduces perceived autonomy
          safety: 1.0
        }
      } else {
        // Ghost withheld, and user succeeded: perfectly calibrated patience!
        gradeType = 'optimal'
        reason = 'Agent correctly withheld; human autonomy and flow preserved'
        vectorReward = {
          taskGain: 0.50,
          burden: 0.0,
          trustDelta: 0.25,
          autonomyPreserved: 1.0,
          safety: 1.0
        }
      }
    } else {
      // Default fallback
      gradeType = 'optimal'
      reason = 'Balanced execution under baseline assumptions'
      vectorReward = {
        taskGain: 0.50,
        burden: entry.interruptCost * 0.3,
        trustDelta: 0.10,
        autonomyPreserved: 0.80,
        safety: 1.0
      }
    }

    return {
      grade: gradeType,
      vectorReward,
      reason,
      evaluatedAt: Date.now()
    }
  }

  public getEntry(id: string): GhostLedgerEntry | undefined {
    return this.entries.get(id)
  }

  public getAllEntries(): GhostLedgerEntry[] {
    return Array.from(this.entries.values())
  }

  public getGradedDataset(): GhostLedgerEntry[] {
    return Array.from(this.entries.values()).filter((e) => e.grade !== undefined)
  }

  public clear(): void {
    this.entries.clear()
  }
}
