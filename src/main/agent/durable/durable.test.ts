import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApprovalManager,
  BudgetManager,
  CompensationCoordinator,
  CronScheduler,
  DURABLE_SCHEMA_VERSION,
  DURABLE_STATES,
  DurableControlStore,
  DurableExecutionError,
  TimerManager,
  ToolGateway,
  assertLegalTransition,
  assertPinnedWorkflowVersion,
  buildWakeContext,
  computeArgsHash,
  computeIdempotencyKey,
  computeNextCronTime,
  computePayloadHash,
  getDurableTelemetrySnapshot
} from './index'

function makeClock(initialMs = Date.UTC(2026, 5, 1, 12, 0, 0)): {
  now: () => number
  advance: (ms: number) => void
  set: (ms: number) => void
} {
  let current = initialMs
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms
    },
    set: (ms: number) => {
      current = ms
    }
  }
}

function makeFixture(opts?: { dbPath?: string; initialMs?: number }) {
  const clock = makeClock(opts?.initialMs)
  const store = new DurableControlStore({
    dbPath: opts?.dbPath ?? ':memory:',
    clock: clock.now
  })
  const timers = new TimerManager(store)
  const cron = new CronScheduler(store, timers, { jitterFn: (max) => Math.min(250, max) })
  const approvals = new ApprovalManager(store, timers)
  const gateway = new ToolGateway(store, approvals)
  const budgets = new BudgetManager(store)
  const compensation = new CompensationCoordinator(store, gateway)
  return { clock, store, timers, cron, approvals, gateway, budgets, compensation }
}

