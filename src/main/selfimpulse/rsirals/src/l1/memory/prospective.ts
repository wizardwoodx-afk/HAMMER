/**
 * Prospective memory (cognitive-architecture style): intentions of the form
 * "when situation X occurs, do/recall Y". Intentions are registered from
 * reflections ("next time this task type fails, check the sandbox flag first")
 * and fired by the pre-rollout hook when a new episode's context matches a
 * trigger. Includes expiry, firing budgets and persistence via a store port.
 */
import type { Intention, IntentionTrigger } from '../schemas/analysis.js';
import { parseIntention } from '../schemas/analysis.js';
import { nowIso, l1Id } from '../utils.js';

/** Persistence port for intentions. */
export interface IntentionStore {
  readonly kind: 'jsonl' | 'memory';
  add(intention: Intention, signal?: AbortSignal): Promise<void>;
  list(signal?: AbortSignal): Promise<Intention[]>;
  update(intention: Intention, signal?: AbortSignal): Promise<void>;
  delete(id: string, signal?: AbortSignal): Promise<boolean>;
}

/** In-memory implementation (tests + offline mode). */
export class InMemoryIntentionStore implements IntentionStore {
  readonly kind = 'memory' as const;
  private items = new Map<string, Intention>();

  async add(intention: Intention): Promise<void> {
    this.items.set(intention.id, intention);
  }

  async list(): Promise<Intention[]> {
    return [...this.items.values()];
  }

  async update(intention: Intention): Promise<void> {
    this.items.set(intention.id, intention);
  }

  async delete(id: string): Promise<boolean> {
    return this.items.delete(id);
  }
}

export interface ProspectiveMemoryOptions {
  /** Max retained intentions (LRU by priority/age when exceeded). */
  maxIntentions?: number;
  /** Default TTL in days when an intention has no explicit expiresAt. */
  defaultTtlDays?: number;
}

const DEFAULTS: Required<ProspectiveMemoryOptions> = {
  maxIntentions: 64,
  defaultTtlDays: 30,
};

/** Runtime context of an incoming episode, matched against triggers. */
export interface EpisodeContext {
  taskType?: string;
  taskInput?: string;
  tags?: string[];
  plannedTools?: string[];
}

export interface FiredIntention {
  intention: Intention;
  /** Prompt-injectable reminder text. */
  reminder: string;
  matchedOn: string;
}

/**
 * The ProspectiveMemory service: register / match / fire / prune.
 * Matching is deterministic: all set fields of a trigger must match.
 */
export class ProspectiveMemory {
  private readonly opts: Required<ProspectiveMemoryOptions>;

