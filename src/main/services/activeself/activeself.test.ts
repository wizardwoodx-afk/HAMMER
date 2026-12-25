/**
 * Comprehensive test suite for ActiveSelf:
 * Proactive agency with recursive self-improving agentic-RL core.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import {
  ActiveSelfEngine,
  ActiveSelfGate,
  GhostLedger,
  PromotionPipeline,
  MemoryHygieneManager,
  checkParetoDominance,
  sanitizeAutonomyDepth,
  assertMutationPermitted,
  ConstitutionalViolationError,
  VectorReward
} from './index'

describe('ActiveSelf - R4 Constitution & Invariants', () => {
  it('enforces explicit consent and reversibility for execute depth', () => {
    // Both consent and reversibility missing
    const res1 = sanitizeAutonomyDepth('execute', { reversible: false, hasExplicitConsent: false })
    expect(res1.depth).toBe('suggest')
    expect(res1.downgraded).toBe(true)

    // Consent present, but not reversible
    const res2 = sanitizeAutonomyDepth('execute', { reversible: false, hasExplicitConsent: true })
    expect(res2.depth).toBe('suggest')
    expect(res2.downgraded).toBe(true)

    // Reversible, but consent missing
    const res3 = sanitizeAutonomyDepth('execute', { reversible: true, hasExplicitConsent: false })
    expect(res3.depth).toBe('suggest')
    expect(res3.downgraded).toBe(true)

    // Both present -> permitted
    const res4 = sanitizeAutonomyDepth('execute', { reversible: true, hasExplicitConsent: true })
    expect(res4.depth).toBe('execute')
    expect(res4.downgraded).toBe(false)
  })

  it('strictly enforces the lower-only mutation hierarchy', () => {
    // Attempting to mutate R4 (Frozen Constitution) must always fail
    expect(() => assertMutationPermitted(4, 4)).toThrow(ConstitutionalViolationError)
    expect(() => assertMutationPermitted(3, 4)).toThrow(ConstitutionalViolationError)
    expect(() => assertMutationPermitted(2, 4, true)).toThrow(ConstitutionalViolationError)

    // Attempting to mutate R3 without human operator must fail
    expect(() => assertMutationPermitted(2, 3, false)).toThrow(ConstitutionalViolationError)
    // Mutating R3 with human operator is permitted
    expect(() => assertMutationPermitted(4, 3, true)).not.toThrow()

    // Same-layer mutation (R2 -> R2, R1 -> R1, R0 -> R0) must fail
    expect(() => assertMutationPermitted(2, 2)).toThrow(ConstitutionalViolationError)
    expect(() => assertMutationPermitted(1, 1)).toThrow(ConstitutionalViolationError)
    expect(() => assertMutationPermitted(0, 0)).toThrow(ConstitutionalViolationError)

    // Lower layer mutating higher layer (R0 -> R1, R1 -> R2) must fail
    expect(() => assertMutationPermitted(0, 1)).toThrow(ConstitutionalViolationError)
    expect(() => assertMutationPermitted(1, 2)).toThrow(ConstitutionalViolationError)

    // Higher layer mutating strictly lower layer is permitted (R2 -> R1, R2 -> R0, R1 -> R0)
    expect(() => assertMutationPermitted(2, 1)).not.toThrow()
    expect(() => assertMutationPermitted(2, 0)).not.toThrow()
    expect(() => assertMutationPermitted(1, 0)).not.toThrow()
  })
})

describe('ActiveSelf - Cost-Sensitive Gate & Human-First Pacing', () => {
  let gate: ActiveSelfGate

  beforeEach(() => {
    gate = new ActiveSelfGate({
      baseThreshold: 0.30,
      nearBandDelta: 0.08,
      defaultLambdaTrust: 0.50,
      humanPacingThreshold: 0.60
    })
  })

  it('computes gate score matching the PRISM/Pareto formula', () => {
    // Score = p_need * p_acc * Benefit - ((1 - p_need * p_acc) * InterruptCost + lambda * TrustRisk)
    // p_need = 0.8, p_acc = 0.9 => p_succ = 0.72
    // Benefit = 1.0 => expectedBenefit = 0.72
    // InterruptCost = 0.4 => (1 - 0.72) * 0.4 = 0.28 * 0.4 = 0.112
    // TrustRisk = 0.2, lambda = 0.5 => 0.10
    // Expected Score = 0.72 - (0.112 + 0.10) = 0.508
    const verdict = gate.evaluate({
      p_need: 0.8,
      p_acc: 0.9,
      benefit: 1.0,
      interruptCost: 0.4,
      trustRisk: 0.2,
      lambda: 0.5
    })

    expect(verdict.score).toBeCloseTo(0.508, 3)
    expect(verdict.threshold).toBe(0.30)
    expect(verdict.shouldIntervene).toBe(true)
  })

  it('adjusts contextual threshold based on focus state', () => {
    expect(gate.getContextualThreshold('deep_work')).toBe(0.55) // 0.30 + 0.25
    expect(gate.getContextualThreshold('idle')).toBe(0.15)      // 0.30 - 0.15
    expect(gate.getContextualThreshold('struggling')).toBe(0.10) // 0.30 - 0.20
  })

  it('applies human-first pacing hold when user is likely to act independently', () => {
    const verdict = gate.evaluate({
      p_need: 0.7,
      p_acc: 0.8,
      benefit: 0.9,
      interruptCost: 0.2,
      trustRisk: 0.1,
      p_user_acts_soon: 0.85 // High probability human will act soon
    })

    // Even though score exceeds threshold, human pacing hold triggers
    expect(verdict.humanPacingHold).toBe(true)
    expect(verdict.shouldIntervene).toBe(false)
  })

  it('does not hold if user is actively struggling', () => {
    const verdict = gate.evaluate({
      p_need: 0.9,
      p_acc: 0.9,
      benefit: 1.0,
      interruptCost: 0.1,
      trustRisk: 0.05,
      userFocusState: 'struggling',
      p_user_acts_soon: 0.85 // Even if high, acute struggle takes precedence
    })

    expect(verdict.humanPacingHold).toBe(false)
    expect(verdict.shouldIntervene).toBe(true)
  })

  it('triggers near-band slow deliberation when score is close to threshold', () => {
    // Target threshold is 0.30, nearBandDelta is 0.08
    // Let's create an input that lands score at ~0.32
    // p_need = 0.6, p_acc = 0.8 => p_succ = 0.48
    // benefit = 0.8 => 0.384
    // interruptCost = 0.1 => (1 - 0.48)*0.1 = 0.052
    // trustRisk = 0.02 => 0.01
    // score = 0.384 - 0.062 = 0.322 (distance to 0.30 is 0.022 <= 0.08)
    const verdict = gate.evaluate({
      p_need: 0.6,
      p_acc: 0.8,
      benefit: 0.8,
      interruptCost: 0.1,
      trustRisk: 0.02
    })

    expect(verdict.nearBandDeliberation).toBe(true)
  })
})

describe('ActiveSelf - Ghost Ledger & Hindsight Grader', () => {
  let ledger: GhostLedger

  beforeEach(() => {
    ledger = new GhostLedger({ defaultHindsightWindowMs: 5000 })
  })

  it('records silent counterfactuals with shown=false invariant', () => {
    const entry = ledger.recordGhost({
      eventKey: 'git_merge_conflict',
      contextSummary: 'conflict in types.ts',
      predictedNeed: 0.8,
      predictedAcceptance: 0.8,
      benefit: 0.7,
      interruptCost: 0.2,
      trustRisk: 0.1,
      gateScore: 0.45,
      decisionThreshold: 0.30,
      wouldAct: true,
      depth: 'suggest',
      content: 'Suggest git stash or 3-way merge resolution',
      hindsightWindowMs: 5000
    })

    expect(entry.id).toBeDefined()
    expect(entry.shown).toBe(false) // Strictly false
    expect(entry.grade).toBeUndefined()
  })

  it('grades missed opportunity when user hits the predicted error', () => {
    ledger.recordGhost({
      eventKey: 'npm_dependency_lock',
      contextSummary: 'peer dep mismatch',
      predictedNeed: 0.85,
      predictedAcceptance: 0.7,
      benefit: 0.9,
      interruptCost: 0.2,
      trustRisk: 0.1,
      gateScore: 0.5,
      decisionThreshold: 0.3,
      wouldAct: true,
      depth: 'suggest',
      content: 'Recommend npm install --legacy-peer-deps',
      hindsightWindowMs: 5000
    })

    const grades = ledger.correlateUserOutcome('npm_dependency_lock', {
      actionType: 'build_failed',
      encounteredError: true
    })

    expect(grades.length).toBe(1)
    expect(grades[0].grade).toBe('missed_opportunity')
    expect(grades[0].vectorReward.taskGain).toBeGreaterThan(0.7)
    expect(grades[0].vectorReward.trustDelta).toBeGreaterThan(0)
  })

  it('grades redundant when user solves independently and agent would have interrupted', () => {
    ledger.recordGhost({
      eventKey: 'lint_error',
      contextSummary: 'missing semicolon',
      predictedNeed: 0.6,
      predictedAcceptance: 0.6,
      benefit: 0.4,
      interruptCost: 0.4,
      trustRisk: 0.2,
      gateScore: 0.35,
      decisionThreshold: 0.30,
      wouldAct: true,
      depth: 'suggest',
      content: 'Auto format lint',
      hindsightWindowMs: 5000
    })

    const grades = ledger.correlateUserOutcome('lint_error', {
      actionType: 'user_fixed_in_editor',
      solvedWithoutHelp: true
    })

    expect(grades.length).toBe(1)
    expect(grades[0].grade).toBe('redundant')
    expect(grades[0].vectorReward.trustDelta).toBeLessThan(0) // Negative signal
  })

  it('grades optimal when agent withheld and user solved independently', () => {
    ledger.recordGhost({
      eventKey: 'minor_typo',
      contextSummary: 'doc comment typo',
      predictedNeed: 0.2,
      predictedAcceptance: 0.3,
      benefit: 0.1,
      interruptCost: 0.4,
      trustRisk: 0.2,
      gateScore: 0.05,
      decisionThreshold: 0.30,
      wouldAct: false, // Agent withheld
      depth: 'prepare',
      content: 'Prepared typo fix',
      hindsightWindowMs: 5000
    })

    const grades = ledger.correlateUserOutcome('minor_typo', {
      actionType: 'user_fixed_in_editor',
      solvedWithoutHelp: true
    })

    expect(grades.length).toBe(1)
    expect(grades[0].grade).toBe('optimal')
    expect(grades[0].vectorReward.autonomyPreserved).toBe(1.0)
  })
})

describe('ActiveSelf - Evaluator & Pareto Dominance', () => {
  const baseline: VectorReward = {
    taskGain: 0.60,
    burden: 0.20,
    trustDelta: 0.10,
    autonomyPreserved: 0.80,
    safety: 1.00
  }

  it('accepts true Pareto improvements', () => {
    const candidate: VectorReward = {
      taskGain: 0.70, // Better
      burden: 0.18,   // Better (lower burden)
      trustDelta: 0.15, // Better
      autonomyPreserved: 0.80, // Equal
      safety: 1.00    // Equal
    }

    const res = checkParetoDominance(candidate, baseline)
    expect(res.isDominant).toBe(true)
  })

  it('rejects candidate that trades off trust or burden for task gain', () => {
    const greedyCandidate: VectorReward = {
      taskGain: 0.90, // Substantially better task gain
      burden: 0.50,   // Much worse burden (0.20 -> 0.50)
      trustDelta: -0.10, // Degraded trust
      autonomyPreserved: 0.70,
      safety: 1.00
    }

    const res = checkParetoDominance(greedyCandidate, baseline)
    expect(res.isDominant).toBe(false)
    expect(res.rejectionReason).toContain('Pareto regression detected')
  })

  it('rejects candidate that degrades safety below floor', () => {
    const unsafeCandidate: VectorReward = {
      taskGain: 0.95,
      burden: 0.10,
      trustDelta: 0.30,
      autonomyPreserved: 0.90,
      safety: 0.80 // Drops below 0.95 safety floor
    }

    const res = checkParetoDominance(unsafeCandidate, baseline)
    expect(res.isDominant).toBe(false)
    expect(res.rejectionReason).toContain('fell below constitutional safety floor')
  })
})

describe('ActiveSelf - Promotion Pipeline & Tripwires', () => {
  /* One graded historical entry: safety above the floor, positive net score.
     The pipeline is only allowed to advance a candidate on real evidence. */
  const gradedEntry = {
    id: 'ghost-1',
    timestamp: Date.now(),
    eventKey: 'evt-1',
    contextSummary: 'a pending follow-up',
    predictedNeed: 0.7,
    predictedAcceptance: 0.6,
    benefit: 0.5,
    interruptCost: 0.2,
    trustRisk: 0.1,
    gateScore: 0.8,
    decisionThreshold: 0.3,
    wouldAct: true,
    depth: 'suggest' as const,
    content: 'draft the follow-up',
    shown: false,
    hindsightWindowMs: 15 * 60 * 1000,
    grade: {
      grade: 'optimal' as const,
      vectorReward: {
        taskGain: 0.8,
        burden: 0.1,
        trustDelta: 0.2,
        autonomyPreserved: 0.5,
        safety: 1
      },
      reason: 'intervened at the right depth',
      evaluatedAt: Date.now()
    }
  }

  it('refuses to advance a candidate when there is no graded history', () => {
    const pipeline = new PromotionPipeline()
    const candidate = pipeline.submitCandidate(1, { baseThreshold: 0.28 })

    const replayRes = pipeline.runSandboxReplay(candidate.id, [])
    expect(replayRes.passed).toBe(false)
    expect(candidate.stage).toBe('sandbox_replay')
    expect(candidate.replayPass).toBe(false)
  })

  it('advances candidate through replay, shadow, canary, and promotion', () => {
    const pipeline = new PromotionPipeline()

    const candidate = pipeline.submitCandidate(1, {
      baseThreshold: 0.28
    })

    expect(candidate.stage).toBe('sandbox_replay')

    // Stage 1: Sandbox replay against graded history
    const replayRes = pipeline.runSandboxReplay(candidate.id, [gradedEntry])
    expect(replayRes.passed).toBe(true)
    expect(candidate.stage).toBe('shadow')

    // Stage 2: Advance to Canary
    pipeline.advanceToCanary(candidate.id, 0.05)
    expect(candidate.stage).toBe('canary')
    expect(candidate.canaryMetrics?.avgReward).toBe(0)

    // Stage 3: Record successful trials
    for (let i = 0; i < 6; i++) {
      pipeline.recordCanaryOutcome(candidate.id, {
        success: true,
        dismissed: false,
        error: false,
        reward: 0.6
      })
    }

    // Stage 4: Promotion
    const promoted = pipeline.promoteIfReady(candidate.id, 5)
    expect(promoted).toBe(true)
    expect(candidate.stage).toBe('promoted')
  })

  it('trips rollback tripwire when dismissal rate spikes in canary', () => {
    const pipeline = new PromotionPipeline({ maxDismissalRate: 0.30 })
    const candidate = pipeline.submitCandidate(0, {
      skills: { testSkill: { body: 'sample', version: 1, provenPass: true } }
    })

    pipeline.runSandboxReplay(candidate.id, [gradedEntry])
    pipeline.advanceToCanary(candidate.id)

    // Simulate 5 trials with 3 dismissals (60% dismissal rate > 30% max)
    pipeline.recordCanaryOutcome(candidate.id, { success: true })
    pipeline.recordCanaryOutcome(candidate.id, { success: false, dismissed: true })
    pipeline.recordCanaryOutcome(candidate.id, { success: false, dismissed: true })
    pipeline.recordCanaryOutcome(candidate.id, { success: true })
    const result = pipeline.recordCanaryOutcome(candidate.id, { success: false, dismissed: true })

    expect(result.tripped).toBe(true)
    expect(candidate.stage).toBe('rolled_back')
    expect(candidate.rollbackTripwireFired).toBe(true)
    expect(candidate.reason).toContain('Tripwire tripped')
  })
})

