/**
 * Always-On Proactive Execution
 *
 * The engine does not wait to be asked. The proactive engine continuously
 * evaluates triggers (time, state drift, memory signals, energy shifts,
 * calendar edges) against a library of playbooks, and surfaces at most a
 * small number of high-value suggestions — respecting quiet hours, approval
 * gating, and a strict no-nag budget.
 *
 * Loop cadence:
 *   tick -> evaluate triggers -> rank candidate actions -> filter by budget
 *        -> emit suggestions (or execute, when pre-approved and low risk)
 */

import {
  clamp,
  makeId,
  round,
  type EpochMs,
  type EnergySnapshot,
  type PriorityValue,
  Priority,
  type TimeInterval,
} from '../../shared-contracts/src/types.js';

/** What the engine proposes to do on its own. */
export interface ProactiveSuggestion {
  readonly id: string;
  readonly playbookId: string;
  readonly title: string;
  readonly rationale: string;
  /** What the engine would do if the user says yes. */
  readonly preview: readonly string[];
  readonly priority: PriorityValue;
  /** 0..1 computed value of executing now. */
  readonly score: number;
  readonly createdAt: EpochMs;
  /** Estimated spoon cost if executed. */
  readonly spoonCost: number;
  /** Whether the playbook is allowed to auto-run without approval. */
  readonly autoRunnable: boolean;
  readonly status: SuggestionStatusValue;
}

export const SuggestionStatus = {
  Proposed: 'proposed',
  Accepted: 'accepted',
  Declined: 'declined',
  Expired: 'expired',
  Executed: 'executed',
} as const;

export type SuggestionStatusValue = (typeof SuggestionStatus)[keyof typeof SuggestionStatus];

/** Context the engine evaluates triggers against. */
export interface ProactiveContext {
  readonly now: EpochMs;
  readonly quietHours: TimeInterval | null;
  /** Current energy snapshot, when available. */
  readonly energy: EnergySnapshot | null;
  /** Open tasks count by state. */
  readonly openTasks: number;
  readonly overdueTasks: number;
  /** Minutes since the user last interacted with the engine. */
  readonly minutesSinceLastInteraction: number;
  /** Whether the user is in an active focus block. */
  readonly inFocusBlock: boolean;
  /** Upcoming calendar event title + minutes until start, if any. */
  readonly upcomingEvent: { readonly title: string; readonly inMinutes: number } | null;
  /** Day key for cadence tracking. */
  readonly dayKey: string;
}

/** A trigger condition evaluated each tick. */
export interface ProactiveTrigger {
  readonly id: string;
  readonly description: string;
  /** Weight multiplier when scoring candidate actions. */
  readonly weight: number;
  /** Evaluate the trigger; return intensity 0..1 (0 = not firing). */
  evaluate(context: ProactiveContext): number;
}

/** A playbook: a named proactive routine with gating conditions. */
export interface Playbook {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** Which trigger ids gate this playbook. */
  readonly triggerIds: readonly string[];
  /** Base priority if fired. */
  readonly priority: PriorityValue;
  /** Spoon cost to execute. */
  readonly spoonCost: number;
  /** Whether it may run without approval when risk is low. */
  readonly autoRunnable: boolean;
  /** Never propose during quiet hours. */
  readonly respectsQuietHours: boolean;
  /** Maximum times this playbook may be proposed per day. */
  readonly maxPerDay: number;
  /** Minimum minutes between repeated proposals. */
  readonly cooldownMinutes: number;
  /** Preview of the steps the playbook would take. */
  readonly preview: readonly string[];
  /** Additional score adjustment given the context. */
  adjustScore?(context: ProactiveContext, rawScore: number): number;
}

/** Engine-wide suggestion budget per day (no-nag guarantee). */
export interface ProactivityBudget {
  /** Max suggestions surfaced per day. */
  readonly maxDailySuggestions: number;
  /** Max suggestions surfaced per hour. */
  readonly maxHourlySuggestions: number;
}

export const DEFAULT_PROACTIVITY_BUDGET: ProactivityBudget = {
  maxDailySuggestions: 6,
  maxHourlySuggestions: 2,
};

