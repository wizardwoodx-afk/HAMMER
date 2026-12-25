/**
 * Voice listening-session state machine.
 *
 * A pure descriptor machine over six states with a transition whitelist,
 * injected clock, and explicit deadline ticks. No timers, audio, or I/O are
 * owned here: callers drive transitions and call `tick(now)` to fire leases.
 * Every accepted transition is recorded in a bounded, auditable log.
 */
import type { SessionPolicyConfig } from './config';
import {
  type CaptureGateResult,
  type ConfirmationDecision,
  type Millis,
  type SessionSnapshot,
  type SessionState,
  type SessionTransition,
  type SessionTransitionReason
} from './types';

/** Legal state edges; anything else is rejected without changing state. */
export const ALLOWED_TRANSITIONS: Readonly<Record<SessionState, readonly SessionState[]>> = Object.freeze({
  idle: ['armed'],
  armed: ['capturing', 'speaking', 'idle'],
  capturing: ['transcribing', 'armed', 'speaking', 'idle'],
  transcribing: ['acting', 'armed', 'idle'],
  acting: ['speaking', 'armed', 'idle'],
  speaking: ['capturing', 'armed', 'idle']
});

/** Deadlines tracked by the machine, all as absolute injected-clock millis. */
interface Deadlines {
  armed: Millis | null;
  captureMax: Millis | null;
  wakeWindow: Millis | null;
  confirmation: Millis | null;
  reArmAfterSpeak: Millis | null;
}

/** A pending destructive-intent confirmation. */
interface PendingConfirmation {
  readonly intentName: string;
  readonly intentId: string;
  readonly openedAt: Millis;
}

/** Injected seams for the machine. */
export interface VoiceSessionDeps {
  readonly config: SessionPolicyConfig;
  readonly now: () => Millis;
  readonly newId: (prefix: string) => string;
  /** Fail-closed consent gate checked before arming. */
  readonly captureGate: () => CaptureGateResult;
  /** Whether a wake hit is required before capture opens. */
  readonly requiresWake: boolean;
}

/** Start result: a snapshot or a gate error. */
export type StartResult =
  | { readonly ok: true; readonly value: SessionSnapshot }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Maximum number of retained transitions. */
const MAX_TRANSITIONS = 200;

/** Pure listening-session machine. */
export class VoiceSessionMachine {
  private readonly deps: VoiceSessionDeps;
  private state: SessionState = 'idle';
  private sinceAtMs: Millis = 0;
  private sessionId: string | null = null;
  private disposed = false;
  private captureGateOpen = false;
  private captureGateDeadline: Millis | null = null;
  private pending: PendingConfirmation | null = null;
  private lastTranscript: string | null = null;
  private readonly deadlines: Deadlines = {
    armed: null,
    captureMax: null,
    wakeWindow: null,
    confirmation: null,
    reArmAfterSpeak: null
  };
  private readonly transitions: SessionTransition[] = [];
  private counters = {
    utterances: 0,
    wakeHits: 0,
    bargeIns: 0,
    timeouts: 0
  };

  /** Store injected seams and initialize deadlines. */
  constructor(deps: VoiceSessionDeps) {
    this.deps = deps;
    this.sinceAtMs = deps.now();
  }

  /** Current state. */
  get currentState(): SessionState {
    return this.state;
  }

  /** Whether capture is currently permitted by the gate. */
  get gateOpen(): boolean {
    return this.captureGateOpen;
  }

  /** Pending destructive intent name, if any. */
  get pendingIntent(): string | null {
    return this.pending?.intentName ?? null;
  }

  /** Whether the machine has been disposed. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Arm a new session after the consent gate passes. */
  start(): StartResult {
    if (this.disposed) return { ok: false, code: 'voice.session.disposed', message: 'session is disposed' };
    if (this.state !== 'idle') {
      return { ok: false, code: 'voice.session.invalid_state', message: `session is already ${this.state}` };
    }
    const gate = this.deps.captureGate();
    if (!gate.ok) return { ok: false, code: gate.code, message: gate.message };
    this.sessionId = this.deps.newId('vsess');
    this.captureGateOpen = !this.deps.requiresWake;
    this.captureGateDeadline = this.captureGateOpen
      ? this.deps.now() + this.deps.config.armedTimeoutMs
      : null;
    this.pending = null;
    this.lastTranscript = null;
    this.transition('armed', 'start');
    return { ok: true, value: this.snapshot() };
  }

