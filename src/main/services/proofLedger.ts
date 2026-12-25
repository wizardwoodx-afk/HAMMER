/**
 * The proof ledger: every job that ended, read back with the evidence the app
 * itself collected - the step log's hash chain and, where a finish line was
 * set, the independent check of it. Nothing an agent wrote about its own work
 * can raise a job's standing here.
 */
import type { ProofEntry, ProofStanding } from '@shared/desk'
import type { Task } from '@shared/types'

const LIMIT = 200

export function standingOf(task: Pick<Task, 'proof' | 'status'>): ProofStanding {
  const proof = task.proof
  if (proof?.verification?.overall === 'fail' || task.status === 'error') return 'missed'
  if (proof && !proof.journal.ok && proof.journal.records > 0) return 'broken'
  if (proof?.verification?.overall === 'pass') return 'kept'
  if (proof?.verification) return 'unsure'
  return 'unchecked'
}

/** The last thing it said, as plain sentences. */
function lastWords(task: Task): string | undefined {
  const said = task.messages.findLast((message) => message.role === 'assistant' && !message.hidden && message.content.trim())
  const plain = said?.content.replace(/```[\s\S]*?```/g, '').replace(/[#*_`>|]+/g, '').replace(/\s+/g, ' ').trim()
  return plain ? (plain.length > 280 ? `${plain.slice(0, 277).trimEnd()}...` : plain) : undefined
}

export function proofEntry(task: Task): ProofEntry {
  const verification = task.proof?.verification
  const said = lastWords(task)
  return {
    taskId: task.id,
    title: task.title,
    ...(task.agentId ? { agentId: task.agentId } : {}),
    at: task.proof?.at ?? task.updatedAt,
    startedAt: task.createdAt,
    standing: standingOf(task),
    ...(verification ? { finish: verification.goalTitle } : {}),
    steps: task.steps.length,
    journalOk: task.proof && task.proof.journal.records > 0 ? task.proof.journal.ok : null,
    checks: (verification?.results ?? []).map((result) => ({
      what: result.description,
      result: result.result,
      evidence: result.note || result.evidenceSummary,
      ...(result.hash ? { hash: result.hash } : {})
    })),
    files: [...new Set(task.artifacts.map((artifact) => artifact.name))].slice(0, 24),
    ...(said ? { said } : {})
  }
}

export function readProof(tasks: { listAllTasks(): Array<{ id: string; status: string }>; getTask(id: string): Task | undefined }): ProofEntry[] {
  return tasks
    .listAllTasks()
    .filter((summary) => summary.status === 'done' || summary.status === 'error')
    .slice(0, LIMIT)
    .flatMap((summary) => {
      const task = tasks.getTask(summary.id)
      return task ? [proofEntry(task)] : []
    })
    .sort((a, b) => b.at.localeCompare(a.at))
}
