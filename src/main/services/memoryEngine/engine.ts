/**
 * The memory engine: Retain · Recall · Reflect over four isolated banks.
 *
 * Written for SelfImpulse and running entirely in-process (no external
 * service — storage is local files under the profile):
 *
 * - RETAIN turns what the user says into typed, banked facts with
 *   provenance (extractor.ts) — durable statements only (explicit
 *   preferences, decisions, names, "remember that…", marked lessons), never
 *   a per-task outcome summary by default — then consolidates related
 *   facts into evidence-grounded observations with proof counts. The
 *   user's memoryBehavior settings gate automatic retention and recall at
 *   call time (see `behavior()`).
 * - RECALL fuses four strategies — BM25 keyword, TF-cosine lexical
 *   similarity, entity overlap, recency — under a token budget, the way
 *   an agent actually spends context.
 * - REFLECT answers from the hierarchy the way a careful mind would:
 *   curated mental models first, then consolidated observations, then raw
 *   facts as ground truth — always with citable evidence ids.
 *
 * Isolation is structural: one store file per vault (personal/work), and
 * recall never crosses vaults. Forgetting is first-class: forget(id) and
 * wipe(bank) are real deletions with version bumps, because memory the
 * person cannot erase is not theirs.
 */
import { newId, nowIso } from '../../util'
import { store } from '../../store'
import type { MemoryBehaviorSettings } from '../../../shared/types'
import { MemoryEngineStore, type VaultState } from './store'
import { extractCandidates, extractEntities, isCorrectionText, taskOutcomeCandidate } from './extractor'
import {
  MEMORY_BANKS,
  type BankStatus,
  type EngineSnapshot,
  type FactRevision,
  type ImprovementEvent,
  type ImprovementKind,
  type LearnedDirective,
  type MemoryBankId,
  type MemoryCandidate,
  type MemoryFact,
  type MemoryObservation,
  type MemoryVaultId,
  type MentalModel,
  type RecallHit,
  type ReflectResult
} from './types'

/** Evidence count at which a consolidated belief becomes a directive. */
export const DIRECTIVE_PROOF_THRESHOLD = 3
/** Opinion confidence at which a preference becomes a directive. */
export const DIRECTIVE_OPINION_THRESHOLD = 0.8

/** Fully-resolved memory behavior: every flag present, absent reads as on. */
export type MemoryBehavior = Required<MemoryBehaviorSettings>

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her', 'was', 'one',
  'our', 'out', 'has', 'have', 'been', 'were', 'they', 'them', 'then', 'than', 'that', 'this',
  'with', 'will', 'your', 'from', 'when', 'what', 'which', 'while', 'about', 'into', 'over',
  'after', 'before', 'because', 'should', 'would', 'there', 'their', 'these', 'those'
])

export function tokenize(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9+#.-]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t))
}

function normKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const t of a) if (b.has(t)) inter++
  return inter / (a.size + b.size - inter)
}

function termFreq(tokens: string[]): Map<string, number> {
  const freq = new Map<string, number>()
  for (const t of tokens) freq.set(t, (freq.get(t) ?? 0) + 1)
  return freq
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (const [t, v] of a) {
    na += v * v
    const bv = b.get(t)
    if (bv) dot += v * bv
  }
  for (const v of b.values()) nb += v * v
  if (!na || !nb) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

const RECENCY_HALF_LIFE_MS = 45 * 86_400_000

function recencyScore(mentionedAt: string, nowMs: number): number {
  const t = Date.parse(mentionedAt)
  if (!Number.isFinite(t)) return 0
  const age = Math.max(0, nowMs - t)
  return Math.exp(-age / RECENCY_HALF_LIFE_MS)
}

function estTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4))
}

const STANDARD_QUESTIONS: Record<MemoryBankId, string> = {
  personal: 'What does the user prefer, want, and care about?',
  workspace: 'What is this workspace about — projects, decisions, and key files?',
  agent: 'What has the agent learned from past tasks?',
  organizational: 'What policies and standing facts govern this organization?'
}

export class MemoryEngine {
  private vaultResolver: () => MemoryVaultId = () => 'personal'
  private behaviorResolver: (() => Partial<MemoryBehaviorSettings>) | null = null

  constructor(private readonly store: MemoryEngineStore = new MemoryEngineStore()) {}

  /** Composition-root wiring: the DualVault authority stays with hostOs. */
  setVaultResolver(resolver: () => MemoryVaultId): void {
    this.vaultResolver = resolver
  }

  activeVault(): MemoryVaultId {
    try {
      return this.vaultResolver()
    } catch {
      return 'personal'
    }
  }

  /**
   * Test seam: override the behavior source. Production wiring needs none —
   * the default reads `store.getMemoryBehavior()` at call time, the same
   * settings the user toggles in the UI. Set null to restore store reads.
   */
  setBehaviorResolver(resolver: (() => Partial<MemoryBehaviorSettings>) | null): void {
    this.behaviorResolver = resolver
  }

