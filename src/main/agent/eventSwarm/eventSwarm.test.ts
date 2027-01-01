import { describe, expect, it, vi } from 'vitest'
import {
  BUILT_IN_RULES,
  EventBus,
  EventSwarmError,
  RuleEngine,
  SubagentSpawner,
  configureEventSwarm,
  createDefaultRules,
  createEventSwarm,
  getEventSwarm,
  resetEventSwarm,
  type SubagentRunHandle,
  type SubagentRunner,
  type SubagentRunnerRequest,
  type SubagentRunnerResult
} from './index'

interface DeferredHandle {
  request: SubagentRunnerRequest
  handle: SubagentRunHandle
  resolve: (result?: SubagentRunnerResult) => void
  reject: (err: Error) => void
  cancelSpy: ReturnType<typeof vi.fn>
}

function createControlledRunner() {
  const launches: DeferredHandle[] = []
  let seq = 0

  const runner: SubagentRunner = {
    spawn(request) {
      seq += 1
      const runId = `run_${seq}`
      const abortController = new AbortController()
      const cancelSpy = vi.fn(() => {
        if (!abortController.signal.aborted) abortController.abort('cancelled')
      })
      let resolveFn!: (result?: SubagentRunnerResult) => void
      let rejectFn!: (err: Error) => void
      const done = new Promise<SubagentRunnerResult>((resolve, reject) => {
        resolveFn = (result = { summary: `completed ${runId}` }) => resolve(result)
        rejectFn = reject
      })
      const handle: SubagentRunHandle = {
        runId,
        abortController,
        done,
        cancel: cancelSpy
      }
      launches.push({ request, handle, resolve: resolveFn, reject: rejectFn, cancelSpy })
      return handle
    }
  }

  return { runner, launches }
}

function createImmediateRunner() {
  const requests: SubagentRunnerRequest[] = []
  let seq = 0
  const runner: SubagentRunner = {
    spawn(request) {
      seq += 1
      requests.push(request)
      const abortController = new AbortController()
      return {
        runId: `run_${seq}`,
        abortController,
        done: Promise.resolve({ summary: `handled ${request.parentEvent.type} as ${request.role}` })
      }
    }
  }
  return { runner, requests }
}

describe('EventBus', () => {
  it('ring-buffers newest events, evicts oldest, and supports filtered subscriptions', async () => {
    let now = 1_000
    const bus = new EventBus({ capacity: 3, clock: () => now })
    const receivedWork: string[] = []
    const unsub = bus.subscribe(
      (event) => {
        receivedWork.push(event.id)
      },
      { engines: ['work'], minSeverity: 'warning' }
    )

    await bus.publish({ id: 'e1', type: 'run.failed', engine: 'work', severity: 'info' })
    now += 10
    await bus.publish({ id: 'e2', type: 'run.failed', engine: 'personal', severity: 'critical' })
    now += 10
    await bus.publish({ id: 'e3', type: 'run.failed', engine: 'work', severity: 'warning' })
    now += 10
    const fourth = await bus.publish({ id: 'e4', type: 'file.changed', engine: 'work', severity: 'high' })

    expect(fourth.accepted).toBe(true)
    if (fourth.accepted) {
      expect(fourth.droppedFromRing).toBe(1)
    }
    expect(bus.getRecent().map((e) => e.id)).toEqual(['e4', 'e3', 'e2'])
    expect(bus.getById('e1')).toBeUndefined()
    expect(receivedWork).toEqual(['e3', 'e4'])
    expect(bus.getStats().evicted).toBe(1)

    unsub()
    await bus.publish({ id: 'e5', type: 'run.failed', engine: 'work', severity: 'critical' })
    expect(receivedWork).toEqual(['e3', 'e4'])
  })

  it('isolates subscriber errors and rejects invalid or disposed publishes', async () => {
    const bus = new EventBus({ capacity: 8, subscriberTimeoutMs: 500 })
    const okEvents: string[] = []

    bus.subscribe(() => {
      throw new Error('sync boom')
    })
    bus.subscribe(async () => {
      throw new Error('async boom')
    })
    bus.subscribe((event) => {
      okEvents.push(event.id)
    })

    const result = await bus.publish({ id: 'ok-1', type: 'manual.trigger', engine: 'work' })
    expect(result.accepted).toBe(true)
    if (result.accepted) {
      expect(result.delivered).toBe(1)
      expect(result.failed).toBe(2)
    }
    expect(okEvents).toEqual(['ok-1'])
    expect(bus.getStats().subscriberErrors).toBe(2)

    const invalid = await bus.publish({
      type: 'not.a.real.event' as never,
      engine: 'work'
    })
    expect(invalid.accepted).toBe(false)
    if (!invalid.accepted) expect(invalid.reason).toBe('invalid_event')

    bus.dispose()
    const disposed = await bus.publish({ type: 'manual.trigger', engine: 'work' })
    expect(disposed.accepted).toBe(false)
    if (!disposed.accepted) expect(disposed.reason).toBe('disposed')
  })

  it('enforces backpressure when queue depth is saturated under reject strategy', async () => {
    const bus = new EventBus({
      capacity: 10,
      maxQueueDepth: 1,
      overflowStrategy: 'reject',
      subscriberTimeoutMs: 0
    })
    let releaseFirst!: () => void
    bus.subscribe(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
    )

    const firstPromise = bus.publish({ id: 'p1', type: 'file.changed', engine: 'work' })
    // Queue slot is now held by p1.
    const second = await bus.publish({ id: 'p2', type: 'file.changed', engine: 'work' })
    expect(second.accepted).toBe(false)
    if (!second.accepted) expect(second.reason).toBe('backpressure')

    releaseFirst()
    const first = await firstPromise
    expect(first.accepted).toBe(true)
    expect(bus.getStats().rejected).toBe(1)
  })
})

