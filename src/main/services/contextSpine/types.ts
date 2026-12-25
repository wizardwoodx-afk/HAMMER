export type CorpusSource = 'files' | 'git' | 'powershell' | 'browser' | 'notes'
export type SensitiveCorpusSource = 'powershell' | 'browser'

export interface ContextSourcePolicy {
  enabled: boolean
  retentionDays: number
  allowModelAccess: boolean
  confirmedAt?: string
}

export interface ContextSpineIndexOptions {
  /** Main-process verified folder grants; never the requested roots themselves. */
  grantedRoots: string[]
}

export interface SpineEntry {
  id: string
  uri: string
  title: string
  source: CorpusSource
  snippet: string
  fullText: string
  hash: string
  citationId: string
  timestamp: string
}

export interface SpineDelta {
  id: string
  uri: string
  changeType: 'created' | 'modified' | 'deleted'
  hash: string
  timestamp: string
}

export interface EvidenceCitation {
  citationId: string
  uri: string
  title: string
  source: CorpusSource
  snippet: string
  hash: string
  signature?: string
  verified: boolean
}

export interface SpineSearchResult {
  citations: EvidenceCitation[]
  totalMatches: number
}

export interface EvidenceVerificationResult {
  ok: boolean
  verdict: 'verified' | 'unverified' | 'refused'
  citations: EvidenceCitation[]
  missingCitations: string[]
  invalidCitations: string[]
  reason?: string
}

export interface ContextSpineStatus {
  enabled: boolean
  totalIndexed: number
  sources: Record<CorpusSource, number>
  lastIndexedAt?: string
  dbPath: string
}