  /**
   * The user's memory behavior, resolved fresh on every call so a toggle
   * takes effect without a restart. Absent flags read as on, matching the
   * store's normalization; a throwing source falls back to all-on rather
   * than silently dropping memory.
   */
  behavior(): MemoryBehavior {
    let raw: Partial<MemoryBehaviorSettings> | undefined
    try {
      raw = this.behaviorResolver ? this.behaviorResolver() : store.getMemoryBehavior()
    } catch {
      raw = undefined
    }
    const flag = (value: boolean | undefined): boolean => value !== false
    return {
      autoGenerate: flag(raw?.autoGenerate),
      global: flag(raw?.global),
      project: flag(raw?.project)
    }
  }

  /** `global=false` closes the personal vault: nothing retained or recalled there. */
  private vaultAllowed(vault: MemoryVaultId, behavior: MemoryBehavior): boolean {
    return vault !== 'personal' || behavior.global
  }

  /** `project=false` closes the workspace bank in either vault. */
  private bankAllowed(bank: MemoryBankId, behavior: MemoryBehavior): boolean {
    return bank !== 'workspace' || behavior.project
  }

  /**
   * Scope gates are hard: a disabled vault/bank neither retains nor recalls,
   * manual adds included. `autoGenerate` is the toggle with the manual
   * carve-out (user-initiated kinds: manual, import, tool).
   */
  private candidateAllowed(
    candidate: MemoryCandidate,
    vault: MemoryVaultId,
    behavior: MemoryBehavior
  ): boolean {
    if (!this.vaultAllowed(vault, behavior) || !this.bankAllowed(candidate.bank, behavior)) return false
    if (behavior.autoGenerate) return true
    return (
      candidate.sourceKind === 'manual' ||
      candidate.sourceKind === 'import' ||
      candidate.sourceKind === 'tool'
    )
  }

  /**
   * Append to the fact-revision journal before a fact's text changes or
   * the fact is retired, so an edit never silently destroys what it
   * replaced. Bounded like the improvement journal; forget/wipe purge.
   */
  private recordFactRevision(state: VaultState, fact: MemoryFact, reason: FactRevision['reason']): void {
    state.factRevisions.push({
      id: newId('frev'),
      factId: fact.id,
      bank: fact.bank,
      previousText: fact.text.slice(0, 2000),
      reason,
      at: nowIso()
    })
    if (state.factRevisions.length > 1000) {
      state.factRevisions.splice(0, state.factRevisions.length - 1000)
    }
  }

  /** Append to the improvement journal (kept bounded; newest survive). */
  private recordImprovement(state: VaultState, kind: ImprovementKind, bank: MemoryBankId, detail: string, factId?: string): void {
    const event: ImprovementEvent = { id: newId('imp'), kind, bank, factId, detail: detail.slice(0, 500), at: nowIso() }
    state.improvements.push(event)
    if (state.improvements.length > 500) state.improvements.splice(0, state.improvements.length - 500)
  }

  // ── Retain ────────────────────────────────────────────────────────────────

  async retain(candidates: MemoryCandidate[], vault: MemoryVaultId = this.activeVault()): Promise<{ added: MemoryFact[]; duplicates: number }> {
    if (!candidates.length) return { added: [], duplicates: 0 }
    const behavior = this.behavior()
    const state = await this.store.ensureLoaded(vault)
    const added: MemoryFact[] = []
    let duplicates = 0
    const touched = new Set<MemoryBankId>()
    const existingKeys = new Set(state.facts.map((f) => `${f.bank}:${normKey(f.text)}`))
    const at = nowIso()
    for (const c of candidates) {
      /* Behavior gates (call-time settings): gated candidates are dropped
       * silently — not retained, and not counted as duplicates. */
      if (!this.candidateAllowed(c, vault, behavior)) continue
      const text = c.text.trim()
      if (text.length < 4) continue
      const key = `${c.bank}:${normKey(text)}`
      if (existingKeys.has(key)) {
        duplicates++
        continue
      }
      existingKeys.add(key)
      const fact: MemoryFact = {
        id: newId('mem'),
        bank: c.bank,
        vault,
        type: c.type,
        text: text.slice(0, 2000),
        quote: (c.quote || text).slice(0, 2000),
        entities: c.entities?.length ? c.entities : extractEntities(text),
        tags: c.tags ?? [],
        confidence: c.type === 'opinion' ? Math.min(1, Math.max(0, c.confidence ?? 0.7)) : c.confidence,
        sourceKind: c.sourceKind,
        sourceRef: c.sourceRef,
        occurredAt: c.occurredAt,
        mentionedAt: at,
        accessCount: 0,
        createdAt: at,
        updatedAt: at
      }
      state.facts.push(fact)
      added.push(fact)
      touched.add(c.bank)
    }
    /* Name supersession: a newly stated name ("The user's name is X")
     * retires every older conflicting name fact — the agent must never
     * answer with a stale identity after the person restated it. */
    const nameOf = (text: string): string | null => {
      const m = /^The user's name is (.+)$/i.exec(text.trim()) ?? /^The user said: my name is ([^",.!?\n]+)/i.exec(text.trim())
      return m ? m[1]!.trim().toLowerCase() : null
    }
    for (const fact of added) {
      const name = nameOf(fact.text)
      if (!name) continue
      const stale = state.facts.filter(
        (f) => f.id !== fact.id && f.bank === fact.bank && nameOf(f.text) !== null && nameOf(f.text) !== name
      )
      for (const old of stale) {
        this.recordFactRevision(state, old, 'superseded')
        state.facts = state.facts.filter((f) => f.id !== old.id)
        touched.add(old.bank)
        this.recordImprovement(state, 'corrected', old.bank, `Superseded stale name fact "${old.text.slice(0, 100)}"`, old.id)
      }
    }

    if (added.length) {
      for (const bank of touched) state.bankVersions[bank]++
      this.consolidate(state, touched)
      for (const bank of touched) {
        const count = added.filter((f) => f.bank === bank).length
        this.recordImprovement(state, 'retained', bank, `Retained ${count} fact(s)`)
      }
      this.recordDirectivePromotions(state, touched)
      await this.store.save(vault)
    }
    return { added, duplicates }
  }

