/**
 * Quota service (blueprint §4.4 extension): standing resource quotas that
 * persist across runs — daily tool-call budget, concurrent-run cap, weekly
 * external-write ceiling. Distinct from per-run budgets: quotas bound the
 * whole installation, and hitting one pauses everything politely.
 */

import { nowIso } from "@co-think/contracts";

export interface QuotaDefinition {
  readonly id: string;
  readonly resource: "tool-calls" | "model-calls" | "external-writes" | "bytes-written" | "concurrent-runs";
  readonly limit: number;
  readonly window: "per-day" | "per-week" | "per-hour" | "concurrent";
  readonly enforced: boolean;
  readonly note: string | null;
}

export interface QuotaUsage {
  readonly used: number;
  readonly limit: number;
  readonly windowStart: string;
  readonly resetsAt: string;
}

export interface QuotaDecision {
  readonly quotaId: string;
  readonly allowed: boolean;
  readonly usage: QuotaUsage;
  readonly reason: string;
}

export const DEFAULT_QUOTAS: readonly QuotaDefinition[] = [
  { id: "daily-tools", resource: "tool-calls", limit: 2000, window: "per-day", enforced: true, note: "aggregate daily tool calls" },
  { id: "daily-models", resource: "model-calls", limit: 500, window: "per-day", enforced: true, note: "aggregate daily model calls" },
  { id: "weekly-external", resource: "external-writes", limit: 50, window: "per-week", enforced: true, note: "external writes need approval anyway; this is a ceiling" },
  { id: "daily-bytes", resource: "bytes-written", limit: 268_435_456, window: "per-day", enforced: false, note: "advisory write volume" },
  { id: "concurrent", resource: "concurrent-runs", limit: 3, window: "concurrent", enforced: true, note: "runs in flight at once" },
];

/** Mutable usage counters keyed by quota id + window start. */
export interface QuotaStore {
  get(quotaId: string, windowStart: string): number;
  set(quotaId: string, windowStart: string, value: number): void;
  concurrentNow(): number;
}

export class MemoryQuotaStore implements QuotaStore {
  private readonly counters = new Map<string, number>();
  private concurrent = 0;

  get(quotaId: string, windowStart: string): number {
    return this.counters.get(`${quotaId}@${windowStart}`) ?? 0;
  }

  set(quotaId: string, windowStart: string, value: number): void {
    this.counters.set(`${quotaId}@${windowStart}`, value);
  }

  concurrentNow(): number {
    return this.concurrent;
  }

  setConcurrent(value: number): void {
    this.concurrent = value;
  }
}

export class QuotaService {
  private readonly store: QuotaStore;
  private quotas: readonly QuotaDefinition[];

  constructor(store: QuotaStore, quotas: readonly QuotaDefinition[] = DEFAULT_QUOTAS) {
    this.store = store;
    this.quotas = quotas;
  }

  setQuotas(quotas: readonly QuotaDefinition[]): void {
    this.quotas = quotas;
  }

  list(): readonly QuotaDefinition[] {
    return this.quotas;
  }

  /** Window boundary for a quota at the given time. */
  windowStartFor(window: QuotaDefinition["window"], at: Date): string {
    switch (window) {
      case "per-hour": {
        const start = new Date(at);
        start.setMinutes(0, 0, 0);
        return start.toISOString();
      }
      case "per-day": {
        const start = new Date(at);
        start.setHours(0, 0, 0, 0);
        return start.toISOString();
      }
      case "per-week": {
        const start = new Date(at);
        start.setHours(0, 0, 0, 0);
        const day = (start.getDay() + 6) % 7; // Monday = 0
        start.setDate(start.getDate() - day);
        return start.toISOString();
      }
      case "concurrent":
        return "always";
    }
  }

  private windowResetsAt(window: QuotaDefinition["window"], at: Date): string {
    switch (window) {
      case "per-hour": {
        const next = new Date(at);
        next.setMinutes(60, 0, 0);
        return next.toISOString();
      }
      case "per-day": {
        const next = new Date(at);
        next.setDate(next.getDate() + 1);
        next.setHours(0, 0, 0, 0);
        return next.toISOString();
      }
      case "per-week": {
        const next = new Date(at);
        next.setDate(next.getDate() + 7);
        next.setHours(0, 0, 0, 0);
        return next.toISOString();
      }
      case "concurrent":
        return new Date(at.getTime() + 3600_000).toISOString();
    }
  }

  usageFor(quotaId: string, at: Date = new Date()): QuotaUsage | null {
    const quota = this.quotas.find((entry) => entry.id === quotaId);
    if (quota === undefined) {
      return null;
    }
    const windowStart = this.windowStartFor(quota.window, at);
    const used = quota.window === "concurrent" ? this.store.concurrentNow() : this.store.get(quotaId, windowStart);
    return {
      used,
      limit: quota.limit,
      windowStart,
      resetsAt: this.windowResetsAt(quota.window, at),
    };
  }

