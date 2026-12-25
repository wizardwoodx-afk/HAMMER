/**
 * Context assembly — the stable-prefix prompt builder (Spec §3.3 / F3).
 *
 * THE LAYOUT (normative, byte-exact):
 *
 * ```
 * ─── system ───
 * <immutable system prompt>
 *
 * ─── tools ───
 * <stable tool digest>
 *
 * ─── skills ───
 * <loaded skills block>
 *
 * ─── memory ───
 * <retrieved memory block>
 *
 * ─── conversation ───
 * <append-only history, one compact line per event>
 *
 * ─── todo.md ───
 * <current todo.md, recited each turn>
 * ```
 *
 * Rules that make provider KV-caching work (cache hit rate is
 * the top production metric):
 * - The order above is FIXED. Never place timestamps or per-turn variables
 *   at the head; they invalidate the cache from byte one.
 * - Sections are immutable-head-first: system never changes within a run,
 *   tools/skills change rarely, memory changes slowly, only the tail
 *   (conversation, todo) is allowed to change every turn.
 * - Every section renders ALWAYS, with a fixed banner, even when its body
 *   is empty (body falls back to the literal `(none)`). This keeps the
 *   byte structure predictable and the diff-the-prompt-prefix CI test
 *   trivial.
 * - Assembly is a PURE function of the input: same input → byte-identical
 *   output, on every machine, every process (Spec §3.3 determinism, and the
 *   precondition for exact replay U3).
 */

import { ValidationError } from "../shared/errors";
import { contentFingerprint } from "../shared/json";
import { clipLines, estimateTokens } from "../shared/text";
import type { ChatMessage } from "../shared/gateway";
import type { RunConfig } from "../shared/run";
import {
  DEFAULT_HISTORY_RENDERER,
  type HistoryLine,
  type HistoryRenderer,
  renderHistory,
} from "./history";
import type {
  AssembledPrompt,
  ContextDeps,
  ContextInput,
  ContextSection,
  ContextSectionName,
  PromptCachePlan,
  PromptSectionStability,
  SectionBudgetAllocation,
} from "./types";
import { DEFAULT_SECTION_BUDGETS, validateContextInput } from "./types";

// ---------------------------------------------------------------------------
// Section layout
// ---------------------------------------------------------------------------

/**
 * The fixed section order — the single source of truth for the prompt
 * layout. `SECTION_ORDER` drives rendering, per-section token accounting
 * and the event payload; nothing may reorder it at runtime.
 */
export const SECTION_ORDER: readonly ContextSectionName[] = [
  "system",
  "tools",
  "skills",
  "memory",
  "conversation",
  "todo",
];

/** Fixed banner style: `─── <name> ───` (U+2500 box drawing, 3 each side). */
export const BANNER_GLYPH = "─";

/** Placeholder body for empty sections — keeps the byte structure fixed. */
export const EMPTY_SECTION_BODY = "(none)";

/**
 * Display names for banners. The `todo` section renders as `todo.md` —
 * the spec names the section after the file it recites (§3.3 “todo.md
 * recited each turn”); the event payload keeps the short `todo` name.
 */
export const SECTION_DISPLAY_NAMES: Readonly<Record<ContextSectionName, string>> = {
  system: "system",
  tools: "tools",
  skills: "skills",
  memory: "memory",
  conversation: "conversation",
  todo: "todo.md",
};

/**
 * Render a section banner: `─── <name> ───` (display name; `todo` →
 * `todo.md`).
 *
 * @param name - section name.
 * @returns the banner line (no trailing newline).
 */
export function sectionBanner(name: ContextSectionName): string {
  return `${BANNER_GLYPH.repeat(3)} ${SECTION_DISPLAY_NAMES[name]} ${BANNER_GLYPH.repeat(3)}`;
}

/**
 * Normalize a section body.
 *
 * Whitespace is trimmed on both ends (deterministic — trailing newlines
 * from template literals must not leak into the digest) and empty bodies
 * become the fixed {@link EMPTY_SECTION_BODY} placeholder so the section
 * always occupies predictable bytes.
 *
 * @param content - raw body content.
 * @returns the normalized body.
 */
export function normalizeSectionBody(content: string): string {
  const trimmed = content.trim();
  return trimmed.length === 0 ? EMPTY_SECTION_BODY : trimmed;
}

/**
 * Render one full section block: banner line + normalized body.
 *
 * @param name - section name.
 * @param content - raw body content (normalized here).
 * @returns the block text (no leading/trailing newline).
 */
export function renderSection(name: ContextSectionName, content: string): string {
  return `${sectionBanner(name)}\n${normalizeSectionBody(content)}`;
}