  /**
   * Journal directive promotions: an observation crossing the proof
   * threshold becomes a standing rule the prompt will carry. Idempotent —
   * one promotion event per observation, ever (until forgotten).
   */
  private recordDirectivePromotions(state: VaultState, banks: ReadonlySet<MemoryBankId>): void {
    for (const obs of state.observations) {
      if (!banks.has(obs.bank) || obs.proofCount < DIRECTIVE_PROOF_THRESHOLD) continue
      const already = state.improvements.some((e) => e.kind === 'directive-promoted' && e.factId === obs.id)
      if (!already) {
        this.recordImprovement(
          state, 'directive-promoted', obs.bank,
          `Promoted to standing directive (proof ${obs.proofCount}): ${obs.text}`,
          obs.id
        )
      }
    }
  }

  /** Standing rules derived from current evidence — recomputed, never stale. */
  deriveDirectives(state: VaultState): LearnedDirective[] {
    const directives: LearnedDirective[] = []
    for (const obs of state.observations) {
      if (obs.proofCount >= DIRECTIVE_PROOF_THRESHOLD) {
        directives.push({
          id: `dir-${obs.id}`, bank: obs.bank, text: obs.text,
          proofCount: obs.proofCount, sourceId: obs.id, promotedAt: obs.updatedAt
        })
      }
    }
    for (const fact of state.facts) {
      if (fact.type === 'opinion' && (fact.confidence ?? 0) >= DIRECTIVE_OPINION_THRESHOLD) {
        directives.push({
          id: `dir-${fact.id}`, bank: fact.bank, text: fact.text,
          proofCount: 1, sourceId: fact.id, promotedAt: fact.updatedAt
        })
      }
    }
    directives.sort((a, b) => b.proofCount - a.proofCount || b.promotedAt.localeCompare(a.promotedAt))
    return directives.slice(0, 8)
  }

  /** Prompt-ready directive block; empty when nothing has earned promotion. */
  async directivesPromptBlock(vault: MemoryVaultId = this.activeVault()): Promise<string> {
    const behavior = this.behavior()
    if (!this.vaultAllowed(vault, behavior)) return ''
    const state = await this.store.ensureLoaded(vault)
    const directives = this.deriveDirectives(state).filter((d) => this.bankAllowed(d.bank, behavior))
    if (!directives.length) return ''
    const lines = directives.map((d) => `- ${d.text}`)
    return `## Learned directives (from your history — follow unless the user overrides)\n${lines.join('\n')}`
  }

  /**
   * Outcome reinforcement: memories that were recalled into a turn that
   * finished well earn trust — opinion confidence rises, observations gain
   * a history entry. This is the loop that makes recall accuracy compound.
   */
  async reinforce(usedIds: string[], outcome: string, vault: MemoryVaultId = this.activeVault()): Promise<number> {
    if (!usedIds.length) return 0
    const state = await this.store.ensureLoaded(vault)
    const at = nowIso()
    let reinforced = 0
    const banks = new Set<MemoryBankId>()
    for (const id of usedIds) {
      const fact = state.facts.find((f) => f.id === id)
      if (fact) {
        fact.accessCount++
        if (fact.type === 'opinion') fact.confidence = Math.min(0.98, (fact.confidence ?? 0.7) + 0.05)
        fact.updatedAt = at
        banks.add(fact.bank)
        reinforced++
        continue
      }
      const obs = state.observations.find((o) => o.id === id)
      if (obs) {
        obs.history.push({ at, note: `Reinforced by successful outcome: ${outcome.slice(0, 120)}` })
        obs.updatedAt = at
        banks.add(obs.bank)
        reinforced++
      }
    }
    for (const bank of banks) {
      this.recordImprovement(state, 'reinforced', bank, `Reinforced ${reinforced} memor${reinforced === 1 ? 'y' : 'ies'} after: ${outcome.slice(0, 160)}`)
    }
    if (reinforced) await this.store.save(vault)
    return reinforced
  }

