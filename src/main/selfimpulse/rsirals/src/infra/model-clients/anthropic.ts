/**
 * Anthropic-style Messages API client (POST /v1/messages, x-api-key auth,
 * SSE streaming with content_block_delta / message_delta events).
 */
import type { CompletionOptions, ModelMessage } from '../../core/agent/ports.js';
import { assertOk, fetchWithTimeout, iterateSseData, SseParser } from './http.js';
import { BaseProviderClient, type BaseClientOptions, type ProviderReply } from './base.js';

const API_VERSION = '2023-06-01';
const BASE_URL = 'https://api.anthropic.com';

/** Wire message format. */
interface AnthropicBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
}

export class AnthropicClient extends BaseProviderClient {
  readonly providerName = 'anthropic';

  constructor(opts: BaseClientOptions) {
    super(opts);
  }

  protected buildBody(messages: ModelMessage[], options: CompletionOptions | undefined): Record<string, unknown> {
    const s = this.sampling(options);
    let system: string | undefined;
    const apiMessages: Array<{ role: 'user' | 'assistant'; content: AnthropicBlock[] }> = [];
    for (const m of messages) {
      if (m.role === 'system') {
        system = system ? `${system}\n\n${m.content}` : m.content;
        continue;
      }
      const blocks: AnthropicBlock[] = [];
      if (m.role === 'user') {
        blocks.push({ type: 'text', text: m.content });
      } else if (m.role === 'assistant') {
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tu of m.toolUses ?? []) {
          blocks.push({ type: 'tool_use', id: tu.id, name: tu.name, input: tu.arguments });
        }
      } else if (m.role === 'tool') {
        blocks.push({ type: 'tool_result', tool_use_id: m.toolCallId ?? '', content: m.content });
      }
      // tool_result blocks ride in a user message per the Messages API
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      const last = apiMessages[apiMessages.length - 1];
      if (last && last.role === role && role === 'user') {
        last.content.push(...blocks);
      } else {
        apiMessages.push({ role, content: blocks });
      }
    }
    const body: Record<string, unknown> = {
      model: s.model,
      max_tokens: s.maxTokens,
      temperature: s.temperature,
      messages: apiMessages,
    };
    if (system) body.system = system;
    if (s.topP !== undefined) body.top_p = s.topP;
    if (s.stopSequences?.length) body.stop_sequences = s.stopSequences;
    if (options?.tools?.length) {
      body.tools = options.tools.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        input_schema: t.inputSchema,
      }));
    }
    return body;
  }

  private static mapStopReason(raw: string): ProviderReply['stopReason'] {
    switch (raw) {
      case 'end_turn':
      case 'stop_sequence':
        return raw === 'end_turn' ? 'end-turn' : 'stop-sequence';
      case 'max_tokens':
        return 'max-tokens';
      case 'tool_use':
        return 'tool-use';
      default:
        return 'end-turn';
    }
  }

  protected async send(messages: ModelMessage[], options?: CompletionOptions): Promise<ProviderReply> {
    const res = await fetchWithTimeout({
      url: `${BASE_URL}/v1/messages`,
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey(),
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(this.buildBody(messages, options)),
      timeoutMs: this.config.timeoutMs,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    });
    await assertOk(res, 'anthropic');
    const data = (await res.json()) as {
      content: AnthropicBlock[];
      stop_reason: string;
      usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number };
      model: string;
    };
    let text = '';
    const toolUses: ProviderReply['toolUses'] = [];
    for (const block of data.content ?? []) {
      if (block.type === 'text') text += block.text ?? '';
      else if (block.type === 'tool_use') {
        toolUses.push({ id: block.id ?? '', name: block.name ?? '', arguments: block.input ?? {} });
      }
    }
    return {
      text,
      toolUses,
      stopReason: AnthropicClient.mapStopReason(data.stop_reason ?? 'end_turn'),
      usage: {
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
        cacheReadTokens: data.usage?.cache_read_input_tokens ?? 0,
      },
    };
  }

  /**
   * Streaming completion: yields text deltas; tool_use args stream as
   * partial JSON which we accumulate per block index. Returns the final
   * assembled ProviderReply at the end.
   */
  async *stream(
    messages: ModelMessage[],
    options: CompletionOptions | undefined,
  ): AsyncGenerator<{ type: 'text'; text: string } | { type: 'final'; reply: ProviderReply }> {
    const body = { ...this.buildBody(messages, options), stream: true };
    const res = await fetchWithTimeout({
      url: `${BASE_URL}/v1/messages`,
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey(),
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(body),
      timeoutMs: this.config.timeoutMs,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    });
    await assertOk(res, 'anthropic');
    if (!res.body) return;
    let text = '';
    let stopRaw = 'end_turn';
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    const toolArgs = new Map<number, { id: string; name: string; json: string }>();
    for await (const ev of iterateSseData(res.body, options?.signal)) {
      const data = JSON.parse(ev.data) as Record<string, unknown>;
      const type = data['type'] as string;
      if (type === 'message_start') {
        const msg = data['message'] as { usage?: { input_tokens?: number; cache_read_input_tokens?: number } } | undefined;
        usage.inputTokens = msg?.usage?.input_tokens ?? 0;
        usage.cacheReadTokens = msg?.usage?.cache_read_input_tokens ?? 0;
      } else if (type === 'content_block_delta') {
        const delta = data['delta'] as { type?: string; text?: string; partial_json?: string };
        if (delta?.type === 'text_delta' && delta.text) {
          text += delta.text;
          yield { type: 'text', text: delta.text };
        } else if (delta?.type === 'input_json_delta') {
          const idx = (data['index'] as number) ?? 0;
          const cur = toolArgs.get(idx) ?? { id: '', name: '', json: '' };
          cur.json += delta.partial_json ?? '';
          toolArgs.set(idx, cur);
        }
      } else if (type === 'content_block_start') {
        const block = data['content_block'] as { type?: string; id?: string; name?: string };
        const idx = (data['index'] as number) ?? 0;
        if (block?.type === 'tool_use') {
          toolArgs.set(idx, { id: block.id ?? '', name: block.name ?? '', json: '' });
        }
      } else if (type === 'message_delta') {
        const delta = data['delta'] as { stop_reason?: string } | undefined;
        const u = data['usage'] as { output_tokens?: number } | undefined;
        if (delta?.stop_reason) stopRaw = delta.stop_reason;
        usage.outputTokens = u?.output_tokens ?? usage.outputTokens;
      }
    }
    const toolUses: ProviderReply['toolUses'] = [];
    for (const [, t] of toolArgs) {
      let args: Record<string, unknown> = {};
      if (t.json) {
        try {
          args = JSON.parse(t.json) as Record<string, unknown>;
        } catch {
          args = {};
        }
      }
      toolUses.push({ id: t.id, name: t.name, arguments: args });
    }
    yield {
      type: 'final',
      reply: {
        text,
        toolUses,
        stopReason: AnthropicClient.mapStopReason(stopRaw),
        usage,
      },
    };
  }
}

