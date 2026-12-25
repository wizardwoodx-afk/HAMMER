/**
 * Prompt prefix cache optimizer for SelfImpulse.
 *
 * Stabilizes system prompt and tool-schema prefixes with deterministic
 * content hashes so provider prompt caches achieve maximum hit rates.
 */
import { createHash } from 'node:crypto'

export interface CacheablePrefix {
  key: string
  hash: string
  tokenEstimate: number
  createdAt: number
}

export class PromptCacheOptimizer {
  private readonly prefixes = new Map<string, CacheablePrefix>()

  computePrefixHash(segments: readonly string[]): string {
    const h = createHash('sha256')
    for (const seg of segments) {
      h.update(seg)
      h.update('\0')
    }
    return h.digest('hex').slice(0, 16)
  }

  registerPrefix(key: string, segments: readonly string[]): { hash: string; cacheHit: boolean } {
    const hash = this.computePrefixHash(segments)
    const existing = this.prefixes.get(key)
    const cacheHit = existing?.hash === hash
    const totalChars = segments.reduce((sum, s) => sum + s.length, 0)
    this.prefixes.set(key, {
      key,
      hash,
      tokenEstimate: Math.ceil(totalChars / 4),
      createdAt: Date.now()
    })
    return { hash, cacheHit }
  }

  getStats(): { trackedPrefixes: number; totalEstimatedTokens: number } {
    let totalEstimatedTokens = 0
    for (const p of this.prefixes.values()) {
      totalEstimatedTokens += p.tokenEstimate
    }
    return {
      trackedPrefixes: this.prefixes.size,
      totalEstimatedTokens
    }
  }
}

export const promptCacheOptimizer = new PromptCacheOptimizer()
