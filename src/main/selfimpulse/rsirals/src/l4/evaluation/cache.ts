/**
 * Evaluation cache — memoizes SuiteEvalReports by the tuple
 * (variantTreeHash, suiteContentHash, seed) (DGM arXiv:2505.22954 evaluates
 * each candidate once; ReHarness arXiv:2610.12668 keeps run cost bounded).
 * Frozen suites + content-addressed variants make this sound: identical keys
 * imply identical task inputs, so cached reports are exact. Cache hits are
 * marked so budgets never double-charge for re-evaluation of unchanged
 * variants (e.g. after checkpoint resume or parallel retries).
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { sha256 } from '../../core/utils/crypto.js';
import { SuiteEvalReportSchema, type SuiteEvalReport } from '../schemas.js';

export function evalCacheKey(input: {
  variantTreeHash: string;
  suiteHash: string;
  seed: number;
}): string {
  return sha256(canonicalize(input));
}

export interface EvalCacheEntry {
  key: string;
  report: SuiteEvalReport;
  cachedAt: number;
  /** Number of times a lookup hit this entry. */
  hits: number;
}

export interface EvalCacheOptions {
  /** Max entries retained (LRU eviction; default 512). */
  capacity?: number;
  /** Max age in ms before an entry is considered stale (default: none). */
  maxAgeMs?: number;
  now?: () => number;
}

export class EvalCache {
  private readonly capacity: number;
  private readonly maxAgeMs?: number;
  private readonly now: () => number;
  private readonly map = new Map<string, EvalCacheEntry>(); // insertion order = LRU order

  constructor(options: EvalCacheOptions = {}) {
    this.capacity = options.capacity ?? 512;
    this.maxAgeMs = options.maxAgeMs;
    this.now = options.now ?? Date.now;
  }

  /** Store a report (validated); evicts the least-recently-used entry when full. */
  put(report: SuiteEvalReport, variantTreeHash: string): EvalCacheEntry {
    const parsed = SuiteEvalReportSchema.parse(report);
    const key = evalCacheKey({ variantTreeHash, suiteHash: parsed.suiteHash, seed: parsed.seed });
    const entry: EvalCacheEntry = { key, report: parsed, cachedAt: this.now(), hits: 0 };
    this.map.delete(key); // re-insert to bump LRU position
    this.map.set(key, entry);
    if (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    return entry;
  }

  /** Lookup a report; refreshes LRU position and hit counter. */
  get(input: { variantTreeHash: string; suiteHash: string; seed: number }): EvalCacheEntry | null {
    const key = evalCacheKey(input);
    const entry = this.map.get(key);
    if (!entry) return null;
    if (this.maxAgeMs !== undefined && this.now() - entry.cachedAt > this.maxAgeMs) {
      this.map.delete(key);
      return null;
    }
    this.map.delete(key);
    entry.hits++;
    this.map.set(key, entry);
    return entry;
  }

  /** Cache statistics (hit-rate accounting for run reports). */
  stats(): { size: number; capacity: number; totalHits: number } {
    return {
      size: this.map.size,
      capacity: this.capacity,
      totalHits: [...this.map.values()].reduce((a, e) => a + e.hits, 0),
    };
  }

  clear(): void {
    this.map.clear();
  }
}
