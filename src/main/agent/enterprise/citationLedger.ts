/**
 * SelfImpulse Real-Time Grounding & Citation Ledger.
 *
 * Tracks every external/local source observed during a turn so final answers
 * can be audited for factual grounding rather than unbacked claims.
 */

export type CitationKind = 'file' | 'web' | 'memory' | 'connector'

export interface CitationRecord {
  id: string
  kind: CitationKind
  ref: string
  observedAt: string
  verified: boolean
}

export class CitationLedger {
  private readonly records = new Map<string, CitationRecord>()

  record(kind: CitationKind, ref: string, verified = true): CitationRecord {
    const clean = ref.trim()
    const key = `${kind}:${clean}`
    const existing = this.records.get(key)
    if (existing) {
      existing.verified = existing.verified || verified
      return existing
    }
    const entry: CitationRecord = {
      id: `cit_${this.records.size + 1}`,
      kind,
      ref: clean,
      observedAt: new Date().toISOString(),
      verified
    }
    this.records.set(key, entry)
    return entry
  }

  list(): CitationRecord[] {
    return [...this.records.values()]
  }

  count(): number {
    return this.records.size
  }

  hasVerifiedGrounding(): boolean {
    return [...this.records.values()].some((r) => r.verified)
  }
}
