/**
 * WorkingMemory — per-run scratchpad with a hard token budget (entries carry
 * approximate token costs; eviction by salience×recency when the budget is
 * exceeded). Thread-safe per run; entries are keyed for overwrite semantics.
 */
import { MemoryBudgetExceededError } from '../errors.js';
import { l1Id, nowIso, clamp } from '../utils.js';
import type { WorkingMemoryEntry } from '../schemas/memory.js';

export interface WorkingMemoryOptions {
  /** Hard token budget for the whole scratchpad. */
  budgetTokens?: number;
  /** Hard cap on entry count. */
  maxEntries?: number;
  /** Whether exceeding the budget throws (false) or evicts (true, default). */
  evictWhenFull?: boolean;
  /** Recency half-life (seconds) in the salience×recency eviction score. */
  recencyHalfLifeSec?: number;
}

const DEFAULTS: Required<WorkingMemoryOptions> = {
  budgetTokens: 8192,
  maxEntries: 200,
  evictWhenFull: true,
  recencyHalfLifeSec: 600,
};

/** Rough token estimate: ~4 chars/token for English-ish text. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export class WorkingMemory {
  private readonly opts: Required<WorkingMemoryOptions>;
  private readonly entries = new Map<string, WorkingMemoryEntry>();
  private usedTokens = 0;

  constructor(options: WorkingMemoryOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Append an entry; evicts low-value entries when the budget is exceeded. */
  push(
    role: WorkingMemoryEntry['role'],
    content: string,
    options: { tokens?: number; key?: string; salience?: number } = {},
  ): WorkingMemoryEntry {
    const tokens = options.tokens ?? estimateTokens(content);
    const key = options.key ?? undefined;
    // Size check BEFORE any overwrite: a rejected entry must never destroy
    // the keyed entry it was meant to replace.
    if (tokens > this.opts.budgetTokens) {
      throw new MemoryBudgetExceededError(`single entry (${tokens} tokens) exceeds whole budget (${this.opts.budgetTokens})`);
    }
    const existing = key ? this.findByKey(key) : null;
    if (existing) {
      this.usedTokens -= existing.tokens;
      this.entries.delete(existing.id);
    }
    const entry: WorkingMemoryEntry = {
      id: l1Id('wm'),
      role,
      content,
      tokens,
      createdAt: nowIso(),
      key,
      salience: clamp(options.salience ?? defaultSalience(role), 0, 1),
    };
    this.entries.set(entry.id, entry);
    this.usedTokens += tokens;
    try {
      this.enforceBudget();
    } catch (e) {
      // Rejected push: restore the previous state exactly.
      this.entries.delete(entry.id);
      this.usedTokens -= tokens;
      if (existing) {
        this.entries.set(existing.id, existing);
        this.usedTokens += existing.tokens;
      }
      throw e;
    }
    return entry;
  }

  /** Enforce budget: evict lowest (salience × recency) entries until under budget. */
  private enforceBudget(): void {
    if (!this.opts.evictWhenFull && (this.usedTokens > this.opts.budgetTokens || this.entries.size > this.opts.maxEntries)) {
      // Documented mode: throw instead of evicting.
      throw new MemoryBudgetExceededError(`budget exceeded (${this.usedTokens}/${this.opts.budgetTokens})`);
    }
    while (this.usedTokens > this.opts.budgetTokens || this.entries.size > this.opts.maxEntries) {
      const victim = this.pickVictim();
      if (!victim) {
        throw new MemoryBudgetExceededError('working memory full and nothing evictable');
      }
      this.entries.delete(victim.id);
      this.usedTokens -= victim.tokens;
    }
  }

  private pickVictim(): WorkingMemoryEntry | null {
    const nowSec = Date.now() / 1000;
    let worst: WorkingMemoryEntry | null = null;
    let worstScore = Infinity;
    for (const e of this.entries.values()) {
      if (e.salience >= 0.999) continue; // pinned-equivalent: never evicted first
      const ageSec = Math.max(0, (nowSec - Date.parse(e.createdAt)) / 1000);
      const recency = Math.pow(0.5, ageSec / this.opts.recencyHalfLifeSec);
      const score = e.salience * recency;
      if (score < worstScore) {
        worstScore = score;
        worst = e;
      }
    }
    return worst;
  }

  /** Lookup by optional key (overwrite anchor). */
  findByKey(key: string): WorkingMemoryEntry | null {
    for (const e of this.entries.values()) {
      if (e.key === key) return e;
    }
    return null;
  }

  /** All entries, oldest first. */
  list(): WorkingMemoryEntry[] {
    return [...this.entries.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }

  /** Entries filtered by role. */
  byRole(role: WorkingMemoryEntry['role']): WorkingMemoryEntry[] {
    return this.list().filter((e) => e.role === role);
  }

  /**
   * Render the scratchpad as a prompt-prefix string within a token limit.
   * Highest-value entries first (salience × recency), then chronological.
   */
  render(maxTokens: number): string {
    const nowSec = Date.now() / 1000;
    const scored = this.list().map((e) => {
      const ageSec = Math.max(0, (nowSec - Date.parse(e.createdAt)) / 1000);
      return { e, value: e.salience * Math.pow(0.5, ageSec / this.opts.recencyHalfLifeSec) };
    });
    scored.sort((a, b) => b.value - a.value);
    const parts: string[] = [];
    let used = 0;
    for (const { e } of scored) {
      if (used + e.tokens > maxTokens) continue;
      parts.push(`[${e.role}] ${e.content}`);
      used += e.tokens;
    }
    return parts.join('\n');
  }

  get tokensUsed(): number {
    return this.usedTokens;
  }

  get tokenBudget(): number {
    return this.opts.budgetTokens;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Snapshot for persistence/debugging. */
  snapshot(): { entries: WorkingMemoryEntry[]; usedTokens: number; budget: number } {
    return { entries: this.list(), usedTokens: this.usedTokens, budget: this.opts.budgetTokens };
  }

  /** Clear the scratchpad (run end). */
  clear(): void {
    this.entries.clear();
    this.usedTokens = 0;
  }

  /** Boost salience of an entry (e.g. when referenced by reflection). */
  boost(id: string, amount = 0.1): boolean {
    const e = this.entries.get(id);
    if (!e) return false;
    e.salience = clamp(e.salience + amount, 0, 1);
    return true;
  }

  /** Merge a guidance pack snapshot as `retrieved` entries (L1 engine hook). */
  ingestRetrieved(items: Array<{ content: string; salience?: number; key?: string }>): void {
    for (const it of items) {
      this.push('retrieved', it.content, { salience: it.salience ?? 0.6, key: it.key });
    }
  }
}

/** Default salience by role (system notes and plans outrank raw observations). */
function defaultSalience(role: WorkingMemoryEntry['role']): number {
  switch (role) {
    case 'system_note': return 0.95;
    case 'plan': return 0.9;
    case 'reflection': return 0.85;
    case 'skill_hint': return 0.8;
    case 'retrieved': return 0.6;
    case 'observation': return 0.4;
    default: return 0.5;
  }
}
