// planner/depth.ts — rule-based planning depth selection (Spec §6.2).

/**
 * Planning depth selection: fast (one call) vs deep (draft → critique →
 * revise).
 *
 * Spec §6.2: "Depth selection is rule-based and visible: task heuristics
 * (estimated step count, blast radius, novelty against workspace history)
 * plus the plan review gate, where the user can always force the deep mode.
 * The chosen depth and the reason are recorded as plan events — the decision
 * is auditable."
 *
 * This module is PURE and DETERMINISTIC: the same goal and heuristics always
 * produce the same decision, the same signals object and the same reason
 * string. The design principle — start with workflows, escalate to agents
 * only when needed — is encoded as a scoring function where `fast` is the
 * default and only accumulated evidence escalates to `deep`.
 */

import type { PlanningDepth } from "../shared/plan";

// ---------------------------------------------------------------------------
// Vocabulary — keyword tables (frozen, deterministic)
// ---------------------------------------------------------------------------

/**
 * Action verbs that typically map to distinct plan steps. Multi-word phrasal
 * verbs ("set up", "roll back") are matched with word boundaries. Each
 * OCCURRENCE counts once toward the step estimate ("fix the lint errors and
 * fix the flaky test" is two steps' worth of work).
 *
 * Exported for the settings UI (the visible half of Spec §6.2) and for
 * golden tests that assert the catalog stays deterministic.
 */
export const DEPTH_ACTION_VERBS: readonly string[] = [
  // authoring / mutating
  "add", "build", "create", "write", "implement", "generate", "draft", "scaffold",
  "update", "modify", "change", "edit", "patch", "refactor", "rename", "move",
  "copy", "migrate", "convert", "restructure", "reorganize", "format",
  // destructive / high-stakes mutating
  "delete", "remove", "drop", "clean", "purge", "reset", "wipe", "revert", "restore", "backup",
  // setup / operations
  "set up", "setup", "install", "configure", "deploy", "publish", "release", "roll back",
  "rollback", "back up", "upgrade", "downgrade", "initialize", "register",
  // execution / verification
  "run", "execute", "start", "stop", "restart", "test", "validate", "verify",
  "lint", "compile", "build", "measure", "benchmark", "profile",
  // analysis / retrieval
  "analyze", "analyse", "audit", "review", "inspect", "investigate", "explore",
  "scan", "search", "find", "fetch", "retrieve", "extract", "parse", "compare",
  "diff", "summarize", "summarise", "classify", "categorize", "rank", "count",
  // integration
  "integrate", "connect", "wire", "hook", "bind", "link", "sync", "import", "export",
  // communication artifacts
  "report", "document", "describe", "explain", "notify", "comment", "label",
  // remediation
  "fix", "repair", "resolve", "handle", "address", "mitigate", "harden", "optimize",
];

/**
 * Blast-radius keywords: goals mentioning these FORCE deep planning
 * regardless of every other signal (Spec §6.2 — high-risk tasks get the
 * evaluator-optimizer pass). Patterns are regex sources matched with word
 * boundaries and common inflections.
 */
export const DEPTH_BLAST_RADIUS_PATTERNS: readonly { readonly pattern: string; readonly label: string }[] = [
  { pattern: "delet(?:e|es|ed|ing)", label: "delete" },
  { pattern: "destro(?:y|ys|yed)", label: "destroy" },
  { pattern: "overwrit(?:e|es|ing|ten)", label: "overwrite" },
  { pattern: "replac(?:e|es|ed|ing)\\s+(?:all|everything|the\\s+whole)", label: "replace-all" },
  { pattern: "drop(?:ping)?\\s+(?:the\\s+)?(?:table|database|db|index|collection)", label: "drop-database" },
  { pattern: "wipe", label: "wipe" },
  { pattern: "purge", label: "purge" },
  { pattern: "\\brm\\s+-[a-z]*r[a-z]*f", label: "rm -rf" },
  { pattern: "force[\\s-]?push", label: "force-push" },
  { pattern: "deploy(?:ing|ment)?", label: "deploy" },
  { pattern: "\\bprod(?:uction)?\\b", label: "production" },
  { pattern: "\\bstaging\\b", label: "staging" },
  { pattern: "\\blive\\s+(?:site|server|system|database|db)\\b", label: "live-system" },
  { pattern: "migrat(?:e|es|ed|ion)", label: "migrate" },
  { pattern: "secrets?", label: "secrets" },
  { pattern: "credentials?", label: "credentials" },
  { pattern: "passwords?", label: "passwords" },
  { pattern: "api[\\s_-]?keys?", label: "api-keys" },
  { pattern: "\\btokens?\\b", label: "tokens" },
  { pattern: "\\benv(?:ironment)?\\s+vars?\\b", label: "env-vars" },
  { pattern: "schemas?\\s+(?:change|migration|alter)", label: "schema-change" },
  { pattern: "databases?", label: "database" },
  { pattern: "payments?", label: "payments" },
  { pattern: "billing", label: "billing" },
  { pattern: "customers?\\s+data", label: "customer-data" },
  { pattern: "(?:hard|factory)[\\s-]?reset", label: "hard-reset" },
];

