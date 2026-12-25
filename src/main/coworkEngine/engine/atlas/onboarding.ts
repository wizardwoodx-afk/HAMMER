// Onboarding checklist state machine.

/**
 * A five-step dependency chain: engine booted, agent ready, first mission,
 * first approval, first recovery. Steps move forward only: `done` and
 * `skipped` are terminal. Evidence is pull-based (injected facades plus bus
 * flags folded in by `observe`) and always outranks manual completion.
 *
 * The engine never regresses a completed step, which is what makes this a
 * state machine rather than a fresh derivation on every poll.
 */

import type { AtlasState } from './state';
import type { Millis } from './types';
import {
  domainError,
  ok,
  ONBOARDING_STEP_IDS,
  type AtlasOptions,
  type OnboardingState,
  type OnboardingStep,
  type OnboardingStepId,
  type OnboardingStepState,
  type OnboardingVia,
  type Result,
} from './types';

/** Human copy per step, rendered verbatim by the surface layer. */
const STEP_COPY: Readonly<Record<OnboardingStepId, { readonly label: string; readonly hint: string }>> =
  Object.freeze({
    engine_booted: {
      label: 'Engine booted',
      hint: 'The engine graph is up and the event bus is flowing.',
    },
    agent_ready: {
      label: 'Agent ready',
      hint: 'The agent is configured and available.',
    },
    first_mission: {
      label: 'First mission',
      hint: 'A goal has been submitted to the orchestrator.',
    },
    first_approval: {
      label: 'First approval',
      hint: 'A human decision has landed on one risk gate.',
    },
    first_recovery: {
      label: 'First recovery',
      hint: 'A mission has been recovered from a restart — durability proven.',
    },
  });

/** Bus event types that constitute direct evidence for a step. */
const STEP_EVENT_EVIDENCE: Readonly<Partial<Record<OnboardingStepId, readonly string[]>>> = Object.freeze({
  engine_booted: ['system.boot'],
  agent_ready: ['agent.ready'],
  first_mission: ['mission.created'],
  first_approval: ['approval.resolved'],
  first_recovery: ['mission.recovered'],
});

const BOOT_FLAG = 'onboarding.engine_booted';
const FINISHED_FLAG = 'onboarding.finished_at';

/** Checklist engine over injected state, facades and clock. */
export class OnboardingEngine {
  private readonly state: AtlasState;
  private readonly options: AtlasOptions;
  private readonly now: () => Millis;
  private readonly seenEvents = new Map<OnboardingStepId, Set<string>>();

  constructor(state: AtlasState, options: AtlasOptions, now: () => Millis) {
    this.state = state;
    this.options = options;
    this.now = now;
    if (this.state.getMeta(BOOT_FLAG) === null) {
      this.state.setMeta(BOOT_FLAG, String(now()));
    }
  }

  /** Feed one bus event type into the evidence pool. */
  observe(eventType: string): void {
    for (const stepId of ONBOARDING_STEP_IDS) {
      const evidence = STEP_EVENT_EVIDENCE[stepId];
      if (evidence === undefined || !evidence.includes(eventType)) continue;
      let seen = this.seenEvents.get(stepId);
      if (seen === undefined) {
        seen = new Set();
        this.seenEvents.set(stepId, seen);
      }
      seen.add(eventType);
    }
  }

  /**
   * Evaluate evidence, advance the machine and persist transitions. Returns
   * the full state including how each step completed.
   */
  refresh(): OnboardingState {
    const nowMs = this.now();
    const evidence = this.collectEvidence();
    const states = new Map<OnboardingStepId, OnboardingStepState>();
    const completedAt = new Map<OnboardingStepId, Millis | null>();
    const via = new Map<OnboardingStepId, OnboardingVia>();

    for (const stepId of ONBOARDING_STEP_IDS) {
      const row = this.state.getOnboardingStep(stepId);
      states.set(stepId, row?.state ?? 'locked');
      completedAt.set(stepId, row?.completedAt ?? null);
      via.set(stepId, row?.via ?? null);
    }

    let gateOpen = true;
    for (const stepId of ONBOARDING_STEP_IDS) {
      const current = states.get(stepId) ?? 'locked';
      if (current === 'done' || current === 'skipped') continue;
      if (!gateOpen) {
        states.set(stepId, 'locked');
        continue;
      }
      if (evidence.get(stepId) === true) {
        const at = completedAt.get(stepId) ?? nowMs;
        states.set(stepId, 'done');
        completedAt.set(stepId, at);
        via.set(stepId, 'evidence');
        this.state.setOnboardingStep(stepId, { state: 'done', completedAt: at, via: 'evidence' });
        continue;
      }
      states.set(stepId, 'open');
      gateOpen = false;
    }

    const allTerminal = ONBOARDING_STEP_IDS.every((stepId) => {
      const state = states.get(stepId);
      return state === 'done' || state === 'skipped';
    });
    const finishedRaw = this.state.getMeta(FINISHED_FLAG);
    if (allTerminal && (finishedRaw === null || finishedRaw.length === 0)) {
      this.state.setMeta(FINISHED_FLAG, String(nowMs));
    }

    const steps: readonly OnboardingStep[] = ONBOARDING_STEP_IDS.map((stepId) => ({
      id: stepId,
      ...STEP_COPY[stepId],
      state: states.get(stepId) ?? 'locked',
      completedAt: completedAt.get(stepId) ?? null,
      via: via.get(stepId) ?? null,
    }));
    const doneCount = steps.filter((step) => step.state === 'done' || step.state === 'skipped').length;
    const finishedNum = finishedRaw === null || finishedRaw.length === 0 ? Number.NaN : Number(finishedRaw);
    return {
      steps,
      progress: steps.length === 0 ? 0 : doneCount / steps.length,
      finishedAt: Number.isFinite(finishedNum) ? finishedNum : null,
      updatedAt: nowMs,
    };
  }