  /**
   * Correction-driven supersession: when the person corrects the agent,
   * the most similar retained fact is retired and replaced by what the
   * correction actually says. Wrong beliefs do not linger.
   */
  async correctFromUserText(text: string, vault: MemoryVaultId = this.activeVault()): Promise<boolean> {
    if (!isCorrectionText(text)) return false
    /* Auto-generate off makes the whole correction path a no-op: superseding
     * a fact with a newly retained one is automatic retention. Guard before
     * any deletion so a gated correction never removes without replacing. */
    if (!this.behavior().autoGenerate) return false
    const state = await this.store.ensureLoaded(vault)
    const hits = await this.recall(text, { vault, tokenBudget: 400 })
    const target = hits.find((h) => h.kind === 'fact')
    if (!target) return false
    const old = state.facts.find((f) => f.id === target.id)
    if (!old) return false
    const corrected = extractCandidates(text, { sourceKind: 'user-message', fallbackBank: old.bank })
    this.recordFactRevision(state, old, 'corrected')
    state.facts = state.facts.filter((f) => f.id !== old.id)
    state.bankVersions[old.bank]++
    this.recordImprovement(state, 'corrected', old.bank, `Superseded "${old.text.slice(0, 120)}" after correction`, old.id)
    await this.store.save(vault)
    if (corrected.length) {
      await this.retain(corrected, vault)
    } else {
      await this.retain([
        {
          bank: old.bank, type: old.type, text: text.trim().slice(0, 600),
          quote: text.trim().slice(0, 400), sourceKind: 'user-message',
          confidence: old.type === 'opinion' ? 0.9 : undefined
        }
      ], vault)
    }
    return true
  }

  /** Rebuild every stale mental model in the vault; returns how many. */
  async refreshStaleMentalModels(vault: MemoryVaultId = this.activeVault()): Promise<number> {
    const state = await this.store.ensureLoaded(vault)
    const stale = [...state.mentalModels].filter((m) => this.mentalModelStale(m, state))
    let refreshed = 0
    for (const model of stale) {
      await this.buildMentalModel(model.bank, vault)
      const after = await this.store.ensureLoaded(vault)
      this.recordImprovement(after, 'model-refreshed', model.bank, `Mental model refreshed: ${model.question.slice(0, 120)}`, model.id)
      refreshed++
    }
    if (refreshed) await this.store.save(vault)
    return refreshed
  }

  /** Extract-then-retain over a block of text (a message, a summary). */
  async retainFromText(
    text: string,
    sourceKind: MemoryCandidate['sourceKind'],
    sourceRef?: string,
    fallbackBank: MemoryBankId = 'personal',
    vault: MemoryVaultId = this.activeVault()
  ): Promise<MemoryFact[]> {
    const { added } = await this.retainFromTextDetailed(text, sourceKind, sourceRef, fallbackBank, vault)
    return added
  }

  /**
   * Detailed variant: callers (the manual-remember door) must tell apart
   * "nothing extractable" from "extracted but already known" — the latter
   * is a dedupe hit and must NOT be re-retained as a raw duplicate.
   */
  async retainFromTextDetailed(
    text: string,
    sourceKind: MemoryCandidate['sourceKind'],
    sourceRef?: string,
    fallbackBank: MemoryBankId = 'personal',
    vault: MemoryVaultId = this.activeVault()
  ): Promise<{ candidates: MemoryCandidate[]; added: MemoryFact[] }> {
    /* The user-text extraction path is an auto-generate no-op when the user
     * turned automatic learning off. Manual retains (sourceKind 'manual')
     * are exempt — the manual IPC door keeps working. */
    if (
      !this.behavior().autoGenerate &&
      (sourceKind === 'user-message' || sourceKind === 'task-outcome')
    ) {
      return { candidates: [], added: [] }
    }
    const candidates = extractCandidates(text, { sourceKind, sourceRef, fallbackBank })
    const { added } = await this.retain(candidates, vault)
    return { candidates, added }
  }

  /**
   * The finish-seam hook: retain only durable statements, then the
   * self-improvement pass — corrections supersede, used memories reinforce
   * on success, stale mental models refresh. All detached from the turn.
   *
   * Durable means explicit: user statements (name, preferences, decisions,
   * "remember that…") and assistant text carrying an explicit lesson/fix
   * marker. The generic per-task outcome summary ("Task … completed — …")
   * is NOT retained by default — it fired on nearly every turn and filled
   * the store with low-value summaries. It remains available only behind
   * the explicit `includeTaskOutcome` opt-in. With `autoGenerate` off the
   * whole auto-retain (retention + correction) is a no-op; reinforcement
   * and model refresh still run, since they generate no new facts.
   */
  async retainFromFinishedTask(
    task: { id: string; title: string; status: string; objective?: string },
    texts: { userText?: string; assistantText?: string },
    vault: MemoryVaultId = this.activeVault(),
    usedMemoryIds: string[] = [],
    options: { includeTaskOutcome?: boolean } = {}
  ): Promise<MemoryFact[]> {
    let added: MemoryFact[] = []
    if (this.behavior().autoGenerate) {
      const candidates: MemoryCandidate[] = []
      if (options.includeTaskOutcome) {
        candidates.push(
          taskOutcomeCandidate({
            title: task.title,
            status: task.status === 'done' ? 'completed' : task.status,
            summary: texts.assistantText?.slice(0, 300),
            taskId: task.id
          })
        )
      }
      if (texts.userText) candidates.push(...extractCandidates(texts.userText, { sourceKind: 'user-message', sourceRef: task.id }))
      if (texts.assistantText) {
        candidates.push(
          ...extractCandidates(texts.assistantText, { sourceKind: 'task-outcome', sourceRef: task.id, fallbackBank: 'agent' })
        )
      }
      added = (await this.retain(candidates, vault)).added
      if (texts.userText) await this.correctFromUserText(texts.userText, vault).catch(() => false)
    }
    if (task.status === 'done' && usedMemoryIds.length) {
      await this.reinforce(usedMemoryIds, `task completed: ${task.title}`, vault).catch(() => 0)
    }
    await this.refreshStaleMentalModels(vault).catch(() => 0)
    return added
  }

