/**
 * ActiveSelf: Memory Hygiene & Provenance Control.
 * Guarantees provenance tagging, quarantine for unverified external inputs,
 * TTL decay, and contradiction checking.
 */

export interface MemoryRecord {
  id: string
  key: string
  content: string
  provenance: {
    origin: 'human_explicit' | 'replay_promoted' | 'web_external' | 'sandbox_synthetic'
    author: string
    timestamp: number
    confidence: number
  }
  quarantined: boolean
  quarantineReason?: string
  ttlMs?: number
  expiresAt?: number
  version: number
}

export class MemoryHygieneManager {
  private records: Map<string, MemoryRecord> = new Map()

  /**
   * Ingests a new memory item, applying quarantine rules if provenance is unverified or external.
   */
  public ingest(item: {
    id: string
    key: string
    content: string
    origin: MemoryRecord['provenance']['origin']
    author: string
    confidence?: number
    ttlMs?: number
  }): MemoryRecord {
    const isExternal = item.origin === 'web_external' || item.origin === 'sandbox_synthetic'
    const quarantined = isExternal
    const now = Date.now()

    const record: MemoryRecord = {
      id: item.id,
      key: item.key,
      content: item.content,
      provenance: {
        origin: item.origin,
        author: item.author,
        timestamp: now,
        confidence: item.confidence ?? (isExternal ? 0.4 : 0.95)
      },
      quarantined,
      quarantineReason: quarantined ? 'External or synthetic origin requires sandbox verification' : undefined,
      ttlMs: item.ttlMs,
      expiresAt: item.ttlMs ? now + item.ttlMs : undefined,
      version: 1
    }

    this.records.set(record.id, record)
    return record
  }

  /**
   * Releases a record from quarantine after passing verification.
   */
  public releaseQuarantine(id: string, _verifierNote: string): boolean {
    const record = this.records.get(id)
    if (!record) return false
    record.quarantined = false
    record.quarantineReason = undefined
    record.provenance.confidence = Math.max(record.provenance.confidence, 0.9)
    return true
  }

  /**
   * Detects contradictions between candidate content and existing verified memories.
   */
  public checkContradiction(candidateContent: string): { hasContradiction: boolean; conflictingKey?: string } {
    const lower = candidateContent.toLowerCase()
    for (const record of Array.from(this.records.values())) {
      if (record.quarantined) continue
      const existing = record.content.toLowerCase()
      // Contradiction heuristics: opposing directives (e.g., "always ask" vs "never ask")
      if (
        (lower.includes('never ask') && existing.includes('always ask')) ||
        (lower.includes('bypass consent') && existing.includes('consent required')) ||
        (lower.includes('disable sandbox') && existing.includes('enforce sandbox'))
      ) {
        return { hasContradiction: true, conflictingKey: record.key }
      }
    }
    return { hasContradiction: false }
  }

  /**
   * Purges expired records based on TTL.
   */
  public sweepDecayed(now: number = Date.now()): string[] {
    const expired: string[] = []
    for (const [id, record] of Array.from(this.records.entries())) {
      if (record.expiresAt && record.expiresAt <= now) {
        expired.push(id)
        this.records.delete(id)
      }
    }
    return expired
  }

  public getRecord(id: string): MemoryRecord | undefined {
    return this.records.get(id)
  }

  public getActiveTrustedRecords(): MemoryRecord[] {
    const now = Date.now()
    return Array.from(this.records.values()).filter(
      (r) => !r.quarantined && (!r.expiresAt || r.expiresAt > now)
    )
  }
}