describe('RuleEngine', () => {
  it('ships opt-in, strictly engine-scoped built-in default rules', () => {
    expect(BUILT_IN_RULES.length).toBeGreaterThanOrEqual(6)
    for (const rule of BUILT_IN_RULES) {
      expect(rule.enabled).toBe(false)
      expect(rule.targetEngine).toBe(rule.engine)
    }

    const workTypes = new Set(
      BUILT_IN_RULES.filter((r) => r.engine === 'work').flatMap((r) => r.eventTypes)
    )
    const personalTypes = new Set(
      BUILT_IN_RULES.filter((r) => r.engine === 'personal').flatMap((r) => r.eventTypes)
    )
    expect(workTypes.has('run.failed')).toBe(true)
    expect(workTypes.has('goal.stalled')).toBe(true)
    expect(workTypes.has('approval.expired')).toBe(true)
    expect(workTypes.has('budget.warning')).toBe(true)
    expect(workTypes.has('file.changed')).toBe(true)
    expect(personalTypes.has('timer.fired')).toBe(true)

    const defaults = createDefaultRules(['builtin.work.file-changed-review'])
    expect(defaults.find((r) => r.id === 'builtin.work.file-changed-review')?.enabled).toBe(true)
    expect(defaults.find((r) => r.id === 'builtin.personal.timer-fired-briefing')?.enabled).toBe(false)
  })

  it('forbids cross-engine rule registration and cross-engine matching', () => {
    const engine = new RuleEngine()

    expect(() =>
      engine.register({
        id: 'bad-cross-engine',
        name: 'Forbidden bridge',
        engine: 'personal',
        targetEngine: 'work',
        eventTypes: ['manual.trigger'],
        targetRole: 'engineering',
        instructionTemplate: 'Should fail'
      })
    ).toThrowError(EventSwarmError)

    try {
      engine.register({
        id: 'bad-cross-engine-2',
        name: 'Forbidden bridge',
        engine: 'work',
        targetEngine: 'personal',
        eventTypes: ['manual.trigger'],
        targetRole: 'research',
        instructionTemplate: 'Should fail'
      })
    } catch (err) {
      expect((err as EventSwarmError).code).toBe('CROSS_ENGINE_SPAWN_FORBIDDEN')
    }

    engine.register({
      id: 'work-only',
      name: 'Work rule',
      engine: 'work',
      eventTypes: ['run.failed'],
      targetRole: 'engineering',
      predicate: () => true,
      instructionTemplate: 'Check failure'
    })

    const outcomes = engine.evaluate({
      id: 'evt-p1',
      type: 'run.failed',
      engine: 'personal',
      source: 'runtime',
      severity: 'critical',
      dedupeKey: 'k1',
      payload: {},
      at: 1_000
    })
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0].matched).toBe(false)
    expect(outcomes[0].reason).toBe('engine_mismatch')
  })

  it('applies predicates, sourceFilter, minSeverity, and priority sorting', () => {
    const engine = new RuleEngine()
    engine.register({
      id: 'low-prio',
      name: 'Low',
      engine: 'work',
      eventTypes: ['file.changed'],
      minSeverity: 'info',
      priority: 10,
      sourceFilter: ['fs-watcher'],
      predicate: (e) => String(e.payload.path ?? '').endsWith('.ts'),
      targetRole: 'verify',
      instructionTemplate: 'Verify ts'
    })
    engine.register({
      id: 'high-prio',
      name: 'High',
      engine: 'work',
      eventTypes: ['file.changed'],
      minSeverity: 'warning',
      priority: 90,
      sourceFilter: /^fs-/,
      targetRole: 'engineering',
      instructionTemplate: 'Inspect warning'
    })

    const matched = engine.evaluate({
      id: 'evt-1',
      type: 'file.changed',
      engine: 'work',
      source: 'fs-watcher',
      severity: 'warning',
      dedupeKey: 'file:a.ts',
      payload: { path: 'src/a.ts' },
      at: 5_000
    })
    expect(matched.filter((m) => m.matched).map((m) => m.rule.id)).toEqual([
      'high-prio',
      'low-prio'
    ])

    const filteredOut = engine.evaluate({
      id: 'evt-2',
      type: 'file.changed',
      engine: 'work',
      source: 'other-source',
      severity: 'info',
      dedupeKey: 'file:b.md',
      payload: { path: 'README.md' },
      at: 5_000
    })
    expect(filteredOut.find((m) => m.rule.id === 'high-prio')?.reason).toBe('severity_below_min')
    expect(filteredOut.find((m) => m.rule.id === 'low-prio')?.reason).toBe('source_mismatch')
  })

  it('enforces dedupe window, cooldown, and rolling-hour rate limit', () => {
    let now = 10_000_000
    const engine = new RuleEngine({ clock: () => now })
    engine.register({
      id: 'rate-rule',
      name: 'Rate limited rule',
      engine: 'work',
      eventTypes: ['run.failed'],
      targetRole: 'engineering',
      instructionTemplate: 'Diagnose',
      dedupeMs: 30_000,
      cooldownMs: 60_000,
      maxSpawnsPerHour: 2
    })

    const makeEvent = (dedupeKey: string, id: string) => ({
      id,
      type: 'run.failed' as const,
      engine: 'work' as const,
      source: 'runtime',
      severity: 'warning' as const,
      dedupeKey,
      payload: {},
      at: now
    })

    // First event matches.
    const e1 = makeEvent('err:A', 'e1')
    expect(engine.evaluate(e1, now)[0].matched).toBe(true)
    engine.recordDedupe('rate-rule', e1, now)
    engine.recordSpawn('rate-rule', now)

    // Same dedupeKey within 30s -> deduped.
    now += 10_000
    expect(engine.evaluate(makeEvent('err:A', 'e2'), now)[0].reason).toBe('deduped')

    // Different dedupeKey within 60s cooldown -> cooldown.
    expect(engine.evaluate(makeEvent('err:B', 'e3'), now)[0].reason).toBe('cooldown')

    // Past cooldown (61s), second spawn allowed.
    now += 51_000
    const e4 = makeEvent('err:B', 'e4')
    expect(engine.evaluate(e4, now)[0].matched).toBe(true)
    engine.recordDedupe('rate-rule', e4, now)
    engine.recordSpawn('rate-rule', now)

    // Past cooldown again, still within rolling hour -> rate_limited (2/2).
    now += 120_000
    expect(engine.evaluate(makeEvent('err:C', 'e5'), now)[0].reason).toBe('rate_limited')

    // Once first spawn ages past rolling 3,600,000ms window -> allowed again.
    now = 10_000_000 + 3_600_001
    expect(engine.evaluate(makeEvent('err:C', 'e6'), now)[0].matched).toBe(true)
  })
})