/**
 * Novelty markers: phrases that signal the goal contains open questions or
 * unexplored territory. Two or more markers escalate to deep (the model
 * should draft and self-attack before committing to a DAG).
 */
export const DEPTH_NOVELTY_MARKERS: readonly string[] = [
  "figure out", "find out", "not sure", "unsure", "unclear", "unknown",
  "investigate", "explore", "research", "discover", "determine", "decide",
  "choose between", "which is better", "how do we", "how do i", "why does",
  "why is", "brainstorm", "options", "trade-offs", "tradeoffs", "open question",
  "no idea", "first time", "never done", "unfamiliar",
];

/**
 * Enumeration connectors: phrases that join distinct task units ("then",
 * "after that", numbered lists). Each bullet or connector-delimited clause
 * is evidence of an additional step.
 */
export const DEPTH_LIST_MARKER_PATTERNS: readonly string[] = [
  "^\\s*[-*•‣▪]\\s+\\S", // bullet at line start
  "^\\s*\\d+[.)]\\s+\\S", // numbered item at line start
  "\\bthen\\b",
  "\\bafter that\\b",
  "\\bafterwards\\b",
  "\\bnext,\\b",
  "\\bfinally\\b",
  "\\blastly\\b",
  "\\bstep\\s+\\d+\\b",
];

// ---------------------------------------------------------------------------
// Thresholds — fixed, documented, auditable
// ---------------------------------------------------------------------------

/** Estimated steps at or above this count escalates to deep. */
export const DEEP_STEP_THRESHOLD = 5;
/** Novelty markers at or above this count escalates to deep. */
export const DEEP_NOVELTY_THRESHOLD = 2;
/** Goal length (chars) at or above which one deep point is added. */
export const LONG_GOAL_CHARS = 400;
/** Open-question count (upstream heuristic) at or above which deep is added. */
export const DEEP_OPEN_QUESTIONS = 3;
/** Skill match score at or above this pulls one point toward fast. */
export const FAST_SKILL_SCORE = 0.8;
/** Accumulated deep points at or above this the decision is deep. */
export const DEEP_SCORE_THRESHOLD = 2;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Upstream hints the caller may provide (all optional — plain goal text
 * alone is a valid input). These come from the context engine and skills
 * module, never from user configuration (Spec §6.2: depth is chosen by task
 * shape, not user preference).
 */
export interface DepthHeuristics {
  /**
   * Highest retrieved-skill affinity score in [0,1]. A strong skill match
   * means a known procedure — pulls toward fast.
   */
  skillMatchScore?: number;
  /**
   * Number of open questions already surfaced upstream (e.g. by the context
   * engine's novelty probe). More questions → deeper.
   */
  openQuestionCount?: number;
  /** True when a similar goal ran in this workspace before (memory hit). */
  similarGoalSeen?: boolean;
  /**
   * Hard override from the plan review gate (C2). `"deep"` wins even over
   * a strong skill match; `"fast"` does NOT override blast-radius forcing —
   * safety beats convenience (documented resolution; the run-level `mode`
   * config is the user's actual lever).
   */
  force?: "fast" | "deep";
}