  // ── Editable facts (user-authored) ───────────────────────────────────────

  /**
   * Manual fact add behind the `memoryEngineAddFact` IPC door. User-authored,
   * so the `autoGenerate` toggle never blocks it; the scope toggles do
   * (`global` closes the personal vault, `project` closes the workspace
   * bank — a disabled scope neither retains nor recalls, even manually).
   * Idempotent: re-adding an identical fact returns the stored fact.
   */
  async addManualFact(input: {
    bank?: MemoryBankId
    vault?: MemoryVaultId
    type?: MemoryFact['type']
    text: string
  }): Promise<MemoryFact | null> {
    const text = String(input?.text ?? '').trim()
    if (text.length < 4) return null
    const vault = input.vault ?? this.activeVault()
    const bank = input.bank ?? 'personal'
    const behavior = this.behavior()
    if (!this.vaultAllowed(vault, behavior) || !this.bankAllowed(bank, behavior)) return null
    const type = input.type ?? 'world'
    const storedText = text.slice(0, 2000)
    const { added } = await this.retain(
      [
        {
          bank,
          type,
          text: storedText,
          quote: storedText,
          sourceKind: 'manual',
          confidence: type === 'opinion' ? 0.85 : undefined
        }
      ],
      vault
    )
    if (added.length) return added[0]!
    const state = await this.store.ensureLoaded(vault)
    return state.facts.find((f) => f.bank === bank && normKey(f.text) === normKey(storedText)) ?? null
  }

  /**
   * Edit one retained fact's text in place (`memoryEngineUpdateFact` IPC).
   * The edited wording becomes user-authored (sourceKind 'manual', quote
   * follows the text); entities re-derive from the new text, observations
   * that quoted the old text follow it, and directives — derived fresh from
   * state by `deriveDirectives` on every snapshot/prompt read — pick the
   * edit up from the saved state. Deliberately not scope-gated: the fact is
   * already stored and visible in the snapshot, and a user must always be
   * able to edit (or forget) what the store holds. Returns null for an
   * unknown id or too-short text.
   */
  async updateFact(id: string, text: string, vault: MemoryVaultId = this.activeVault()): Promise<MemoryFact | null> {
    const next = String(text ?? '').trim()
    if (!id || next.length < 4) return null
    const state = await this.store.ensureLoaded(vault)
    const fact = state.facts.find((f) => f.id === id)
    if (!fact) return null
    const previous = fact.text
    const storedText = next.slice(0, 2000)
    const at = nowIso()
    this.recordFactRevision(state, fact, 'edited')
    fact.text = storedText
    fact.quote = storedText
    fact.entities = extractEntities(storedText)
    fact.sourceKind = 'manual'
    fact.updatedAt = at
    for (const obs of state.observations) {
      if (obs.bank === fact.bank && obs.text === previous && obs.evidenceIds.includes(fact.id)) {
        obs.text = storedText
        obs.updatedAt = at
        obs.history.push({ at, note: 'Supporting fact edited by the user' })
      }
    }
    state.bankVersions[fact.bank]++
    this.recordImprovement(state, 'corrected', fact.bank, `Edited fact "${previous.slice(0, 100)}"`, fact.id)
    this.consolidate(state, new Set([fact.bank]))
    this.recordDirectivePromotions(state, new Set([fact.bank]))
    await this.store.save(vault)
    return fact
  }

  // ── Consolidation: facts -> observations ─────────────────────────────────

  /**
   * Group related facts into durable observations. Two facts cluster when
   * they share a named entity or their token sets are near-identical;
   * clusters of 2+ become (or refine) an observation whose evidence trail
   * only grows — beliefs are refined, never silently overwritten.
   */
  consolidate(state: VaultState, onlyBanks?: ReadonlySet<MemoryBankId>): MemoryObservation[] {
    const changed: MemoryObservation[] = []
    const banks = onlyBanks ? [...onlyBanks] : [...MEMORY_BANKS]
    const at = nowIso()
    for (const bank of banks) {
      const facts = state.facts.filter((f) => f.bank === bank)
      const tokenSets = new Map<string, Set<string>>(facts.map((f) => [f.id, new Set(tokenize(f.text))]))
      const assigned = new Set<string>()
      const clusters: MemoryFact[][] = []
      for (const fact of facts) {
        if (assigned.has(fact.id)) continue
        const cluster = [fact]
        assigned.add(fact.id)
        const myTokens = tokenSets.get(fact.id)!
        const myEntities = new Set(fact.entities.map((e) => e.toLowerCase()))
        for (const other of facts) {
          if (assigned.has(other.id)) continue
          const sharedEntity = other.entities.some((e) => myEntities.has(e.toLowerCase()))
          const similar = jaccard(myTokens, tokenSets.get(other.id)!) >= 0.45
          if (sharedEntity || similar) {
            cluster.push(other)
            assigned.add(other.id)
          }
        }
        if (cluster.length >= 2) clusters.push(cluster)
      }
      for (const cluster of clusters) {
        const subjects = [...new Set(cluster.flatMap((f) => f.entities))].slice(0, 12)
        const latest = [...cluster].sort((a, b) => b.mentionedAt.localeCompare(a.mentionedAt))[0]!
        const evidenceIds = cluster.map((f) => f.id)
        const existing = state.observations.find(
          (o) => o.bank === bank && o.evidenceIds.some((id) => evidenceIds.includes(id))
        )
        if (existing) {
          const fresh = evidenceIds.filter((id) => !existing.evidenceIds.includes(id))
          if (fresh.length) {
            for (const id of fresh) {
              existing.evidenceIds.push(id)
              existing.evidenceQuotes.push(cluster.find((f) => f.id === id)?.quote ?? '')
            }
            existing.proofCount = existing.evidenceIds.length
            existing.text = latest.text
            existing.updatedAt = at
            existing.history.push({ at, note: `+${fresh.length} supporting fact(s); belief refined` })
            changed.push(existing)
          }
        } else {
          const observation: MemoryObservation = {
            id: newId('obs'),
            bank,
            vault: state.facts.find((f) => f.bank === bank)?.vault ?? 'personal',
            text: latest.text,
            subjects,
            evidenceIds,
            evidenceQuotes: cluster.map((f) => f.quote),
            proofCount: evidenceIds.length,
            history: [{ at, note: `Consolidated from ${evidenceIds.length} facts` }],
            createdAt: at,
            updatedAt: at
          }
          state.observations.push(observation)
          changed.push(observation)
        }
      }
    }
    return changed
  }

