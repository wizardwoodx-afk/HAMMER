import { newId, nowIso } from '../util'
import { agentRuntime } from '../agent/runtime'
import { store } from '../store'
import { subscribeTaskEvents } from '../emitter'
import {
  admit,
  admissionAllowsWork,
  authorize,
  AuthorityError,
  mandateState,
  withinLimits,
  type CoworkOperation
} from './authority'
import { mandateStore } from '../services/mandateStore'
import { coworkStore, CoworkConflictError } from './store'
import { buildPassport } from './signatures'
import { assertTransition, isWaiting, pathBetween } from './stateMachine'
import { CaseJournal, type JournalActor, type JournalEntry } from './journal'
import { assessEvidence } from './evidence'
import type {
  CoworkAdmission,
  CoworkCase,
  CoworkEvidence,
  CoworkMandate,
  CoworkOutcome,
  CoworkQueueEntry,
  CoworkSecurityContext
} from '@shared/cowork'

/**
 * The Work coordinator.
 *
 * One case has one owner and one engine episode. The coordinator never starts
 * a second model loop inside an episode the engine already owns: it hands the
 * work to the existing runtime, watches the events, and decides what happens
 * next. Everything it does is recorded, and nothing it does is irreversible
 * without an approval that was granted for exactly that action.
 */

export interface CreateCaseInput {
  goal: string
  constraints?: string[]
  successCriteria?: string[]
  ownerId: string
  context: CoworkSecurityContext
  admission: { kind: CoworkAdmission['kind']; authenticated: boolean; origin: string }
  folders?: string[]
  providerId?: string
  model?: string
  /** Minutes the mandate lives. */
  mandateMinutes?: number
}

export interface StartCaseInput {
  caseId: string
  principalId: string
  prompt: string
  operation?: CoworkOperation
}

/** Outbox retry policy: a failing effect backs off exponentially, then stops. */
export const OUTBOX_MAX_ATTEMPTS = 5
const OUTBOX_BACKOFF_BASE_MS = 1_000
const OUTBOX_BACKOFF_MAX_MS = 60_000

function outboxBackoffMs(attempts: number): number {
  return Math.min(OUTBOX_BACKOFF_MAX_MS, OUTBOX_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1))
}

/** One move a committed case change will record in the journal. */
interface PlannedJournalEntry {
  from: CoworkCase['state']
  to: CoworkCase['state']
  actor: JournalActor
  at: string
  correlationId?: string
}

export class CoWorkService {
  /**
   * The engine episode a case is using, with the task that carries it, so a
   * second start cannot fork it and a cancel can stop the actual run.
   */
  private readonly running = new Map<string, { runId: string; taskId: string }>()
  /**
   * One journal per case, keyed by case id.
   *
   * Held in memory because the durable case file already records *what* the
   * state is; the journal records *how* it was reached, and nothing else does.
   * A case this process has not touched is journalled on first move, seeded
   * from its current state, so a restart does not lose the earlier history the
   * store still holds.
   */
  private readonly journals = new Map<string, CaseJournal>()
  /**
   * Outbox entries this process is dispatching right now. A second caller
   * skips them instead of dispatching the same effect twice.
   */
  private readonly dispatching = new Set<string>()

  constructor(
    private readonly now: () => string = () => nowIso()
  ) {}

  /**
   * Plan one legal move: the case after it and the journal entry it would
   * record. Nothing is written or journalled until the caller commits.
   */
  private planStep(
    current: CoworkCase,
    to: CoworkCase['state'],
    patch: Partial<CoworkCase> & { note?: string },
    actor: JournalActor
  ): { next: CoworkCase; record: PlannedJournalEntry } {
    assertTransition(current.state, to)
    const at = this.now()
    return {
      next: {
        ...current,
        ...patch,
        state: to,
        revision: current.revision + 1,
        updatedAt: at
      },
      record: {
        from: current.state,
        to,
        actor,
        at,
        correlationId: patch.runId ?? current.runId
      }
    }
  }

  /** Plan one direct move as a commit unit. */
  private planOne(
    current: CoworkCase,
    to: CoworkCase['state'],
    patch: Partial<CoworkCase> & { note?: string },
    actor: JournalActor
  ): { next: CoworkCase; records: PlannedJournalEntry[] } {
    const { next, record } = this.planStep(current, to, patch, actor)
    return { next, records: [record] }
  }