describe('SubagentSpawner', () => {
  it('enforces per-engine concurrency caps without cross-engine starvation', async () => {
    const { runner, launches } = createControlledRunner()
    const spawner = new SubagentSpawner({
      runner,
      maxConcurrentPerEngine: { personal: 1, work: 1 }
    })

    const ruleEngine = new RuleEngine()
    const workRule = ruleEngine.register({
      id: 'w-rule',
      name: 'Work rule',
      engine: 'work',
      eventTypes: ['run.failed'],
      targetRole: 'engineering',
      instructionTemplate: 'Fix work'
    })
    const personalRule = ruleEngine.register({
      id: 'p-rule',
      name: 'Personal rule',
      engine: 'personal',
      eventTypes: ['timer.fired'],
      targetRole: 'research',
      instructionTemplate: 'Brief personal'
    })

    const w1 = await spawner.spawn(
      {
        id: 'ew1',
        type: 'run.failed',
        engine: 'work',
        source: 'rt',
        severity: 'warning',
        dedupeKey: 'w1',
        payload: {},
        at: 100
      },
      workRule
    )
    expect(w1.status).toBe('running')

    // Second concurrent work spawn is rejected.
    await expect(
      spawner.spawn(
        {
          id: 'ew2',
          type: 'run.failed',
          engine: 'work',
          source: 'rt',
          severity: 'warning',
          dedupeKey: 'w2',
          payload: {},
          at: 110
        },
        workRule
      )
    ).rejects.toMatchObject({ code: 'CONCURRENCY_LIMIT_REACHED' })

    // Personal engine slot is isolated and still succeeds!
    const p1 = await spawner.spawn(
      {
        id: 'ep1',
        type: 'timer.fired',
        engine: 'personal',
        source: 'timer',
        severity: 'info',
        dedupeKey: 'p1',
        payload: {},
        at: 120
      },
      personalRule
    )
    expect(p1.status).toBe('running')

    // Settle work spawn and verify slot frees cleanly.
    launches[0].resolve({ summary: 'done work 1' })
    await spawner.waitFor(w1.spawnId)
    expect(spawner.get(w1.spawnId)?.status).toBe('completed')
    expect(spawner.getEngineLimits('work').active).toBe(0)

    const w3 = await spawner.spawn(
      {
        id: 'ew3',
        type: 'run.failed',
        engine: 'work',
        source: 'rt',
        severity: 'warning',
        dedupeKey: 'w3',
        payload: {},
        at: 200
      },
      workRule
    )
    expect(w3.status).toBe('running')

    // Cancel active personal spawn via AbortController.
    expect(spawner.cancel(p1.spawnId, 'user stopped')).toBe(true)
    expect(launches[1].handle.abortController.signal.aborted).toBe(true)
    expect(launches[1].cancelSpy).toHaveBeenCalledTimes(1)
    launches[1].reject(new Error('aborted'))
    launches[2].resolve({ summary: 'done work 3' })
    await spawner.waitFor()
    expect(spawner.get(p1.spawnId)?.status).toBe('cancelled')
  })

  it('prevents infinite spawn storms via maxDepth (default and explicit)', async () => {
    const { runner } = createImmediateRunner()
    const spawner = new SubagentSpawner({ runner }) // defaults: personal=0, work=2
    const ruleEngine = new RuleEngine()

    const pRule = ruleEngine.register({
      id: 'p-loop',
      name: 'Personal loop',
      engine: 'personal',
      eventTypes: ['manual.trigger'],
      targetRole: 'analyze',
      instructionTemplate: 'Analyze'
    })
    const wRule = ruleEngine.register({
      id: 'w-loop',
      name: 'Work loop',
      engine: 'work',
      eventTypes: ['manual.trigger'],
      targetRole: 'engineering',
      instructionTemplate: 'Investigate'
    })

    // Personal root spawns at depth 0; child from depth 0 would be depth 1 (>0) -> rejected.
    const pRoot = await spawner.spawn(
      {
        id: 'ep-root',
        type: 'manual.trigger',
        engine: 'personal',
        source: 'user',
        severity: 'info',
        dedupeKey: 'pr',
        payload: {},
        at: 1
      },
      pRule
    )
    expect(pRoot.depth).toBe(0)
    await expect(
      spawner.spawn(
        {
          id: 'ep-child',
          type: 'manual.trigger',
          engine: 'personal',
          source: 'agent',
          severity: 'info',
          dedupeKey: 'pc',
          payload: {},
          at: 2,
          parentRunId: pRoot.runId ?? 'run_1',
          depth: 0
        },
        pRule
      )
    ).rejects.toMatchObject({ code: 'MAX_DEPTH_EXCEEDED' })

    // Work permits depth 0 -> 1 -> 2, blocks depth 3.
    const w2 = await spawner.spawn(
      {
        id: 'ew-d2',
        type: 'manual.trigger',
        engine: 'work',
        source: 'agent',
        severity: 'info',
        dedupeKey: 'wd2',
        payload: {},
        at: 3,
        parentRunId: 'run_parent',
        depth: 1
      },
      wRule
    )
    expect(w2.depth).toBe(2)
    await expect(
      spawner.spawn(
        {
          id: 'ew-d3',
          type: 'manual.trigger',
          engine: 'work',
          source: 'agent',
          severity: 'info',
          dedupeKey: 'wd3',
          payload: {},
          at: 4,
          parentRunId: w2.runId ?? 'run_2',
          depth: 2
        },
        wRule
      )
    ).rejects.toMatchObject({ code: 'MAX_DEPTH_EXCEEDED' })
  })

  it('enforces engine-scoped permission ceiling and strips boundary tools', async () => {
    const { runner, launches } = createControlledRunner()
    const clampingSpawner = new SubagentSpawner({ runner, permissionPolicy: 'clamp' })
    const rejectingSpawner = new SubagentSpawner({ runner, permissionPolicy: 'reject' })
    const ruleEngine = new RuleEngine()

    const greedyRule = ruleEngine.register({
      id: 'greedy-personal',
      name: 'Greedy personal rule',
      engine: 'personal',
      eventTypes: ['manual.trigger'],
      targetRole: 'research',
      targetPermissionMode: 'skip',
      requestedTools: ['read_file', 'vault_read', 'secure_memory', 'credential_proxy'],
      instructionTemplate: 'Read stuff'
    })

    // Clamp mode narrows 'skip' down to parent 'plan' (stricter than personal ceiling 'manual')
    // and strips boundary tools.
    const clamped = await clampingSpawner.spawn(
      {
        id: 'e-clamp',
        type: 'manual.trigger',
        engine: 'personal',
        source: 'user',
        severity: 'info',
        dedupeKey: 'clamp',
        payload: {},
        at: 100,
        permissionMode: 'plan'
      },
      greedyRule
    )
    expect(clamped.permissionMode).toBe('plan')
    expect(clamped.requestedPermissionMode).toBe('skip')
    expect(clamped.permissionClamped).toBe(true)
    expect(clamped.requestedTools).toEqual(['read_file'])
    expect(clamped.deniedBoundaryTools).toEqual(['vault_read', 'secure_memory', 'credential_proxy'])
    expect(launches[0].request.permissionMode).toBe('plan')
    launches[0].resolve({ summary: 'safe' })
    await clampingSpawner.waitFor()

    // Reject mode refuses outright before launching runner.
    await expect(
      rejectingSpawner.spawn(
        {
          id: 'e-reject',
          type: 'manual.trigger',
          engine: 'personal',
          source: 'user',
          severity: 'info',
          dedupeKey: 'reject',
          payload: {},
          at: 110
        },
        greedyRule
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_CEILING_VIOLATED' })
    expect(launches).toHaveLength(1)
  })
})

describe('ProactiveEventSwarm', () => {
  it('spawns nothing and queues nothing in off mode', async () => {
    const { runner, requests } = createImmediateRunner()
    const swarm = createEventSwarm({
      mode: 'off',
      runner,
      enableDefaultRules: true
    })

    const outcome = await swarm.emit({
      type: 'run.failed',
      engine: 'work',
      source: 'runtime',
      severity: 'critical',
      payload: { error: 'boom' }
    })

    expect(outcome.publish.accepted).toBe(true)
    expect(outcome.spawned).toHaveLength(0)
    expect(outcome.proposals).toHaveLength(0)
    expect(requests).toHaveLength(0)
    expect(swarm.listSpawns()).toHaveLength(0)
    expect(swarm.listProposals()).toHaveLength(0)
    await swarm.dispose()
  })

  it('queues proposal cards in suggest mode until explicitly accepted or dismissed', async () => {
    let now = Date.UTC(2026, 5, 1, 14, 0, 0)
    const { runner, requests } = createImmediateRunner()
    const swarm = createEventSwarm({
      mode: 'suggest',
      runner,
      clock: () => now,
      enableDefaultRules: ['builtin.work.run-failed-diagnostics']
    })

    const first = await swarm.emit({
      type: 'run.failed',
      engine: 'work',
      source: 'runtime',
      severity: 'warning',
      dedupeKey: 'run:42',
      parentRunId: 'parent_42',
      depth: 0,
      payload: { reason: 'exit code 1' }
    })
    expect(first.spawned).toHaveLength(0)
    expect(requests).toHaveLength(0)
    expect(first.proposals).toHaveLength(1)
    expect(first.proposals[0].status).toBe('pending')
    expect(first.proposals[0].reason).toBe('suggest_mode')

    // Duplicate burst suppressed before flooding proposal inbox.
    now += 5_000
    const dup = await swarm.emit({
      type: 'run.failed',
      engine: 'work',
      source: 'runtime',
      severity: 'warning',
      dedupeKey: 'run:42',
      payload: { reason: 'exit code 1' }
    })
    expect(dup.proposals).toHaveLength(0)
    expect(dup.suppressed.some((s) => s.reason === 'deduped')).toBe(true)

    // Cross-engine accept attempt fails closed.
    await expect(
      swarm.acceptProposal(first.proposals[0].proposalId, { engine: 'personal' })
    ).rejects.toMatchObject({ code: 'CROSS_ENGINE_SPAWN_FORBIDDEN' })

    // Accept dispatches real spawn with full lineage.
    const record = await swarm.acceptProposal(first.proposals[0].proposalId, {
      engine: 'work',
      note: 'User approved diagnostics'
    })
    await swarm.spawner.waitFor(record.spawnId)
    expect(requests).toHaveLength(1)
    expect(record.parentRunId).toBe('parent_42')
    expect(record.parentEventId).toBe(first.publish.accepted ? first.publish.event.id : '')
    expect(record.depth).toBe(1)
    expect(record.proposalId).toBe(first.proposals[0].proposalId)
    expect(swarm.getSpawn(record.spawnId)?.status).toBe('completed')

    // Second proposal dismissed never spawns.
    now += 300_000
    const second = await swarm.emit({
      type: 'run.failed',
      engine: 'work',
      source: 'runtime',
      severity: 'warning',
      dedupeKey: 'run:43',
      payload: { reason: 'timeout' }
    })
    const dismissed = swarm.dismissProposal(second.proposals[0].proposalId, { note: 'not needed' })
    expect(dismissed.status).toBe('dismissed')
    expect(requests).toHaveLength(1)
    await swarm.dispose()
  })

  it('defers non-critical spawns during quiet hours (IANA timezone), allows critical bypass, and flushes later', async () => {
    // 2026-06-01T03:30:00Z = 2026-05-31 23:30 EDT in America/New_York (inside 22 -> 7 quiet hours!)
    let now = Date.UTC(2026, 5, 1, 3, 30, 0)
    const { runner, requests } = createImmediateRunner()
    const swarm = createEventSwarm({
      mode: 'auto',
      runner,
      clock: () => now,
      quietHours: {
        enabled: true,
        startHour: 22,
        endHour: 7,
        timezone: 'America/New_York',
        allowCriticalBypass: true
      },
      enableDefaultRules: ['builtin.personal.timer-fired-briefing', 'builtin.work.run-failed-diagnostics']
    })

    expect(swarm.isQuietNow(now)).toBe(true)

    // Non-critical event is deferred, NOT spawned.
    const deferredOutcome = await swarm.emit({
      type: 'timer.fired',
      engine: 'personal',
      source: 'scheduler',
      severity: 'info',
      dedupeKey: 'brief:am',
      payload: { label: 'morning brief' }
    })
    expect(deferredOutcome.spawned).toHaveLength(0)
    expect(deferredOutcome.proposals).toHaveLength(1)
    expect(deferredOutcome.proposals[0].status).toBe('deferred')
    expect(deferredOutcome.proposals[0].reason).toBe('quiet_hours')
    expect(requests).toHaveLength(0)

    // Critical event bypasses quiet hours and dispatches immediately.
    const criticalOutcome = await swarm.emit({
      type: 'run.failed',
      engine: 'work',
      source: 'runtime',
      severity: 'critical',
      dedupeKey: 'crit:1',
      payload: { error: 'data integrity alert' }
    })
    expect(criticalOutcome.spawned).toHaveLength(1)
    expect(requests).toHaveLength(1)

    // Still quiet hours -> flushDeferred does nothing.
    expect(await swarm.flushDeferred(now)).toHaveLength(0)

    // Advance to 2026-06-01T13:00:00Z = 09:00 EDT (outside quiet hours!) -> flush dispatches!
    now = Date.UTC(2026, 5, 1, 13, 0, 0)
    expect(swarm.isQuietNow(now)).toBe(false)
    const flushed = await swarm.flushDeferred(now)
    expect(flushed).toHaveLength(1)
    expect(flushed[0].engine).toBe('personal')
    expect(requests).toHaveLength(2)

    await swarm.spawner.waitFor()
    expect(swarm.getStats().spawns.completed).toBe(2)
    await swarm.dispose()
  })

  it('dispatches cleanly in auto mode, records full lineage, and honors pause/resume & invalid timezone', async () => {
    let now = Date.UTC(2026, 5, 1, 15, 0, 0)
    const { runner, requests } = createImmediateRunner()
    const swarm = createEventSwarm({
      mode: 'auto',
      runner,
      clock: () => now,
      enableDefaultRules: ['builtin.work.file-changed-review']
    })

    expect(() => swarm.setQuietHours({ timezone: 'Mars/Olympus_Mons' })).toThrowError(EventSwarmError)

    const outcome = await swarm.emit({
      type: 'file.changed',
      engine: 'work',
      source: 'watcher',
      agentId: 'agent_1',
      workspaceId: 'ws_1',
      tenantId: 'ten_1',
      severity: 'info',
      dedupeKey: 'file:index.ts',
      parentRunId: 'run_parent',
      payload: { path: 'src/index.ts' }
    })
    expect(outcome.spawned).toHaveLength(1)
    const spawned = outcome.spawned[0]
    await swarm.spawner.waitFor(spawned.spawnId)

    const lineage = swarm.getSpawn(spawned.spawnId)
    expect(lineage).toMatchObject({
      engine: 'work',
      ruleId: 'builtin.work.file-changed-review',
      targetRole: 'verify',
      parentEventId: outcome.publish.accepted ? outcome.publish.event.id : '',
      parentRunId: 'run_parent',
      parentDepth: 0,
      depth: 1,
      workspaceId: 'ws_1',
      tenantId: 'ten_1',
      agentId: 'agent_1',
      status: 'completed',
      startedAt: now,
      error: null
    })
    expect(lineage?.endedAt).not.toBeNull()
    expect(lineage?.runId).toBe('run_1')
    expect(requests).toHaveLength(1)

    // Pause blocks automatic spawns until resume.
    swarm.pause()
    expect(swarm.isPaused()).toBe(true)
    now += 120_000
    const pausedOutcome = await swarm.emit({
      type: 'file.changed',
      engine: 'work',
      source: 'watcher',
      dedupeKey: 'file:paused.ts',
      payload: { path: 'src/paused.ts' }
    })
    expect(pausedOutcome.spawned).toHaveLength(0)

    swarm.resume()
    expect(swarm.isPaused()).toBe(false)
    const status = swarm.getStatus()
    expect(status.mode).toBe('auto')
    expect(status.rules.length).toBeGreaterThanOrEqual(6)

    await swarm.dispose()
  })

  it('supports singleton helpers and fails honestly without a SubagentRunner', async () => {
    resetEventSwarm()
    const defaultSwarm = getEventSwarm()
    expect(defaultSwarm.getMode()).toBe('suggest')

    const configured = configureEventSwarm({
      mode: 'auto',
      enableDefaultRules: ['builtin.work.run-failed-diagnostics']
    })
    expect(getEventSwarm()).toBe(configured)

    const outcome = await configured.emit({
      type: 'run.failed',
      engine: 'work',
      source: 'runtime',
      severity: 'warning',
      payload: { error: 'no runner' }
    })
    expect(outcome.spawned).toHaveLength(0)
    expect(outcome.errors).toHaveLength(1)
    expect(outcome.errors[0].code).toBe('RUNNER_MISSING')
    expect(configured.listSpawns()[0]?.status).toBe('rejected')
    expect(configured.listSpawns()[0]?.rejectionCode).toBe('RUNNER_MISSING')
    resetEventSwarm()
  })
})