  /** Manually mark the open step done. Evidence always outranks manual acts. */
  advance(stepId: OnboardingStepId): Result<OnboardingState> {
    const row = this.state.getOnboardingStep(stepId);
    if (row !== null && (row.state === 'done' || row.state === 'skipped')) {
      return { ok: false, error: domainError('CONFLICT', `step "${stepId}" is already terminal`) };
    }
    const state = this.refresh();
    const firstOpen = state.steps.find((step) => step.state !== 'done' && step.state !== 'skipped');
    if (firstOpen === undefined || firstOpen.id !== stepId) {
      return { ok: false, error: domainError('INVALID_INPUT', `step "${stepId}" is gated — complete earlier steps first`) };
    }
    const at = this.now();
    this.state.setOnboardingStep(stepId, { state: 'done', completedAt: at, via: 'manual' });
    return ok(this.refresh());
  }

  /** Skip one non-terminal step; skipped counts as done for gates and progress. */
  skip(stepId: OnboardingStepId): Result<OnboardingState> {
    const row = this.state.getOnboardingStep(stepId);
    if (row !== null && (row.state === 'done' || row.state === 'skipped')) {
      return { ok: false, error: domainError('CONFLICT', `step "${stepId}" is already terminal`) };
    }
    const at = this.now();
    this.state.setOnboardingStep(stepId, { state: 'skipped', completedAt: at, via: 'skip' });
    return ok(this.refresh());
  }

  /** Reset the checklist while preserving the boot flag. */
  reset(): OnboardingState {
    for (const stepId of ONBOARDING_STEP_IDS) {
      this.state.setOnboardingStep(stepId, { state: 'locked', completedAt: null, via: null });
    }
    this.state.setMeta(FINISHED_FLAG, '');
    return this.refresh();
  }

  /** Facade and bus evidence joined; throwing facades contribute nothing. */
  private collectEvidence(): Map<OnboardingStepId, boolean> {
    const result = new Map<OnboardingStepId, boolean>();
    result.set('engine_booted', this.state.getMeta(BOOT_FLAG) !== null);
    result.set(
      'agent_ready',
      this.safeProbe(() => {
        const status = this.options.agent?.status();
        return status !== undefined && status.state.length > 0 && status.state !== 'unconfigured';
      }),
    );
    result.set('first_mission', this.safeProbe(() => (this.options.missions?.list().length ?? 0) > 0));
    result.set(
      'first_approval',
      this.safeProbe(() => (this.options.approvals?.stats().approved24h ?? 0) > 0),
    );
    result.set('first_recovery', (this.seenEvents.get('first_recovery')?.size ?? 0) > 0);

    const busEvidence: readonly [OnboardingStepId, boolean][] = [
      ['agent_ready', (this.seenEvents.get('agent_ready')?.size ?? 0) > 0],
      ['first_mission', (this.seenEvents.get('first_mission')?.size ?? 0) > 0],
      ['first_approval', (this.seenEvents.get('first_approval')?.size ?? 0) > 0],
    ];
    for (const [stepId, seen] of busEvidence) {
      if (seen) result.set(stepId, true);
    }
    return result;
  }

  /** Probe a facade read; false on absence or throw. */
  private safeProbe(read: () => boolean): boolean {
    try {
      return read();
    } catch {
      return false;
    }
  }
}
