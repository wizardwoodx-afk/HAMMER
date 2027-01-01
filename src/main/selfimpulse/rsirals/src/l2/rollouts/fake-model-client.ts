/**
 * Deterministic scripted ModelClient + tool executor for tests, simulations
 * and offline smoke runs of the RolloutEngine. Behaviors are declared as cues
 * (regex on the last user/tool turn) and produce canned assistant turns with
 * exact token counts and optional logprobs — no network, fully reproducible.
 */
import type { ModelClient, ModelSamplingOptions, ModelCompletion } from '../ports.js';
import type { RolloutToolCall, RolloutToolExecutor, RolloutTurn } from '../types.js';
import { RolloutError } from '../errors.js';

/** One scripted behavior: when the trigger matches the latest turn's content, respond. */
export interface ScriptedBehavior {
  /** Substring or regex matched against the content of the latest turn. */
  readonly trigger: string | RegExp;
  /** Assistant text produced (before any tool calls are resolved). */
  readonly content: string;
  /** Tool calls emitted together with the content. */
  readonly toolCalls?: readonly RolloutToolCall[];
  /** Ends the trajectory (content becomes the final answer). */
  readonly final?: boolean;
  /** Fixed token counts for deterministic accounting. */
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  /** Per-token synthetic logprobs (constant value; length = completionTokens). */
  readonly logprob?: number;
  /** Simulate a transient provider failure for the first N matching calls. */
  readonly failFirstN?: number;
}

export interface ScriptedModelClientOptions {
  readonly behaviors: readonly ScriptedBehavior[];
  /** Fallback response when no behavior matches (never final by default). */
  readonly fallback?: ScriptedBehavior;
  /** Seed for the internal call counter (determinism bookkeeping). */
  readonly seed?: number;
}

interface CompiledBehavior {
  readonly behavior: ScriptedBehavior;
  readonly match: (content: string) => boolean;
  failuresRemaining: number;
}

function compile(behavior: ScriptedBehavior): CompiledBehavior {
  const trigger = behavior.trigger;
  const matcher = trigger instanceof RegExp
    ? (c: string): boolean => trigger.test(c)
    : (c: string): boolean => c.includes(trigger);
  return { behavior, match: matcher, failuresRemaining: behavior.failFirstN ?? 0 };
}

/**
 * Scripted model implementing the full ModelClient port. Turn selection:
 * behaviors are scanned in declaration order against the LAST non-system
 * turn's content; the first match wins; `fallback` applies otherwise.
 */
export class ScriptedModelClient implements ModelClient {
  private readonly compiled: CompiledBehavior[];
  private readonly fallback?: CompiledBehavior;
  private calls = 0;

  constructor(options: ScriptedModelClientOptions) {
    this.compiled = options.behaviors.map(compile);
    this.fallback = options.fallback ? compile(options.fallback) : undefined;
  }

  /** Number of completions served (telemetry / determinism assertions). */
  get callCount(): number { return this.calls; }

  async complete(
    turns: readonly RolloutTurn[],
    opts: ModelSamplingOptions,
    signal?: AbortSignal,
  ): Promise<ModelCompletion> {
    if (signal?.aborted) throw new RolloutError('scripted model aborted');
    this.calls += 1;
    const last = [...turns].reverse().find((t) => t.role !== 'system');
    const content = last?.content ?? '';
    const matches = this.compiled.filter((b) => b.match(content));
    const compiled = matches.length > 0
      ? matches[(this.calls - 1) % matches.length]
      : this.fallback;
    if (compiled === undefined) {
      throw new RolloutError(`scripted model: no behavior matches '${content.slice(0, 80)}'`);
    }
    if (compiled.failuresRemaining > 0) {
      compiled.failuresRemaining -= 1;
      throw new RolloutError('429 rate limit (scripted transient failure)');
    }
    const b = compiled.behavior;
    const completionTokens = b.completionTokens ?? Math.max(1, Math.ceil(b.content.length / 4));
    const promptTokens = b.promptTokens ?? turns.reduce((a, t) => a + Math.max(1, t.tokenCount), 0);
    return {
      content: b.content,
      toolCalls: b.toolCalls,
      promptTokens,
      completionTokens,
      finishReason: b.final ? 'stop' : b.toolCalls?.length ? 'tool_calls' : 'stop',
      logprobs: b.logprob !== undefined ? Array.from({ length: completionTokens }, () => b.logprob as number) : undefined,
    };
  }
}

/** Prebuilt cue set: a generic "use tool → observe → answer" loop. */
export function toolLoopBehaviors(toolName: string, argsJson: string, toolResultCue: string, answer: string): readonly ScriptedBehavior[] {
  return [
    { trigger: /solve|task|q\d/i, content: `calling ${toolName}`, toolCalls: [{ id: 'call-1', name: toolName, argumentsJson: argsJson }] },
    { trigger: toolResultCue, content: answer, final: true },
  ];
}

/** Scripted tool executor: canned results keyed by tool name, error injection. */
export interface ScriptedToolResult {
  readonly tool: string;
  readonly content: string;
  readonly isError?: boolean;
}

export class ScriptedToolExecutor implements RolloutToolExecutor {
  private readonly byName = new Map<string, ScriptedToolResult>();
  private executed: { name: string; argumentsJson: string }[] = [];

  constructor(results: readonly ScriptedToolResult[], private readonly schemas: ReadonlyMap<string, unknown> = new Map()) {
    for (const r of results) this.byName.set(r.tool, r);
  }

  list(): readonly { name: string; description: string; inputSchema: unknown }[] {
    return [...this.byName.keys()].map((name) => ({
      name,
      description: `scripted tool ${name}`,
      inputSchema: this.schemas.get(name) ?? { type: 'object' },
    }));
  }

  async execute(call: RolloutToolCall, signal?: AbortSignal): Promise<{ content: string; isError: boolean }> {
    if (signal?.aborted) throw new RolloutError('scripted executor aborted');
    this.executed.push({ name: call.name, argumentsJson: call.argumentsJson });
    const result = this.byName.get(call.name);
    if (result === undefined) return { content: `error: unknown tool ${call.name}`, isError: true };
    return { content: result.content, isError: result.isError ?? false };
  }

  /** All executed calls in order (verifier tests assert on this). */
  get calls(): readonly { name: string; argumentsJson: string }[] { return this.executed; }
}