/** Diagnostics for the proactive engine. */
export interface ProactiveDiagnostics {
  readonly ticks: number;
  readonly triggersEvaluated: number;
  readonly suggestionsProposed: number;
  readonly suggestionsAccepted: number;
  readonly suggestionsDeclined: number;
  readonly suppressedByQuietHours: number;
  readonly suppressedByBudget: number;
  readonly suppressedByCooldown: number;
}

/**
 * ProactiveEngine: the always-on assistant brain.
 */
export class ProactiveEngine {
  private readonly triggers = new Map<string, ProactiveTrigger>();
  private readonly playbooks = new Map<string, Playbook>();
  private readonly suggestions = new Map<string, ProactiveSuggestion>();
  private readonly proposedAt: EpochMs[] = [];
  private readonly perPlaybookToday = new Map<string, number>();
  private readonly lastProposedAt = new Map<string, EpochMs>();
  private readonly accepted = new Set<string>();
  private readonly declined = new Set<string>();
  private currentDayKey = '';
  private diag: ProactiveDiagnostics = {
    ticks: 0,
    triggersEvaluated: 0,
    suggestionsProposed: 0,
    suggestionsAccepted: 0,
    suggestionsDeclined: 0,
    suppressedByQuietHours: 0,
    suppressedByBudget: 0,
    suppressedByCooldown: 0,
  };

  constructor(private readonly budget: ProactivityBudget = DEFAULT_PROACTIVITY_BUDGET) {}

  /** Register a trigger. */
  registerTrigger(trigger: ProactiveTrigger): void {
    this.triggers.set(trigger.id, trigger);
  }

  /** Register a playbook. */
  registerPlaybook(playbook: Playbook): void {
    this.playbooks.set(playbook.id, playbook);
  }

  /** One evaluation tick. Returns accepted new suggestions (highest first). */
  tick(context: ProactiveContext): readonly ProactiveSuggestion[] {
    this.diag = { ...this.diag, ticks: this.diag.ticks + 1 };
    this.rollDailyCounters(context.dayKey);

    const quiet = context.quietHours !== null && context.now >= context.quietHours.start && context.now < context.quietHours.end;

    // Evaluate all trigger intensities once per tick.
    const intensities = new Map<string, number>();
    for (const trigger of this.triggers.values()) {
      this.diag = { ...this.diag, triggersEvaluated: this.diag.triggersEvaluated + 1 };
      intensities.set(trigger.id, clamp(trigger.evaluate(context), 0, 1));
    }

    // Score every playbook.
    const candidates: ProactiveSuggestion[] = [];
    for (const playbook of this.playbooks.values()) {
      if (playbook.respectsQuietHours && quiet) {
        this.diag = { ...this.diag, suppressedByQuietHours: this.diag.suppressedByQuietHours + 1 };
        continue;
      }
      if (this.inCooldown(playbook.id, context.now, playbook.cooldownMinutes)) {
        this.diag = { ...this.diag, suppressedByCooldown: this.diag.suppressedByCooldown + 1 };
        continue;
      }
      if ((this.perPlaybookToday.get(playbook.id) ?? 0) >= playbook.maxPerDay) {
        continue;
      }

      let rawScore = 0;
      let firing = false;
      let triggerWeightSum = 0;
      for (const triggerId of playbook.triggerIds) {
        const intensity = intensities.get(triggerId) ?? 0;
        const trigger = this.triggers.get(triggerId);
        const weight = trigger?.weight ?? 1;
        triggerWeightSum += weight;
        if (intensity > 0) {
          firing = true;
          rawScore += intensity * weight;
        }
      }
      if (!firing || triggerWeightSum === 0) continue;
      rawScore = rawScore / triggerWeightSum;

      let score = rawScore * priorityBoost(playbook.priority);
      if (playbook.adjustScore) {
        score = playbook.adjustScore(context, score);
      }
      score = clamp(score, 0, 1);
      if (score < 0.2) continue; // below the action threshold

      candidates.push({
        id: makeId('sugg'),
        playbookId: playbook.id,
        title: playbook.title,
        rationale: this.rationaleFor(playbook, intensities),
        preview: playbook.preview,
        priority: playbook.priority,
        score: round(score, 3),
        createdAt: context.now,
        spoonCost: playbook.spoonCost,
        autoRunnable: playbook.autoRunnable,
        status: SuggestionStatus.Proposed,
      });
    }

    // Apply budget: at most maxHourlySuggestions new per hour, maxDailySuggestions per day.
    const fresh = this.dropHourlyOverflow(candidates);
    const allowed = this.dropDailyOverflow(fresh);

    for (const suggestion of allowed) {
      this.suggestions.set(suggestion.id, suggestion);
      this.proposedAt.push(suggestion.createdAt);
      this.perPlaybookToday.set(suggestion.playbookId, (this.perPlaybookToday.get(suggestion.playbookId) ?? 0) + 1);
      this.lastProposedAt.set(suggestion.playbookId, suggestion.createdAt);
    }
    this.diag = { ...this.diag, suggestionsProposed: this.diag.suggestionsProposed + allowed.length };
    if (fresh.length > allowed.length) {
      this.diag = { ...this.diag, suppressedByBudget: this.diag.suppressedByBudget + (fresh.length - allowed.length) };
    }

    return [...allowed].sort((a, b) => b.score - a.score);
  }

