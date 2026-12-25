// terminal/isolation/resolver.ts — cached Windows mechanism decisions.

/**
 * Decision resolution is a mechanism probe only: it never sees a user command,
 * so a cached decision cannot go stale between decision time and run time. The
 * cache key and the TTL both come from injected data and the injected clock.
 */

import { stableStringify } from '../../shared/json';
import { resolveWindowsDecision } from './win32';
import type {
  IsolationDecision,
  WindowsDecisionInput,
  WindowsIsolationEnv,
} from './types';

/** Default probe cache lifetime in milliseconds. */
export const PROBE_TTL_MS = 60_000;

/** Options for one resolution. */
export interface ResolveOptions {
  readonly forceRefresh?: boolean;
}

/** Bound resolver with an explicit cache. */
export interface WindowsDecisionResolver {
  resolve(input: WindowsDecisionInput, options?: ResolveOptions): IsolationDecision | null;
  clear(): void;
  readonly cached: number;
}

/** Build a clock-driven, cache-decorated Windows decision resolver. */
export function createWindowsDecisionResolver(
  env: WindowsIsolationEnv,
  ttlMs: number = PROBE_TTL_MS
): WindowsDecisionResolver {
  const cache = new Map<string, { readonly decision: IsolationDecision; readonly at: number }>();

  return {
    resolve(input, options): IsolationDecision | null {
      const key = stableStringify({
        workdir: input.workdir,
        profilePathHint: input.profilePathHint,
        prefer: input.preferWindowsSandbox === true,
      });
      const now = env.clock();
      const hit = cache.get(key);
      if (hit !== undefined && options?.forceRefresh !== true && now - hit.at < ttlMs) {
        return hit.decision;
      }
      const decision = resolveWindowsDecision(input, env);
      if (decision !== null) cache.set(key, { decision, at: now });
      return decision;
    },

    clear(): void {
      cache.clear();
    },

    get cached(): number {
      return cache.size;
    },
  };
}
