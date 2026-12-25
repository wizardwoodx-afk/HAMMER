/**
 * Deterministic fake model client for tests and offline runs: scripted
 * responses (by substring match on the last user message), deterministic
 * echo/counter fallback, seeded "logprob" synthesis, and in-memory call
 * recording for assertions.
 */
import type {
  CompletionOptions,
  CompletionResult,
  ModelClient,
  ModelMessage,
} from '../../core/agent/ports.js';
import { estimateTokens } from '../../core/utils/text.js';
import { splitmix32 } from '../../core/utils/rng.js';
import type { CostLedger } from './pricing.js';

/** A scripted response: matched by substring of the last user message. */
export interface FakeScriptEntry {
  /** Substring matched case-insensitively against the final user message. */
  match: string;
  text: string;
  toolUses?: CompletionResult['toolUses'];
  stopReason?: CompletionResult['stopReason'];
  /** Force specific token counts (otherwise estimated). */
  usage?: { inputTokens: number; outputTokens: number };
}

export interface FakeClientOptions {
  id?: string;
  model?: string;
  scripts?: FakeScriptEntry[];
  /** Fallback when no script matches (default deterministic echo). */
  fallbackText?: (messages: ModelMessage[]) => string;
  /** Latency (ms) attributed to each call. */
  latencyMs?: number;
  /** Deterministic seed for synthetic logprobs. */
  seed?: number;
  /** Cost ledger to exercise cost accounting in tests. */
  ledger?: CostLedger;
}

interface CallRecord {
  messages: ModelMessage[];
  options?: CompletionOptions;
  text: string;
  at: number;
}

/** Recorded synthetic per-token logprob data. */
export interface TokenLogprob {
  token: string;
  logprob: number;
  topAlternatives: Array<{ token: string; logprob: number }>;
}

/**
 * FakeModelClient implements the core ModelClient port without network I/O.
 * Response choice is deterministic: first matching script wins, else the
 * fallback echo. Also serves as the logprob-capable client stub.
 */
export class FakeModelClient implements ModelClient {
  readonly id: string;
  readonly model: string;
  readonly providerName = 'fake';
  private readonly scripts: FakeScriptEntry[];
  private readonly fallbackText: (messages: ModelMessage[]) => string;
  private readonly latencyMs: number;
  private readonly rng: () => number;
  private readonly ledger?: CostLedger;
  private calls: CallRecord[] = [];
  private counter = 0;

  constructor(opts: FakeClientOptions = {}) {
    this.id = opts.id ?? 'fake';
    this.model = opts.model ?? 'fake-model';
    this.scripts = opts.scripts ?? [];
    this.fallbackText = opts.fallbackText ?? ((messages) => {
      const last = [...messages].reverse().find((m) => m.role === 'user' || m.role === 'tool');
      return `echo: ${last?.content ?? ''}`;
    });
    this.latencyMs = opts.latencyMs ?? 0;
    this.rng = splitmix32(opts.seed ?? 42);
    this.ledger = opts.ledger;
  }

  async complete(messages: ModelMessage[], options?: CompletionOptions): Promise<CompletionResult> {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const entry = lastUser
      ? this.scripts.find((s) => lastUser.content.toLowerCase().includes(s.match.toLowerCase()))
      : undefined;
    const text = entry ? entry.text : this.fallbackText(messages);
    const toolUses = entry?.toolUses ?? [];
    const stopReason: CompletionResult['stopReason'] =
      entry?.stopReason ?? (toolUses.length > 0 ? 'tool-use' : 'end-turn');
    const inputTokens = entry?.usage?.inputTokens ?? estimateTokens(messages.map((m) => m.content).join(' '));
    const outputTokens = entry?.usage?.outputTokens ?? estimateTokens(text);
    this.calls.push({ messages, options, text, at: Date.now() });
    this.counter++;
    if (this.ledger) {
      this.ledger.record({
        clientId: this.id,
        provider: this.providerName,
        model: this.model,
        usage: { inputTokens, outputTokens, cacheReadTokens: 0 },
        purpose: (options?.metadata?.['purpose'] as string | undefined) ?? 'fake',
      });
    }
    return {
      text,
      toolUses,
      stopReason,
      usage: { inputTokens, outputTokens, cacheReadTokens: 0 },
      model: options?.model ?? this.model,
      latencyMs: this.latencyMs,
    };
  }

  /** Deterministic streaming: whole text as one delta. */
  async *stream(
    messages: ModelMessage[],
    options?: CompletionOptions,
  ): AsyncGenerator<{ type: 'text'; text: string } | { type: 'final'; reply: CompletionResult }> {
    const reply = await this.complete(messages, options);
    if (reply.text) yield { type: 'text', text: reply.text };
    yield { type: 'final', reply };
  }

  async countTokens(text: string): Promise<number> {
    return estimateTokens(text);
  }

  async health(): Promise<{ ok: boolean; detail?: string }> {
    return { ok: true, detail: 'fake client always healthy' };
  }

  /** All recorded calls (most recent last). */
  recordedCalls(): CallRecord[] {
    return [...this.calls];
  }

  callCount(): number {
    return this.counter;
  }

  reset(): void {
    this.calls = [];
    this.counter = 0;
  }

  /**
   * Synthetic logprobs for `text` (logprob-capable client stub): tokens are
   * whitespace-split; the top token gets logprob near 0, alternatives get
   * deterministically decreasing values from the seeded RNG.
   */
  synthesizeLogprobs(text: string, topK = 3): TokenLogprob[] {
    const out: TokenLogprob[] = [];
    for (const token of text.split(/\s+/).filter(Boolean)) {
      const lp = -(this.rng() * 0.5); // in [-0.5, 0)
      const alts: Array<{ token: string; logprob: number }> = [];
      for (let k = 1; k < topK; k++) {
        alts.push({ token: `${token}~alt${k}`, logprob: lp - 0.7 * k - this.rng() * 0.3 });
      }
      out.push({ token, logprob: lp, topAlternatives: alts });
    }
    return out;
  }
}
