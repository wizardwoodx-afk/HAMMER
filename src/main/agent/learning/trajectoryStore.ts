/**
 * Append-only trajectory store for SelfImpulse.
 *
 * Records prompts, reasoning traces, tool calls, and results per run,
 * supporting search, replay, and session forking.
 */

export type TrajectoryStepKind = 'prompt' | 'reasoning' | 'tool_call' | 'tool_result' | 'response' | 'error'

export interface TrajectoryStep {
  index: number
  kind: TrajectoryStepKind
  timestamp: string
  content: string
  toolName?: string
  metadata?: Record<string, unknown>
}

export interface TrajectoryRun {
  runId: string
  threadId: string
  createdAt: string
  steps: TrajectoryStep[]
}

export class TrajectoryStore {
  private readonly runs = new Map<string, TrajectoryRun>()

  append(runId: string, threadId: string, step: Omit<TrajectoryStep, 'index' | 'timestamp'>): TrajectoryStep {
    let run = this.runs.get(runId)
    if (!run) {
      run = { runId, threadId, createdAt: new Date().toISOString(), steps: [] }
      this.runs.set(runId, run)
    }
    const entry: TrajectoryStep = {
      ...step,
      index: run.steps.length,
      timestamp: new Date().toISOString()
    }
    run.steps.push(entry)
    return entry
  }

  get(runId: string): TrajectoryRun | undefined {
    return this.runs.get(runId)
  }

  fork(sourceRunId: string, newRunId: string, upToStepIndex: number): TrajectoryRun | null {
    const source = this.runs.get(sourceRunId)
    if (!source) return null
    const sliced = source.steps.slice(0, Math.max(0, upToStepIndex + 1)).map((s, idx) => ({
      ...s,
      index: idx
    }))
    const forked: TrajectoryRun = {
      runId: newRunId,
      threadId: source.threadId,
      createdAt: new Date().toISOString(),
      steps: sliced
    }
    this.runs.set(newRunId, forked)
    return forked
  }

  search(query: string, limit = 20): Array<{ runId: string; stepIndex: number; snippet: string }> {
    const q = query.toLowerCase()
    const hits: Array<{ runId: string; stepIndex: number; snippet: string }> = []
    for (const run of this.runs.values()) {
      for (const step of run.steps) {
        if (step.content.toLowerCase().includes(q) || step.toolName?.toLowerCase().includes(q)) {
          hits.push({ runId: run.runId, stepIndex: step.index, snippet: step.content.slice(0, 160) })
          if (hits.length >= limit) return hits
        }
      }
    }
    return hits
  }
}

export const trajectoryStore = new TrajectoryStore()