  /**
   * Plan the whole legal route from the case's state to `running`.
   *
   * Starting a case IS the owner's approval, so a fresh `scoped` case walks
   * scoped -> planned -> queued -> running in one commit instead of asserting
   * the last edge as if it were the first. The caller's patch lands on the
   * final step; the intermediate steps are journalled with the table's own
   * reasons.
   */
  private planStart(
    current: CoworkCase,
    patch: Partial<CoworkCase> & { note?: string },
    actor: JournalActor
  ): { next: CoworkCase; records: PlannedJournalEntry[] } {
    const route = pathBetween(current.state, 'running')
    if (!route || route.length < 2) {
      /* Already running, or terminal: assertTransition names the refusal. */
      assertTransition(current.state, 'running')
      throw new Error('unreachable: a refused transition must have thrown')
    }
    let working = current
    const records: PlannedJournalEntry[] = []
    for (let index = 1; index < route.length; index += 1) {
      const step = this.planStep(
        working,
        route[index]!,
        index === route.length - 1 ? patch : {},
        actor
      )
      working = step.next
      records.push(step.record)
    }
    return { next: working, records }
  }

  /** Append a committed plan to the case journal (never before the write). */
  private recordJournal(current: CoworkCase, records: PlannedJournalEntry[]): void {
    if (records.length === 0) return
    let journal = this.journals.get(current.id)
    if (!journal || journal.length === 0) {
      journal = new CaseJournal(current.id, current.state)
      this.journals.set(current.id, journal)
    }
    for (const record of records) journal.append({ caseId: current.id, ...record })
  }

  /**
   * The one way a case changes on disk.
   *
   * The plan is built from a fresh read, written with a compare-and-swap on
   * that read's revision, and only then journalled: a conflicting write leaves
   * neither the case nor its journal claiming a move that did not happen. With
   * `retryOnConflict` a single conflict is re-read and retried once; a second
   * one surfaces as `CoworkConflictError`.
   */
  private async commit(
    caseId: string,
    build: (current: CoworkCase) => { next: CoworkCase; records: PlannedJournalEntry[] },
    options: { retryOnConflict?: boolean } = {}
  ): Promise<CoworkCase> {
    for (let attempt = 0; ; attempt += 1) {
      const current = await coworkStore.getCase(caseId)
      if (!current) throw new Error('That case no longer exists.')
      const { next, records } = build(current)
      try {
        const stored = await coworkStore.putCase(next, current.revision)
        this.recordJournal(current, records)
        return stored
      } catch (error) {
        if (error instanceof CoworkConflictError && options.retryOnConflict && attempt === 0) {
          continue
        }
        throw error
      }
    }
  }

  /** The journal for a case, if this process has recorded anything for it. */
  journalFor(caseId: string): readonly JournalEntry[] {
    return this.journals.get(caseId)?.all() ?? []
  }

  async createCase(input: CreateCaseInput): Promise<CoworkCase> {
    const admission = admit({
      kind: input.admission.kind,
      authenticated: input.admission.authenticated,
      origin: input.admission.origin,
      dedupKey: `${input.context.workspaceId}:${input.goal}`
    })
    if (!admissionAllowsWork(admission)) {
      throw new Error('That input is context only and cannot start work.')
    }
    if (!input.goal.trim()) {
      throw new Error('A case needs a goal.')
    }

    const now = this.now()
    const caseId = newId('cowork-case')
    const mandate: CoworkMandate = {
      id: newId('cowork-mandate'),
      caseId,
      ownerId: input.ownerId,
      purpose: input.goal.trim(),
      scope: input.context.workspaceId ? [input.context.workspaceId] : [],
      allowedOperations: ['read', 'search', 'write', 'execute', 'export'],
      limits: { maxRuns: 3 },
      approvalRequired: true,
      policyVersion: input.context.policyVersion,
      issuedAt: now,
      expiresAt: new Date(Date.now() + (input.mandateMinutes ?? 60) * 60_000).toISOString()
    }

    const record: CoworkCase = {
      schemaVersion: 1,
      id: caseId,
      mode: 'co-work',
      contextId: input.context.id,
      ownerId: input.ownerId,
      goal: input.goal.trim(),
      constraints: input.constraints ?? [],
      successCriteria: input.successCriteria ?? [],
      state: 'scoped',
      revision: 1,
      createdAt: now,
      updatedAt: now,
      mandateId: mandate.id,
      note: 'Scoped. Nothing has been run yet.'
    }

    await coworkStore.putMandate(mandate)
    await coworkStore.putCase(record)
    /* The effect is written with the case, and dispatched after the write
       commits — never before. */
    await coworkStore.enqueue({
      caseId,
      kind: 'case-created',
      payload: { goal: record.goal, ownerId: input.ownerId },
      dedupKey: `case-created:${caseId}`
    })
    await this.dispatchOutbox()
    return record
  }