/** The evidence bundle behind a depth decision (auditable, event payload). */
export interface DepthSignals {
  /** Goal length in characters. */
  goalChars: number;
  /** Occurrences of action verbs found in the goal (with duplicates). */
  actionVerbCount: number;
  /** Distinct action verbs matched (subset, alphabetical). */
  actionVerbs: string[];
  /** Enumeration markers found (bullets, numbering, connectors). */
  listMarkerCount: number;
  /** Independent clauses (sentence/semicolon separated, non-empty). */
  clauseCount: number;
  /** Step-count estimate: max of the three signals above, at least 1. */
  estimatedStepCount: number;
  /** Blast-radius labels matched (e.g. `["deploy", "production"]`). */
  blastRadiusKeywords: string[];
  /** Novelty markers matched. */
  noveltyMarkers: string[];
  /** Echo of the upstream skill-match hint (0 when not provided). */
  skillMatchScore: number;
  /** Echo of the upstream open-question hint (0 when not provided). */
  openQuestionCount: number;
  /** Echo of the upstream similar-goal hint. */
  similarGoalSeen: boolean;
  /** Hard override in effect (`null` when none). */
  forced: "fast" | "deep" | null;
}

/** The depth decision: mode, human-readable reason, and full evidence. */
export interface DepthDecision {
  /** `"fast"` = one planning call; `"deep"` = draft → critique → revise. */
  depth: PlanningDepth;
  /** Deterministic, comma-joined explanation (recorded in the event). */
  reason: string;
  /** The full evidence bundle. */
  signals: DepthSignals;
}

// ---------------------------------------------------------------------------
// Internals — regex builders and counters
// ---------------------------------------------------------------------------

/** Escape a literal string for embedding in a RegExp source. */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Count occurrences of any phrase in `phrases` (word-bounded,
 * case-insensitive). Returns total occurrences plus the distinct phrases
 * matched. Multi-word phrases are matched as literal word-bounded spans.
 */
function countPhrases(
  text: string,
  phrases: readonly string[],
): { total: number; matched: string[] } {
  const lowered = text.toLowerCase();
  const matched: string[] = [];
  let total = 0;
  // WHY: iterate phrases (not one alternation) so per-phrase counts are
  // attributable; "build" inside "rebuild" must not count, hence \b guards.
  for (const phrase of phrases) {
    const source = `\\b${escapeRegExp(phrase)}\\b`;
    const re = new RegExp(source, "g");
    let count = 0;
    let m: RegExpExecArray | null = re.exec(lowered);
    while (m !== null) {
      count += 1;
      m = re.exec(lowered);
    }
    if (count > 0) {
      total += count;
      matched.push(phrase);
    }
  }
  return { total, matched: matched.slice().sort() };
}

/** Count matches of raw regex sources (blast-radius, list markers). */
function countPatterns(text: string, patterns: readonly string[]): number {
  let total = 0;
  for (const source of patterns) {
    const re = new RegExp(source, "gim");
    let m: RegExpExecArray | null = re.exec(text);
    while (m !== null) {
      total += 1;
      m = re.exec(text);
    }
  }
  return total;
}

/** Match blast-radius patterns, returning distinct labels found. */
function matchBlastRadius(text: string): string[] {
  const labels: string[] = [];
  for (const { pattern, label } of DEPTH_BLAST_RADIUS_PATTERNS) {
    const re = new RegExp(`\\b(?:${pattern})`, "i");
    if (re.test(text)) labels.push(label);
  }
  return labels;
}

/**
 * Count independent clauses: split on sentence/semicolon/newline boundaries
 * and "then"-style joins, dropping empties. Long compound goals decompose
 * into clause-sized units of work.
 */
function countClauses(text: string): number {
  const parts = text
    .split(/[.;\n]|\bthen\b|\bafter that\b|\bafterwards\b|\band also\b|\bplus\b/gi)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return Math.max(1, parts.length);
}

// ---------------------------------------------------------------------------
// The decision function
// ---------------------------------------------------------------------------

/**
 * Select the planning depth for a goal.
 *
 * Scoring (each rule adds or removes "deep points"; deep wins at
 * {@link DEEP_SCORE_THRESHOLD} or above):
 *
 * | rule | points |
 * |------|--------|
 * | blast-radius keyword present | forced deep (overrides all) |
 * | estimated steps ≥ 5 | +2 |
 * | estimated steps == 4 | +1 |
 * | novelty markers ≥ 2 | +2 |
 * | novelty markers == 1 | +1 |
 * | goal length ≥ 400 chars | +1 |
 * | upstream open questions ≥ 3 | +1 |
 * | skill match ≥ 0.8 | −2 |
 * | similar goal seen before | −1 |
 *
 * `force: "deep"` short-circuits to deep; `force: "fast"` removes the
 * soft points but never overrides blast-radius forcing.
 *
 * @param goal - the raw goal text. Empty/whitespace goals return fast with
 *   a "empty goal" reason (the caller validates goals properly; this is a
 *   defensive floor, not a bypass).
 * @param heuristics - optional upstream hints (see {@link DepthHeuristics}).
 * @returns the decision with a deterministic reason and full signals.
 * @example
 * ```ts
 * selectDepth("Deploy the payments service to production", {});
 * // { depth: "deep", reason: "blast radius: deploy, production", signals: {...} }
 * selectDepth("Fix the typo in README.md", {});
 * // { depth: "fast", reason: "bounded task: ~1 estimated step, no blast radius", ... }
 * ```
 */
