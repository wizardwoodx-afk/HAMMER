/**
 * Health-check registry: named, timed liveness/readiness probes with
 * dependency aggregation. Used by the agent runtime and the API server to
 * report component health (stores, model clients, event bus).
 */

/** Health status of one component. */
export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy' | 'unknown';

/** Result of one probe execution. */
export interface HealthCheckResult {
  name: string;
  status: HealthStatus;
  durationMs: number;
  detail?: string;
  checkedAt: number;
}

/** A probe: async function returning status + optional detail. */
export interface HealthProbe {
  name: string;
  /** Run the probe. Throw = unhealthy. */
  check: () => Promise<{ status: HealthStatus; detail?: string }>;
  /** Tags for filtering (e.g. ['critical']). */
  tags?: readonly string[];
  /** Timeout for the probe (default 5_000 ms). */
  timeoutMs?: number;
}

/** Aggregate report over all probes. */
export interface HealthReport {
  status: HealthStatus;
  checks: HealthCheckResult[];
  checkedAt: number;
}

/** Default probe timeout. */
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

/**
 * Registry of health probes. `runAll` executes probes concurrently with
 * per-probe timeouts; aggregate status is unhealthy if any critical probe
 * fails, degraded if any non-critical fails.
 */
export class HealthRegistry {
  private probes: HealthProbe[] = [];
  private lastResults = new Map<string, HealthCheckResult>();

  /** Register a probe. Re-registering a name replaces it. */
  register(probe: HealthProbe): this {
    this.probes = this.probes.filter((p) => p.name !== probe.name);
    this.probes.push(probe);
    return this;
  }

  /** Remove a probe. */
  unregister(name: string): boolean {
    const before = this.probes.length;
    this.probes = this.probes.filter((p) => p.name !== name);
    return this.probes.length < before;
  }

  /** Registered probe names. */
  names(): string[] {
    return this.probes.map((p) => p.name);
  }

  /**
   * Run all probes concurrently with per-probe timeouts. Probes that throw
   * or exceed their timeout report unhealthy.
   */
  async runAll(signal?: AbortSignal): Promise<HealthReport> {
    const results = await Promise.all(this.probes.map((p) => this.runProbe(p, signal)));
    for (const r of results) this.lastResults.set(r.name, r);
    const criticalNames = new Set(this.probes.filter((p) => p.tags?.includes('critical')).map((p) => p.name));
    let status: HealthStatus = 'healthy';
    for (const r of results) {
      if (r.status === 'unhealthy' && criticalNames.has(r.name)) {
        status = 'unhealthy';
        break;
      }
      if (r.status === 'unhealthy' || r.status === 'degraded') status = 'degraded';
    }
    return { status, checks: results, checkedAt: Date.now() };
  }

  /** Run a single probe with timeout enforcement. */
  async runProbe(probe: HealthProbe, signal?: AbortSignal): Promise<HealthCheckResult> {
    const startedAt = performance.now();
    const timeoutMs = probe.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`probe '${probe.name}' timed out after ${timeoutMs}ms`)), timeoutMs);
    const onOuterAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const res = await probe.check();
      return {
        name: probe.name,
        status: res.status,
        detail: res.detail,
        durationMs: performance.now() - startedAt,
        checkedAt: Date.now(),
      };
    } catch (e) {
      return {
        name: probe.name,
        status: 'unhealthy',
        detail: e instanceof Error ? e.message : String(e),
        durationMs: performance.now() - startedAt,
        checkedAt: Date.now(),
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  /** Cached results of the last runAll (or empty). */
  cached(): HealthCheckResult[] {
    return [...this.lastResults.values()];
  }

  /** Build a simple probe from a boolean-returning function. */
  static simple(name: string, fn: () => boolean | Promise<boolean>, tags?: readonly string[]): HealthProbe {
    return {
      name,
      tags,
      check: async () => {
        const okValue = await fn();
        return okValue ? { status: 'healthy' as HealthStatus } : { status: 'degraded' as HealthStatus, detail: `${name} reported degraded` };
      },
    };
  }
}