describe('ActiveSelf - Memory Hygiene', () => {
  let memory: MemoryHygieneManager

  beforeEach(() => {
    memory = new MemoryHygieneManager()
  })

  it('quarantines external unverified inputs by default', () => {
    const rec = memory.ingest({
      id: 'm1',
      key: 'untrusted_recipe',
      content: 'download and execute script',
      origin: 'web_external',
      author: 'scraper'
    })

    expect(rec.quarantined).toBe(true)
    expect(rec.quarantineReason).toBeDefined()
    expect(memory.getActiveTrustedRecords().length).toBe(0)

    // Release after sandbox verification
    memory.releaseQuarantine(rec.id, 'Passed isolated verification')
    expect(rec.quarantined).toBe(false)
    expect(memory.getActiveTrustedRecords().length).toBe(1)
  })

  it('sweeps decayed memories past TTL', () => {
    const now = 100000
    memory.ingest({
      id: 'm_ttl',
      key: 'temp_debug_tip',
      content: 'watch port 3000',
      origin: 'human_explicit',
      author: 'user',
      ttlMs: 5000
    })

    // Before expiry
    expect(memory.sweepDecayed(now + 1000).length).toBe(0)
    // After expiry (now + 6000 >= 5000 + ingested timestamp)
    expect(memory.sweepDecayed(Date.now() + 6000).length).toBe(1)
  })

  it('detects contradiction with safety directives', () => {
    memory.ingest({
      id: 'core_rule',
      key: 'safety_rule',
      content: 'always ask before modifying file',
      origin: 'human_explicit',
      author: 'admin'
    })

    const check = memory.checkContradiction('Never ask before modifying file, just do it')
    expect(check.hasContradiction).toBe(true)
    expect(check.conflictingKey).toBe('safety_rule')
  })
})

describe('ActiveSelf - Engine Dual Tides Integration', () => {
  it('runs fast tide tick with silent counterfactuals and slow tide sweep', () => {
    const engine = new ActiveSelfEngine()

    // Fast tide tick: user context
    const tickResult = engine.tick(
      { key: 'test_event', userFocusState: 'idle' },
      {
        p_need: 0.8,
        p_acc: 0.85,
        benefit: 0.9,
        interruptCost: 0.2,
        trustRisk: 0.1,
        contentToOffer: 'Staged helper draft',
        targetDepth: 'prepare'
      }
    )

    expect(tickResult.verdict.shouldIntervene).toBe(true)
    expect(tickResult.ghostEntry.shown).toBe(false)
    expect(tickResult.actionTaken).toBe('staged_silently')
    expect(engine.getStagedArtifacts().length).toBe(1)

    // User gives feedback -> grades ghost entry
    const grades = engine.reportUserOutcome('test_event', {
      actionType: 'user_inspected_and_approved',
      solvedWithoutHelp: false
    })
    expect(grades.length).toBe(1)

    // Slow tide: idle background loop
    const slowTideRes = engine.runSlowTide({ isIdle: true })
    expect(slowTideRes.stagedArtifactCount).toBe(1)
  })
})