/** Exposed for tests: incremental SSE tool-arg accumulation helper. */
export function accumulateToolArgsFromEvents(events: Array<{ data: string }>): ProviderReply['toolUses'] {
  const parser = new SseParser();
  const toolArgs = new Map<number, { id: string; name: string; json: string }>();
  let idxCounter = 0;
  for (const ev of events) {
    for (const e of parser.push(`event: x\ndata: ${ev.data}\n\n`)) {
      try {
        const data = JSON.parse(e.data) as Record<string, unknown>;
        const type = data['type'] as string;
        if (type === 'content_block_start') {
          const block = data['content_block'] as { id?: string; name?: string };
          toolArgs.set(idxCounter++, { id: block?.id ?? '', name: block?.name ?? '', json: '' });
        } else if (type === 'content_block_delta') {
          const delta = data['delta'] as { partial_json?: string };
          const cur = toolArgs.get(idxCounter - 1);
          if (cur && delta?.partial_json) cur.json += delta.partial_json;
        }
      } catch {
        /* ignore malformed test events */
      }
    }
  }
  const out: ProviderReply['toolUses'] = [];
  for (const [, t] of toolArgs) {
    let args: Record<string, unknown> = {};
    if (t.json) {
      try {
        args = JSON.parse(t.json) as Record<string, unknown>;
      } catch {
        args = {};
      }
    }
    out.push({ id: t.id, name: t.name, arguments: args });
  }
  return out;
}