  // ── Recall ────────────────────────────────────────────────────────────────

  /**
   * Fused retrieval under a token budget. Strategies: BM25 keyword, TF
   * cosine (lexical semantics), entity overlap, recency — each normalized
   * across the candidate set, then weighted. Observations get a small
   * boost: a consolidated belief beats re-reading its own evidence.
   */
  async recall(
    query: string,
    options: { banks?: MemoryBankId[]; tokenBudget?: number; vault?: MemoryVaultId; types?: MemoryFact['type'][] } = {}
  ): Promise<RecallHit[]> {
    const vault = options.vault ?? this.activeVault()
    /* Scope gates at recall time: a closed personal vault recalls nothing;
     * a closed workspace bank is removed from the fused candidate set. */
    const behavior = this.behavior()
    if (!this.vaultAllowed(vault, behavior)) return []
    const state = await this.store.ensureLoaded(vault)
    const banks = (options.banks?.length ? options.banks : [...MEMORY_BANKS]).filter((bank) =>
      this.bankAllowed(bank, behavior)
    )
    const budget = Math.max(50, options.tokenBudget ?? 800)
    const qTokens = tokenize(query)
    if (!qTokens.length) return []
    const nowMs = Date.now()

    interface Scored { hit: RecallHit; bm25: number; cosine: number; entity: number; recency: number; text: string }
    const scored: Scored[] = []

    const facts = state.facts.filter((f) => banks.includes(f.bank) && (!options.types?.length || options.types.includes(f.type)))
    if (facts.length) {
      const docs = facts.map((f) => tokenize(f.text))
      const df = new Map<string, number>()
      for (const doc of docs) for (const t of new Set(doc)) df.set(t, (df.get(t) ?? 0) + 1)
      const avgLen = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, docs.length)
      const qFreq = termFreq(qTokens)
      const queryEntities = new Set(extractEntities(query).map((e) => e.toLowerCase()))
      facts.forEach((fact, i) => {
        const doc = docs[i]!
        const freq = termFreq(doc)
        let bm25 = 0
        for (const [term, qf] of qFreq) {
          const termFreqInDoc = freq.get(term) ?? 0
          if (!termFreqInDoc) continue
          const idf = Math.log(1 + (facts.length - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5))
          const denom = termFreqInDoc + 1.5 * (1 - 0.75 + (0.75 * doc.length) / Math.max(1, avgLen))
          bm25 += idf * ((termFreqInDoc * 2.5) / denom) * (1 + 0.1 * (qf - 1))
        }
        const cos = cosine(qFreq, freq)
        const docEntities = new Set(fact.entities.map((e) => e.toLowerCase()))
        const entityHit = [...queryEntities].some((e) => docEntities.has(e))
        scored.push({
          hit: {
            kind: 'fact', id: fact.id, bank: fact.bank, type: fact.type,
            text: fact.text, score: 0
          },
          bm25, cosine: cos, entity: entityHit ? 1 : 0,
          recency: recencyScore(fact.mentionedAt, nowMs),
          text: fact.text
        })
      })
    }

    const observations = state.observations.filter((o) => banks.includes(o.bank))
    for (const obs of observations) {
      const docTokens = tokenize(obs.text)
      const freq = termFreq(docTokens)
      const cos = cosine(termFreq(qTokens), freq)
      const kw = qTokens.filter((t) => freq.has(t)).length
      scored.push({
        hit: {
          kind: 'observation', id: obs.id, bank: obs.bank, type: 'observation',
          text: obs.text, score: 0, proofCount: obs.proofCount
        },
        bm25: kw, cosine: cos,
        entity: obs.subjects.some((s) => qTokens.includes(s.toLowerCase())) ? 1 : 0,
        recency: recencyScore(obs.updatedAt, nowMs),
        text: obs.text
      })
    }

