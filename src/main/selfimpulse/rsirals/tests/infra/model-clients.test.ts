/** SSE parsing + provider client wire behavior with injected fetch. */
import { describe, expect, it } from 'vitest';
import { SseParser, parseSse, iterateSseData, assertOk } from '../../src/infra/model-clients/http.js';
import { RsiralsError } from '../../src/core/errors/index.js';
import { AnthropicClient } from '../../src/infra/model-clients/anthropic.js';
import { OpenAiStyleClient, MistralClient } from '../../src/infra/model-clients/openai.js';
import { GoogleClient } from '../../src/infra/model-clients/google.js';
import { FakeModelClient } from '../../src/infra/model-clients/fake.js';
import { LogprobClient } from '../../src/infra/model-clients/logprobs.js';
import type { ModelClientConfig } from '../../src/core/config/index.js';

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function cfg(provider: ModelClientConfig['provider'], model: string, apiKeyEnvVar = 'RSIRALS_TEST_KEY'): ModelClientConfig {
  return {
    id: `${provider}-client`,
    provider,
    model,
    temperature: 0.5,
    maxTokens: 1024,
    timeoutMs: 5000,
    maxRetries: 1,
    ratePerSecond: 100,
    rateBurst: 100,
    apiKeyEnvVar,
  };
}

describe('SseParser', () => {
  it('parses events, multi-line data, comments and CR-LF', () => {
    const events = parseSse('event: message_start\r\ndata: {"a":1}\r\n\r\n: keep-alive comment\n\ndata: line1\ndata: line2\n\n');
    expect(events.length).toBe(2);
    expect(events[0]).toEqual({ event: 'message_start', data: '{"a":1}' });
    expect(events[1]).toEqual({ event: 'message', data: 'line1\nline2' });
  });

  it('handles chunk boundaries mid-event and flush at end', () => {
    const p = new SseParser();
    expect(p.push('data: {"par')).toEqual([]);
    const evts = p.push('tial":true}\n\n');
    expect(evts).toEqual([{ event: 'message', data: '{"partial":true}' }]);
    expect(p.push('data: tail')).toEqual([]);
    expect(p.end()).toEqual([{ event: 'message', data: 'tail' }]);
    expect(p.end()).toEqual([]);
  });

  it('iterateSseData yields data payloads from a byte stream', async () => {
    const out: string[] = [];
    for await (const ev of iterateSseData(sseStream(['data: a\n\n', 'data: b\n\ndata: c\n\n']))) {
      out.push(ev.data);
    }
    expect(out).toEqual(['a', 'b', 'c']);
  });

  it('assertOk maps HTTP errors to typed ModelClientError', async () => {
    const res = jsonRes({ error: { message: 'overloaded', code: 'overloaded_error' } }, 529);
    const err = await assertOk(res, 'anthropic').then(
      () => null,
      (e) => e,
    );
    expect(err instanceof RsiralsError).toBe(true);
    expect(err?.name).toBe('ModelClientError');
    expect(err?.status).toBe(529);
    expect(err?.providerCode).toBe('overloaded_error');
    expect(err?.retryable).toBe(true);
  });
});

