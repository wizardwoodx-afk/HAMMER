/**
 * Network rate limiting and host allowlist management (blueprint §5.2
 * "Network: deny by default; explicit allowlist and user consent").
 */

import { CoWorkError, nowIso, type IsoTimestamp } from "@co-think/contracts";

export interface RateLimitPolicy {
  /** Maximum requests per rolling window. */
  readonly maxRequests: number;
  readonly windowMs: number;
  /** Maximum concurrent in-flight requests. */
  readonly maxConcurrent: number;
}

export const DEFAULT_RATE_LIMIT: RateLimitPolicy = {
  maxRequests: 20,
  windowMs: 60_000,
  maxConcurrent: 2,
};

export class RateLimitExceededError extends CoWorkError {
  constructor(retryAfterMs: number) {
    super({
      code: "common/rate-limited",
      message: `local rate limit exceeded; retry after ${retryAfterMs}ms`,
      userSafeMessage: "Too many network requests in a short time. Cooldown applied.",
      details: { retryAfterMs },
    });
    this.name = "RateLimitExceededError";
  }
}

/** Sliding-window limiter + concurrency cap. Deterministic and local. */
export class RateLimiter {
  private readonly policy: RateLimitPolicy;
  private readonly stamps: number[] = [];
  private inFlight = 0;

  constructor(policy: RateLimitPolicy = DEFAULT_RATE_LIMIT) {
    this.policy = policy;
  }

  /** Throws when the request must wait; returns a release function. */
  acquire(now: number = Date.now()): () => void {
    this.prune(now);
    if (this.stamps.length >= this.policy.maxRequests) {
      const oldest = this.stamps[0]!;
      const retryAfterMs = Math.max(1, this.policy.windowMs - (now - oldest));
      throw new RateLimitExceededError(retryAfterMs);
    }
    if (this.inFlight >= this.policy.maxConcurrent) {
      throw new RateLimitExceededError(200);
    }
    this.stamps.push(now);
    this.inFlight += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.inFlight = Math.max(0, this.inFlight - 1);
    };
  }

  snapshot(): { windowRequests: number; inFlight: number; maxRequests: number } {
    return {
      windowRequests: this.stamps.length,
      inFlight: this.inFlight,
      maxRequests: this.policy.maxRequests,
    };
  }

  private prune(now: number): void {
    const cutoff = now - this.policy.windowMs;
    while (this.stamps.length > 0 && this.stamps[0]! < cutoff) {
      this.stamps.shift();
    }
  }
}

export interface HostAllowlistEntry {
  readonly pattern: string;
  readonly addedAt: IsoTimestamp;
  readonly addedBy: "user";
  readonly note: string | null;
}

export interface AllowlistStore {
  list(): readonly HostAllowlistEntry[];
  add(pattern: string, at: IsoTimestamp, note?: string | null): HostAllowlistEntry;
  remove(pattern: string): boolean;
  containsMatch(hostname: string): boolean;
}

export class MemoryAllowlistStore implements AllowlistStore {
  private readonly entries = new Map<string, HostAllowlistEntry>();

  list(): readonly HostAllowlistEntry[] {
    return [...this.entries.values()].sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  }

  add(pattern: string, at: IsoTimestamp, note: string | null = null): HostAllowlistEntry {
    const normalized = pattern.toLowerCase().replace(/\.$/u, "").trim();
    if (!/^(?:\*\.)?[a-z0-9.-]+$/u.test(normalized) || normalized.length === 0) {
      throw new CoWorkError({
        code: "common/invalid-input",
        message: `invalid host pattern ${JSON.stringify(pattern.slice(0, 40))}`,
        userSafeMessage: "Host patterns look like example.com or *.example.com.",
      });
    }
    const entry: HostAllowlistEntry = { pattern: normalized, addedAt: at, addedBy: "user", note };
    this.entries.set(normalized, entry);
    return entry;
  }

  remove(pattern: string): boolean {
    return this.entries.delete(pattern.toLowerCase().trim());
  }

  containsMatch(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/\.$/u, "");
    for (const entry of this.entries.values()) {
      if (entry.pattern.startsWith("*.")) {
        const suffix = entry.pattern.slice(1);
        if (host.endsWith(suffix) && host.length > suffix.length) {
          return true;
        }
        continue;
      }
      if (host === entry.pattern) {
        return true;
      }
    }
    return false;
  }
}

/** Combined guard used by the fetch path: allowlist AND rate limit. */
export class NetworkAccessGuard {
  private readonly allowlist: AllowlistStore;
  private readonly limiter: RateLimiter;

  constructor(allowlist: AllowlistStore, limiter: RateLimiter = new RateLimiter()) {
    this.allowlist = allowlist;
    this.limiter = limiter;
  }

  /**
   * Enforce both layers before a request. Empty allowlist denies everything
   * (deny-by-default).
   */
  checkAndAcquire(hostname: string): { release: () => void; allowedBy: string } {
    const entries = this.allowlist.list();
    if (entries.length === 0) {
      throw new CoWorkError({
        code: "policy/network-denied",
        message: "allowlist empty",
        userSafeMessage: "No web hosts are allowed yet. Add hosts in settings first.",
      });
    }
    if (!this.allowlist.containsMatch(hostname)) {
      throw new CoWorkError({
        code: "policy/network-denied",
        message: `host not in allowlist`,
        userSafeMessage: "That address is not in the allowed hosts list.",
      });
    }
    const release = this.limiter.acquire();
    const matched = entries.find((entry) => hostMatches(hostname, entry.pattern))?.pattern ?? entries[0]!.pattern;
    return { release, allowedBy: matched };
  }

  stats(): { windowRequests: number; inFlight: number; allowlistSize: number } {
    const snapshot = this.limiter.snapshot();
    return { ...snapshot, allowlistSize: this.allowlist.list().length };
  }
}

function hostMatches(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase();
  if (pattern.startsWith("*.")) {
    return host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1;
  }
  return host === pattern;
}

export function allowlistAddCommand(pattern: string): { pattern: string; at: IsoTimestamp } {
  return { pattern, at: nowIso() };
}
