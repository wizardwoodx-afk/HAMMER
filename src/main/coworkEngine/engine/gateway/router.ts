// Routing table: class+task → provider/model resolution, validation, defaults.
/**
 * The hot-reloadable routing table (Spec §4.1 C1).
 *
 * Routing is DATA, not code: which provider+model serves each (modelClass,
 * task) pair, with a fallback chain and priorities. The settings UI edits the
 * table; the executor escalates through it via the difficulty hint; the
 * gateway resolves it before every call.
 *
 * Resolution precedence (documented contract):
 *
 * 1. **Exact class+task** rules beat **class+`"*"`** wildcard rules.
 * 2. Within the same specificity: higher `priority` first, then insertion
 *    order (stable — earlier rows win ties).
 * 3. **Difficulty escalation**: a `"small"` call with
 *    `difficulty: "escalated"` is bumped to the `"big"` rule for the same
 *    task (exact then wildcard) when one exists — the ONLY way up a tier
 *    (Spec §5.5: "the escalation path (C1) is the only way up"). When no big
 *    rule exists the call stays small (graceful no-op, never an error).
 *
 * The `"embed"` class is special: it NEVER routes to a transport. Embeddings
 * are served by the local deterministic indexer in `shared/embeddings` (free,
 * replay-safe); the default table still carries an embed row pointing at the
 * synthetic `local` provider so the settings UI can render it, and
 * `Gateway.call` refuses embed-class calls with an explanatory `no_provider`
 * failure.
 */

import type {
  ModelClass,
  ModelTask,
  RoutingRule,
} from "../shared/gateway";
import { ModelClassSchema, ModelTaskSchema } from "../shared/gateway";
import { ValidationError } from "../shared/errors";
import type { DifficultyHint } from "../shared/gateway";
import type { ProviderKind } from "./types";
import { KNOWN_PROVIDER_IDS } from "./types";

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/** A resolved route: the primary hop plus the rule that produced it. */
export interface ResolvedRoute {
  /** Primary provider id. */
  provider: string;
  /** Provider-side model name for the primary hop. */
  model: string;
  /** Fallback provider ids, tried in order by the gateway when set. */
  fallbacks: readonly string[];
  /** The rule that produced this route (diagnostics / UI). */
  rule: RoutingRule;
  /** True when difficulty escalation bumped a small call to the big tier. */
  escalated: boolean;
  /** Effective model class (after escalation). */
  modelClass: ModelClass;
}

/** One validation finding (error blocks the swap; warning does not). */
export interface RoutingIssue {
  /** Stable code, e.g. `routing.duplicate_key`. */
  code: string;
  /** Human-readable explanation. */
  message: string;
  /** Offending rule, when identifiable. */
  rule?: RoutingRule;
}

/** Outcome of {@link RoutingTable.validate}. */
export interface RoutingValidation {
  /** True when `errors` is empty (warnings never block). */
  ok: boolean;
  /** Blocking problems — a table with errors must not be installed. */
  errors: RoutingIssue[];
  /** Advisory problems — installed but surfaced to the settings UI. */
  warnings: RoutingIssue[];
}

