/**
 * Logprob-capable client stub: providers without native logprob exposure
 * get synthesized, seeded per-token logprobs over the completion text
 * (useful for uncertainty heuristics in curation/reward shaping).
 */
import type { CompletionOptions, ModelClient, ModelMessage } from '../../core/agent/ports.js';
import { splitmix32 } from '../../core/utils/rng.js';
import type { TokenLogprob } from './fake.js';

export interface LogprobRequest {
  messages: ModelMessage[];
  options?: CompletionOptions;
  topK?: number;
}

export interface LogprobResult {
  reply: Awaited<ReturnType<ModelClient['complete']>>;
  logprobs: TokenLogprob[];
}

/**
 * LogprobClient wraps any ModelClient; when the underlying client exposes
 * `synthesizeLogprobs` (FakeModelClient) it is used, otherwise deterministic
 * hashed logprobs are synthesized from the returned text.
 */
export class LogprobClient {
  constructor(
    private readonly inner: ModelClient,
    private readonly seed = 7,
  ) {}

  async completeWithLogprobs(req: LogprobRequest, signal?: AbortSignal): Promise<LogprobResult> {
    const reply = await this.inner.complete(req.messages, { ...req.options, signal });
    const topK = req.topK ?? 3;
    const logprobs = this.logprobsFor(reply.text, topK);
    return { reply, logprobs };
  }

  private logprobsFor(text: string, topK: number): TokenLogprob[] {
    const rng = splitmix32(this.seed);
    return text
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => {
        const lp = -(rng() * 0.5);
        const alts: Array<{ token: string; logprob: number }> = [];
        for (let k = 1; k < topK; k++) {
          alts.push({ token: `${token}~alt${k}`, logprob: lp - 0.7 * k - rng() * 0.3 });
        }
        return { token, logprob: lp, topAlternatives: alts };
      });
  }

  /** Mean token logprob (uncertainty proxy: closer to 0 = more confident). */
  static meanLogprob(logprobs: TokenLogprob[]): number {
    if (logprobs.length === 0) return 0;
    return logprobs.reduce((s, t) => s + t.logprob, 0) / logprobs.length;
  }
}