  async listQueue(): Promise<CoworkQueueEntry[]> {
    const [cases, mandates, evidence, outcomes] = await Promise.all([
      coworkStore.listCases(),
      coworkStore.listMandates(),
      coworkStore.listEvidence(),
      coworkStore.listOutcomes()
    ])
    const now = this.now()
    return cases.map((record) => {
      const mandate = mandates.find((item) => item.id === record.mandateId)
      const outcome = outcomes.find((item) => item.taskId === record.id)
      return {
        case: record,
        owner: record.ownerId,
        mandateState: mandateState(mandate, now),
        evidenceCount: evidence.filter((item) => item.caseId === record.id).length,
        outcomeStatus: outcome?.status
      }
    })
  }

  async getCase(id: string): Promise<
    | { case: CoworkCase; evidence: CoworkEvidence[]; outcome?: CoworkOutcome; mandate?: CoworkMandate }
    | undefined
  > {
    const record = await coworkStore.getCase(id)
    if (!record) return undefined
    const [evidence, outcomes, mandates] = await Promise.all([
      coworkStore.listEvidence(id),
      coworkStore.listOutcomes(id),
      coworkStore.listMandates()
    ])
    return {
      case: record,
      evidence,
      outcome: outcomes[0],
      mandate: mandates.find((item) => item.id === record.mandateId)
    }
  }

  /**
   * Hand the case to the engine. The episode belongs to the engine once
   * accepted; a second start on the same case is refused rather than forked.
   */
  async startCase(input: StartCaseInput): Promise<CoworkCase> {
    const found = await coworkStore.getCase(input.caseId)
    if (!found) throw new Error('That case no longer exists.')
    if (this.running.has(input.caseId)) {
      throw new Error('This case is already running.')
    }
    const [mandates] = await Promise.all([coworkStore.listMandates()])
    const mandate = mandates.find((item) => item.id === found.mandateId)

    const decision = authorize({
      context: { id: found.contextId, mode: 'co-work', principalId: found.ownerId, workspaceId: found.contextId, policyVersion: mandate?.policyVersion ?? '' },
      mandate,
      operation: input.operation ?? 'execute',
      principalId: input.principalId,
      now: this.now()
    })
    if (!decision.permitted) {
      throw new Error(decision.reason)
    }

    /* Validate the route before any side effect: an impossible start must not
       leave a task (or a running marker) behind. Starting a case IS the
       owner's approval, so a fresh `scoped` case is allowed to walk the
       existing planning path (scoped -> planned -> queued -> running); a
       terminal or already-running case has no route and is refused here. */
    const route = pathBetween(found.state, 'running')
    if (!route || route.length < 2) assertTransition(found.state, 'running')

    /* Consume one run from the mandate's durable lifetime budget. The claim
       is atomic in the mandate store, so two concurrent starts cannot both
       take the last run; a refused claim consumes nothing. The real count is
       what `withinLimits` judges, and a run claimed for a start that never
       reaches the engine is given back below. */
    let claimedMandateId: string | null = null
    if (!mandate) {
      throw new AuthorityError('no-mandate', 'No mandate.')
    }
    const claim = await mandateStore.claimRun(mandate.id, mandate.limits.maxRuns)
    const runLimits = withinLimits(mandate, { runs: claim.runs })
    if (!claim.allowed || !runLimits.allowed) {
      /* A refused claim consumed nothing; a claim that authority then
         refused (it should not happen, both read the same maxRuns) is
         handed back rather than silently spent. */
      if (claim.allowed) await mandateStore.releaseRun(mandate.id)
      throw new AuthorityError(
        'not-permitted',
        runLimits.reason ?? claim.reason ?? 'The mandate does not allow this.'
      )
    }
    claimedMandateId = mandate.id

    const releaseClaim = async (): Promise<void> => {
      if (claimedMandateId === null) return
      const id = claimedMandateId
      claimedMandateId = null
      try {
        await mandateStore.releaseRun(id)
      } catch (releaseError) {
        console.warn(`[cowork] could not release the claimed run for mandate "${id}":`, releaseError)
      }
    }

    let task: Awaited<ReturnType<typeof store.createTask>>
    try {
      task = await store.createTask({
        objective: found.goal,
        mode: 'cowork',
        permissionMode: 'manual',
        folders: []
      })
    } catch (error) {
      await releaseClaim()
      throw error
    }
    const runId = newId('cowork-run')
    this.running.set(found.id, { runId, taskId: task.id })

    let next: CoworkCase
    try {
      next = await this.commit(found.id, (current) =>
        this.planStart(
          current,
          { runId, note: 'Running in the engine.' },
          { kind: 'engine', id: 'cowork:engine' }
        )
      )
    } catch (error) {
      this.running.delete(found.id)
      await releaseClaim()
      await store.deleteTask(task.id).catch((cleanupError) => {
        console.warn(
          `[cowork] could not remove the orphan task "${task.id}" after a failed start:`,
          cleanupError
        )
      })
      throw error
    }

    try {
      await agentRuntime.sendMessage({ taskId: task.id, text: input.prompt })
      await coworkStore.addEvidence({
        id: newId('cowork-evidence'),
        caseId: found.id,
        kind: 'log',
        label: 'Engine run started',
        reference: task.id,
        source: 'engine',
        status: 'verified',
        createdAt: this.now(),
        fresh: true
      })
    } catch (error) {
      this.running.delete(found.id)
      await releaseClaim()
      /* The engine error is the one the caller must see. Failing to record
         the failed state is logged, not allowed to replace it. */
      await this.commit(found.id, (current) =>
        this.planOne(
          current,
          'failed',
          { note: `The engine refused the run: ${(error as Error).message}` },
          { kind: 'engine', id: 'cowork:engine' }
        )
      ).catch((recordError: unknown) => {
        console.warn(`[cowork] could not mark case "${found.id}" failed:`, recordError)
      })
      throw error
    }

    await coworkStore.enqueue({
      caseId: found.id,
      kind: 'case-started',
      payload: { runId, taskId: task.id },
      dedupKey: `case-started:${found.id}:${runId}`
    })
    await this.dispatchOutbox()
    return next
  }