    const normalize = (values: number[]): number[] => {
      const max = Math.max(...values, 0.000001)
      return values.map((v) => v / max)
    }
    const nBm25 = normalize(scored.map((s) => s.bm25))
    const nCos = normalize(scored.map((s) => s.cosine))
    const nEnt = normalize(scored.map((s) => s.entity))
    const nRec = normalize(scored.map((s) => s.recency))
    scored.forEach((s, i) => {
      let score = 0.45 * nBm25[i]! + 0.25 * nCos[i]! + 0.2 * nEnt[i]! + 0.1 * nRec[i]!
      if (s.hit.kind === 'observation') score *= 1.15
      s.hit.score = Math.round(score * 1000) / 1000
    })
    scored.sort((a, b) => b.hit.score - a.hit.score || b.recency - a.recency)

    const hits: RecallHit[] = []
    let spent = 0
    for (const s of scored) {
      if (s.hit.score <= 0) continue
      const cost = estTokens(s.text)
      if (spent + cost > budget && hits.length) break
      spent += cost
      hits.push(s.hit)
      if (s.hit.kind === 'fact') {
        const fact = state.facts.find((f) => f.id === s.hit.id)
        if (fact) fact.accessCount++
      }
    }
    if (hits.length) await this.store.save(vault)
    return hits
  }

  /** Compact prompt block for the system prompt's memory section. */
  async recallPromptBlock(query: string, tokenBudget = 600): Promise<string> {
    const { block } = await this.recallForPrompt(query, tokenBudget)
    return block
  }

  /**
   * Prompt recall that also returns the hit ids, so the runtime can
   * reinforce exactly the memories this turn actually used when the task
   * finishes well — the feedback half of the improvement loop.
   */
  async recallForPrompt(query: string, tokenBudget = 600): Promise<{ block: string; ids: string[] }> {
    const hits = await this.recall(query, { tokenBudget })
    if (!hits.length) return { block: '', ids: [] }
    const lines = hits.map((h) => `- [${h.bank}/${h.type}] ${h.text}`)
    return { block: `## Long-term memory (recalled for this task)\n${lines.join('\n')}`, ids: hits.map((h) => h.id) }
  }

  // ── Reflect + mental models ───────────────────────────────────────────────

  /** (Re)build the standing mental model for one bank from its best evidence. */
  async buildMentalModel(bank: MemoryBankId, vault: MemoryVaultId = this.activeVault()): Promise<MentalModel> {
    const state = await this.store.ensureLoaded(vault)
    const question = STANDARD_QUESTIONS[bank]
    const observations = state.observations
      .filter((o) => o.bank === bank)
      .sort((a, b) => b.proofCount - a.proofCount || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 6)
    const facts = state.facts
      .filter((f) => f.bank === bank)
      .sort((a, b) => b.mentionedAt.localeCompare(a.mentionedAt))
      .slice(0, 6)
    const lines: string[] = []
    for (const o of observations) lines.push(`- ${o.text} (supported by ${o.proofCount} memories)`)
    for (const f of facts) {
      if (!observations.some((o) => o.evidenceIds.includes(f.id))) lines.push(`- ${f.text}`)
    }
    const evidenceIds = [...observations.flatMap((o) => o.evidenceIds), ...facts.map((f) => f.id)]
    const at = nowIso()
    const existing = state.mentalModels.find((m) => m.bank === bank && m.question === question)
    const model: MentalModel = existing ?? {
      id: newId('model'), bank, vault, question, answer: '', evidenceIds: [],
      bankVersion: 0, builtAt: at, updatedAt: at
    }
    model.answer = lines.length
      ? lines.join('\n')
      : 'Nothing durable has been learned in this bank yet.'
    model.evidenceIds = evidenceIds
    model.bankVersion = state.bankVersions[bank]
    model.updatedAt = at
    if (!existing) state.mentalModels.push(model)
    await this.store.save(vault)
    return model
  }

  mentalModelStale(model: MentalModel, state: VaultState): boolean {
    return model.bankVersion !== state.bankVersions[model.bank]
  }

  /**
   * Hierarchical answer: fresh mental model -> observations -> raw facts.
   * Deterministic extractive synthesis with validated citations — every id
   * in the answer was actually retrieved for this question.
   */
  async reflect(question: string, options: { banks?: MemoryBankId[]; vault?: MemoryVaultId } = {}): Promise<ReflectResult> {
    const vault = options.vault ?? this.activeVault()
    /* Same scope gates as recall — including the mental-model layer, which
     * recall alone would not filter. */
    const behavior = this.behavior()
    if (!this.vaultAllowed(vault, behavior)) {
      return { answer: 'I have nothing durable in memory about that yet.', citations: [], layer: 'none', usedIds: [] }
    }
    const state = await this.store.ensureLoaded(vault)
    const banks = (options.banks?.length ? options.banks : [...MEMORY_BANKS]).filter((bank) =>
      this.bankAllowed(bank, behavior)
    )
    const qTokens = new Set(tokenize(question))

    const model = state.mentalModels
      .filter((m) => banks.includes(m.bank) && m.answer)
      .map((m) => ({ m, overlap: jaccard(qTokens, new Set(tokenize(m.question))) }))
      .sort((a, b) => b.overlap - a.overlap)[0]
    if (model && !this.mentalModelStale(model.m, state) && model.overlap > 0) {
      return {
        answer: model.m.answer,
        citations: model.m.evidenceIds,
        layer: 'mental-model',
        usedIds: model.m.evidenceIds
      }
    }

    const hits = await this.recall(question, { banks, vault, tokenBudget: 1200 })
    if (!hits.length) {
      return { answer: 'I have nothing durable in memory about that yet.', citations: [], layer: 'none', usedIds: [] }
    }
    const top = hits.slice(0, 5)
    const answer = top.map((h) => `- ${h.text}`).join('\n')
    return {
      answer,
      citations: top.map((h) => h.id),
      layer: top[0]!.kind === 'observation' ? 'observation' : 'fact',
      usedIds: top.map((h) => h.id)
    }
  }

  // ── Forgetting + status ───────────────────────────────────────────────────

  async forget(id: string, vault: MemoryVaultId = this.activeVault()): Promise<boolean> {
    const state = await this.store.ensureLoaded(vault)
    const fi = state.facts.findIndex((f) => f.id === id)
    if (fi >= 0) {
      const [removed] = state.facts.splice(fi, 1)
      /* Erasure is total: the fact's revision history goes with it, so a
       * forgotten wording cannot be read back through the journal. */
      state.factRevisions = state.factRevisions.filter((r) => r.factId !== id)
      state.bankVersions[removed!.bank]++
      this.recordImprovement(state, 'forgotten', removed!.bank, `Forgot: ${removed!.text.slice(0, 140)}`, removed!.id)
      // Observations lose their orphaned evidence honestly.
      for (const obs of state.observations) {
        if (obs.evidenceIds.includes(id)) {
          obs.evidenceIds = obs.evidenceIds.filter((e) => e !== id)
          obs.proofCount = obs.evidenceIds.length
          obs.updatedAt = nowIso()
          obs.history.push({ at: nowIso(), note: 'Supporting fact forgotten by the user' })
        }
      }
      await this.store.save(vault)
      return true
    }
    const oi = state.observations.findIndex((o) => o.id === id)
    if (oi >= 0) {
      const [removed] = state.observations.splice(oi, 1)
      state.bankVersions[removed!.bank]++
      await this.store.save(vault)
      return true
    }
    const mi = state.mentalModels.findIndex((m) => m.id === id)
    if (mi >= 0) {
      state.mentalModels.splice(mi, 1)
      await this.store.save(vault)
      return true
    }
    return false
  }

  async wipe(bank: MemoryBankId, vault: MemoryVaultId = this.activeVault()): Promise<{ facts: number; observations: number }> {
    const state = await this.store.ensureLoaded(vault)
    const facts = state.facts.filter((f) => f.bank === bank).length
    const observations = state.observations.filter((o) => o.bank === bank).length
    state.facts = state.facts.filter((f) => f.bank !== bank)
    state.observations = state.observations.filter((o) => o.bank !== bank)
    state.mentalModels = state.mentalModels.filter((m) => m.bank !== bank)
    state.factRevisions = state.factRevisions.filter((r) => r.bank !== bank)
    state.bankVersions[bank]++
    await this.store.save(vault)
    return { facts, observations }
  }

  /* Snapshot, forget, wipe, and updateFact are deliberately NOT scope-gated:
   * the gates stop retention and recall, never the person's own visibility
   * or erasure of what is already stored. */
  async snapshot(vault: MemoryVaultId = this.activeVault()): Promise<EngineSnapshot> {
    const state = await this.store.ensureLoaded(vault)
    const banks: BankStatus[] = MEMORY_BANKS.map((bank) => {
      const bankFacts = state.facts.filter((f) => f.bank === bank)
      const latest = [...bankFacts].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
      return {
        bank,
        vault,
        facts: bankFacts.length,
        observations: state.observations.filter((o) => o.bank === bank).length,
        mentalModels: state.mentalModels.filter((m) => m.bank === bank).length,
        version: state.bankVersions[bank],
        updatedAt: latest?.updatedAt ?? null
      }
    })
    return {
      vault,
      banks,
      recentFacts: [...state.facts].sort((a, b) => b.mentionedAt.localeCompare(a.mentionedAt)).slice(0, 24),
      observations: [...state.observations].sort((a, b) => b.proofCount - a.proofCount).slice(0, 24),
      mentalModels: state.mentalModels,
      directives: this.deriveDirectives(state),
      improvements: [...state.improvements].reverse().slice(0, 30),
      factRevisions: [...state.factRevisions].reverse().slice(0, 50)
    }
  }

  /**
   * The append-only edit history of one fact, oldest first. Empty for a
   * fact that was never edited, was forgotten, or whose bank was wiped.
   */
  async factHistory(factId: string, vault: MemoryVaultId = this.activeVault()): Promise<FactRevision[]> {
    if (!factId) return []
    const state = await this.store.ensureLoaded(vault)
    return state.factRevisions.filter((r) => r.factId === factId).map((r) => ({ ...r }))
  }

  /** Test seam + boot diagnostics: raw state for one vault. */
  async stateFor(vault: MemoryVaultId = this.activeVault()): Promise<VaultState> {
    return this.store.ensureLoaded(vault)
  }
}

export const memoryEngine = new MemoryEngine()