describe('8-Slide Long-Running Agent Architecture (SQLite durable subsystem)', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'si-durable-test-'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('initializes WAL mode, user_version=1, and enforces append-only journal triggers', () => {
    const dbPath = join(tempDir, 'control.sqlite')
    const { store } = makeFixture({ dbPath })
    try {
      expect(store.db.pragma('journal_mode', { simple: true })).toBe('wal')
      expect(store.db.pragma('user_version', { simple: true })).toBe(DURABLE_SCHEMA_VERSION)
      expect(store.db.pragma('user_version', { simple: true })).toBe(1)

      const run = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'deploy-pipeline',
        workflowVersion: 'deploy@v1'
      })
      const entries = store.getJournal(run.runId)
      expect(entries).toHaveLength(1)

      expect(() =>
        store.db
          .prepare(`UPDATE workflow_journal SET summary = 'tampered' WHERE journal_seq = ?`)
          .run(entries[0].journalSeq)
      ).toThrow(/append-only/i)

      expect(() =>
        store.db
          .prepare(`DELETE FROM workflow_journal WHERE journal_seq = ?`)
          .run(entries[0].journalSeq)
      ).toThrow(/append-only/i)
    } finally {
      store.close()
    }
  })

  it('enforces explicit 10-state machine, rejects illegal transitions, pins workflowVersion, and rolls back atomically', () => {
    expect(DURABLE_STATES).toEqual([
      'SCHEDULED',
      'RUNNING',
      'WAITING_HUMAN',
      'WAITING_TIMER',
      'COMPENSATING',
      'NEEDS_HUMAN',
      'EXPIRED',
      'CANCELLED',
      'COMPLETED',
      'FAILED'
    ])

    const { store } = makeFixture()
    try {
      const run = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'invoice-review',
        workflowVersion: 'invoice@v1'
      })
      const lease = store.acquireLease(run.runId, 'worker-1', 60_000)

      // Illegal transition: SCHEDULED -> COMPLETED directly
      expect(() => assertLegalTransition('SCHEDULED', 'COMPLETED')).toThrow(DurableExecutionError)
      expect(() =>
        store.transitionRun({
          runId: run.runId,
          toState: 'COMPLETED',
          eventType: 'illegal_jump',
          summary: 'Should roll back',
          fenceTok: lease.fenceTok,
          checkpoint: { data: { shouldNotExist: true } },
          timers: [{ kind: 'bad_timer', wakeAt: store.now() + 1000 }],
          outbox: [{ topic: 'bad.topic', payload: {} }]
        })
      ).toThrowError(expect.objectContaining({ code: 'INVALID_TRANSITION' }))

      // Atomic rollback check: no checkpoint, no timer, no outbox persisted
      expect(store.getRun(run.runId)?.state).toBe('SCHEDULED')
      expect(store.getLatestCheckpoint(run.runId)).toBeNull()
      expect(store.listOutboxEvents(run.runId)).toHaveLength(0)

      // Legal transition writes state + checkpoint + timer + outbox atomically
      const res = store.transitionRun({
        runId: run.runId,
        toState: 'RUNNING',
        eventType: 'started',
        summary: 'Started invoice workflow',
        fenceTok: lease.fenceTok,
        workflowVersion: 'invoice@v1',
        checkpoint: { data: { step: 'fetch_invoice' } },
        outbox: [{ topic: 'run.started', payload: { runId: run.runId } }]
      })
      expect(res.run.state).toBe('RUNNING')
      expect(res.checkpoint?.checkpointId).toMatch(/^ckpt_/)
      expect(res.checkpoint?.seq).toBe(1)
      expect(res.outboxEventIds).toHaveLength(1)

      // Version pinning: parked run pinned at @v1 rejects @v2 mid-step
      expect(() => assertPinnedWorkflowVersion('invoice@v1', 'invoice@v2', run.runId)).toThrowError(
        expect.objectContaining({ code: 'WORKFLOW_VERSION_MISMATCH' })
      )
      expect(() =>
        store.transitionRun({
          runId: run.runId,
          toState: 'WAITING_HUMAN',
          eventType: 'park',
          summary: 'Wrong version',
          fenceTok: lease.fenceTok,
          workflowVersion: 'invoice@v2'
        })
      ).toThrowError(expect.objectContaining({ code: 'WORKFLOW_VERSION_MISMATCH' }))

      // Terminal states cannot transition out
      store.transitionRun({
        runId: run.runId,
        toState: 'COMPLETED',
        eventType: 'done',
        summary: 'Completed cleanly',
        fenceTok: lease.fenceTok
      })
      expect(() =>
        store.transitionRun({
          runId: run.runId,
          toState: 'RUNNING',
          eventType: 'reopen',
          summary: 'Illegal reopen',
          fenceTok: lease.fenceTok
        })
      ).toThrowError(expect.objectContaining({ code: 'INVALID_TRANSITION' }))
    } finally {
      store.close()
    }
  })

  it('builds bounded wake contexts from latest checkpoint and truncated journal tail', () => {
    const { store } = makeFixture()
    try {
      const run = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'long-audit',
        workflowVersion: 'audit@v1'
      })
      const lease = store.acquireLease(run.runId, 'worker-1', 60_000)
      store.transitionRun({
        runId: run.runId,
        toState: 'RUNNING',
        eventType: 'start',
        summary: 'Start',
        fenceTok: lease.fenceTok
      })
      for (let i = 0; i < 60; i++) {
        store.appendJournal({
          runId: run.runId,
          eventType: 'tick',
          summary: `Log line #${i} ` + 'x'.repeat(400),
          fenceTok: lease.fenceTok
        })
      }
      const ckpt = store.saveCheckpoint({
        runId: run.runId,
        data: { cursor: 60, findings: ['ok'] },
        fenceTok: lease.fenceTok
      })
      const wake = buildWakeContext({
        run: store.requireRun(run.runId),
        checkpoint: ckpt,
        recentJournalEntries: store.getJournal(run.runId),
        totalJournalCount: store.getJournalCount(run.runId),
        maxJournalEntries: 5,
        maxSummaryChars: 80,
        now: store.now()
      })

      expect(wake.checkpointId).toBe(ckpt.checkpointId)
      expect(wake.checkpointSeq).toBe(1)
      expect(wake.recentEvents).toHaveLength(5)
      expect(wake.truncatedEventCount).toBeGreaterThan(50)
      expect(wake.recentEvents.every((e) => e.summary.length <= 80)).toBe(true)
      expect(wake.contextBytes).toBeGreaterThan(0)
    } finally {
      store.close()
    }
  })

  it('Wall 1: enforces monotonic fence_tok leases and rejects stale zombie writes', () => {
    const { store: s, clock } = makeFixture()
    try {
      const run = s.createRun({
        tenantId: 'tenant-a',
        workflowName: 'sync',
        workflowVersion: 'sync@v1'
      })
      const leaseA = s.acquireLease(run.runId, 'worker-A', 10_000)
      expect(leaseA.fenceTok).toBe(1)

      // Worker B cannot steal while lease is active
      expect(() => s.acquireLease(run.runId, 'worker-B', 10_000)).toThrowError(
        expect.objectContaining({ code: 'LEASE_HELD' })
      )

      // Advance past lease expiry; worker B takes over with fence_tok=2
      clock.advance(10_001)
      const leaseB = s.acquireLease(run.runId, 'worker-B', 10_000)
      expect(leaseB.fenceTok).toBe(2)

      // Zombie worker A tries to write with stale fence_tok=1
      expect(() =>
        s.transitionRun({
          runId: run.runId,
          toState: 'RUNNING',
          eventType: 'zombie_write',
          summary: 'Stale worker',
          fenceTok: leaseA.fenceTok
        })
      ).toThrowError(expect.objectContaining({ code: 'STALE_FENCE' }))

      expect(() =>
        s.saveCheckpoint({
          runId: run.runId,
          data: { bad: true },
          fenceTok: leaseA.fenceTok
        })
      ).toThrowError(expect.objectContaining({ code: 'STALE_FENCE' }))

      // Valid worker B succeeds
      const ok = s.transitionRun({
        runId: run.runId,
        toState: 'RUNNING',
        eventType: 'valid_write',
        summary: 'Active owner',
        fenceTok: leaseB.fenceTok
      })
      expect(ok.run.state).toBe('RUNNING')

      const telemetry = getDurableTelemetrySnapshot(s)
      expect(telemetry.staleFenceRejects).toBe(2)
    } finally {
      s.close()
    }
  })

  it('idempotently replays committed LLM calls and requires reconciliation after UNKNOWN', async () => {
    const dbPath = join(tempDir, 'llm-ledger.sqlite')
    const clock = makeClock()
    let store = new DurableControlStore({ dbPath, clock: clock.now })
    const run = store.createRun({
      tenantId: 'tenant-a',
      workflowName: 'research',
      workflowVersion: 'research@v1',
      budget: { maxTokens: 5000, maxCostUsd: 5 }
    })
    const lease = store.acquireLease(run.runId, 'worker-1', 60_000)
    store.transitionRun({
      runId: run.runId,
      toState: 'RUNNING',
      eventType: 'start',
      summary: 'Start',
      fenceTok: lease.fenceTok
    })

    const provider = vi.fn().mockResolvedValue({
      response: { text: 'Committed analysis' },
      promptTokens: 120,
      completionTokens: 80,
      costUsd: 0.015
    })

    const first = await store.runLlmInvocation({
      runId: run.runId,
      tenantId: 'tenant-a',
      stepId: 'summarize',
      model: 'claude-sonnet',
      requestPayload: { prompt: 'Summarize report' },
      fenceTok: lease.fenceTok,
      invoke: provider
    })
    expect(first.replayed).toBe(false)
    expect(first.status).toBe('SUCCEEDED')
    expect(provider).toHaveBeenCalledTimes(1)

    // Simulate process restart: reopen DB from disk
    store.close()
    store = new DurableControlStore({ dbPath, clock: clock.now })
    try {
      const replay = await store.runLlmInvocation({
        runId: run.runId,
        tenantId: 'tenant-a',
        stepId: 'summarize',
        model: 'claude-sonnet',
        requestPayload: { prompt: 'Summarize report' },
        fenceTok: lease.fenceTok,
        invoke: provider
      })
      expect(replay.replayed).toBe(true)
      expect(replay.response).toEqual({ text: 'Committed analysis' })
      expect(provider).toHaveBeenCalledTimes(1) // Replayed free!

      // Ambiguous failure transitions to UNKNOWN
      const flakyProvider = vi.fn().mockRejectedValue(new Error('socket hang up'))
      await expect(
        store.runLlmInvocation({
          runId: run.runId,
          tenantId: 'tenant-a',
          stepId: 'draft_email',
          model: 'claude-sonnet',
          requestPayload: { prompt: 'Draft update' },
          fenceTok: lease.fenceTok,
          invoke: flakyProvider
        })
      ).rejects.toThrow('socket hang up')

      const unknownRow = store.listLlmInvocations({ runId: run.runId, status: 'UNKNOWN' })
      expect(unknownRow).toHaveLength(1)

      // Blind retry without reconcile is refused
      await expect(
        store.runLlmInvocation({
          runId: run.runId,
          tenantId: 'tenant-a',
          stepId: 'draft_email',
          model: 'claude-sonnet',
          requestPayload: { prompt: 'Draft update' },
          fenceTok: lease.fenceTok,
          invoke: flakyProvider
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'LLM_RECONCILE_REQUIRED' }))
      expect(flakyProvider).toHaveBeenCalledTimes(1)

      // Telemetry reports 1 unknown invocation
      expect(getDurableTelemetrySnapshot(store).unknownLlmInvocations).toBe(1)

      // Reconcile resolves UNKNOWN -> SUCCEEDED without re-calling provider
      const reconciled = await store.runLlmInvocation({
        runId: run.runId,
        tenantId: 'tenant-a',
        stepId: 'draft_email',
        model: 'claude-sonnet',
        requestPayload: { prompt: 'Draft update' },
        fenceTok: lease.fenceTok,
        invoke: flakyProvider,
        reconcile: async () => ({
          status: 'SUCCEEDED',
          response: { text: 'Recovered draft' },
          promptTokens: 50,
          completionTokens: 40,
          costUsd: 0.005
        })
      })
      expect(reconciled.reconciled).toBe(true)
      expect(reconciled.response).toEqual({ text: 'Recovered draft' })
      expect(flakyProvider).toHaveBeenCalledTimes(1)
      expect(getDurableTelemetrySnapshot(store).unknownLlmInvocations).toBe(0)

      // FAILED_FINAL does not retry
      const badReq = vi.fn().mockRejectedValue(new Error('400 invalid schema'))
      const finalFail = await store.runLlmInvocation({
        runId: run.runId,
        tenantId: 'tenant-a',
        stepId: 'bad_step',
        model: 'claude-sonnet',
        requestPayload: { prompt: 'Bad' },
        fenceTok: lease.fenceTok,
        invoke: badReq,
        isFinalError: () => true
      })
      expect(finalFail.status).toBe('FAILED_FINAL')
      const repeatFail = await store.runLlmInvocation({
        runId: run.runId,
        tenantId: 'tenant-a',
        stepId: 'bad_step',
        model: 'claude-sonnet',
        requestPayload: { prompt: 'Bad' },
        fenceTok: lease.fenceTok,
        invoke: badReq
      })
      expect(repeatFail.replayed).toBe(true)
      expect(repeatFail.status).toBe('FAILED_FINAL')
      expect(badReq).toHaveBeenCalledTimes(1)
    } finally {
      store.close()
    }
  })

  it('Wall 2: serializes mutations with payload-bound idempotency and blocks conflicts during UNKNOWN', async () => {
    const { store, gateway } = makeFixture()
    try {
      const run = store.createRun({
        tenantId: 'tenant-acme',
        workflowName: 'billing',
        workflowVersion: 'billing@v1'
      })
      const lease = store.acquireLease(run.runId, 'worker-1', 60_000)
      store.transitionRun({
        runId: run.runId,
        toState: 'RUNNING',
        eventType: 'start',
        summary: 'Start',
        fenceTok: lease.fenceTok
      })

      const payload = { amountCents: 4900, currency: 'USD' }
      const expectedKey = computeIdempotencyKey(
        run.runId,
        'charge_card',
        'customer:42',
        computePayloadHash(payload)
      )
      const chargeFn = vi.fn().mockResolvedValue({
        result: { receiptId: 'rcpt_1' },
        externalRef: 'stripe_ch_1'
      })

      const first = await gateway.executeMutation({
        runId: run.runId,
        tenantId: 'tenant-acme',
        stepId: 'charge',
        op: 'charge_card',
        target: 'customer:42',
        payload,
        fenceTok: lease.fenceTok,
        execute: chargeFn
      })
      expect(first.replayed).toBe(false)
      expect(first.mutation.idempotencyKey).toBe(expectedKey)
      expect(first.mutation.status).toBe('CONFIRMED')

      // Replaying identical payload returns cached CONFIRMED without calling external API
      const replay = await gateway.executeMutation({
        runId: run.runId,
        tenantId: 'tenant-acme',
        stepId: 'charge',
        op: 'charge_card',
        target: 'customer:42',
        payload: { currency: 'USD', amountCents: 4900 }, // canonical key order!
        fenceTok: lease.fenceTok,
        execute: chargeFn
      })
      expect(replay.replayed).toBe(true)
      expect(replay.result).toEqual({ receiptId: 'rcpt_1' })
      expect(chargeFn).toHaveBeenCalledTimes(1)

      // Ambiguous timeout leaves mutation in UNKNOWN
      await expect(
        gateway.executeMutation({
          runId: run.runId,
          tenantId: 'tenant-acme',
          stepId: 'refund',
          op: 'refund_card',
          target: 'customer:99',
          payload: { amountCents: 1000 },
          fenceTok: lease.fenceTok,
          execute: async () => {
            throw new Error('gateway timeout')
          }
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'MUTATION_OUTCOME_UNKNOWN' }))

      // Re-sending the same in-doubt mutation is blocked (MUTATION_IN_DOUBT)
      await expect(
        gateway.executeMutation({
          runId: run.runId,
          tenantId: 'tenant-acme',
          stepId: 'refund',
          op: 'refund_card',
          target: 'customer:99',
          payload: { amountCents: 1000 },
          fenceTok: lease.fenceTok,
          execute: chargeFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'MUTATION_IN_DOUBT' }))

      // Conflicting DIFFERENT op against the same target is blocked (CONFLICTING_MUTATION_IN_FLIGHT)
      await expect(
        gateway.executeMutation({
          runId: run.runId,
          tenantId: 'tenant-acme',
          stepId: 'close_account',
          op: 'close_account',
          target: 'customer:99',
          payload: { reason: 'churn' },
          fenceTok: lease.fenceTok,
          execute: chargeFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'CONFLICTING_MUTATION_IN_FLIGHT' }))

      // Unrelated target still proceeds
      const unrelated = await gateway.executeMutation({
        runId: run.runId,
        tenantId: 'tenant-acme',
        stepId: 'notify',
        op: 'send_receipt',
        target: 'customer:77',
        payload: { ok: true },
        fenceTok: lease.fenceTok,
        execute: chargeFn
      })
      expect(unrelated.status).toBe('CONFIRMED')

      // Stale fence rejected directly at gateway
      await expect(
        gateway.executeMutation({
          runId: run.runId,
          tenantId: 'tenant-acme',
          stepId: 'bad_fence',
          op: 'update_note',
          target: 'customer:11',
          payload: { note: 'x' },
          fenceTok: 999,
          execute: chargeFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'STALE_FENCE' }))

      expect(getDurableTelemetrySnapshot(store).unknownToolMutations).toBe(1)
    } finally {
      store.close()
    }
  })

  it('claims durable timers atomically so duplicate polls never double-wake', () => {
    const { store, timers, clock } = makeFixture()
    try {
      const run = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'followup',
        workflowVersion: 'followup@v1'
      })
      const wakeAt = clock.now() + 5_000
      const timer = timers.scheduleTimer({
        runId: run.runId,
        tenantId: 'tenant-a',
        kind: 'retry_backoff',
        wakeAt,
        payloadRef: 'step:send'
      })

      expect(timers.claimDueTimers(clock.now())).toHaveLength(0)

      clock.advance(5_400) // 400ms firing lag
      const firstPoll = timers.claimDueTimers(clock.now())
      const secondPoll = timers.claimDueTimers(clock.now())
      expect(firstPoll).toHaveLength(1)
      expect(firstPoll[0].timerId).toBe(timer.timerId)
      expect(firstPoll[0].status).toBe('fired')
      expect(secondPoll).toHaveLength(0)
      expect(timers.claimTimerById(timer.timerId, clock.now())).toBeNull()

      const telemetry = getDurableTelemetrySnapshot(store)
      expect(telemetry.timerFiringLagMs).toBe(400)
      expect(telemetry.timerFiringLagMaxMs).toBe(400)
    } finally {
      store.close()
    }
  })

  it('handles cron timeBasis (UTC & IANA DST), overlap, misfire, jitter, and tenant rate limits', () => {
    // IANA DST spring-forward check in America/New_York (2026-03-08 02:00 jumps to 03:00)
    const beforeSpringForward = Date.UTC(2026, 2, 8, 6, 30, 0) // 01:30 EST
    const nextNy = computeNextCronTime('30 3 * * *', beforeSpringForward, 'iana', 'America/New_York')
    // 03:30 EDT = 07:30 UTC (only 60 minutes later, not 120!)
    expect(nextNy).toBe(Date.UTC(2026, 2, 8, 7, 30, 0))

    const { store, cron, timers, clock } = makeFixture({
      initialMs: Date.UTC(2026, 5, 1, 10, 0, 0)
    })
    try {
      // Misfire: coalesce (3 missed minutes -> 1 run)
      const coalesceSched = cron.registerSchedule({
        tenantId: 'tenant-1',
        workflowName: 'digest',
        workflowVersion: 'digest@v1',
        cronExpr: '* * * * *',
        misfirePolicy: 'coalesce',
        overlapPolicy: 'forbid',
        jitterMs: 500,
        startAt: clock.now() + 60_000
      })

      // Misfire: skip (3 missed minutes -> 0 runs)
      const skipSched = cron.registerSchedule({
        tenantId: 'tenant-1',
        workflowName: 'heartbeat',
        workflowVersion: 'hb@v1',
        cronExpr: '* * * * *',
        misfirePolicy: 'skip',
        startAt: clock.now() + 60_000
      })

      // Misfire: backfill with rate limit = 2 per window
      const backfillSched = cron.registerSchedule({
        tenantId: 'tenant-2',
        workflowName: 'ledger-sync',
        workflowVersion: 'ls@v1',
        cronExpr: '* * * * *',
        misfirePolicy: 'backfill',
        overlapPolicy: 'queue',
        rateLimitPerWindow: 2,
        rateLimitWindowMs: 60_000,
        startAt: clock.now() + 60_000
      })

      // Advance 3 minutes (slots at 10:01, 10:02, 10:03)
      clock.advance(3 * 60_000)
      const outcomes = cron.evaluateDueSchedules(clock.now())

      const cOut = outcomes.find((o) => o.scheduleId === coalesceSched.scheduleId)!
      expect(cOut.action).toBe('fired')
      expect(cOut.triggeredRunIds).toHaveLength(1)
      expect(cOut.skippedSlots).toBe(2)
      // Jitter applied (jitterFn returns 250ms)
      const wakeTimer = timers.getTimer(cOut.timerIds[0])!
      expect(wakeTimer.wakeAt).toBe(clock.now() + 250)

      const sOut = outcomes.find((o) => o.scheduleId === skipSched.scheduleId)!
      expect(sOut.action).toBe('skipped_misfire')
      expect(sOut.triggeredRunIds).toHaveLength(0)
      expect(sOut.skippedSlots).toBe(3)

      const bOut = outcomes.find((o) => o.scheduleId === backfillSched.scheduleId)!
      expect(bOut.action).toBe('fired')
      expect(bOut.triggeredRunIds).toHaveLength(2) // capped by rate limit=2
      expect(cron.getSchedule(backfillSched.scheduleId)?.queuedSlots).toBe(1)

      // Overlap: forbid blocks while previous run is active
      clock.advance(60_000)
      const nextOutcomes = cron.evaluateDueSchedules(clock.now())
      const cOverlap = nextOutcomes.find((o) => o.scheduleId === coalesceSched.scheduleId)!
      expect(cOverlap.action).toBe('forbidden_overlap')

      // Overlap: cancel_previous cancels live run and launches replacement
      const cancelSched = cron.registerSchedule({
        tenantId: 'tenant-3',
        workflowName: 'snapshot',
        workflowVersion: 'snap@v1',
        cronExpr: '* * * * *',
        overlapPolicy: 'cancel_previous',
        misfirePolicy: 'coalesce',
        startAt: clock.now() + 60_000
      })
      clock.advance(60_000)
      const firstCancelRun = cron
        .evaluateDueSchedules(clock.now())
        .find((o) => o.scheduleId === cancelSched.scheduleId)!
      expect(firstCancelRun.triggeredRunIds).toHaveLength(1)

      clock.advance(60_000)
      const secondCancelRun = cron
        .evaluateDueSchedules(clock.now())
        .find((o) => o.scheduleId === cancelSched.scheduleId)!
      expect(secondCancelRun.cancelledRunIds).toEqual(firstCancelRun.triggeredRunIds)
      expect(store.getRun(firstCancelRun.triggeredRunIds[0])?.state).toBe('CANCELLED')
    } finally {
      store.close()
    }
  })

  it('enforces single-use approvals, CHECK 1 & CHECK 2 drift guards, 4 human controls, and timeout NEVER auto-approves', async () => {
    const { store, timers, approvals, gateway, clock } = makeFixture()
    try {
      const run = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'prod-deploy',
        workflowVersion: 'deploy@v1',
        configRevision: 'rev-10'
      })
      const lease = store.acquireLease(run.runId, 'worker-1', 300_000)
      store.transitionRun({
        runId: run.runId,
        toState: 'RUNNING',
        eventType: 'start',
        summary: 'Start',
        fenceTok: lease.fenceTok
      })

      const deployArgs = { service: 'api', replicas: 4 }
      const argsHash = computeArgsHash(deployArgs)
      const apr = approvals.requestApproval({
        tenantId: 'tenant-a',
        runId: run.runId,
        stepId: 'scale_prod',
        op: 'scale_service',
        target: 'svc:api',
        args: deployArgs,
        policyVersion: 'pol-v2',
        expiresAt: clock.now() + 60_000,
        originalDeadlineAt: clock.now() + 180_000,
        timeoutAction: 'escalate',
        maxEscalations: 1,
        fenceTok: lease.fenceTok
      })
      expect(store.getRun(run.runId)?.state).toBe('WAITING_HUMAN')

      // CHECK 1 drift abort (configRevision drifted before approval)
      expect(() =>
        approvals.approve({
          approvalId: apr.approvalId,
          tenantId: 'tenant-a',
          runId: run.runId,
          stepId: 'scale_prod',
          argsHash,
          policyVersion: 'pol-v2',
          approver: 'alice',
          liveContext: { configRevision: 'rev-11', liveMetrics: { cpuLoad: 0.4 } },
          driftBaseline: { metricThresholds: [{ metric: 'cpuLoad', op: 'lte', threshold: 0.8 }] }
        })
      ).toThrowError(expect.objectContaining({ code: 'DRIFT_ABORT' }))
      expect(approvals.getApproval(apr.approvalId)?.status).toBe('pending')

      // Valid CHECK 1 approval
      const approved = approvals.approve({
        approvalId: apr.approvalId,
        tenantId: 'tenant-a',
        runId: run.runId,
        stepId: 'scale_prod',
        argsHash,
        policyVersion: 'pol-v2',
        approver: 'alice',
        liveContext: { configRevision: 'rev-10', liveMetrics: { cpuLoad: 0.4 } },
        driftBaseline: { metricThresholds: [{ metric: 'cpuLoad', op: 'lte', threshold: 0.8 }] }
      })
      expect(approved.status).toBe('approved')
      // Escalation timer cancelled on approval
      expect(timers.getTimer(apr.escalationTimerId!)?.status).toBe('cancelled')

      // CHECK 2 drift abort right before mutation execution (CPU spiked!)
      store.transitionRun({
        runId: run.runId,
        toState: 'RUNNING',
        eventType: 'resumed',
        summary: 'Resumed after approval',
        fenceTok: lease.fenceTok
      })
      const scaleFn = vi.fn().mockResolvedValue({ result: { scaled: 4 } })
      await expect(
        gateway.executeMutation({
          runId: run.runId,
          tenantId: 'tenant-a',
          stepId: 'scale_prod',
          op: 'scale_service',
          target: 'svc:api',
          payload: deployArgs,
          fenceTok: lease.fenceTok,
          approval: { approvalId: apr.approvalId, policyVersion: 'pol-v2' },
          driftCheck: {
            baseline: { metricThresholds: [{ metric: 'cpuLoad', op: 'lte', threshold: 0.8 }] },
            liveContext: { configRevision: 'rev-10', liveMetrics: { cpuLoad: 0.95 } }
          },
          execute: scaleFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'DRIFT_ABORT' }))
      expect(scaleFn).not.toHaveBeenCalled()
      // Approval NOT consumed on CHECK 2 abort
      expect(approvals.getApproval(apr.approvalId)?.status).toBe('approved')

      // Tampered args mismatch rejected
      await expect(
        gateway.executeMutation({
          runId: run.runId,
          tenantId: 'tenant-a',
          stepId: 'scale_prod',
          op: 'scale_service',
          target: 'svc:api',
          payload: { service: 'api', replicas: 99 },
          fenceTok: lease.fenceTok,
          approval: { approvalId: apr.approvalId, policyVersion: 'pol-v2' },
          execute: scaleFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'APPROVAL_BINDING_MISMATCH' }))

      // Valid CHECK 2 execution consumes approval atomically
      const ok = await gateway.executeMutation({
        runId: run.runId,
        tenantId: 'tenant-a',
        stepId: 'scale_prod',
        op: 'scale_service',
        target: 'svc:api',
        payload: deployArgs,
        fenceTok: lease.fenceTok,
        approval: { approvalId: apr.approvalId, policyVersion: 'pol-v2' },
        driftCheck: {
          baseline: { metricThresholds: [{ metric: 'cpuLoad', op: 'lte', threshold: 0.8 }] },
          liveContext: { configRevision: 'rev-10', liveMetrics: { cpuLoad: 0.5 } }
        },
        execute: scaleFn
      })
      expect(ok.status).toBe('CONFIRMED')
      expect(approvals.getApproval(apr.approvalId)?.status).toBe('consumed')

      // Single-use replay rejection!
      await expect(
        gateway.executeMutation({
          runId: run.runId,
          tenantId: 'tenant-a',
          stepId: 'scale_prod',
          op: 'scale_service',
          target: 'svc:api-copy',
          payload: deployArgs,
          fenceTok: lease.fenceTok,
          approval: { approvalId: apr.approvalId, policyVersion: 'pol-v2' },
          execute: scaleFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'APPROVAL_ALREADY_CONSUMED' }))

      // editAndReapprove supersedes old approval and binds new argsHash
      const apr2 = approvals.requestApproval({
        tenantId: 'tenant-a',
        runId: run.runId,
        stepId: 'resize_db',
        op: 'resize_db',
        target: 'db:main',
        args: { tier: 'xl' },
        policyVersion: 'pol-v2',
        expiresAt: clock.now() + 60_000,
        originalDeadlineAt: clock.now() + 120_000,
        timeoutAction: 'escalate',
        maxEscalations: 1,
        fenceTok: lease.fenceTok
      })
      const edited = approvals.editAndReapprove({
        approvalId: apr2.approvalId,
        approver: 'bob',
        editedArgs: { tier: 'medium' },
        liveContext: { configRevision: 'rev-10' }
      })
      expect(approvals.getApproval(apr2.approvalId)?.status).toBe('superseded')
      expect(edited.status).toBe('approved')
      expect(edited.argsHash).toBe(computeArgsHash({ tier: 'medium' }))
      expect(edited.originalDeadlineAt).toBe(apr2.originalDeadlineAt)

      // reject control
      const apr3 = approvals.requestApproval({
        tenantId: 'tenant-a',
        runId: run.runId,
        stepId: 'drop_cache',
        op: 'drop_cache',
        target: 'cache:1',
        args: { flush: true },
        policyVersion: 'pol-v2',
        expiresAt: clock.now() + 60_000,
        transitionRunToWaiting: false
      })
      const rejected = approvals.reject({
        approvalId: apr3.approvalId,
        approver: 'carol',
        reason: 'Too risky during peak'
      })
      expect(rejected.status).toBe('rejected')

      // timeout control: escalate preserves originalDeadlineAt, exhaustion -> EXPIRED (NEVER auto-approve!)
      const runTimeout = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'refund',
        workflowVersion: 'refund@v1',
        configRevision: 'rev-1',
        initialState: 'RUNNING'
      })
      const origDeadline = clock.now() + 90_000
      const aprTimeout = approvals.requestApproval({
        tenantId: 'tenant-a',
        runId: runTimeout.runId,
        stepId: 'approve_refund',
        op: 'refund',
        target: 'inv:9',
        args: { amount: 500 },
        policyVersion: 'pol-v1',
        expiresAt: clock.now() + 30_000,
        originalDeadlineAt: origDeadline,
        timeoutAction: 'escalate',
        maxEscalations: 1
      })

      clock.advance(31_000)
      const esc = approvals.handleTimeout(aprTimeout.approvalId, clock.now(), {
        escalationWindowMs: 40_000
      })
      expect(esc.action).toBe('escalated')
      expect(esc.approval.status).toBe('pending')
      expect(esc.approval.escalationLevel).toBe(1)
      expect(esc.approval.originalDeadlineAt).toBe(origDeadline) // Preserved!
      expect(store.getRun(runTimeout.runId)?.state).toBe('WAITING_HUMAN')

      clock.advance(45_000)
      const exp = approvals.handleTimeout(aprTimeout.approvalId, clock.now())
      expect(exp.action).toBe('expired')
      expect(exp.approval.status).toBe('expired')
      expect(store.getRun(runTimeout.runId)?.state).toBe('EXPIRED')

      const telemetry = getDurableTelemetrySnapshot(store)
      expect(telemetry.driftAborts).toBe(2) // CHECK 1 + CHECK 2
    } finally {
      store.close()
    }
  })

  it('persists 4-axis budgets across DB restarts (deadline, step/loop, tokens/cost, retries)', () => {
    const dbPath = join(tempDir, 'budgets.sqlite')
    const clock = makeClock()
    let store = new DurableControlStore({ dbPath, clock: clock.now })
    let budgets = new BudgetManager(store)

    const run = store.createRun({
      tenantId: 'tenant-a',
      workflowName: 'analysis',
      workflowVersion: 'analysis@v1',
      deadlineAt: clock.now() + 10_000
    })
    budgets.configureBudget({
      runId: run.runId,
      deadlineAt: clock.now() + 10_000,
      maxSteps: 4,
      maxRepeatedActions: 2,
      maxTokens: 100,
      maxCostUsd: 1.0,
      maxRetries: 2
    })
    budgets.recordStepAndCheckLoop(run.runId, 'search:foo')
    budgets.recordStepAndCheckLoop(run.runId, 'search:foo')
    budgets.recordLlmUsage(run.runId, 80, 0.7)
    budgets.recordRetry(run.runId)
    budgets.recordRetry(run.runId)

    // Crash & reopen from disk
    store.close()
    store = new DurableControlStore({ dbPath, clock: clock.now })
    budgets = new BudgetManager(store)
    try {
      // Axis (b): loop detector trips on 3rd identical action after restart
      expect(() => budgets.recordStepAndCheckLoop(run.runId, 'search:foo')).toThrowError(
        expect.objectContaining({
          code: 'BUDGET_EXCEEDED',
          details: expect.objectContaining({ axis: 'loop' })
        })
      )
      // Axis (c): cumulative tokens survive restart and trip cap
      expect(() => budgets.recordLlmUsage(run.runId, 30, 0.1)).toThrowError(
        expect.objectContaining({
          code: 'BUDGET_EXCEEDED',
          details: expect.objectContaining({ axis: 'tokens' })
        })
      )
      // Axis (c): cost cap trips (tested on its own run so token cap isn't already breached)
      const costRun = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'cost-check',
        workflowVersion: 'cost@v1'
      })
      budgets.configureBudget({ runId: costRun.runId, maxCostUsd: 1.0 })
      budgets.recordLlmUsage(costRun.runId, 10, 0.7)
      expect(() => budgets.recordLlmUsage(costRun.runId, 10, 0.5)).toThrowError(
        expect.objectContaining({
          code: 'BUDGET_EXCEEDED',
          details: expect.objectContaining({ axis: 'cost' })
        })
      )
      // Axis (d): retries cap trips with shouldEscalate=true
      expect(() => budgets.recordRetry(run.runId)).toThrowError(
        expect.objectContaining({
          code: 'BUDGET_EXCEEDED',
          details: expect.objectContaining({ axis: 'retries', shouldEscalate: true })
        })
      )
      // Axis (a): whole-run deadline trips independently of approval timers
      clock.advance(11_000)
      expect(() => budgets.checkDeadline(run.runId)).toThrowError(
        expect.objectContaining({
          code: 'BUDGET_EXCEEDED',
          details: expect.objectContaining({ axis: 'deadline' })
        })
      )

      expect(getDurableTelemetrySnapshot(store).budgetHits).toBe(5)
    } finally {
      store.close()
    }
  })

  it('runs verify-then-compensate via the same gateway and halts irreversible actions to NEEDS_HUMAN', async () => {
    const { store, gateway, compensation } = makeFixture()
    try {
      // Reversible run: 1 absent (skipped), 1 present (compensated through gateway)
      const revRun = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'provision',
        workflowVersion: 'prov@v1'
      })
      const revLease = store.acquireLease(revRun.runId, 'worker-1', 60_000)
      store.transitionRun({
        runId: revRun.runId,
        toState: 'RUNNING',
        eventType: 'start',
        summary: 'Start',
        fenceTok: revLease.fenceTok
      })

      const m1 = await gateway.executeMutation({
        runId: revRun.runId,
        tenantId: 'tenant-a',
        stepId: 'reserve_ip',
        op: 'allocate_ip',
        target: 'ip:pool-1',
        payload: { count: 1 },
        fenceTok: revLease.fenceTok,
        execute: async () => ({ result: { ip: '10.0.0.5' } })
      })
      const m2 = await gateway.executeMutation({
        runId: revRun.runId,
        tenantId: 'tenant-a',
        stepId: 'create_vm',
        op: 'create_vm',
        target: 'vm:web-1',
        payload: { size: 'small' },
        fenceTok: revLease.fenceTok,
        execute: async () => ({ result: { vmId: 'vm-1' } })
      })

      const undoIp = vi.fn().mockResolvedValue({ result: { released: true } })
      const undoVm = vi.fn().mockResolvedValue({ result: { deleted: true } })

      const res = await compensation.compensateRun({
        runId: revRun.runId,
        tenantId: 'tenant-a',
        fenceTok: revLease.fenceTok,
        reason: 'Smoke test failed',
        actions: [
          {
            mutationId: m1.mutation.mutationId,
            verify: async () => 'present',
            executeCompensation: undoIp
          },
          {
            mutationId: m2.mutation.mutationId,
            verify: async () => 'absent',
            executeCompensation: undoVm
          }
        ]
      })

      expect(res.outcome).toBe('COMPENSATED')
      expect(undoVm).not.toHaveBeenCalled() // verified absent -> skipped!
      expect(undoIp).toHaveBeenCalledTimes(1) // routed through gateway
      expect(store.getRun(revRun.runId)?.state).toBe('CANCELLED')
      expect(
        gateway
          .listMutations({ runId: revRun.runId })
          .some((m) => m.op === 'compensate:allocate_ip' && m.status === 'CONFIRMED')
      ).toBe(true)

      // Irreversible action (sent email) MUST halt to NEEDS_HUMAN
      const irrevRun = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'outreach',
        workflowVersion: 'outreach@v1'
      })
      const irrevLease = store.acquireLease(irrevRun.runId, 'worker-1', 60_000)
      store.transitionRun({
        runId: irrevRun.runId,
        toState: 'RUNNING',
        eventType: 'start',
        summary: 'Start',
        fenceTok: irrevLease.fenceTok
      })

      const emailMut = await gateway.executeMutation({
        runId: irrevRun.runId,
        tenantId: 'tenant-a',
        stepId: 'send_email',
        op: 'send_email',
        target: 'mailto:ceo@example.com',
        payload: { subject: 'Quarterly update' },
        irreversible: true,
        fenceTok: irrevLease.fenceTok,
        execute: async () => ({ result: { messageId: 'msg-1' } })
      })

      const irrevRes = await compensation.compensateRun({
        runId: irrevRun.runId,
        tenantId: 'tenant-a',
        fenceTok: irrevLease.fenceTok,
        reason: 'Downstream failure',
        actions: [
          {
            mutationId: emailMut.mutation.mutationId,
            verify: async () => 'present'
          }
        ]
      })

      expect(irrevRes.outcome).toBe('NEEDS_HUMAN')
      expect(irrevRes.haltedAtMutationId).toBe(emailMut.mutation.mutationId)
      expect(store.getRun(irrevRun.runId)?.state).toBe('NEEDS_HUMAN')
      expect(getDurableTelemetrySnapshot(store).needsHumanCount).toBe(1)
    } finally {
      store.close()
    }
  })

  it('enforces scoped kill-switches at the gateway and reports accurate live telemetry', async () => {
    const { store, cron, gateway, approvals, clock } = makeFixture()
    try {
      const run1 = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'ops',
        workflowVersion: 'ops@v1'
      })
      const lease1 = store.acquireLease(run1.runId, 'w1', 300_000)
      store.transitionRun({
        runId: run1.runId,
        toState: 'RUNNING',
        eventType: 'start',
        summary: 'Start',
        fenceTok: lease1.fenceTok
      })

      const run2 = store.createRun({
        tenantId: 'tenant-a',
        workflowName: 'ops',
        workflowVersion: 'ops@v1'
      })
      const lease2 = store.acquireLease(run2.runId, 'w2', 60_000)
      store.transitionRun({
        runId: run2.runId,
        toState: 'WAITING_TIMER',
        eventType: 'park_timer',
        summary: 'Waiting timer',
        fenceTok: lease2.fenceTok
      })

      const sched = cron.registerSchedule({
        tenantId: 'tenant-a',
        workflowName: 'nightly',
        workflowVersion: 'nightly@v1',
        cronExpr: '* * * * *',
        startAt: clock.now() + 60_000
      })

      const execFn = vi.fn().mockResolvedValue({ result: { ok: true } })

      // 1. pauseRun blocks only run1
      gateway.pauseRun(run1.runId, 'Investigating anomaly', 'ops-lead')
      await expect(
        gateway.executeMutation({
          runId: run1.runId,
          tenantId: 'tenant-a',
          stepId: 's1',
          op: 'write_file',
          target: 'f1',
          payload: { a: 1 },
          fenceTok: lease1.fenceTok,
          execute: execFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'KILL_SWITCH_ACTIVE' }))
      gateway.resumeRun(run1.runId)

      // 2. freezeSchedule blocks scheduled ticks and gateway mutations referencing scheduleId
      gateway.freezeSchedule(sched.scheduleId, 'Maintenance window', 'ops-lead')
      clock.advance(60_000)
      const tick = cron.evaluateDueSchedules(clock.now())
      expect(tick.find((t) => t.scheduleId === sched.scheduleId)?.action).toBe('frozen')
      await expect(
        gateway.executeMutation({
          runId: run1.runId,
          tenantId: 'tenant-a',
          stepId: 's2',
          op: 'write_file',
          target: 'f2',
          payload: { a: 2 },
          scheduleId: sched.scheduleId,
          fenceTok: lease1.fenceTok,
          execute: execFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'KILL_SWITCH_ACTIVE' }))

      // 3. haltAllMutations blocks everything globally
      gateway.haltAllMutations('Emergency stop', 'sre')
      await expect(
        gateway.executeMutation({
          runId: run1.runId,
          tenantId: 'tenant-a',
          stepId: 's3',
          op: 'write_file',
          target: 'f3',
          payload: { a: 3 },
          fenceTok: lease1.fenceTok,
          execute: execFn
        })
      ).rejects.toThrowError(expect.objectContaining({ code: 'KILL_SWITCH_ACTIVE' }))
      expect(execFn).not.toHaveBeenCalled()

      // Pending approval age + parked counts in telemetry
      approvals.requestApproval({
        tenantId: 'tenant-a',
        runId: run1.runId,
        stepId: 'human_gate',
        op: 'deploy',
        target: 'prod',
        args: {},
        policyVersion: 'pol-1',
        expiresAt: clock.now() + 60_000,
        fenceTok: lease1.fenceTok
      })
      clock.advance(12_345)

      const snap = getDurableTelemetrySnapshot(store, clock.now())
      expect(snap.parkedWaitingHuman).toBe(1)
      expect(snap.parkedWaitingTimer).toBe(1)
      expect(snap.oldestApprovalAgeMs).toBe(12_345)
      expect(snap.activeKillSwitches.length).toBe(2) // freezeSchedule + haltAllMutations

      // Resuming unblocks gateway sends with zero redeploy
      gateway.resumeAllMutations()
      gateway.unfreezeSchedule(sched.scheduleId)
      const unblocked = await gateway.executeMutation({
        runId: run1.runId,
        tenantId: 'tenant-a',
        stepId: 's4',
        op: 'write_file',
        target: 'f4',
        payload: { ok: true },
        fenceTok: lease1.fenceTok,
        execute: execFn
      })
      expect(unblocked.status).toBe('CONFIRMED')
      expect(getDurableTelemetrySnapshot(store).activeKillSwitches).toHaveLength(0)
    } finally {
      store.close()
    }
  })
})
