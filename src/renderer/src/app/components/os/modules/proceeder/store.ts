/**
 * Proceeder session store.
 *
 * The module unmounts whenever the operator switches modules, but a run is
 * long-lived main-process work: this store keeps the last run's state, step
 * tape, and outcome so coming back to the module shows the truth instead of
 * a blank panel. Nothing here is persisted, and nothing here is secret:
 * step details are the engine's already-redacted labels.
 */
import { create } from 'zustand'
import type { ProceedMode, ProceedRunResult, ProceedRunState } from '@shared/proceeder/core'
import type { StepLogEntry } from './StepLog'

export interface ProceederSessionState {
  mode: ProceedMode
  runState: ProceedRunState
  steps: StepLogEntry[]
  lastResult: ProceedRunResult | null
  error: string | null
  setMode: (mode: ProceedMode) => void
  setRunState: (state: ProceedRunState) => void
  setSteps: (steps: StepLogEntry[]) => void
  upsertStep: (step: StepLogEntry) => void
  clearSteps: () => void
  applyResult: (result: ProceedRunResult) => void
  setError: (error: string | null) => void
}

/** Map an engine run result onto the tape rows StepLog renders. */
export function stepsFromResult(result: ProceedRunResult): StepLogEntry[] {
  return result.steps.map((step) => ({
    index: step.index,
    label: step.label,
    outcome: step.outcome,
    ...(step.detail !== undefined ? { detail: step.detail } : {}),
    at: step.at
  }))
}

export const useProceederStore = create<ProceederSessionState>((set) => ({
  mode: 'dry-run',
  runState: 'idle',
  steps: [],
  lastResult: null,
  error: null,
  setMode: (mode) => set({ mode }),
  setRunState: (runState) => set({ runState }),
  setSteps: (steps) => set({ steps }),
  upsertStep: (step) =>
    set((state) => {
      const idx = state.steps.findIndex((entry) => entry.index === step.index)
      if (idx === -1) {
        return { steps: [...state.steps, step].sort((a, b) => a.index - b.index) }
      }
      const next = [...state.steps]
      next[idx] = { ...next[idx], ...step }
      return { steps: next }
    }),
  clearSteps: () => set({ steps: [] }),
  applyResult: (result) =>
    set({
      lastResult: result,
      steps: stepsFromResult(result),
      runState: result.ok ? 'done' : result.error?.startsWith('Stopped') ? 'idle' : 'error',
      error: result.ok ? null : (result.error ?? result.summary)
    }),
  setError: (error) => set({ error })
}))