describe('AnthropicClient', () => {
  it('formats Messages API requests and parses tool_use blocks', async () => {
    process.env.RSIRALS_TEST_KEY = 'k-test';
    let captured: { url: string; headers: Record<string, string>; body: string } | null = null;
    const client = new AnthropicClient({
      config: cfg('anthropic', 'claude-sonnet-4-5'),
      fetchFn: async (url, init) => {
        captured = { url: String(url), headers: init?.headers as Record<string, string>, body: String(init?.body) };
        return jsonRes({
          content: [
            { type: 'text', text: 'Thinking…' },
            { type: 'tool_use', id: 'tu1', name: 'fs.read_file', input: { path: 'a.txt' } },
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 100, output_tokens: 42, cache_read_input_tokens: 10 },
          model: 'claude-sonnet-4-5',
        });
      },
    });
    const res = await client.complete(
      [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'Read the file.' },
        { role: 'assistant', content: '', toolUses: [{ id: 'tu0', name: 't', arguments: {} }] },
        { role: 'tool', content: 'file body', toolCallId: 'tu0' },
      ],
      { tools: [{ name: 'fs.read_file', inputSchema: { type: 'object' } }] },
    );
    expect(captured!.url).toContain('/v1/messages');
    expect(captured!.headers['x-api-key']).toBe('k-test');
    const body = JSON.parse(captured!.body) as Record<string, unknown>;
    expect(body.system).toBe('Be terse.');
    expect(body.tools).toEqual([{ name: 'fs.read_file', description: '', input_schema: { type: 'object' } }]);
    const messages = body.messages as Array<{ role: string; content: Array<{ type: string }> }>;
    // tool_result rides in a user message
    expect(messages.at(-1)!.role).toBe('user');
    expect(messages.at(-1)!.content[0]!.type).toBe('tool_result');
    expect(res.stopReason).toBe('tool-use');
    expect(res.toolUses).toEqual([{ id: 'tu1', name: 'fs.read_file', arguments: { path: 'a.txt' } }]);
    expect(res.usage).toEqual({ inputTokens: 100, outputTokens: 42, cacheReadTokens: 10 });
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('streams text deltas via SSE', async () => {
    process.env.RSIRALS_TEST_KEY = 'k-test';
    const client = new AnthropicClient({
      config: cfg('anthropic', 'claude-sonnet-4-5'),
      fetchFn: async () =>
        new Response(
          sseStream([
            'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    });
    const deltas: string[] = [];
    let final: Awaited<ReturnType<FakeModelClient['complete']>> | null = null;
    for await (const ev of client.stream([{ role: 'user', content: 'hi' }], undefined)) {
      if (ev.type === 'text') deltas.push(ev.text);
      else final = ev.reply as NonNullable<typeof final>;
    }
    expect(deltas).toEqual(['Hel', 'lo']);
    expect(final!.text).toBe('Hello');
    expect(final!.usage).toEqual({ inputTokens: 5, outputTokens: 2, cacheReadTokens: 0 });
  });
});

describe('OpenAiStyleClient + MistralClient', () => {
  it('formats chat-completions with tool_calls and parses them', async () => {
    process.env.RSIRALS_TEST_KEY = 'k-openai';
    let url = '';
    const client = new OpenAiStyleClient({
      config: cfg('openai', 'gpt-5'),
      fetchFn: async (u, init) => {
        url = String(u);
        void init;
        return jsonRes({
          choices: [
            {
              message: {
                content: 'Using tool',
                tool_calls: [{ id: 'c1', function: { name: 'exec.run', arguments: '{"command":"ls"}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        });
      },
    });
    const res = await client.complete([{ role: 'user', content: 'list files' }]);
    expect(url).toContain('/v1/chat/completions');
    expect(res.stopReason).toBe('tool-use');
    expect(res.toolUses).toEqual([{ id: 'c1', name: 'exec.run', arguments: { command: 'ls' } }]);
    expect(res.usage.inputTokens).toBe(11);
  });

  it('mistral targets api.mistral.ai with the same protocol', async () => {
    process.env.RSIRALS_TEST_KEY = 'k-mistral';
    let url = '';
    const client = new MistralClient({
      config: cfg('mistral', 'mistral-large-2411'),
      fetchFn: async (u) => {
        url = String(u);
        return jsonRes({ choices: [{ message: { content: 'Bonjour' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
      },
    });
    const res = await client.complete([{ role: 'user', content: 'salut' }]);
    expect(url).toContain('https://api.mistral.ai/v1/chat/completions');
    expect(res.text).toBe('Bonjour');
    expect(client.providerName).toBe('mistral');
  });
});

describe('GoogleClient', () => {
  it('formats generateContent with functionDeclarations + functionResponse', async () => {
    process.env.RSIRALS_TEST_KEY = 'k-google';
    let body = '';
    const client = new GoogleClient({
      config: cfg('google', 'gemini-2.5-pro'),
      fetchFn: async (_u, init) => {
        body = String(init?.body);
        return jsonRes({
          candidates: [
            {
              content: { parts: [{ text: 'Result' }, { functionCall: { name: 'text.tokens', args: { text: 'x' } } }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4 },
          modelVersion: 'gemini-2.5-pro',
        });
      },
    });
    const res = await client.complete(
      [
        { role: 'user', content: 'go' },
        { role: 'tool', content: '{"tokens":1}', toolCallId: 'call-x' },
      ],
      { tools: [{ name: 'text.tokens', inputSchema: { type: 'object' } }] },
    );
    const parsed = JSON.parse(body) as { systemInstruction?: unknown; tools?: Array<{ functionDeclarations: unknown[] }> };
    expect(parsed.tools?.[0]?.functionDeclarations).toBeDefined();
    expect(res.toolUses[0]).toMatchObject({ name: 'text.tokens', arguments: { text: 'x' } });
    expect(res.stopReason).toBe('end-turn');
    expect(res.usage.inputTokens).toBe(9);
  });
});

describe('FakeModelClient + LogprobClient', () => {
  it('scripted matching beats echo fallback; records calls', async () => {
    const fake = new FakeModelClient({
      scripts: [{ match: 'reflect', text: 'REFLECTION OUTPUT', usage: { inputTokens: 10, outputTokens: 3 } }],
      seed: 1,
    });
    const r1 = await fake.complete([{ role: 'user', content: 'please reflect on this' }]);
    expect(r1.text).toBe('REFLECTION OUTPUT');
    expect(r1.usage).toEqual({ inputTokens: 10, outputTokens: 3, cacheReadTokens: 0 });
    const r2 = await fake.complete([{ role: 'user', content: 'unrelated' }]);
    expect(r2.text).toContain('echo: unrelated');
    expect(fake.callCount()).toBe(2);
    expect(fake.recordedCalls()[0]!.text).toBe('REFLECTION OUTPUT');
  });

  it('synthesizes deterministic logprobs', async () => {
    const fake = new FakeModelClient({ seed: 9 });
    const a = fake.synthesizeLogprobs('alpha beta gamma', 2);
    const b = new FakeModelClient({ seed: 9 }).synthesizeLogprobs('alpha beta gamma', 2);
    expect(a.map((t) => t.logprob)).toEqual(b.map((t) => t.logprob));
    expect(a[0]!.topAlternatives.length).toBe(1);
    expect(a[0]!.logprob).toBeLessThan(0);
    const wrapped = new LogprobClient(fake, 3);
    const { reply, logprobs } = await wrapped.completeWithLogprobs({ messages: [{ role: 'user', content: 'x' }] });
    expect(reply.text.length).toBeGreaterThan(0);
    expect(logprobs.length).toBeGreaterThan(0);
    expect(LogprobClient.meanLogprob(logprobs)).toBeLessThanOrEqual(0);
  });
});
