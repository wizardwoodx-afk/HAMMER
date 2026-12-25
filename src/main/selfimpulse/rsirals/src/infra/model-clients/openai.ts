/**
 * OpenAI-style chat-completions client (Bearer auth, tool_calls, SSE delta
 * streaming) and the Mistral client (OpenAI-compatible wire protocol,
 * EU-hosted, mistral-specific headers/defaults).
 */
import type { CompletionOptions, ModelMessage } from '../../core/agent/ports.js';
import { assertOk, fetchWithTimeout, iterateSseData } from './http.js';
import { BaseProviderClient, type BaseClientOptions, type ProviderReply } from './base.js';

interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

/** Shared implementation of the OpenAI chat-completions wire format. */
export class OpenAiStyleClient extends BaseProviderClient {
  override readonly providerName: string = 'openai';
  protected baseUrl = 'https://api.openai.com/v1';

  constructor(opts: BaseClientOptions, baseUrl?: string) {
    super(opts);
    if (baseUrl) this.baseUrl = baseUrl;
  }

  protected authHeaders(): Record<string, string> {
    return { authorization: `Bearer ${this.apiKey()}` };
  }

  protected toWireMessages(messages: ModelMessage[]): WireMessage[] {
    const wire: WireMessage[] = [];
    for (const m of messages) {
      if (m.role === 'assistant') {
        const msg: WireMessage = { role: 'assistant', content: m.content || null };
        if (m.toolUses?.length) {
          msg.tool_calls = m.toolUses.map((t) => ({
            id: t.id,
            type: 'function' as const,
            function: { name: t.name, arguments: JSON.stringify(t.arguments) },
          }));
        }
        wire.push(msg);
      } else if (m.role === 'tool') {
        wire.push({ role: 'tool', content: m.content, tool_call_id: m.toolCallId ?? '' });
      } else {
        wire.push({ role: m.role, content: m.content });
      }
    }
    return wire;
  }

  protected buildBody(messages: ModelMessage[], options: CompletionOptions | undefined): Record<string, unknown> {
    const s = this.sampling(options);
    const body: Record<string, unknown> = {
      model: s.model,
      messages: this.toWireMessages(messages),
      temperature: s.temperature,
      max_completion_tokens: s.maxTokens,
    };
    if (s.topP !== undefined) body.top_p = s.topP;
    if (s.stopSequences?.length) body.stop = s.stopSequences;
    if (options?.tools?.length) {
      body.tools = options.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description ?? '', parameters: t.inputSchema },
      }));
    }
    return body;
  }

  private static mapFinish(raw: string): ProviderReply['stopReason'] {
    if (raw === 'tool_calls') return 'tool-use';
    if (raw === 'length') return 'max-tokens';
    if (raw === 'stop') return 'end-turn';
    return 'end-turn';
  }

  private static parseMessage(data: {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
      finish_reason?: string;
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    model?: string;
  }): ProviderReply {
    const choice = data.choices?.[0];
    const msg = choice?.message;
    const toolUses: ProviderReply['toolUses'] = (msg?.tool_calls ?? []).map((t) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(t.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        args = {};
      }
      return { id: t.id, name: t.function.name, arguments: args };
    });
    return {
      text: msg?.content ?? '',
      toolUses,
      stopReason: OpenAiStyleClient.mapFinish(choice?.finish_reason ?? 'stop'),
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
        cacheReadTokens: 0,
      },
    };
  }

  protected async send(messages: ModelMessage[], options?: CompletionOptions): Promise<ProviderReply> {
    const res = await fetchWithTimeout({
      url: `${this.baseUrl}/chat/completions`,
      headers: { 'content-type': 'application/json', ...this.authHeaders() },
      body: JSON.stringify(this.buildBody(messages, options)),
      timeoutMs: this.config.timeoutMs,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    });
    await assertOk(res, this.providerName);
    const data = (await res.json()) as Parameters<typeof OpenAiStyleClient.parseMessage>[0];
    const reply = OpenAiStyleClient.parseMessage(data);
    return { ...reply, model: this.sampling(options).model };
  }

  /** Streaming: yields text deltas then the final assembled reply. */
  async *stream(
    messages: ModelMessage[],
    options: CompletionOptions | undefined,
  ): AsyncGenerator<{ type: 'text'; text: string } | { type: 'final'; reply: ProviderReply }> {
    const body = { ...this.buildBody(messages, options), stream: true };
    const res = await fetchWithTimeout({
      url: `${this.baseUrl}/chat/completions`,
      headers: { 'content-type': 'application/json', ...this.authHeaders() },
      body: JSON.stringify(body),
      timeoutMs: this.config.timeoutMs,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    });
    await assertOk(res, this.providerName);
    if (!res.body) return;
    let text = '';
    let finish = 'stop';
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    const toolCalls = new Map<number, { id: string; name: string; json: string }>();
    for await (const ev of iterateSseData(res.body, options?.signal)) {
      if (ev.data === '[DONE]') break;
      let data: {
        choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      } = {};
      data = JSON.parse(ev.data) as typeof data;
      const choice = data.choices?.[0];
      if (choice?.delta?.content) {
        text += choice.delta.content;
        yield { type: 'text', text: choice.delta.content };
      }
      for (const tc of choice?.delta?.tool_calls ?? []) {
        const cur = toolCalls.get(tc.index) ?? { id: '', name: '', json: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.json += tc.function.arguments;
        toolCalls.set(tc.index, cur);
      }
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (data.usage) {
        usage.inputTokens = data.usage.prompt_tokens ?? 0;
        usage.outputTokens = data.usage.completion_tokens ?? 0;
      }
    }
    const toolUses: ProviderReply['toolUses'] = [...toolCalls.values()].map((t) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(t.json || '{}') as Record<string, unknown>;
      } catch {
        args = {};
      }
      return { id: t.id, name: t.name, arguments: args };
    });
    yield {
      type: 'final',
      reply: {
        text,
        toolUses,
        stopReason: OpenAiStyleClient.mapFinish(finish),
        usage,
      },
    };
  }
}

/** Mistral client: OpenAI-compatible protocol, EU data residency. */
export class MistralClient extends OpenAiStyleClient {
  override readonly providerName = 'mistral';

  constructor(opts: BaseClientOptions) {
    super(opts, 'https://api.mistral.ai/v1');
  }

  protected override authHeaders(): Record<string, string> {
    return { authorization: `Bearer ${this.apiKey()}`, 'accept': 'application/json' };
  }
}