  /** User accepted a suggestion. */
  accept(suggestionId: string): ProactiveSuggestion | null {
    const suggestion = this.suggestions.get(suggestionId);
    if (!suggestion || suggestion.status !== SuggestionStatus.Proposed) return null;
    const updated: ProactiveSuggestion = { ...suggestion, status: SuggestionStatus.Accepted };
    this.suggestions.set(suggestionId, updated);
    this.accepted.add(suggestion.playbookId);
    this.diag = { ...this.diag, suggestionsAccepted: this.diag.suggestionsAccepted + 1 };
    return updated;
  }

  /** User declined a suggestion; playbook cools down harder. */
  decline(suggestionId: string): ProactiveSuggestion | null {
    const suggestion = this.suggestions.get(suggestionId);
    if (!suggestion || suggestion.status !== SuggestionStatus.Proposed) return null;
    const updated: ProactiveSuggestion = { ...suggestion, status: SuggestionStatus.Declined };
    this.suggestions.set(suggestionId, updated);
    this.declined.add(suggestion.playbookId);
    // Declining doubles the cooldown by shifting lastProposedAt forward.
    this.lastProposedAt.set(suggestion.playbookId, Date.now() + 30 * 60_000);
    this.diag = { ...this.diag, suggestionsDeclined: this.diag.suggestionsDeclined + 1 };
    return updated;
  }

  /** Suggestions currently pending user attention. */
  pending(): readonly ProactiveSuggestion[] {
    return [...this.suggestions.values()]
      .filter((s) => s.status === SuggestionStatus.Proposed)
      .sort((a, b) => b.score - a.score);
  }

  /** Expire suggestions older than `ttlMs`. */
  expireOlderThan(ttlMs: number): number {
    const cutoff = Date.now() - ttlMs;
    let expired = 0;
    for (const [id, suggestion] of this.suggestions) {
      if (suggestion.status === SuggestionStatus.Proposed && suggestion.createdAt < cutoff) {
        this.suggestions.set(id, { ...suggestion, status: SuggestionStatus.Expired });
        expired++;
      }
    }
    return expired;
  }

  /** Diagnostics snapshot. */
  diagnostics(): ProactiveDiagnostics {
    return { ...this.diag };
  }

  /** Counts of registered triggers and playbooks. */
  librarySize(): { triggers: number; playbooks: number } {
    return { triggers: this.triggers.size, playbooks: this.playbooks.size };
  }

  // -- internals ----------------------------------------------------------

  private rollDailyCounters(dayKey: string): void {
    if (dayKey !== this.currentDayKey) {
      this.currentDayKey = dayKey;
      this.perPlaybookToday.clear();
      this.proposedAt.length = 0;
    }
  }

  private inCooldown(playbookId: string, now: EpochMs, cooldownMinutes: number): boolean {
    const last = this.lastProposedAt.get(playbookId);
    if (last === undefined) return false;
    return now - last < cooldownMinutes * 60_000;
  }

  private dropHourlyOverflow(candidates: readonly ProactiveSuggestion[]): readonly ProactiveSuggestion[] {
    const hourAgo = Date.now() - 3_600_000;
    const inLastHour = this.proposedAt.filter((t) => t > hourAgo).length;
    const room = Math.max(0, this.budget.maxHourlySuggestions - inLastHour);
    return candidates.slice(0, room);
  }