export function selectDepth(goal: string, heuristics: DepthHeuristics = {}): DepthDecision {
  const trimmed = typeof goal === "string" ? goal.trim() : "";
  const skillMatchScore =
    typeof heuristics.skillMatchScore === "number" && Number.isFinite(heuristics.skillMatchScore)
      ? Math.min(1, Math.max(0, heuristics.skillMatchScore))
      : 0;
  const openQuestionCount =
    typeof heuristics.openQuestionCount === "number" && Number.isFinite(heuristics.openQuestionCount)
      ? Math.max(0, Math.trunc(heuristics.openQuestionCount))
      : 0;
  const similarGoalSeen = heuristics.similarGoalSeen === true;

  // --- signal extraction -----------------------------------------------------
  const verbs = countPhrases(trimmed, DEPTH_ACTION_VERBS);
  const novelty = countPhrases(trimmed, DEPTH_NOVELTY_MARKERS);
  const blast = matchBlastRadius(trimmed);
  const listMarkers = countPatterns(trimmed, DEPTH_LIST_MARKER_PATTERNS);
  const clauseCount = countClauses(trimmed);
  const estimatedStepCount = Math.max(
    1,
    verbs.total,
    listMarkers,
    Math.min(clauseCount, DEPTH_ACTION_VERBS.length),
  );

  const signals: DepthSignals = {
    goalChars: trimmed.length,
    actionVerbCount: verbs.total,
    actionVerbs: verbs.matched,
    listMarkerCount: listMarkers,
    clauseCount,
    estimatedStepCount,
    blastRadiusKeywords: blast.slice().sort(),
    noveltyMarkers: novelty.matched,
    skillMatchScore,
    openQuestionCount,
    similarGoalSeen,
    forced: heuristics.force ?? null,
  };

  // --- empty-goal defensive floor ---------------------------------------------
  if (trimmed.length === 0) {
    return {
      depth: "fast",
      reason: "empty goal — defaulting to fast; caller should validate the goal",
      signals,
    };
  }

  // --- force handling ----------------------------------------------------------
  if (heuristics.force === "deep") {
    return {
      depth: "deep",
      reason: "forced deep by plan review gate",
      signals,
    };
  }
  if (blast.length > 0) {
    // Safety wins over convenience, including over force: "fast".
    return {
      depth: "deep",
      reason: `blast radius: ${blast.join(", ")}`,
      signals,
    };
  }

  // --- soft scoring --------------------------------------------------------------
  const factors: string[] = [];
  let score = 0;

  if (estimatedStepCount >= DEEP_STEP_THRESHOLD) {
    score += 2;
    factors.push(`estimated ${estimatedStepCount} steps (>= ${DEEP_STEP_THRESHOLD})`);
  } else if (estimatedStepCount === DEEP_STEP_THRESHOLD - 1) {
    score += 1;
    factors.push(`estimated ${estimatedStepCount} steps`);
  }
  if (novelty.total >= DEEP_NOVELTY_THRESHOLD) {
    score += 2;
    factors.push(`novelty markers: ${novelty.matched.slice(0, 3).join(", ")}`);
  } else if (novelty.total === 1) {
    score += 1;
    factors.push(`novelty marker: ${novelty.matched[0] ?? "?"}`);
  }
  if (trimmed.length >= LONG_GOAL_CHARS) {
    score += 1;
    factors.push(`long goal (${trimmed.length} chars)`);
  }
  if (openQuestionCount >= DEEP_OPEN_QUESTIONS) {
    score += 1;
    factors.push(`${openQuestionCount} open questions upstream`);
  }
  if (skillMatchScore >= FAST_SKILL_SCORE) {
    score -= 2;
    factors.push(`strong skill match (${skillMatchScore.toFixed(2)})`);
  }
  if (similarGoalSeen) {
    score -= 1;
    factors.push("similar goal seen before in this workspace");
  }

  if (score >= DEEP_SCORE_THRESHOLD) {
    return {
      depth: "deep",
      reason: `deep score ${score} (>= ${DEEP_SCORE_THRESHOLD}): ${factors.join("; ")}`,
      signals,
    };
  }
  if (heuristics.force === "fast") {
    return {
      depth: "fast",
      reason: `fast score ${score} (< ${DEEP_SCORE_THRESHOLD}) and forced fast by plan review gate: ${factors.join("; ") || "no escalation signals"}`,
      signals,
    };
  }
  return {
    depth: "fast",
    reason: `bounded task (score ${score} < ${DEEP_SCORE_THRESHOLD}): ${factors.join("; ") || "no escalation signals, ~" + Math.max(1, estimatedStepCount) + " estimated step" + (estimatedStepCount === 1 ? "" : "s")}`,
    signals,
  };
}

