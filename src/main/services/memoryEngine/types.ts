/**
 * The memory engine's vocabulary — four banks over two vaults.
 *
 * BANKS (four boxes):
 * - personal        — the person's preferences, goals, history
 * - workspace       — projects, decisions, files in play
 * - agent           — task outcomes and lessons the agent itself earned
 * - organizational  — company knowledge, policies, standing facts
 *
 * FACT TYPES (epistemic roles, kept distinct so recall can weigh them):
 * - world        — objective facts about the world ("the deadline is…")
 * - experience   — what the agent itself did or saw ("I fixed the parser…")
 * - opinion      — subjective judgments with a confidence in [0,1]
 * - observation  — consolidated beliefs built from multiple facts, each
 *                  carrying its supporting evidence and a proof count
 *
 * VAULTS stay the app's DualVault pair (personal/work): every fact lives
 * in exactly one vault file, and no recall ever crosses vaults. Provenance
 * is structural: every fact names where it came from (sourceKind + ref +
 * exact quote), and forgetting is a first-class operation.
 */

export type MemoryBankId = 'personal' | 'workspace' | 'agent' | 'organizational'
export type MemoryVaultId = 'personal' | 'work'
export type MemoryFactType = 'world' | 'experience' | 'opinion' | 'observation'
export type MemorySourceKind = 'user-message' | 'task-outcome' | 'tool' | 'manual' | 'reflection' | 'import'

export const MEMORY_BANKS: readonly MemoryBankId[] = ['personal', 'workspace', 'agent', 'organizational']

export interface MemoryFact {
  id: string
  bank: MemoryBankId
  vault: MemoryVaultId
  type: Exclude<MemoryFactType, 'observation'>
  text: string
  /** Exact source wording the fact was extracted from (provenance quote). */
  quote: string
  entities: string[]
  tags: string[]
  /** Opinions carry a confidence in [0,1]; facts leave it undefined. */
  confidence?: number
  sourceKind: MemorySourceKind
  sourceRef?: string
  occurredAt?: string
  mentionedAt: string
  accessCount: number
  createdAt: string
  updatedAt: string
}

export interface MemoryObservation {
  id: string
  bank: MemoryBankId
  vault: MemoryVaultId
  text: string
  subjects: string[]
  /** Supporting fact ids, oldest first — the evidence trail. */
  evidenceIds: string[]
  /** Exact quotes backing the belief, parallel to evidence growth. */
  evidenceQuotes: string[]
  proofCount: number
  history: Array<{ at: string; note: string }>
  createdAt: string
  updatedAt: string
}

export interface MentalModel {
  id: string
  bank: MemoryBankId
  vault: MemoryVaultId
  question: string
  answer: string
  evidenceIds: string[]
  /** Bank version the model was built from; stale when the bank moved on. */
  bankVersion: number
  builtAt: string
  updatedAt: string
}

/** What extraction hands to retain(): a typed, routed, unproven fact. */
export interface MemoryCandidate {
  bank: MemoryBankId
  type: Exclude<MemoryFactType, 'observation'>
  text: string
  quote: string
  entities?: string[]
  tags?: string[]
  confidence?: number
  sourceKind: MemorySourceKind
  sourceRef?: string
  occurredAt?: string
}

export interface RecallHit {
  kind: 'fact' | 'observation'
  id: string
  bank: MemoryBankId
  type: MemoryFactType
  text: string
  score: number
  proofCount?: number
}

export interface ReflectResult {
  answer: string
  citations: string[]
  /** Which layer answered: curated model, consolidated observation, raw fact. */
  layer: 'mental-model' | 'observation' | 'fact' | 'none'
  usedIds: string[]
}

export interface BankStatus {
  bank: MemoryBankId
  vault: MemoryVaultId
  facts: number
  observations: number
  mentalModels: number
  version: number
  updatedAt: string | null
}

export interface EngineSnapshot {
  vault: MemoryVaultId
  banks: BankStatus[]
  recentFacts: MemoryFact[]
  observations: MemoryObservation[]
  mentalModels: MentalModel[]
  /** Standing rules the engine promoted from repeated evidence. */
  directives: LearnedDirective[]
  /** The improvement journal, newest first — how the memory got smarter. */
  improvements: ImprovementEvent[]
  /** Append-only fact edit history, newest first — what a fact used to say. */
  factRevisions?: FactRevision[]
}

/**
 * One entry in the append-only fact journal: the text a fact carried
 * before an edit or supersession. Audit only — recall never serves a
 * revision; forgetting a fact or wiping its bank purges its revisions.
 */
export interface FactRevision {
  id: string
  factId: string
  bank: MemoryBankId
  previousText: string
  reason: 'edited' | 'corrected' | 'superseded'
  at: string
}

/** A standing rule promoted from repeated evidence (proof ≥ threshold). */
export interface LearnedDirective {
  id: string
  bank: MemoryBankId
  text: string
  /** Supporting evidence count behind the promotion. */
  proofCount: number
  sourceId: string
  promotedAt: string
}

export type ImprovementKind =
  | 'retained'
  | 'reinforced'
  | 'corrected'
  | 'directive-promoted'
  | 'model-refreshed'
  | 'forgotten'

/** One journal entry in the self-improvement loop. */
export interface ImprovementEvent {
  id: string
  kind: ImprovementKind
  bank: MemoryBankId
  factId?: string
  detail: string
  at: string
}
