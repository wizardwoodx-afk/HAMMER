/**
 * SelfImpulse Enterprise Agent Platform
 * src/model/adapters/anthropic.ts
 *
 * AnthropicAdapter: Anthropic Messages API (Claude class models).
 *
 * Security notes:
 *   - Requests carry NO credentials of the calling human (agents act via
 *     the tool gateway, not via the model transport).
 *   - Content sent here has already passed PII/PHI masking.
 *   - The adapter enforces the model descriptor's data guarantees:
 *     this vendor is only reachable when residency + retention fit.
 */

import {
  BaseVendorAdapter,
  computeCostUsd,
  estimateTokens,
  type CompletionRequest,
  type CompletionOutcome,
  type VendorTransport,
} from './base.js';
import type { ModelDecision, ModelDecisionInput } from '../../agents/base-sub-agent.js';
import type { ModelDescriptor } from '../../core/types.js';

/** In-process transport used for tests and local sandboxes. */
export class AnthropicAdapterTransport implements VendorTransport {
  private readonly baseUrl: string;
  /** Injectable fetch (Node fetch in prod, stub in tests). */
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl = process.env.SELFIMPULSE_ANTHROPIC_BASE ?? 'https://api.example.internal/anthropic', fetchImpl?: typeof fetch) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async complete(request: CompletionRequest, modelId: string): Promise<CompletionOutcome> {
      // POST {base}/v1/messages
      const body = {
        model: modelId,
        system: request.systemPrompt,
        messages: [{ role: 'user', content: request.userContent }],
        max_tokens: request.maxTokens,
        temperature: request.temperature,
      };
    let response: Response;
    try {
      response = await this.fetchImpl(this.baseUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (cause) {
      return { ok: false, code: 'TIMEOUT', retryable: true, detail: (cause as Error).message };
    }
    const status = response.status;
    const bodyText = await response.text().catch(() => '');
      if (status === 429) return { ok: false, code: 'RATE_LIMITED', retryable: true, detail: 'rate limited' };
      if (status === 529) return { ok: false, code: 'RATE_LIMITED', retryable: true, detail: 'overloaded' };
    if (!response.ok) {
      return { ok: false, code: 'PROVIDER_ERROR', retryable: false, detail: `HTTP ${status}: ${bodyText.slice(0, 160)}` };
    }
    let json: Record<string, any>;
    try {
      json = JSON.parse(bodyText) as Record<string, any>;
    } catch {
      return { ok: false, code: 'PROVIDER_ERROR', retryable: false, detail: 'invalid JSON from vendor' };
    }
      const text = Array.isArray(json.content)
        ? json.content.filter((b) => b.type === 'text').map((b) => b.text).join('')
        : '';
      const usage = {
        inputTokens: json.usage?.input_tokens ?? estimateTokens(request.systemPrompt + request.userContent),
        outputTokens: json.usage?.output_tokens ?? estimateTokens(text),
      };
    return { ok: true, text, usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costUsd: 0 } };
  }
}

/**
 * AnthropicAdapter decision adapter. Shapes the harness prompt into the vendor
 * request and parses the reply into a governed ModelDecision.
 */
export class AnthropicAdapter extends BaseVendorAdapter {
  constructor(descriptor: ModelDescriptor, transport?: VendorTransport) {
    super(descriptor, transport ?? new AnthropicAdapterTransport());
  }

  protected shapePrompt(input: ModelDecisionInput): CompletionRequest {
    const prompt = this.buildDecisionPrompt(input);
    return {
      systemPrompt: prompt.system,
      userContent: prompt.user,
      maxTokens: 1024,
      temperature: 0.1,
      structured: true,
    };
  }

  protected parseDecision(raw: string, input: ModelDecisionInput): ModelDecision {
    return this.parseJsonDecision(raw, input);
  }
}