  /** Check whether `amount` more of the resource fits. Pure check. */
  check(resource: QuotaDefinition["resource"], amount: number, at: Date = new Date()): QuotaDecision | null {
    for (const quota of this.quotas) {
      if (quota.resource !== resource) {
        continue;
      }
      const usage = this.usageFor(quota.id, at);
      if (usage === null) {
        continue;
      }
      const allowed = !quota.enforced || usage.used + amount <= quota.limit;
      return {
        quotaId: quota.id,
        allowed,
        usage,
        reason: allowed
          ? "within quota"
          : `${resource} quota ${quota.id} exhausted (${usage.used}/${quota.limit}, resets ${usage.resetsAt.slice(0, 16)}Z)`,
      };
    }
    return null;
  }

  /** Consume `amount` against the FIRST matching quota (check first). */
  consume(resource: QuotaDefinition["resource"], amount: number, at: Date = new Date()): QuotaDecision | null {
    const decision = this.check(resource, amount, at);
    if (decision === null || !decision.allowed) {
      return decision;
    }
    const quota = this.quotas.find((entry) => entry.id === decision.quotaId)!;
    if (quota.window !== "concurrent") {
      this.store.set(quota.id, decision.usage.windowStart, decision.usage.used + amount);
    }
    return decision;
  }

  /** Daily digest of all quotas for the settings view. */
  snapshot(): readonly { readonly quota: QuotaDefinition; readonly usage: QuotaUsage }[] {
    const now = new Date();
    return this.quotas
      .map((quota) => {
        const usage = this.usageFor(quota.id, now);
        return usage === null ? null : { quota, usage };
      })
      .filter((entry): entry is { quota: QuotaDefinition; usage: QuotaUsage } => entry !== null);
  }

  /** Prune counters older than their windows (janitor hook). */
  prune(): number {
    // Memory store prunes by replacement; persisted stores implement this.
    return 0;
  }
}

/* ------------------------------------------------------------------ *
 * Session policy: idle lock, screen-lock requirement for destructive
 * step-up, and consent freshness.
 * ------------------------------------------------------------------ */

export interface SessionPolicy {
  readonly idleLockMinutes: number;
  readonly requireScreenLockForStepUp: boolean;
  readonly consentFreshnessMinutes: number;
  readonly maxSessionHours: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  idleLockMinutes: 30,
  requireScreenLockForStepUp: true,
  consentFreshnessMinutes: 60,
  maxSessionHours: 12,
};

export interface SessionState {
  readonly startedAt: string;
  readonly lastActivityAt: string;
  readonly locked: boolean;
  readonly lockReason: "idle" | "manual" | "session-expired" | null;
}

export class SessionManager {
  private readonly policy: SessionPolicy;
  private state: SessionState;

  constructor(policy: Partial<SessionPolicy> = {}, startedAt: string = nowIso()) {
    this.policy = { ...DEFAULT_SESSION_POLICY, ...policy };
    this.state = { startedAt, lastActivityAt: startedAt, locked: false, lockReason: null };
  }

  current(): SessionState {
    return this.state;
  }

  policyOf(): SessionPolicy {
    return this.policy;
  }

  /** Touch on any user interaction. */
  activity(at: string = nowIso()): void {
    this.state = { ...this.state, lastActivityAt: at, locked: false, lockReason: null };
  }

  /** Evaluate lock conditions; call on a timer. */
  evaluate(at: string = nowIso()): SessionState {
    const atMs = Date.parse(at);
    const idleMs = atMs - Date.parse(this.state.lastActivityAt);
    if (!this.state.locked && idleMs > this.policy.idleLockMinutes * 60_000) {
      this.state = { ...this.state, locked: true, lockReason: "idle" };
    }
    if (!this.state.locked && atMs - Date.parse(this.state.startedAt) > this.policy.maxSessionHours * 3_600_000) {
      this.state = { ...this.state, locked: true, lockReason: "session-expired" };
    }
    return this.state;
  }

  lock(reason: "manual" = "manual"): void {
    this.state = { ...this.state, locked: true, lockReason: reason };
  }

  unlock(): void {
    this.state = { ...this.state, locked: false, lockReason: null, lastActivityAt: nowIso() };
  }

  /** Is a prior consent still fresh enough to count? */
  consentStillFresh(consentAt: string, at: string = nowIso()): boolean {
    return Date.parse(at) - Date.parse(consentAt) <= this.policy.consentFreshnessMinutes * 60_000;
  }
}