/**
 * Build the raw body for each section from a {@link ContextInput}.
 *
 * The mapping is the assembly contract: which input field lands in which
 * section. `conversation` is rendered through the history renderer (compact
 * one-line-per-event form); everything else passes through normalized.
 *
 * @param input - validated assembly input.
 * @param renderer - history renderer override (defaults to the shared one).
 * @returns section name → raw body text.
 */
export function sectionBodies(
  input: ContextInput,
  renderer: HistoryRenderer = DEFAULT_HISTORY_RENDERER,
): Record<ContextSectionName, string> {
  return {
    system: input.systemPrompt,
    tools: input.toolDigest,
    skills: input.skillsBlock,
    memory: input.memoryBlock,
    conversation: renderer.renderHistory(input.history),
    todo: input.todoMd,
  };
}

// ---------------------------------------------------------------------------
// The assembler
// ---------------------------------------------------------------------------

/**
 * Assembles the per-turn prompt.
 *
 * One instance per composition root; `assemble` is pure (aside from event
 * emission) and safe to call concurrently for different runs — the
 * assembler holds no per-run state.
 */
export class ContextAssembler {
  private readonly deps: ContextDeps;
  private readonly renderer: HistoryRenderer;

  constructor(deps: ContextDeps, options: { renderer?: HistoryRenderer } = {}) {
    this.deps = deps;
    this.renderer = options.renderer ?? DEFAULT_HISTORY_RENDERER;
  }

  /**
   * Assemble the prompt for one turn.
   *
   * Pipeline: validate → map inputs to section bodies → render blocks in
   * {@link SECTION_ORDER} → join with a fixed blank-line separator → count
   * tokens per section and total → fingerprint the text → emit
   * `context.assembled`.
   *
   * @param input - the per-turn assembly input.
   * @returns the byte-deterministic assembled prompt.
   * @throws {ValidationError} (code `context.invalid_input`) on malformed input.
   */
  assemble(input: ContextInput): AssembledPrompt {
    validateContextInput(input);
    const bodies = sectionBodies(input, this.renderer);
    const sections: ContextSection[] = SECTION_ORDER.map((name) => {
      const text = renderSection(name, bodies[name] ?? "");
      return { name, text, tokens: estimateTokens(text) };
    });
    const text = sections.map((section) => section.text).join("\n\n");
    const prompt: AssembledPrompt = {
      text,
      tokens: estimateTokens(text),
      sections,
      cacheGroup: cacheGroupFor(input.runId),
      promptDigest: promptDigestOf(text),
      includedEventSeq: input.seq,
    };
    this.deps.events?.assembled?.({
      tokens: prompt.tokens,
      sections: prompt.sections.map((section) => ({ name: section.name, tokens: section.tokens })),
      cacheGroup: prompt.cacheGroup,
      promptDigest: prompt.promptDigest,
    });
    return prompt;
  }

  /**
   * Convert an assembled prompt into gateway chat messages.
   *
   * Single system message by default — one message maximizes prefix-cache
   * reuse across turns (the whole prompt is one contiguous stable-prefix
   * block). Pass `userTurn` to append the turn's user instruction as a
   * final user message (providers that require a non-system tail).
   *
   * @param prompt - assembled prompt.
   * @param options - `userTurn` appended as a user message when provided.
   * @returns chat messages ready for `gateway.call`.
   */
  toChatMessages(
    prompt: AssembledPrompt,
    options: { userTurn?: string } = {},
  ): ChatMessage[] {
    const messages: ChatMessage[] = [{ role: "system", content: prompt.text }];
    if (options.userTurn !== undefined) {
      if (typeof options.userTurn !== "string") {
        throw new ValidationError("context.invalid_input", "userTurn must be a string when provided", {
          userTurnType: typeof options.userTurn,
        });
      }
      messages.push({ role: "user", content: options.userTurn });
    }
    return messages;
  }

  /**
   * Section token breakdown for logging/dashboards.
   *
   * @param prompt - assembled prompt.
   * @returns lines like `system=123`, plus the total.
   */
  describe(prompt: AssembledPrompt): string {
    const parts = prompt.sections.map((section) => `${section.name}=${section.tokens}`);
    return `${parts.join(" ")} total=${prompt.tokens}`;
  }

  /** The history renderer this assembler uses (exposed for tests). */
  get historyRenderer(): HistoryRenderer {
    return this.renderer;
  }
}

// ---------------------------------------------------------------------------
// Standalone helpers
// ---------------------------------------------------------------------------