/** One health-check gap (settings UI renders these as advisor cards). */
export interface RoutingGap {
  severity: "warn" | "info";
  code: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Task vocabulary helpers
// ---------------------------------------------------------------------------

/** Every routable task (mirror of the shared enum, for gap analysis). */
export const ALL_MODEL_TASKS: readonly ModelTask[] = ModelTaskSchema.options;

/** All model classes (mirror of the shared enum). */
export const ALL_MODEL_CLASSES: readonly ModelClass[] = ModelClassSchema.options;

/** True when `value` is a valid `ModelTask` (boundary guard for hot reload). */
export function isModelTask(value: unknown): value is ModelTask {
  return ModelTaskSchema.safeParse(value).success;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validate a candidate routing table.
 *
 * Errors (block installation):
 * - `routing.duplicate_key` — two rules share the same (modelClass, task)
 *   key; resolution must be unambiguous.
 * - `routing.unknown_provider` — primary provider is not in the known set.
 * - `routing.empty_model` — primary model name is blank.
 * - `routing.bad_priority` — priority is negative or not finite.
 * - `routing.bad_class` / `routing.bad_task` — malformed enum values from a
 *   hand-edited table.
 *
 * Warnings (install anyway, surface in the UI):
 * - `routing.unknown_fallback` — a fallback names a provider outside the
 *   known set (kept for forward compatibility, never attempted).
 * - `routing.no_big_rule` / `routing.no_small_rule` — at least one big and
 *   one small rule are strongly recommended.
 * - `routing.redundant_fallback` — fallback equals the primary provider.
 * - `routing.duplicate_fallback` — the same fallback appears twice.
 *
 * @param rules - candidate table
 * @param knownProviders - known provider ids (defaults to KNOWN_PROVIDER_IDS)
 * @returns errors + warnings; `ok` is true when errors are empty
 */
export function validateRouting(
  rules: readonly RoutingRule[],
  knownProviders: readonly string[] = KNOWN_PROVIDER_IDS,
): RoutingValidation {
  const errors: RoutingIssue[] = [];
  const warnings: RoutingIssue[] = [];
  const known = new Set(knownProviders);
  const seenKeys = new Set<string>();
  const seenFallbacks = new Map<string, Set<string>>();

  for (const rule of rules) {
    // Class / task shape (hand-edited tables can smuggle junk in).
    if (!ModelClassSchema.safeParse(rule.modelClass).success) {
      errors.push({
        code: "routing.bad_class",
        message: `Invalid modelClass "${String(rule.modelClass)}" (rule for task ${String(rule.task)})`,
        rule,
      });
      continue;
    }
    if (rule.task !== "*" && !isModelTask(rule.task)) {
      errors.push({
        code: "routing.bad_task",
        message: `Invalid task "${String(rule.task)}" for class ${rule.modelClass}`,
        rule,
      });
      continue;
    }
    // Duplicate (class, task) keys make resolution ambiguous.
    const key = `${rule.modelClass}|${rule.task}`;
    if (seenKeys.has(key)) {
      errors.push({
        code: "routing.duplicate_key",
        message: `Duplicate routing key (${rule.modelClass}, ${rule.task}); (class, task) pairs must be unique`,
        rule,
      });
      continue;
    }
    seenKeys.add(key);

    // Primary provider + model.
    if (!known.has(rule.provider)) {
      errors.push({
        code: "routing.unknown_provider",
        message: `Primary provider "${rule.provider}" is not a known provider id`,
        rule,
      });
    }
    if (typeof rule.model !== "string" || rule.model.trim().length === 0) {
      errors.push({
        code: "routing.empty_model",
        message: `Model name must be a non-empty string (provider "${rule.provider}")`,
        rule,
      });
    }
    if (typeof rule.priority !== "number" || !Number.isFinite(rule.priority) || rule.priority < 0) {
      errors.push({
        code: "routing.bad_priority",
        message: `Priority must be a finite number >= 0 (got ${String(rule.priority)})`,
        rule,
      });
    }

    // Fallbacks.
    const perRule = seenFallbacks.get(key) ?? new Set<string>();
    for (const fb of rule.fallbacks) {
      if (!known.has(fb)) {
        warnings.push({
          code: "routing.unknown_fallback",
          message: `Fallback "${fb}" is not a known provider id; it will never be attempted`,
          rule,
        });
      }
      if (fb === rule.provider) {
        warnings.push({
          code: "routing.redundant_fallback",
          message: `Fallback "${fb}" equals the primary provider; it will be skipped`,
          rule,
        });
      }
      if (perRule.has(fb)) {
        warnings.push({
          code: "routing.duplicate_fallback",
          message: `Fallback "${fb}" listed more than once; duplicates are collapsed`,
          rule,
        });
      }
      perRule.add(fb);
    }
    seenFallbacks.set(key, perRule);
  }

  const hasBig = rules.some((r) => r.modelClass === "big");
  const hasSmall = rules.some((r) => r.modelClass === "small");
  if (!hasBig) {
    warnings.push({
      code: "routing.no_big_rule",
      message: "No big-model rule: plan/critique/synthesize calls would fail with no_provider",
    });
  }
  if (!hasSmall) {
    warnings.push({
      code: "routing.no_small_rule",
      message: "No small-model rule: reason/summarize/extract/grade/reflect calls would fail with no_provider",
    });
  }

  return { ok: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// The routing table
// ---------------------------------------------------------------------------

/**
 * The routing table instance. Immutable snapshots: `replace` swaps the whole
 * table atomically after validation, so a hot reload can never leave the
 * gateway in a half-updated state.
 */
export class RoutingTable {
  /** Current rules, insertion-ordered (tiebreak for equal priority). */
  private rows: readonly RoutingRule[];

  constructor(rules: readonly RoutingRule[] = []) {
    this.rows = [...rules];
  }

  /** Current rules (defensive copy — callers must not mutate). */
  get rules(): readonly RoutingRule[] {
    return this.rows;
  }

  /**
   * Validate and atomically install a new table.
   *
   * @param rules - candidate rules
   * @param knownProviders - known provider ids for validation
   * @returns the validation outcome (warnings included even on success)
   * @throws {ValidationError} when validation reports errors — the previous
   * table stays installed (hot reloads must never degrade routing).
   */
  replace(
    rules: readonly RoutingRule[],
    knownProviders: readonly string[] = KNOWN_PROVIDER_IDS,
  ): RoutingValidation {
    const validation = validateRouting(rules, knownProviders);
    if (!validation.ok) {
      throw new ValidationError(
        "routing.invalid_table",
        `Routing table rejected: ${validation.errors.map((e) => e.message).join("; ")}`,
        { errors: validation.errors },
      );
    }
    this.rows = [...rules];
    return validation;
  }

  /**
   * Resolve a route for (modelClass, task) under a difficulty hint.
   *
   * Precedence: exact class+task > class+`"*"` > (within a specificity tier)
   * priority DESC > insertion order. Escalation only applies to small calls
   * with `difficulty: "escalated"` — see the module doc.
   *
   * @param modelClass - requested tier
   * @param task - what the call is for
   * @param difficulty - escalation hint (default `"default"`)
   * @returns the route, or null when nothing matches (gateway → no_provider)
   */
  resolve(
    modelClass: ModelClass,
    task: ModelTask,
    difficulty: DifficultyHint = "default",
  ): ResolvedRoute | null {
    // Escalation path: small + escalated bumps to the big tier when a big
    // rule exists for the same task. Already-big and embed calls are no-ops.
    if (modelClass === "small" && difficulty === "escalated") {
      const bumped = this.bestRule("big", task);
      if (bumped) {
        return {
          provider: bumped.provider,
          model: bumped.model,
          fallbacks: collapsedFallbacks(bumped),
          rule: bumped,
          escalated: true,
          modelClass: "big",
        };
      }
    }
    const rule = this.bestRule(modelClass, task);
    if (!rule) return null;
    return {
      provider: rule.provider,
      model: rule.model,
      fallbacks: collapsedFallbacks(rule),
      rule,
      escalated: false,
      modelClass,
    };
  }

  /**
   * Find the best rule for (class, task): exact-task rules beat wildcards;
   * then priority DESC; then insertion order.
   */
  private bestRule(modelClass: ModelClass, task: ModelTask): RoutingRule | null {
    const exact = this.rows.filter(
      (r) => r.modelClass === modelClass && r.task === task,
    );
    const pick = firstByPrecedence(exact);
    if (pick) return pick;
    const wildcard = this.rows.filter(
      (r) => r.modelClass === modelClass && r.task === "*",
    );
    return firstByPrecedence(wildcard);
  }

  /**
   * Best model name a fallback provider can serve for (class, task).
   *
   * Lookup order: rule with the provider + exact class+task, then provider +
   * class wildcard, then provider + any class (priority DESC, insertion
   * order). Returns undefined when the table says nothing about the provider.
   *
   * @param providerId - fallback provider id
   * @param modelClass - tier of the failing call
   * @param task - task of the failing call
   */
  modelForProvider(
    providerId: string,
    modelClass: ModelClass,
    task: ModelTask,
  ): string | undefined {
    const byProvider = this.rows.filter((r) => r.provider === providerId);
    const exactTask = byProvider.filter(
      (r) => r.modelClass === modelClass && r.task === task,
    );
    const exactPick = firstByPrecedence(exactTask);
    if (exactPick) return exactPick.model;
    const wildcard = byProvider.filter(
      (r) => r.modelClass === modelClass && r.task === "*",
    );
    const wildcardPick = firstByPrecedence(wildcard);
    if (wildcardPick) return wildcardPick.model;
    const any = firstByPrecedence(byProvider);
    return any?.model;
  }

  /**
   * Health check: coverage gaps a settings UI should surface before the user
   * hits them at runtime. Nothing here throws — gaps are advisory.
   *
   * @param wiredProviders - provider ids with wired transports (adapters);
   *        defaults to the full known list
   */
  healthCheck(
    wiredProviders: readonly string[] = KNOWN_PROVIDER_IDS,
  ): RoutingGap[] {
    const gaps: RoutingGap[] = [];
    const wired = new Set(wiredProviders);

    const hasBig = this.rows.some((r) => r.modelClass === "big");
    const hasSmall = this.rows.some((r) => r.modelClass === "small");
    const hasEmbed = this.rows.some((r) => r.modelClass === "embed");
    if (!hasBig) {
      gaps.push({
        severity: "warn",
        code: "routing.no_big_rule",
        message: "No big-model rule installed: planning calls will fail with no_provider",
      });
    }
    if (!hasSmall) {
      gaps.push({
        severity: "warn",
        code: "routing.no_small_rule",
        message: "No small-model rule installed: cheap-path calls will fail with no_provider",
      });
    }
    if (!hasEmbed) {
      gaps.push({
        severity: "info",
        code: "routing.no_embed_rule",
        message: "No embed rule (fine by default: embeddings come from shared/embeddings, never a transport)",
      });
    }

    // Per-(class, task) coverage for the chat classes.
    for (const cls of ["big", "small"] as const) {
      for (const task of ALL_MODEL_TASKS) {
        if (task === "embed") continue; // embed task rides the embed class
        const covered =
          this.rows.some((r) => r.modelClass === cls && r.task === task) ||
          this.rows.some((r) => r.modelClass === cls && r.task === "*");
        if (!covered) {
          gaps.push({
            severity: "info",
            code: "routing.task_unrouted",
            message: `(${cls}, ${task}) has no rule and no class wildcard: calls resolve to no_provider`,
          });
        }
      }
    }

    // Rules referencing providers with no wired transport.
    for (const rule of this.rows) {
      if (!wired.has(rule.provider)) {
        gaps.push({
          severity: "info",
          code: "routing.provider_unwired",
          message: `Rule (${rule.modelClass}, ${rule.task}) routes to "${rule.provider}" but no transport is wired; fallbacks will carry the call`,
        });
      }
    }
    return gaps;
  }
}

/** Priority DESC, then insertion order (index ASC). Input order is index order. */
function firstByPrecedence(rules: readonly RoutingRule[]): RoutingRule | null {
  let best: RoutingRule | null = null;
  for (const rule of rules) {
    if (best === null || rule.priority > best.priority) best = rule;
  }
  return best;
}

/** Drop duplicate + self-referencing fallbacks, preserving first-seen order. */
function collapsedFallbacks(rule: RoutingRule): readonly string[] {
  const out: string[] = [];
  for (const fb of rule.fallbacks) {
    if (fb === rule.provider) continue;
    if (!out.includes(fb)) out.push(fb);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Default table
// ---------------------------------------------------------------------------

/** Tasks the default posture routes to the big tier (Spec §4.1). */
export const DEFAULT_BIG_TASKS: readonly ModelTask[] = [
  "plan",
  "critique",
  "synthesize",
];
/** Tasks the default posture routes to the small tier (Spec §4.1). */
export const DEFAULT_SMALL_TASKS: readonly ModelTask[] = [
  "reason",
  "summarize",
  "extract",
  "grade",
  "reflect",
];

/**
 * Build the default routing table for the bundled deployment.
 *
 * Default posture (Spec §4.1): big model for planning, critique, and
 * synthesis; small model for reasoning, summarization, extraction, grading,
 * reflection, and compaction-adjacent work; embed is `local` and never
 * touches a transport (callers use `shared/embeddings` directly).
 *
 * Fallback chains name the external providers so an enterprise deployment
 * that wires them gets failover for free; with only ZAI wired (the default),
 * unready fallbacks are skipped by the gateway with a warning, and the last
 * resort (big → small degradation) still applies.
 *
 * @param zaiModel - ZAI model name (default `glm-4.7` in `createGateway`)
 * @returns the full default rule set, insertion-ordered
 * @example
 * ```ts
 * const table = new RoutingTable(defaultRouting("glm-4.7"));
 * table.resolve("big", "plan"); // → { provider: "zai", model: "glm-4.7", ... }
 * ```
 */
export function defaultRouting(zaiModel: string): RoutingRule[] {
  const rules: RoutingRule[] = [];

  // Big tier: plan / critique / synthesize on ZAI, externals as failover.
  for (const task of DEFAULT_BIG_TASKS) {
    rules.push({
      modelClass: "big",
      task,
      provider: "zai",
      model: zaiModel,
      fallbacks: ["anthropic", "openai", "deepseek"],
      priority: 100,
    });
  }

  // Small tier: the cheap path on ZAI, cheaper externals as failover.
  for (const task of DEFAULT_SMALL_TASKS) {
    rules.push({
      modelClass: "small",
      task,
      provider: "zai",
      model: zaiModel,
      fallbacks: ["deepseek", "openai", "google"],
      priority: 80,
    });
  }

  // Class wildcards: explicit class requests for uncovered tasks stay on the
  // tier's home provider instead of failing.
  rules.push({
    modelClass: "big",
    task: "*",
    provider: "zai",
    model: zaiModel,
    fallbacks: ["anthropic", "openai"],
    priority: 10,
  });
  rules.push({
    modelClass: "small",
    task: "*",
    provider: "zai",
    model: zaiModel,
    fallbacks: ["deepseek", "openai"],
    priority: 10,
  });

  // Embed: synthetic local row. The gateway refuses embed-class calls with an
  // explanatory failure; the row exists so the settings UI renders the truth.
  rules.push({
    modelClass: "embed",
    task: "embed",
    provider: "local",
    model: "local-embeddings",
    fallbacks: [],
    priority: 50,
  });

  return rules;
}

/**
 * Describe the provider kind for an id ("zai" → "zai"); used by the settings
 * UI when rendering routing rows without importing adapter internals.
 *
 * @param providerId - provider id from a routing rule
 * @returns the {@link ProviderKind}, or `"local"` for unknown ids
 */
export function providerKindForId(providerId: string): ProviderKind {
  const known: readonly ProviderKind[] = ["zai", "anthropic", "openai", "deepseek", "google", "local"];
  return (known as readonly string[]).includes(providerId)
    ? (providerId as ProviderKind)
    : "local";
}
