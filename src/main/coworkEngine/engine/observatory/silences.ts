/**
 * Time-windowed silence rules.
 *
 * A silence mutes alert notifications, never evaluation: silenced alerts
 * still advance the state machine and still land in history. A silence is
 * active when it has not been cancelled and the current time is inside its
 * window. Matching is scope-first: global matches everything, objective and
 * rule scopes match their exact id, and metric scopes match a metric name.
 */

import type { Millis, SilenceDraft, SilenceRule, SilenceScope } from "./types";

const MAX_SILENCE_MS = 30 * 86_400_000;

/** Store port for silence rules. */
export interface SilenceStore {
  insertSilence(rule: SilenceRule): void;
  listSilences(): readonly SilenceRule[];
  cancelSilence(id: string, at: Millis): boolean;
}

/** In-memory silence store. */
export function createSilenceStore(): SilenceStore {
  const rules = new Map<string, SilenceRule>();
  return {
    insertSilence(rule) {
      rules.set(rule.id, rule);
    },
    listSilences() {
      return [...rules.values()];
    },
    cancelSilence(id, at) {
      const rule = rules.get(id);
      if (rule === undefined || rule.cancelledAt !== null) return false;
      rules.set(id, { ...rule, cancelledAt: at });
      return true;
    },
  };
}

/** Validation result carrying a reason instead of throwing. */
export type SilenceValidation<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** Canonical key of a scope, for exact-match lookups. */
export function scopeKeyOf(scope: SilenceScope): string {
  switch (scope.kind) {
    case "global":
      return "*";
    case "objective":
      return scope.objectiveId;
    case "rule":
      return scope.ruleId;
    case "metric":
      return scope.name;
    default: {
      const exhaustive: never = scope;
      void exhaustive;
      return "*";
    }
  }
}

/** True when a silence is active at `now`. */
export function isSilenceActive(rule: SilenceRule, now: Millis): boolean {
  return rule.cancelledAt === null && rule.startsAt <= now && rule.endsAt >= now;
}

/** True when a silence mutes an alert with the given scope. */
export function silenceMatches(
  rule: SilenceRule,
  query: { readonly objectiveId?: string; readonly ruleId?: string; readonly metricName?: string },
): boolean {
  const scope = rule.scope;
  switch (scope.kind) {
    case "global":
      return true;
    case "objective":
      return query.objectiveId !== undefined && scope.objectiveId === query.objectiveId;
    case "rule":
      return query.ruleId !== undefined && scope.ruleId === query.ruleId;
    case "metric":
      return query.metricName !== undefined && scope.name === query.metricName;
    default: {
      const exhaustive: never = scope;
      void exhaustive;
      return false;
    }
  }
}

/** Validate and build a silence rule. The clock and id factory are injected. */
export function createSilence(
  draft: SilenceDraft,
  ctx: { readonly now: () => Millis; readonly newSilenceId: () => string },
): SilenceValidation<SilenceRule> {
  const now = ctx.now();
  const startsAt = draft.startsAt ?? now;
  if (!Number.isFinite(draft.endsAt) || draft.endsAt <= startsAt) {
    return { ok: false, error: "silence endsAt must be after startsAt" };
  }
  const reason = draft.reason.trim();
  if (reason.length === 0) {
    return { ok: false, error: "silence needs a reason" };
  }
  if (draft.scope.kind === "objective" && draft.scope.objectiveId.trim().length === 0) {
    return { ok: false, error: "objective silences need an objectiveId" };
  }
  if (draft.scope.kind === "rule" && draft.scope.ruleId.trim().length === 0) {
    return { ok: false, error: "rule silences need a ruleId" };
  }
  if (draft.scope.kind === "metric" && draft.scope.name.trim().length === 0) {
    return { ok: false, error: "metric silences need a metric name" };
  }
  return {
    ok: true,
    value: {
      id: ctx.newSilenceId(),
      scope: draft.scope,
      startsAt,
      endsAt: Math.min(draft.endsAt, startsAt + MAX_SILENCE_MS),
      reason: reason.slice(0, 300),
      createdBy: draft.createdBy.trim().slice(0, 120) || "unknown",
      createdAt: now,
      cancelledAt: null,
    },
  };
}

/** A book of silences over an injected store and clock. */
export class SilenceBook {
  constructor(
    private readonly deps: {
      readonly now: () => Millis;
      readonly newSilenceId: () => string;
      readonly store: SilenceStore;
    },
  ) {}

  /** Create and persist a silence. */
  create(draft: SilenceDraft): SilenceValidation<SilenceRule> {
    const created = createSilence(draft, this.deps);
    if (created.ok) this.deps.store.insertSilence(created.value);
    return created;
  }

  /** Cancel a silence early. */
  cancel(silenceId: string): boolean {
    return this.deps.store.cancelSilence(silenceId, this.deps.now());
  }

  /** Active rules (or all rules when `includeExpired` is set). */
  list(options: { readonly includeExpired?: boolean } = {}): readonly SilenceRule[] {
    const now = this.deps.now();
    const rules = this.deps.store.listSilences();
    if (options.includeExpired === true) return rules;
    return rules.filter((rule) => isSilenceActive(rule, now));
  }

  /** First active silence that mutes the given alert, or null. */
  isSilenced(query: {
    readonly objectiveId?: string;
    readonly ruleId?: string;
    readonly metricName?: string;
  }): SilenceRule | null {
    const now = this.deps.now();
    for (const rule of this.list()) {
      if (!isSilenceActive(rule, now)) continue;
      if (silenceMatches(rule, query)) return rule;
    }
    return null;
  }

  /** Number of active silences. */
  activeCount(): number {
    return this.list().length;
  }
}