/**
 * Cache group identity for a run: `"run:<runId>"`.
 *
 * All model calls of one run share this prefix-identity so the gateway can
 * attribute cached-vs-uncached input tokens per run (Spec §4.1 cache
 * accounting, Spec §5.5 U5).
 *
 * @param runId - run identity.
 */
export function cacheGroupFor(runId: string): string {
  return `run:${runId}`;
}

/**
 * Deterministic digest of prompt text (13 hex chars via contentFingerprint).
 *
 * Not cryptographic — it exists for cheap change detection in events,
 * dashboards and the prefix-stability CI assertions. Crypto-strength
 * digests live in `host.crypto` and are computed by the ledger.
 *
 * @param text - prompt text.
 */
export function promptDigestOf(text: string): string {
  return contentFingerprint(text);
}

/**
 * Convenience one-shot assembly (constructs a transient assembler).
 *
 * Prefer a shared {@link ContextAssembler} in the runtime; this exists for
 * tests, tools and the CI prefix-stability job.
 *
 * @param input - assembly input.
 * @param deps - dependencies (events optional; gateway unused here).
 */
export function assemblePrompt(input: ContextInput, deps: ContextDeps): AssembledPrompt {
  return new ContextAssembler(deps).assemble(input);
}

/**
 * Render the conversation section body for an input (exposed separately for
 * the CI layout test — it must equal the `conversation` section body).
 *
 * @param history - history projection.
 * @param budgetTokens - optional token budget safety net.
 */
export function renderConversationBlock(history: readonly HistoryLine[], budgetTokens?: number): string {
  return renderHistory(history, budgetTokens);
}

// ---------------------------------------------------------------------------
// todo.md recitation
// ---------------------------------------------------------------------------

/** Maximum lines of the recited todo.md before the log-roller clip. */
export const TODO_RECITATION_MAX_LINES = 200;

/**
 * Clamp the recited todo.md deterministically (Spec §3.3: "re-injects its
 * current contents at the tail of every assembled prompt" — a plan file is
 * a file, and files grow).
 *
 * At most {@link TODO_RECITATION_MAX_LINES} lines survive; the cut is
 * marked with a pointer line so the model knows the recitation is partial
 * and where the full document lives. Unchanged todo.md passes through
 * byte-identically (the common case — the clamp must not perturb the
 * stable-prefix budget of a healthy plan).
 *
 * @param todoMd - the current todo.md contents.
 * @param options - `maxLines` override (tests); `pointer` for the full-file
 *   location shown in the clip marker (defaults to `todo.md`).
 * @returns the clamped recitation text.
 */
export function reciteTodo(
  todoMd: string,
  options: { maxLines?: number; pointer?: string } = {},
): string {
  const maxLines = options.maxLines ?? TODO_RECITATION_MAX_LINES;
  if (!Number.isInteger(maxLines) || maxLines < 1) {
    throw new ValidationError("context.invalid_input", "maxLines must be an integer ≥ 1", {
      maxLines,
    });
  }
  if (todoMd.length === 0) return todoMd;
  const pointer = options.pointer ?? "todo.md";
  const clipped = clipLines(todoMd, maxLines, pointer);
  return clipped.text;
}

// ---------------------------------------------------------------------------
// Cache planning (economics U5 support)
// ---------------------------------------------------------------------------

/**
 * Compute the cache plan for a prompt relative to its predecessor.
 *
 * Providers serve cached input by PREFIX: a section's tokens are reusable
 * only when every byte before them is unchanged. The plan walks the layout
 * in order — while sections are byte-stable their tokens count as cached;
 * the FIRST unstable section breaks the prefix and everything after it
 * counts as uncached, even when its own bytes happen to match (a provider
 * cannot seek past a cache break).
 *
 * @param prompt - the next prompt.
 * @param previous - the previous turn's prompt; omit for a first turn
 *   (everything uncached).
 * @returns the plan (see {@link PromptCachePlan}).
 */
export function cachePlan(
  prompt: AssembledPrompt,
  previous?: AssembledPrompt,
): PromptCachePlan {
  if (previous === undefined) {
    return {
      sections: prompt.sections.map((section) => ({
        name: section.name,
        stable: false,
        tokens: section.tokens,
      })),
      cachedTokensEstimate: 0,
      totalTokens: prompt.tokens,
      cacheableRatio: 0,
    };
  }
  const previousByName = new Map(previous.sections.map((section) => [section.name, section.text]));
  let prefixIntact = true;
  let cachedTokensEstimate = 0;
  const sections: PromptSectionStability[] = prompt.sections.map((section) => {
    const prevText = previousByName.get(section.name);
    const stable = prevText === section.text;
    if (prefixIntact && stable) {
      cachedTokensEstimate += section.tokens;
    } else {
      prefixIntact = false;
    }
    return { name: section.name, stable, tokens: section.tokens };
  });
  return {
    sections,
    cachedTokensEstimate,
    totalTokens: prompt.tokens,
    cacheableRatio: prompt.tokens === 0 ? 0 : cachedTokensEstimate / prompt.tokens,
  };
}

