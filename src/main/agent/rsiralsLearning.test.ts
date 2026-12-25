import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RsiralsEngine } from '../selfimpulse/rsirals/rsiralsEngine'
import type { OutcomeSignal } from '../selfimpulse/rsirals/evolve/types'
import { recordAnswerVerdict, recordRewindLearning } from './rsiralsLearning'
import type { StepRecord, Task } from '@shared/types'

const observed: OutcomeSignal[] = []

function step(tool: string, messageId: string): StepRecord {
  return {
    id: `step_${tool}`,
    tool,
    title: tool,
    status: 'ok',
    messageId,
    startedAt: '2026-11-05T00:00:00.000Z'
  }
}

function task(steps: StepRecord[]): Task {
  return { id: 'task_1', steps } as unknown as Task
}

beforeEach(() => {
  observed.length = 0
  vi.spyOn(RsiralsEngine.prototype, 'observeOutcome').mockImplementation((signal: OutcomeSignal) => {
    observed.push(signal)
  })
})

describe('the RSIRALS verdict seams', () => {
  it('records an accept against the capability that produced the answer, not the person’s words', () => {
    const steps = [step('web_search', 'msg_a'), step('create_spreadsheet', 'msg_a')]
    recordAnswerVerdict(task(steps), 'msg_a', 'up')

    expect(observed).toHaveLength(1)
    expect(observed[0].kind).toBe('user-accept')
    expect(observed[0].episodeId).toBe('task_1')
    expect(observed[0].subject).toBe('tools:create_spreadsheet,web_search')
  })

  it('records a reject with the reason as evidence, truncated', () => {
    const long = 'x'.repeat(400)
    recordAnswerVerdict(task([step('run_command', 'msg_b')]), 'msg_b', 'down', long)

    expect(observed[0].kind).toBe('user-reject')
    expect(observed[0].subject).toBe('tools:run_command')
    expect(observed[0].evidence).toContain('rejected')
    expect(observed[0].evidence.length).toBeLessThanOrEqual('the person rejected this answer: '.length + 200)
  })

  it('names the answer-only bucket when no tool ran', () => {
    recordAnswerVerdict(task([]), 'msg_c', 'up')
    expect(observed[0].subject).toBe('answer:no-tools')
  })

  it('records a rewind against the work that was put back', () => {
    recordRewindLearning(task([step('edit_file', 'msg_d')]), [step('edit_file', 'msg_d')])

    expect(observed[0].kind).toBe('user-undo')
    expect(observed[0].subject).toBe('tools:edit_file')
    expect(observed[0].evidence).toContain('1 step(s)')
  })

  it('never lets a learning failure reach the user’s vote', () => {
    vi.mocked(RsiralsEngine.prototype.observeOutcome).mockImplementation(() => {
      throw new Error('substrate down')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(() => recordAnswerVerdict(task([]), 'msg_e', 'up')).not.toThrow()
    expect(warn).toHaveBeenCalled()
  })
})