  /** Accept a wake hit: open capture and enter capturing. */
  onWakeHit(): boolean {
    if (this.state !== 'armed' || this.captureGateOpen) return false;
    this.captureGateOpen = true;
    this.captureGateDeadline = this.deps.now() + this.deps.config.armedTimeoutMs;
    this.deadlines.wakeWindow = this.deps.now() + this.deps.config.armedTimeoutMs;
    this.clearDeadline('armed');
    this.counters.wakeHits += 1;
    return this.transition('capturing', 'wake-word');
  }

  /** Speech onset when no wake word is required. */
  onSpeechStart(): boolean {
    if (this.state !== 'armed') return false;
    this.captureGateOpen = true;
    this.clearDeadline('armed');
    return this.transition('capturing', 'speech-start');
  }

  /** Speech offset inside capture (audit-only signal). */
  onSpeechEnd(): boolean {
    return this.state === 'capturing';
  }

  /** An utterance segment is ready for transcription. */
  onSegmentReady(): boolean {
    if (this.state !== 'capturing') return false;
    this.counters.utterances += 1;
    this.clearDeadline('wakeWindow');
    this.clearDeadline('captureMax');
    return this.transition('transcribing', 'segment-ready');
  }

  /** Transcript returned; move to acting. */
  onTranscriptReady(text: string): boolean {
    this.lastTranscript = text;
    if (this.state !== 'transcribing') return false;
    return this.transition('acting', 'transcript-ready');
  }

  /** Open a confirmation window for a destructive intent. */
  openConfirmation(intentId: string, intentName: string): boolean {
    if (this.state !== 'acting') return false;
    this.pending = { intentId, intentName, openedAt: this.deps.now() };
    this.deadlines.confirmation = this.deps.now() + this.deps.config.confirmationWindowMs;
    return true;
  }

  /** Resolve a pending confirmation from spoken or explicit input. */
  resolveConfirmation(decision: ConfirmationDecision): boolean {
    if (this.pending === null) return false;
    this.pending = null;
    this.clearDeadline('confirmation');
    if (decision === 'confirm') return this.dispatchAction();
    if (decision === 'cancel') return this.transition('armed', 'stop');
    return true;
  }

  /** An action has been dispatched; begin speaking. */
  dispatchAction(): boolean {
    this.clearDeadline('confirmation');
    if (this.state !== 'acting') return false;
    return this.transition('speaking', 'action-dispatched');
  }

  /** Speech output started (audit-only signal). */
  onSpeakStart(): boolean {
    return this.state === 'speaking';
  }

  /** Speech output finished; schedule re-arm. */
  onSpeakEnd(): boolean {
    if (this.state !== 'speaking') return false;
    this.deadlines.reArmAfterSpeak = this.deps.now() + this.deps.config.reArmAfterSpeakMs;
    return true;
  }

  /** A strong barge-in cancels speaking and reopens capture. */
  onBargeIn(): boolean {
    this.counters.bargeIns += 1;
    if (this.state !== 'speaking') return false;
    this.clearDeadline('reArmAfterSpeak');
    this.captureGateOpen = true;
    return this.transition('capturing', 'barge-in');
  }

  /** Stop the session; idempotent. */
  stop(reason: SessionTransitionReason = 'stop'): SessionSnapshot {
    if (this.state === 'idle') return this.snapshot();
    this.captureGateOpen = false;
    this.captureGateDeadline = null;
    this.pending = null;
    this.clearAllDeadlines();
    this.transition('idle', reason);
    return this.snapshot();
  }

  /** Stop and mark the machine unusable. */
  dispose(): SessionSnapshot {
    const snapshot = this.stop('dispose');
    this.disposed = true;
    return snapshot;
  }

