/**
 * SessionStateMachine — explicit lifecycle for long-running agent sessions
 * (the RunController owns tasks; this owns the *session*). Transitions are
 * validated against a transition table (fail-closed: illegal transitions
 * throw), every transition is recorded with a reason, and the state is
 * persisted so a restarted process can resume in the same mode. Degradation
 * (model unhealthy, audit chain broken) auto-pauses task intake.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export type SessionState =
  | 'created'
  | 'starting'
  | 'active'
  | 'paused'
  | 'degraded'
  | 'draining'
  | 'closed';

export interface SessionTransition {
  readonly from: SessionState;
  readonly to: SessionState;
  readonly reason: string;
  readonly at: number;
}

/** Allowed transitions (symmetric pairs are listed explicitly — no wildcards). */
const TRANSITIONS: Record<SessionState, SessionState[]> = {
  created: ['starting', 'closed'],
  starting: ['active', 'degraded', 'closed', 'created'],
  active: ['paused', 'degraded', 'draining', 'closed'],
  paused: ['active', 'degraded', 'draining', 'closed'],
  degraded: ['active', 'paused', 'draining', 'closed'],
  draining: ['closed', 'active'],
  closed: [],
};

export interface SessionStateMachineOptions {
  /** Persist the state + history tail for restart recovery. */
  filePath?: string | null;
  /** Session id (defaults to a timestamp-based id). */
  sessionId?: string;
}

export class SessionStateError extends Error {
  constructor(from: SessionState, to: SessionState) {
    super(`illegal session transition ${from} → ${to} (allowed: ${TRANSITIONS[from].join(', ') || 'none'})`);
    this.name = 'SessionStateError';
  }
}

export class SessionStateMachine {
  private state: SessionState = 'created';
  private readonly history: SessionTransition[] = [];
  private readonly opts: Required<Omit<SessionStateMachineOptions, 'filePath' | 'sessionId'>> & {
    filePath: string | null;
    sessionId: string;
  };
  private readonly listeners = new Set<(t: SessionTransition) => void>();

  constructor(opts: SessionStateMachineOptions = {}) {
    this.opts = {
      filePath: opts.filePath ?? null,
      sessionId: opts.sessionId ?? `session-${Date.now().toString(36)}`,
    };
  }

  get current(): SessionState {
    return this.state;
  }

  get id(): string {
    return this.opts.sessionId;
  }

  get transitions(): readonly SessionTransition[] {
    return [...this.history];
  }

  /** Subscribe to transitions (Electron IPC mirrors). */
  subscribe(listener: (t: SessionTransition) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  canTransition(to: SessionState): boolean {
    return TRANSITIONS[this.state].includes(to);
  }

  /**
   * Validate + apply a transition. Throws SessionStateError on illegal moves;
   * persists the new state before notifying listeners (crash-safe ordering).
   */
  async transition(to: SessionState, reason: string): Promise<SessionTransition> {
    if (!this.canTransition(to)) throw new SessionStateError(this.state, to);
    const t: SessionTransition = { from: this.state, to, reason, at: Date.now() };
    this.state = to;
    this.history.push(t);
    await this.persist();
    for (const l of this.listeners) {
      try {
        l(t);
      } catch {
        // listener errors never break the machine
      }
    }
    return t;
  }

  /** Degradation helper: active/paused → degraded (auto-pause semantics). */
  async degrade(reason: string): Promise<SessionTransition> {
    return this.transition('degraded', reason);
  }

  /** Recovery helper: degraded → active (health restored). */
  async recover(reason: string): Promise<SessionTransition> {
    return this.transition('active', reason);
  }

  /** Normal shutdown: drain then close (idempotent). */
  async shutdown(reason = 'shutdown requested'): Promise<void> {
    if (this.state === 'closed') return;
    if (this.canTransition('draining')) await this.transition('draining', reason);
    await this.transition('closed', reason);
  }

  /** True when the session accepts new tasks. */
  acceptsTasks(): boolean {
    return this.state === 'active';
  }

  /** Snapshot for dashboards / IPC. */
  snapshot(): { id: string; state: SessionState; history: SessionTransition[] } {
    return { id: this.opts.sessionId, state: this.state, history: [...this.history] };
  }

  /** Restore state + history tail from disk (returns restored state or null). */
  async restore(): Promise<SessionState | null> {
    const file = this.opts.filePath;
    if (!file) return null;
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      return null;
    }
    try {
      const saved = JSON.parse(text) as { state?: SessionState; history?: SessionTransition[]; sessionId?: string };
      if (saved.sessionId) this.opts.sessionId = saved.sessionId;
      if (Array.isArray(saved.history)) {
        for (const t of saved.history) {
          if (t && typeof t.from === 'string' && typeof t.to === 'string') this.history.push(t);
        }
      }
      if (saved.state && TRANSITIONS[saved.state]) {
        this.state = saved.state;
        return saved.state;
      }
    } catch {
      return null; // corrupt state file → start fresh
    }
    return null;
  }

  private async persist(): Promise<void> {
    const file = this.opts.filePath;
    if (!file) return;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(
        file,
        JSON.stringify({ sessionId: this.opts.sessionId, state: this.state, history: this.history.slice(-50) }, null, 2),
        'utf8',
      );
    } catch {
      // persistence failures must not break the session
    }
  }
}
