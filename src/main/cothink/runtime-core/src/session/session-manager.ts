import {
  makeId,
  type EpochMs,
  type SessionId,
  type AgentId,
} from '../../../kernel/src/foundation.js';

/** One turn inside a session (user message, engine action, or note). */
export interface SessionTurn {
  readonly id: string;
  readonly role: 'user' | 'engine' | 'system';
  readonly content: string;
  readonly at: EpochMs;
  /** Tool calls made during this engine turn. */
  readonly toolCalls: readonly string[];
  /** Energy spoons spent during this turn. */
  readonly spoonCost: number;
}

/** A session's persisted shape. */
export interface Session {
  readonly id: SessionId;
  readonly title: string;
  readonly createdAt: EpochMs;
  readonly lastActiveAt: EpochMs;
  readonly turns: readonly SessionTurn[];
  readonly closed: boolean;
  /** The agent identity that owns this session (the one you talk to). */
  readonly primaryAgent: AgentId;
  /** Arbitrary session-scoped state kept by subsystems. */
  readonly scratch: Readonly<Record<string, unknown>>;
}

/** Result of appending a turn. */
export interface AppendResult {
  readonly session: Session;
  readonly turnCount: number;
}

/** Options when creating a session. */
export interface SessionOptions {
  title?: string;
  primaryAgent?: AgentId;
  scratch?: Record<string, unknown>;
}

/** Maximum turns retained per session before the oldest are summarized off. */
const MAX_TURNS = 400;

/**
 * SessionManager: create, find, append, close, and reap sessions.
 */
export class SessionManager {
  private readonly sessions = new Map<SessionId, Session>();
  private reaped = 0;

  /** Create a new session. */
  create(options?: SessionOptions): Session {
    const now = Date.now();
    const session: Session = {
      id: makeId('sess') as SessionId,
      title: options?.title ?? 'New session',
      createdAt: now,
      lastActiveAt: now,
      turns: [],
      closed: false,
      primaryAgent: options?.primaryAgent ?? ('orchestra' as AgentId),
      scratch: Object.freeze({ ...(options?.scratch ?? {}) }),
    };
    this.sessions.set(session.id, session);
    return session;
  }

  /** Fetch a session by id. */
  get(id: SessionId): Session | undefined {
    return this.sessions.get(id);
  }

  /** List sessions ordered by most recent activity. */
  list(limit = 50): readonly Session[] {
    return [...this.sessions.values()]
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
      .slice(0, limit);
  }

  /** Append a user or engine turn. */
  append(
    id: SessionId,
    role: SessionTurn['role'],
    content: string,
    extra?: { toolCalls?: string[]; spoonCost?: number },
  ): AppendResult | null {
    const session = this.sessions.get(id);
    if (!session || session.closed) return null;
    const turn: SessionTurn = {
      id: makeId('turn'),
      role,
      content,
      at: Date.now(),
      toolCalls: Object.freeze([...(extra?.toolCalls ?? [])]),
      spoonCost: extra?.spoonCost ?? 0,
    };
    const turns = [...session.turns, turn];
    const trimmed = turns.length > MAX_TURNS ? summarizeOldest(turns) : turns;
    const updated: Session = {
      ...session,
      turns: Object.freeze(trimmed),
      lastActiveAt: turn.at,
    };
    this.sessions.set(id, updated);
    return { session: updated, turnCount: updated.turns.length };
  }

  /** Mark a session closed. */
  close(id: SessionId): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.set(id, { ...session, closed: true });
    return true;
  }

  /** Reopen a closed session. */
  reopen(id: SessionId): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.set(id, { ...session, closed: false });
    return true;
  }

  /** Update the scratch state (returns the new session). */
  updateScratch(id: SessionId, patch: Record<string, unknown>): Session | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    const updated: Session = {
      ...session,
      scratch: Object.freeze({ ...session.scratch, ...patch }),
      lastActiveAt: Date.now(),
    };
    this.sessions.set(id, updated);
    return updated;
  }

  /** Count of live sessions. */
  get size(): number {
    return this.sessions.size;
  }

  /** Drop sessions idle for longer than the horizon; returns dropped count. */
  reap(olderThanMs: number): number {
    const cutoff = Date.now() - olderThanMs;
    for (const [id, session] of this.sessions) {
      if (session.lastActiveAt < cutoff) {
        this.sessions.delete(id);
        this.reaped++;
      }
    }
    return this.reaped;
  }

  /** Total turns across all sessions (dashboard metric). */
  totalTurns(): number {
    let n = 0;
    for (const session of this.sessions.values()) {
      n += session.turns.length;
    }
    return n;
  }
}

/**
 * When a session exceeds MAX_TURNS, the oldest fifth is replaced by a
 * single system turn carrying a compact digest, preserving continuity
 * without unbounded growth.
 */
function summarizeOldest(turns: readonly SessionTurn[]): SessionTurn[] {
  const cut = Math.floor(turns.length / 5);
  if (cut < 1) return [...turns];
  const summarized = turns.slice(0, cut);
  const kept = turns.slice(cut);
  const userCount = summarized.filter((t) => t.role === 'user').length;
  const digest: SessionTurn = {
    id: makeId('digest'),
    role: 'system',
    content:
      `[session digest] ${summarized.length} earlier turns compressed. ` +
      `${userCount} user messages, ${summarized.reduce((a, t) => a + t.spoonCost, 0).toFixed(1)} spoons spent. ` +
      `First message: "${summarized[0]?.content.slice(0, 120) ?? ''}"`,
    at: summarized[summarized.length - 1]?.at ?? Date.now(),
    toolCalls: [],
    spoonCost: 0,
  };
  return [digest, ...kept];
}