  /** Fire any deadlines that have elapsed at the supplied time. */
  tick(now: Millis): readonly SessionTransitionReason[] {
    const fired: SessionTransitionReason[] = [];
    if (this.captureGateDeadline !== null && now >= this.captureGateDeadline) {
      this.captureGateOpen = false;
      this.captureGateDeadline = null;
    }
    if (this.pending !== null && this.deadlines.confirmation !== null && now >= this.deadlines.confirmation) {
      this.pending = null;
      this.deadlines.confirmation = null;
      this.counters.timeouts += 1;
      fired.push('timeout');
      this.transition('armed', 'timeout');
    }
    if (this.state === 'speaking' && this.deadlines.reArmAfterSpeak !== null && now >= this.deadlines.reArmAfterSpeak) {
      this.deadlines.reArmAfterSpeak = null;
      this.transition('armed', 'speak-end');
      fired.push('speak-end');
    }
    if (this.state === 'armed' && this.deadlines.armed !== null && now >= this.deadlines.armed) {
      this.deadlines.armed = null;
      this.captureGateOpen = false;
      this.counters.timeouts += 1;
      this.transition('idle', 'timeout');
      fired.push('timeout');
    }
    if (this.state === 'capturing' && this.deadlines.captureMax !== null && now >= this.deadlines.captureMax) {
      this.deadlines.captureMax = null;
      this.counters.timeouts += 1;
      this.transition('armed', 'timeout');
      fired.push('timeout');
    }
    if (this.state === 'capturing' && this.deadlines.wakeWindow !== null && now >= this.deadlines.wakeWindow) {
      this.deadlines.wakeWindow = null;
      this.captureGateOpen = false;
      this.counters.timeouts += 1;
      this.transition('armed', 'timeout');
      fired.push('timeout');
    }
    return fired;
  }

  /** Attempt a legal transition; returns false and records nothing if illegal. */
  private transition(to: SessionState, reason: SessionTransitionReason): boolean {
    if (this.state === to) return false;
    if (!ALLOWED_TRANSITIONS[this.state].includes(to)) return false;
    const at = this.deps.now();
    const record: SessionTransition = {
      sessionId: this.sessionId ?? 'none',
      from: this.state,
      to,
      reason,
      atMs: at,
      previousStateMs: Math.max(0, at - this.sinceAtMs)
    };
    this.state = to;
    this.sinceAtMs = at;
    this.transitions.push(record);
    if (this.transitions.length > MAX_TRANSITIONS) this.transitions.shift();
    this.clearPhaseDeadlines();
    if (to === 'capturing') this.deadlines.captureMax = at + this.deps.config.captureMaxMs;
    if (to === 'armed') this.deadlines.armed = at + this.deps.config.armedTimeoutMs;
    return true;
  }

  /** Clear per-phase deadlines, keeping the confirmation lease. */
  private clearPhaseDeadlines(): void {
    this.deadlines.armed = null;
    this.deadlines.captureMax = null;
    this.deadlines.wakeWindow = null;
    this.deadlines.reArmAfterSpeak = null;
  }

  /** Clear one deadline by kind. */
  private clearDeadline(kind: keyof Deadlines): void {
    this.deadlines[kind] = null;
  }

  /** Clear every deadline. */
  private clearAllDeadlines(): void {
    for (const key of Object.keys(this.deadlines) as Array<keyof Deadlines>) this.clearDeadline(key);
  }

  /** Read-only transition log. */
  transitionLog(): readonly SessionTransition[] {
    return this.transitions;
  }

  /** Read-only snapshot of the machine. */
  snapshot(): SessionSnapshot {
    return {
      id: this.sessionId,
      state: this.state,
      sinceAtMs: this.sinceAtMs,
      utterances: this.counters.utterances,
      wakeHits: this.counters.wakeHits,
      bargeIns: this.counters.bargeIns,
      timeouts: this.counters.timeouts,
      transitions: this.transitions.length,
      lastTranscript: this.lastTranscript,
      pendingIntent: this.pendingIntent,
      captureGateOpen: this.captureGateOpen
    };
  }
}
