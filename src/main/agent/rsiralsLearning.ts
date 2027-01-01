import { RsiralsEngine } from '../selfimpulse/rsirals/rsiralsEngine'
import type { MessageVote, StepRecord, Task } from '@shared/types'

/**
 * The verdict seams RSIRALS was designed for and never given.
 *
 * `evolutionStage.attachTaskEventFeed()` (wired through `registerRsiralsIpc`)
 * already harvests measured failures off the task event bus, but it can only
 * report `subject: 'the task run'` — one bucket, so distillation has nothing to
 * cluster on and the agent learns that something went wrong without learning
 * what it was doing. A person's verdict is the one signal here that is not the
 * agent's own account of itself, and it arrives attached to a specific answer,
 * so these two seams give the loop a subject worth learning from.
 */

/** A capability label, never the person's words: the tools the turn used. */
function subjectFor(steps: readonly StepRecord[]): string {
  const tools = [...new Set(steps.map((step) => step.tool).filter(Boolean))].sort()
  return tools.length > 0 ? `tools:${tools.join(',')}` : 'answer:no-tools'
}

function stepsForAnswer(task: Task, messageId: string): StepRecord[] {
  return task.steps.filter((step) => step.messageId === messageId)
}

function intake(signal: Parameters<RsiralsEngine['observeOutcome']>[0]): void {
  try {
    RsiralsEngine.getInstance().observeOutcome(signal)
  } catch (error) {
    // Learning is a background interest of the run. A turn must never fail
    // because its verdict could not be recorded.
    console.warn(`[rsirals] verdict intake skipped: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function recordAnswerVerdict(
  task: Task,
  messageId: string,
  vote: MessageVote,
  note?: string
): void {
  const steps = stepsForAnswer(task, messageId)
  if (vote === 'up') {
    intake({
      kind: 'user-accept',
      episodeId: task.id,
      subject: subjectFor(steps),
      evidence: 'the person accepted this answer as it stood'
    })
    return
  }
  intake({
    kind: 'user-reject',
    episodeId: task.id,
    subject: subjectFor(steps),
    // The note is already persisted on the message by the feedback service, so
    // this records no new class of data; it is truncated for the episode store.
    evidence: note ? `the person rejected this answer: ${note.slice(0, 200)}` : 'the person rejected this answer'
  })
}

/**
 * Editing or retrying an answer is a verdict on the one that came before it:
 * the person did not accept it, and the work it produced is being put back.
 * The steps the cut removed are what say which capability failed.
 */
export function recordRewindLearning(task: Task, droppedSteps: readonly StepRecord[]): void {
  intake({
    kind: 'user-undo',
    episodeId: task.id,
    subject: subjectFor(droppedSteps),
    evidence:
      droppedSteps.length > 0
        ? `the person rewound an answer and ${droppedSteps.length} step(s) of its work were put back`
        : 'the person rewound an answer that had produced no tool work'
  })
}