  async cancelCase(caseId: string, principalId: string, reason: string): Promise<CoworkCase> {
    const found = await coworkStore.getCase(caseId)
    if (!found) throw new Error('That case no longer exists.')
    if (found.ownerId !== principalId) throw new Error('Only the owner can stop this case.')

    /* Stopping the case means stopping the run it started, not just
       forgetting it. The live map knows the task; after a restart the
       `case-started` outbox entry (written when the run began) still carries
       it, so a cancel from a fresh process stops the real task too. */
    const live = this.running.get(caseId)
    let taskId = live?.taskId
    if (!taskId) {
      const started = (await coworkStore.listOutbox())
        .filter((entry) => entry.caseId === caseId && entry.kind === 'case-started')
        .pop()
      const payload = started?.payload as { taskId?: unknown } | undefined
      if (typeof payload?.taskId === 'string' && payload.taskId) taskId = payload.taskId
    }
    if (taskId) {
      await agentRuntime.stop(taskId)
      this.running.delete(caseId)
    }
    /* One conflict is re-read and retried; a second surfaces. The retry
       re-plans from the fresh case, so a concurrent writer's change is never
       overwritten with this call's stale snapshot. */
    const next = await this.commit(
      caseId,
      (current) =>
        this.planOne(
          current,
          'cancelled',
          { note: `Stopped: ${reason}` },
          { kind: 'person', id: principalId }
        ),
      { retryOnConflict: true }
    )
    await coworkStore.enqueue({
      caseId,
      kind: 'case-cancelled',
      payload: { reason },
      dedupKey: `case-cancelled:${caseId}:${nowIso()}`
    })
    await this.dispatchOutbox()
    return next
  }