  constructor(
    private readonly store: IntentionStore,
    options: ProspectiveMemoryOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Register a new intention from a reflection output. */
  async register(
    input: {
      action: string;
      trigger: IntentionTrigger;
      sourceEpisodeId?: string;
      priority?: number;
      maxFirings?: number;
      expiresAt?: string;
    },
    signal?: AbortSignal,
  ): Promise<Intention> {
    const existing = await this.store.list(signal);
    // Dedupe: identical action + trigger shape updates the existing intention.
    const dup = existing.find(
      (i) => i.action === input.action && sameTrigger(i.trigger, input.trigger),
    );
    if (dup) {
      const updated: Intention = { ...dup, priority: input.priority ?? dup.priority, createdAt: nowIso() };
      await this.store.update(updated, signal);
      return updated;
    }
    const intention: Intention = {
      id: l1Id('intent'),
      action: input.action,
      trigger: input.trigger,
      sourceEpisodeId: input.sourceEpisodeId,
      expiresAt: input.expiresAt ?? defaultExpiry(this.opts.defaultTtlDays),
      maxFirings: input.maxFirings ?? 0,
      firings: 0,
      priority: input.priority ?? 0.5,
      createdAt: nowIso(),
    };
    parseIntention(intention); // validate before persisting
    await this.store.add(intention, signal);
    await this.prune(signal);
    return intention;
  }

  /**
   * Pre-rollout hook: match the episode context against all live intentions,
   * increment firing counters and return injectable reminders (priority order).
   */
  async fireMatching(context: EpisodeContext, signal?: AbortSignal): Promise<FiredIntention[]> {
    const now = nowIso();
    const all = await this.store.list(signal);
    const fired: FiredIntention[] = [];
    for (const intention of all.sort((a, b) => b.priority - a.priority)) {
      signal?.throwIfAborted();
      if (intention.expiresAt && intention.expiresAt < now) continue;
      if (intention.maxFirings > 0 && intention.firings >= intention.maxFirings) continue;
      const match = matchesTrigger(intention.trigger, context);
      if (!match) continue;
      fired.push({
        intention,
        reminder: `Reminder (prospective memory): ${intention.action}`,
        matchedOn: match,
      });
      const updated: Intention = {
        ...intention,
        firings: intention.firings + 1,
        lastFiredAt: now,
      };
      await this.store.update(updated, signal);
    }
    return fired;
  }

  /** Remove expired and budget-exhausted intentions; enforce capacity LRU. */
  async prune(signal?: AbortSignal): Promise<number> {
    const now = nowIso();
    const all = await this.store.list(signal);
    let removed = 0;
    for (const i of all) {
      const expired = i.expiresAt !== undefined && i.expiresAt < now;
      const exhausted = i.maxFirings > 0 && i.firings >= i.maxFirings;
      if (expired || exhausted) {
        if (await this.store.delete(i.id, signal)) removed++;
      }
    }
    const remaining = await this.store.list(signal);
    if (remaining.length > this.opts.maxIntentions) {
      const ranked = remaining.sort((a, b) => scoreIntent(b) - scoreIntent(a));
      for (const victim of ranked.slice(this.opts.maxIntentions)) {
        if (await this.store.delete(victim.id, signal)) removed++;
      }
    }
    return removed;
  }

  /** All live (non-expired, non-exhausted) intentions. */
  async live(signal?: AbortSignal): Promise<Intention[]> {
    const now = nowIso();
    const all = await this.store.list(signal);
    return all.filter((i) => {
      const expired = i.expiresAt !== undefined && i.expiresAt < now;
      const exhausted = i.maxFirings > 0 && i.firings >= i.maxFirings;
      return !expired && !exhausted;
    });
  }
}

/** Deterministic trigger match: ALL set conditions must match (conjunctive).
 *  Returns the matched field summary (for telemetry), or null when no trigger
 *  conditions are set or any condition fails. */
export function matchesTrigger(trigger: IntentionTrigger, context: EpisodeContext): string | null {
  const matched: string[] = [];
  if (trigger.taskTypeEquals !== undefined) {
    if (context.taskType !== trigger.taskTypeEquals) return null;
    matched.push(`taskType=${trigger.taskTypeEquals}`);
  }
  if (trigger.hasTag !== undefined) {
    if (!(context.tags ?? []).includes(trigger.hasTag)) return null;
    matched.push(`tag=${trigger.hasTag}`);
  }
  if (trigger.toolNamed !== undefined) {
    if (!(context.plannedTools ?? []).includes(trigger.toolNamed)) return null;
    matched.push(`tool=${trigger.toolNamed}`);
  }
  if (trigger.textContains !== undefined) {
    if (!context.taskInput || !context.taskInput.toLowerCase().includes(trigger.textContains.toLowerCase())) return null;
    matched.push(`text~'${trigger.textContains}'`);
  }
  return matched.length === 0 ? null : matched.join('&');
}

function sameTrigger(a: IntentionTrigger, b: IntentionTrigger): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function defaultExpiry(ttlDays: number): string {
  return new Date(Date.now() + ttlDays * 86_400_000).toISOString();
}

/** Capacity ranking: priority × inverse firings (fresh intentions rank higher). */
function scoreIntent(i: Intention): number {
  return i.priority / (1 + i.firings);
}