  private dropDailyOverflow(candidates: readonly ProactiveSuggestion[]): readonly ProactiveSuggestion[] {
    const today = this.proposedAt.filter((t) => t > Date.now() - 86_400_000).length;
    const room = Math.max(0, this.budget.maxDailySuggestions - today);
    return candidates.slice(0, room);
  }

  private rationaleFor(playbook: Playbook, intensities: Map<string, number>): string {
    const firing: string[] = [];
    for (const triggerId of playbook.triggerIds) {
      const intensity = intensities.get(triggerId) ?? 0;
      const trigger = this.triggers.get(triggerId);
      if (intensity > 0 && trigger) {
        firing.push(`${trigger.description} (${Math.round(intensity * 100)}%)`);
      }
    }
    return firing.length > 0 ? firing.join(' + ') : 'routine cadence';
  }
}

/** Priority contribution to the score. */
function priorityBoost(priority: PriorityValue): number {
  switch (priority) {
    case Priority.Critical:
      return 1.25;
    case Priority.High:
      return 1.15;
    case Priority.Medium:
      return 1.0;
    case Priority.Low:
      return 0.85;
    case Priority.Background:
      return 0.7;
    default:
      return 1.0;
  }
}

/**
 * The built-in trigger library: general-purpose triggers every host gets.
 * Domain packs register additional triggers through their registration
 * hooks.
 */
export function builtinTriggers(): readonly ProactiveTrigger[] {
  return [
    {
      id: 'morning.brief.window',
      description: 'morning brief window reached',
      weight: 1.2,
      evaluate: (ctx) => {
        const hour = new Date(ctx.now).getHours();
        if (hour < 7 || hour > 10) return 0;
        return ctx.minutesSinceLastInteraction > 360 ? 1 : 0.6;
      },
    },
    {
      id: 'evening.review.window',
      description: 'evening review window reached',
      weight: 1.0,
      evaluate: (ctx) => {
        const hour = new Date(ctx.now).getHours();
        if (hour < 20 || hour > 22) return 0;
        return 0.8;
      },
    },
    {
      id: 'overdue.tasks.pile',
      description: 'overdue tasks accumulating',
      weight: 1.4,
      evaluate: (ctx) => clamp(ctx.overdueTasks / 5, 0, 1),
    },
    {
      id: 'stalled.no.interaction',
      description: 'user has not interacted for a long time',
      weight: 0.8,
      evaluate: (ctx) => clamp(ctx.minutesSinceLastInteraction / 720, 0, 1),
    },
    {
      id: 'energy.low.warning',
      description: 'energy signals trending low',
      weight: 1.1,
      evaluate: (ctx) => {
        if (!ctx.energy) return 0;
        return clamp(1 - ctx.energy.availableSpoons / 6, 0, 1);
      },
    },
    {
      id: 'energy.peak.window',
      description: 'physiological peak window open',
      weight: 1.2,
      evaluate: (ctx) => {
        if (!ctx.energy) return 0;
        return ctx.energy.availableSpoons >= 8 && !ctx.inFocusBlock ? 0.9 : 0;
      },
    },
    {
      id: 'calendar.edge.approaching',
      description: 'calendar event approaching',
      weight: 1.3,
      evaluate: (ctx) => {
        if (!ctx.upcomingEvent) return 0;
        if (ctx.upcomingEvent.inMinutes <= 15) return 1;
        if (ctx.upcomingEvent.inMinutes <= 30) return 0.6;
        return 0;
      },
    },
    {
      id: 'focus.block.ended',
      description: 'a focus block just ended',
      weight: 0.9,
      evaluate: (ctx) => (ctx.inFocusBlock ? 0 : clamp(ctx.minutesSinceLastInteraction / 90, 0, 1)),
    },
    {
      id: 'task.load.backlog',
      description: 'open task backlog growing',
      weight: 1.0,
      evaluate: (ctx) => clamp(ctx.openTasks / 25, 0, 1),
    },
    {
      id: 'midweek.cadence',
      description: 'midweek planning cadence',
      weight: 0.6,
      evaluate: (ctx) => {
        const day = new Date(ctx.now).getDay();
        return day === 3 ? 0.5 : 0;
      },
    },
  ];
}