  /**
   * The outcome. A case is verified only when its criteria are supported by
   * evidence and the destination was read back. Otherwise the truth is
   * partial, unknown or blocked — never "done" by assumption.
   */
  async verifyCase(caseId: string): Promise<CoworkOutcome> {
    const found = await coworkStore.getCase(caseId)
    if (!found) throw new Error('That case no longer exists.')
    const evidence = await coworkStore.listEvidence(caseId)

    /* Freshness is the ledger's question, not a boolean on the row. A "verified"
       artifact that has not been re-read since yesterday is no longer evidence of
       anything, and the old `item.fresh` check would have accepted it because
       nothing ever cleared the flag. */
    const now = this.now()
    const usable = evidence.filter((item) => assessEvidence(item, now).ok)
    const verified = usable.filter((item) => item.status === 'verified')
    const readBack = verified.some((item) => item.kind === 'read-back')

    let status: CoworkOutcome['status'] = 'verified'
    const unresolved: string[] = []
    if (!verified.length) {
      status = 'unknown'
      unresolved.push('No verified evidence has been recorded for this case.')
    } else if (!readBack) {
      status = 'partial'
      unresolved.push('The destination has not been read back, so the result is not confirmed.')
    }

    const outcome: CoworkOutcome = {
      schemaVersion: 1,
      taskId: caseId,
      runId: found.runId,
      status,
      evidenceIds: verified.map((item) => item.id),
      unresolved,
      createdAt: now
    }
    await coworkStore.putOutcome(outcome)

    /* A case that is waiting on a person does not change state because the
       engine reported: the wait is the truth until they answer. Recording an
       outcome is still correct — the caller needs it — but the case stays where
       it is. */
    if (isWaiting(found.state)) {
      return outcome
    }

    /* A case that is still running has not finished, so the first move is into
       `verifying`. Writing the outcome without that step would let a case jump
       from `running` straight to `completed`, which is exactly the skip the
       state machine exists to prevent. */
    if (found.state === 'running') {
      await this.commit(
        caseId,
        (current) =>
          this.planOne(
            current,
            'verifying',
            { note: 'The engine finished; the outcome is being verified.' },
            { kind: 'engine', id: 'cowork:engine' }
          ),
        { retryOnConflict: true }
      )
    }

    const to = status === 'verified' ? 'completed' : status === 'partial' ? 'partial' : 'unknown'
    await this.commit(
      caseId,
      (current) =>
        this.planOne(
          current,
          to,
          { note: unresolved[0] ?? 'Verified against the destination.' },
          { kind: 'system', id: 'cowork:verify' }
        ),
      { retryOnConflict: true }
    )
    return outcome
  }

  /** Record evidence against a case. Evidence is a claim about the world, and
   *  it carries its own status so the outcome can be honest about it. */
  async recordEvidence(input: {
    caseId: string
    kind: CoworkEvidence['kind']
    label: string
    reference: string
    status: CoworkEvidence['status']
    source?: string
    criterionId?: string
  }): Promise<CoworkEvidence> {
    const evidence: CoworkEvidence = {
      id: newId('cowork-evidence'),
      caseId: input.caseId,
      kind: input.kind,
      label: input.label,
      reference: input.reference,
      source: input.source,
      ...(input.criterionId !== undefined ? { criterionId: input.criterionId } : {}),
      status: input.status,
      createdAt: this.now(),
      fresh: true
    }
    await coworkStore.addEvidence(evidence)
    return evidence
  }

  async buildPassportFor(caseId: string, viewer: { principalId: string; role?: string }) {
    const found = await this.getCase(caseId)
    if (!found) throw new Error('That case no longer exists.')
    const evidence = found.evidence
    const approvals = evidence
      .filter((item) => item.kind === 'approval')
      .map((item) => ({ id: item.id, role: item.source ?? 'approver', decidedAt: item.createdAt }))
    const built = buildPassport({
      caseId,
      goal: found.case.goal,
      criteria: found.case.successCriteria.map((text, index) => ({ id: `${caseId}-c${index}`, text })),
      evidence: evidence.map((item) => ({
        id: item.id,
        label: item.label,
        reference: item.reference,
        status: item.status,
        ...(item.criterionId !== undefined ? { criterionId: item.criterionId } : {})
      })),
      approvals,
      identity: {
        principalId: found.case.ownerId,
        policyVersion: found.mandate?.policyVersion ?? 'unknown'
      },
      artifacts: evidence
        .filter((item) => item.kind === 'artifact')
        .map((item) => ({ name: item.label, hash: item.reference })),
      audience: [found.case.ownerId],
      viewer,
      now: this.now()
    })
    if (built.readable) {
      await coworkStore.putPassport(built.passport)
    }
    return built
  }