// ---------------------------------------------------------------------------
// Rule catalog — "rule-based and visible" (Spec §6.2)
// ---------------------------------------------------------------------------

/** One row of the depth-rule catalog, for settings UIs and docs. */
export interface DepthRuleDescription {
  /** Stable rule name (also the i18n key). */
  name: string;
  /** What the rule does, one line. */
  effect: string;
  /** Exact thresholds/keywords involved — no magic hidden in code. */
  detail: string;
}

/**
 * Describe every depth-selection rule as data — Spec §6.2: "Depth selection
 * is rule-based and VISIBLE." The settings UI renders this catalog next to
 * the depth override, so a user who forces a mode knows exactly what the
 * heuristics would have chosen and why.
 *
 * The catalog is derived from the same constants the scorer uses, so it can
 * never drift from the actual behavior.
 *
 * @returns the rule rows in evaluation order (force rules first, soft
 *   scoring rules after, mitigations last).
 */
export function describeDepthRules(): DepthRuleDescription[] {
  return [
    {
      name: "blast_radius",
      effect: "Forces deep planning regardless of every other signal (safety beats convenience).",
      detail: `Keyword patterns: ${DEPTH_BLAST_RADIUS_PATTERNS.map((p) => p.label).join(", ")}.`,
    },
    {
      name: "force_deep",
      effect: "The plan review gate (C2) can force deep mode explicitly.",
      detail: "Heuristic hint `force: \"deep\"` short-circuits the scorer.",
    },
    {
      name: "step_estimate",
      effect: "Deepens when the goal's phrasing implies many steps.",
      detail: `estimatedStepCount = max(action verb occurrences, list markers, clauses); >= ${DEEP_STEP_THRESHOLD} adds +2, exactly ${DEEP_STEP_THRESHOLD - 1} adds +1. Action verbs include: ${DEPTH_ACTION_VERBS.slice(0, 12).join(", ")} and ${DEPTH_ACTION_VERBS.length - 12} more.`,
    },
    {
      name: "novelty",
      effect: "Deepens when the goal contains open-question markers.",
      detail: `Markers: ${DEPTH_NOVELTY_MARKERS.join(", ")}. >= ${DEEP_NOVELTY_THRESHOLD} markers adds +2, exactly 1 adds +1.`,
    },
    {
      name: "goal_length",
      effect: "Long goals carry more implicit requirements — one deep point.",
      detail: `>= ${LONG_GOAL_CHARS} characters adds +1.`,
    },
    {
      name: "open_questions",
      effect: "Upstream open questions (context engine) deepen the plan.",
      detail: `>= ${DEEP_OPEN_QUESTIONS} questions adds +1.`,
    },
    {
      name: "skill_match",
      effect: "A strong retrieved-skill match means a known procedure — pulls toward fast.",
      detail: `skillMatchScore >= ${FAST_SKILL_SCORE} subtracts 2.`,
    },
    {
      name: "similar_goal",
      effect: "A similar goal already ran in this workspace — pulls toward fast.",
      detail: "similarGoalSeen subtracts 1.",
    },
    {
      name: "decision",
      effect: "Deep wins at 2+ accumulated points; otherwise fast (workflows first).",
      detail: `DEEP_SCORE_THRESHOLD = ${DEEP_SCORE_THRESHOLD}; fast is the default so escalation needs evidence.`,
    },
  ];
}
