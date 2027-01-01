/**
 * Google Gemini-style client: :generateContent + :streamGenerateContent?alt=sse,
 * x-goog-api-key auth, functionCall/functionResponse tool protocol.
 */
import type { CompletionOptions, ModelMessage } from '../../core/agent/ports.js';
import { assertOk, fetchWithTimeout, iterateSseData } from './http.js';
import { BaseProviderClient, type BaseClientOptions, type ProviderReply } from './base.js';

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

interface GPart {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GContent {
  role: 'user' | 'model';
  parts: GPart[];
}

export class GoogleClient extends BaseProviderClient {
  readonly providerName = 'google';

  constructor(opts: BaseClientOptions) {
    super(opts);
  }

  private toContents(messages: ModelMessage[]): { contents: GContent[]; system?: string } {
    let system: string | undefined;
    const contents: GContent[] = [];
    for (const m of messages) {
      if (m.role === 'system') {
        system = system ? `${system}\n\n${m.content}` : m.content;
        continue;
      }
      const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
      const parts: GPart[] = [];
      if (m.role === 'tool') {
        // Gemini tool results come back as user-role functionResponse parts
        parts.push({
          functionResponse: {
            name: (m as unknown as { toolName?: string }).toolName ?? 'tool',
            response: { result: m.content },
          },
        });
      } else if (m.role === 'assistant') {
        if (m.content) parts.push({ text: m.content });
        for (const tu of m.toolUses ?? []) {
          parts.push({ functionCall: { name: tu.name, args: tu.arguments } });
        }
      } else {
        parts.push({ text: m.content });
      }
      contents.push({ role, parts });
    }
    return { contents, system };
  }

  protected buildBody(messages: ModelMessage[], options: CompletionOptions | undefined): Record<string, unknown> {
    const s = this.sampling(options);
    const { contents, system } = this.toContents(messages);
    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: s.temperature,
        maxOutputTokens: s.maxTokens,
        ...(s.topP !== undefined ? { topP: s.topP } : {}),
        ...(s.stopSequences?.length ? { stopSequences: s.stopSequences } : {}),
      },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (options?.tools?.length) {
      body.tools = [
        {
          functionDeclarations: options.tools.map((t) => ({
            name: t.name,
            description: t.description ?? '',
            parameters: t.inputSchema,
          })),
        },
      ];
    }
    return body;
  }

  private static parseParts(
    parts: GPart[],
    finish: string,
    usage: { promptTokenCount?: number; candidatesTokenCount?: number },
    model: string,
  ): ProviderReply {
    let text = '';
    const toolUses: ProviderReply['toolUses'] = [];
    for (const p of parts ?? []) {
      if (p.text) text += p.text;
      if (p.functionCall) {
        toolUses.push({
          id: `call-${p.functionCall.name}-${toolUses.length}`,
          name: p.functionCall.name,
          arguments: p.functionCall.args ?? {},
        });
      }
    }
    const stopReason: ProviderReply['stopReason'] =
      finish === 'MAX_TOKENS' ? 'max-tokens' : finish === 'STOP' ? 'end-turn' : 'end-turn';
    return {
      text,
      toolUses,
      stopReason,
      usage: {
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: usage.candidatesTokenCount ?? 0,
        cacheReadTokens: 0,
      },
    };
  }

  protected async send(messages: ModelMessage[], options?: CompletionOptions): Promise<ProviderReply> {
    const s = this.sampling(options);
    const res = await fetchWithTimeout({
      url: `${BASE_URL}/models/${encodeURIComponent(s.model)}:generateContent`,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey() },
      body: JSON.stringify(this.buildBody(messages, options)),
      timeoutMs: this.config.timeoutMs,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    });
    await assertOk(res, 'google');
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: GPart[] }; finishReason?: string }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      modelVersion?: string;
    };
    const cand = data.candidates?.[0];
    return GoogleClient.parseParts(
      cand?.content?.parts ?? [],
      cand?.finishReason ?? 'STOP',
      data.usageMetadata ?? {},
      data.modelVersion ?? s.model,
    );
  }

  /** Streaming via alt=sse: each event is a GenerateContentResponse chunk. */
  async *stream(
    messages: ModelMessage[],
    options: CompletionOptions | undefined,
  ): AsyncGenerator<{ type: 'text'; text: string } | { type: 'final'; reply: ProviderReply }> {
    const s = this.sampling(options);
    const res = await fetchWithTimeout({
      url: `${BASE_URL}/models/${encodeURIComponent(s.model)}:streamGenerateContent?alt=sse`,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey() },
      body: JSON.stringify(this.buildBody(messages, options)),
      timeoutMs: this.config.timeoutMs,
      signal: options?.signal,
      fetchFn: this.fetchFn,
    });
    await assertOk(res, 'google');
    if (!res.body) return;
    let text = '';
    let finish = 'STOP';
    let usage: { promptTokenCount?: number; candidatesTokenCount?: number } = {};
    for await (const ev of iterateSseData(res.body, options?.signal)) {
      const data = JSON.parse(ev.data) as {
        candidates?: Array<{ content?: { parts?: GPart[] }; finishReason?: string }>;
        usageMetadata?: typeof usage;
      };
      for (const p of data.candidates?.[0]?.content?.parts ?? []) {
        if (p.text) {
          text += p.text;
          yield { type: 'text', text: p.text };
        }
      }
      if (data.candidates?.[0]?.finishReason) finish = data.candidates[0]!.finishReason!;
      if (data.usageMetadata) usage = data.usageMetadata;
    }
    yield { type: 'final', reply: GoogleClient.parseParts([{ text }], finish, usage, s.model) };
  }
}