  /**
   * Effects are dispatched after they are written, and a duplicate source
   * event never produces a second dispatch.
   *
   * Each entry is claimed before it is dispatched (a concurrent caller skips
   * it), a failure backs off exponentially, and an entry that keeps failing is
   * marked failed at {@link OUTBOX_MAX_ATTEMPTS} instead of retrying forever.
   */
  async dispatchOutbox(): Promise<void> {
    const entries = await coworkStore.listOutbox()
    for (const entry of entries) {
      if (entry.receipt) continue
      if (this.dispatching.has(entry.id)) continue
      if (entry.nextAttemptAt && Date.parse(entry.nextAttemptAt) > Date.parse(this.now())) continue
      this.dispatching.add(entry.id)
      try {
        /* The snapshot can be stale by the time the claim is free: re-read the
           entry and treat a receipt or a newer attempt as someone else's work,
           so one entry is never dispatched twice. */
        const current = (await coworkStore.listOutbox()).find((item) => item.id === entry.id)
        if (!current || current.receipt || current.attempts !== entry.attempts) continue
        if (current.nextAttemptAt && Date.parse(current.nextAttemptAt) > Date.parse(this.now())) {
          continue
        }
        try {
          await this.dispatch(current.kind)
          await coworkStore.markOutbox(current.id, {
            dispatchedAt: this.now(),
            receipt: 'delivered',
            attempts: current.attempts + 1
          })
        } catch (error) {
          const attempts = current.attempts + 1
          const message = (error as Error).message
          if (attempts >= OUTBOX_MAX_ATTEMPTS) {
            /* Honest cap: say it failed, do not pretend it will keep trying. */
            await coworkStore.markOutbox(current.id, {
              attempts,
              lastError: message,
              receipt: 'failed'
            })
          } else {
            await coworkStore.markOutbox(current.id, {
              attempts,
              lastError: message,
              nextAttemptAt: new Date(
                Date.parse(this.now()) + outboxBackoffMs(attempts)
              ).toISOString()
            })
          }
        }
      } finally {
        this.dispatching.delete(entry.id)
      }
    }
  }

  private async dispatch(kind: string): Promise<void> {
    /* The effects this mode produces today are records: the case itself, the
       evidence, the outcome. Nothing here writes to a destination yet — when it
       does, it goes through the same authorization check as everything else. */
    if (kind === 'case-created' || kind === 'case-started' || kind === 'case-cancelled') {
      return
    }
    throw new Error(`Unknown effect: ${kind}`)
  }

  /**
   * The supervisor. A case whose engine episode has gone quiet is not a
   * failure — it is a case that needs a person, and it is reported as such.
   */
  async stalledCases(quietMs = 5 * 60_000): Promise<CoworkCase[]> {
    const cases = await coworkStore.listCases()
    const now = Date.now()
    return cases.filter((record) => {
      if (record.state !== 'running') return false
      return now - Date.parse(record.updatedAt) > quietMs
    })
  }

  /** Follow the engine: when a case's task ends, the case learns about it. */
  watch(): () => void {
    return subscribeTaskEvents((event) => {
      if (event.type !== 'task') return
      /* A transition refused (the case moved under us) or a store write that
         failed must not surface as an unhandled rejection in the main process:
         log it and keep watching. */
      void this.onTaskEvent(event.task.id).catch((error: unknown) => {
        console.warn(`[cowork] could not follow task "${event.task.id}":`, error)
      })
    })
  }

  private async onTaskEvent(taskId: string): Promise<void> {
    const cases = await coworkStore.listCases()
    /* Match the case by the task that actually emitted the event: with two
       runs live, matching only on the stored runId let the first case react
       to the other case's task. */
    const record = cases.find((item) => this.running.get(item.id)?.taskId === taskId)
    if (!record) return
    const task = store.getTask(taskId)
    if (!task) return
    if (task.status === 'done' || task.status === 'error') {
      this.running.delete(record.id)
      await this.commit(
        record.id,
        (current) =>
          this.planOne(
            current,
            task.status === 'done' ? 'verifying' : 'failed',
            {
              note:
                task.status === 'done'
                  ? 'The engine finished; the outcome is being verified.'
                  : 'The engine failed.'
            },
            { kind: 'engine', id: 'cowork:engine' }
          ),
        { retryOnConflict: true }
      )
      if (task.status === 'done') {
        await this.recordEvidence({
          caseId: record.id,
          kind: 'artifact',
          label: 'Engine artifacts',
          reference: task.artifacts.map((item) => item.relPath).join(', '),
          status: 'inferred',
          source: 'engine'
        })
      }
    }
  }
}

export const coworkService = new CoWorkService()
