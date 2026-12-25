import type { Task } from '@shared/types'
import { proposeKnowledgeSkill } from '../selfimpulse/mission/knowledgeSkills'

/**
 * The learning loop: a finished task is read back and the procedure is
 * offered to the owner as a skill proposal. Nothing here ever becomes a
 * skill by itself — the proposal waits for the same human decision every
 * other skill needs.
 *
 * Retired (owner direction, memory hygiene): this loop used to also write
 * a "What worked for …" summary fact into the global memory ledger for
 * nearly every finished task. That recorded everything instead of what
 * is needed. Durable facts now come only from explicit statements via
 * the memory engine extractor; task summaries are retained nowhere by
 * default. The memory outcome stays in the result shape for callers.
 */

/** A one-off answer is not a lesson. Below this the task proposes nothing. */
const MIN_STEPS = 3

export interface LearningOutcome {
  recorded: boolean
  memory: 'written' | 'duplicate' | 'skipped'
  proposal: 'proposed' | 'skipped'
  reason?: string
}

function procedureDocument(task: Task): string {
  const steps = task.steps.filter((step) => step.messageId && task.messages.some((m) => m.id === step.messageId))
  const used = (steps.length ? steps : task.steps).map((step, index) => {
    const detail = step.detail ? ` — ${step.detail}` : ''
    return `${index + 1}. ${step.title}${detail}`
  })
  const delivered = task.artifacts.map((artifact) => artifact.name)
  const answer = [...task.messages].reverse().find((message) => message.role === 'assistant' && message.content.trim())
  const lines = [
    `Task: ${task.title || task.objective}`,
    `Objective: ${task.objective}`,
    used.length ? `Steps that worked:\n${used.join('\n')}` : '',
    delivered.length ? `Delivered: ${delivered.join(', ')}` : '',
    answer ? `Result: ${answer.content.trim().slice(0, 600)}` : ''
  ]
  return lines.filter(Boolean).join('\n\n')
}

/**
 * Called once when a task finishes clean. A failed or denied task teaches
 * nothing reliable, so it is skipped rather than remembered wrongly.
 */
export async function learnFromTask(task: Task): Promise<LearningOutcome> {
  if (task.status !== 'done') return { recorded: false, memory: 'skipped', proposal: 'skipped', reason: 'task did not finish' }
  if (task.steps.length < MIN_STEPS) return { recorded: false, memory: 'skipped', proposal: 'skipped', reason: 'too few steps to be a lesson' }

  const document = procedureDocument(task)
  const proposed = await proposeKnowledgeSkill({ content: document, sourceName: task.title || task.objective })
  const proposal: LearningOutcome['proposal'] = proposed.ok ? 'proposed' : 'skipped'

  return {
    recorded: proposal === 'proposed',
    memory: 'skipped',
    proposal,
    ...(proposed.ok ? {} : { reason: proposed.error })
  }
}