// ---------------------------------------------------------------------------
// Section budget allocation
// ---------------------------------------------------------------------------

/**
 * Allocate the context window into per-section TOKEN budgets (guidance for
 * the runtime's input builder; the assembler itself never trims —
 * compaction and recitation clamps are the enforcement mechanisms).
 *
 * @param config - run config (provides `contextWindowTokens`).
 * @param allocation - fraction overrides; defaults to
 *   {@link DEFAULT_SECTION_BUDGETS}.
 * @returns section name → token budget (integers, sum ≤ window).
 * @throws {ValidationError} when fractions are out of [0, 1] or their sum
 *   exceeds 1 (there must be output slack).
 */
export function allocateSectionBudgets(
  config: RunConfig,
  allocation: SectionBudgetAllocation = DEFAULT_SECTION_BUDGETS,
): Record<ContextSectionName, number> {
  const fractions: Array<[ContextSectionName, number]> = [
    ["system", allocation.system],
    ["tools", allocation.tools],
    ["skills", allocation.skills],
    ["memory", allocation.memory],
    ["conversation", allocation.conversation],
    ["todo", allocation.todo],
  ];
  let sum = 0;
  for (const [name, fraction] of fractions) {
    if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
      throw new ValidationError(
        "context.invalid_input",
        `section budget fraction for "${name}" must be a number in [0, 1]`,
        { name, fraction },
      );
    }
    sum += fraction;
  }
  if (sum > 1.0001) {
    throw new ValidationError(
      "context.invalid_input",
      `section budget fractions sum to ${sum.toFixed(4)}; they must leave output slack (≤ 1)`,
      { sum },
    );
  }
  const window = config.contextWindowTokens;
  const out = {} as Record<ContextSectionName, number>;
  for (const [name, fraction] of fractions) {
    out[name] = Math.max(1, Math.floor(window * fraction));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Input builder (runtime convenience)
// ---------------------------------------------------------------------------

/**
 * The pieces the runtime has before assembly (see {@link buildContextInput}).
 * Everything except `systemPrompt`, `runConfig`, `runId` and `seq` has a
 * documented default, so a minimal turn assembles cleanly.
 */
export interface ContextInputParts {
  /** Immutable system prompt (required). */
  systemPrompt: string;
  /** Run config (required — window + thresholds). */
  runConfig: RunConfig;
  /** Run identity (required). */
  runId: string;
  /** Ledger seq of the newest event (required). */
  seq: number;
  /** Tool digest text; defaults to "" (assembler renders `(none)`). */
  toolDigest?: string;
  /** Skills block; defaults to "". */
  skillsBlock?: string;
  /** Memory block; defaults to "". */
  memoryBlock?: string;
  /** History projection; defaults to `[]` (a fresh run before its first event). */
  history?: readonly HistoryLine[];
  /** todo.md contents; defaults to "" (assembler renders `(none)`). */
  todoMd?: string;
}

/**
 * Build a validated {@link ContextInput} from runtime parts with defaults.
 *
 * The runtime's per-turn composition is: project the ledger (or extend the
 * previous projection), retrieve the memory block, read todo.md, mask the
 * tool surface — then call this, then `assemble`. Keeping the defaults HERE
 * means a missing optional piece degrades to a visible `(none)` section
 * instead of a scattered `?? ""` in runtime code.
 *
 * @param parts - the available pieces (see {@link ContextInputParts}).
 * @returns a complete, validation-passing input.
 * @throws {ValidationError} on malformed parts (same rules as
 *   {@link validateContextInput}).
 */
export function buildContextInput(parts: ContextInputParts): ContextInput {
  const input: ContextInput = {
    systemPrompt: parts.systemPrompt,
    toolDigest: parts.toolDigest ?? "",
    memoryBlock: parts.memoryBlock ?? "",
    skillsBlock: parts.skillsBlock ?? "",
    history: [...(parts.history ?? [])],
    todoMd: parts.todoMd ?? "",
    runConfig: parts.runConfig,
    runId: parts.runId,
    seq: parts.seq,
  };
  validateContextInput(input);
  return input;
}
