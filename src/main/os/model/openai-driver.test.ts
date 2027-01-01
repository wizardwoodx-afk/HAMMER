/**
 * OpenAiCompatibleDriver suite — NO network: the transport is injected as
 * a mock returning real Response objects (string bodies and SSE streams).
 *
 * Pins the wire mapping (system + history + tool results, tools[] in
 * OpenAI function format), tool_calls parsing (incl. malformed-args drop
 * + note), the retry policy (429/network retry with backoff, non-retryable
 * 400), the availability/breaker gates, and SSE streaming incl. the
 * "server ignored the stream flag" fallback.
 */

import { describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleDriver } from "./openai-driver";
import type { FetchLike, OpenAiDriverOpts } from "./openai-driver";
import type { ModelRequest, ModelToolSpec } from "./types";

/* ------------------------------------------------------------------ */
/* Fixtures                                                             */
/* ------------------------------------------------------------------ */

const TOOLS: readonly ModelToolSpec[] = [
  {
    name: "journal_entry_write",
    description: "Write one journal entry",
    parameters: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
    },
  },
];

function makeRequest(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    space: "desk",
    system: "You are the Desk execution engine.",
    messages: [
      { role: "user", content: "Draft the invoice." },
      { role: "assistant", content: "On it." },
      { role: "tool", content: '{"draft":"inv-42"}', toolCallId: "call_1", toolName: "invoice_draft" },
      { role: "user", content: "Send it." },
    ],
    tools: [],
    turn: "fast",
    maxOutputChars: 2000,
    ...overrides,
  };
}

/** JSON Response helper (real Response object, zero network). */
function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A fetch mock carrying the full FetchLike signature (typed call tuples). */
function fetchMockFrom(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  return vi.fn(impl);
}

function makeDriver(fetchImpl: FetchLike, over: OpenAiDriverOpts = {}): OpenAiCompatibleDriver {
  return new OpenAiCompatibleDriver({
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test-1",
    fetchImpl,
    ...over,
  });
}

/** Body of the Nth captured fetch call, parsed. */
function capturedBody(
  fetchMock: { mock: { calls: unknown[][] } },
  index = 0
): Record<string, unknown> {
  const init = fetchMock.mock.calls[index][1] as RequestInit | undefined;
  return JSON.parse((init as RequestInit).body as string) as Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Wire mapping                                                         */
/* ------------------------------------------------------------------ */

describe("OpenAiCompatibleDriver wire mapping", () => {
  it("maps system + history + tool results and answers with a ModelResponse", async () => {
    const fetchMock = fetchMockFrom(async () => jsonResponse({ choices: [{ message: { content: "hi" } }] }));
    const driver = makeDriver(fetchMock);
    const result = await driver.complete(makeRequest());

    expect(result.text).toBe("hi");
    expect(result.toolCalls).toEqual([]);
    expect(result.provider).toBe("openai");
    expect(result.model).toBe("gpt-4o-mini-style");
    expect(result.degraded).toBe(false);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.costUnits).toBeGreaterThanOrEqual(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect((init as RequestInit).headers as Record<string, string>).toMatchObject({
      authorization: "Bearer sk-test-1",
    });
    const body = capturedBody(fetchMock);
    expect(body.model).toBe("gpt-4o-mini-style");
    expect(body.messages).toEqual([
      { role: "system", content: "You are the Desk execution engine." },
      { role: "user", content: "Draft the invoice." },
      { role: "assistant", content: "On it." },
      { role: "tool", content: '{"draft":"inv-42"}', tool_call_id: "call_1" },
      { role: "user", content: "Send it." },
    ]);
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    expect(body.stream).toBeUndefined();
  });

  it("sends tool specs as OpenAI function tools with tool_choice auto", async () => {
    const fetchMock = fetchMockFrom(async () => jsonResponse({ choices: [{ message: { content: "ok" } }] }));
    const driver = makeDriver(fetchMock);
    await driver.complete(makeRequest({ tools: TOOLS }));

    const body = capturedBody(fetchMock);
    expect(body.tools).toEqual([
      {
        type: "function",
        function: {
          name: "journal_entry_write",
          description: "Write one journal entry",
          parameters: TOOLS[0].parameters,
        },
      },
    ]);
    expect(body.tool_choice).toBe("auto");
  });

  it("parses tool_calls into ModelToolCall[] with parsed args", async () => {
    const fetchMock = fetchMockFrom(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call_9",
                  type: "function",
                  function: { name: "journal_entry_write", arguments: '{"title":"t"}' },
                },
              ],
            },
          },
        ],
      })
    );
    const driver = makeDriver(fetchMock);
    const result = await driver.complete(makeRequest({ tools: TOOLS }));
    expect(result.text).toBeNull();
    expect(result.toolCalls).toEqual([
      { id: "call_9", name: "journal_entry_write", args: { title: "t" } },
    ]);
    expect(result.costUnits).toBeGreaterThanOrEqual(1);
  });

  it("drops malformed tool-call arguments and notes it in the text", async () => {
    const fetchMock = fetchMockFrom(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: "I meant to call the tool but the wire broke.",
              tool_calls: [
                { id: "call_1", type: "function", function: { name: "bad_tool", arguments: "{not json" } },
              ],
            },
          },
        ],
      })
    );
    const driver = makeDriver(fetchMock);
    const result = await driver.complete(makeRequest());
    expect(result.toolCalls).toHaveLength(0);
    expect(result.text).toContain("bad_tool");
    expect(result.text).toContain("dropped tool call");
  });
});

/* ------------------------------------------------------------------ */
/* Retry policy + breaker                                              */
/* ------------------------------------------------------------------ */

describe("OpenAiCompatibleDriver resilience", () => {
  it("retries a 429 once with backoff and recovers", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = fetchMockFrom(async () => jsonResponse({ choices: [{ message: { content: "x" } }] }))
        .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
        .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "recovered" } }] }));
      const driver = makeDriver(fetchMock);
      const pending = driver.complete(makeRequest());
      const assertion = expect(pending).resolves.toMatchObject({ text: "recovered" });
      await vi.advanceTimersByTimeAsync(1_000);
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(driver.health().consecutiveFailures).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a network fault (fetch rejection) and recovers", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = fetchMockFrom(async () => jsonResponse({ choices: [{ message: { content: "x" } }] }))
        .mockRejectedValueOnce(new TypeError("fetch failed"))
        .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "back online" } }] }));
      const driver = makeDriver(fetchMock);
      const pending = driver.complete(makeRequest());
      const assertion = expect(pending).resolves.toMatchObject({ text: "back online" });
      await vi.advanceTimersByTimeAsync(1_000);
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails fast on a non-retryable 400 with exactly one attempt", async () => {
    const fetchMock = fetchMockFrom(async () => new Response("bad request", { status: 400 }));
    const driver = makeDriver(fetchMock);
    await expect(driver.complete(makeRequest())).rejects.toMatchObject({
      code: "model_unavailable",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is unavailable without a base URL and refuses without fetching", async () => {
    const fetchMock = fetchMockFrom(async () => jsonResponse({ choices: [{ message: { content: "x" } }] }));
    const driver = new OpenAiCompatibleDriver({ baseUrl: "", apiKey: "", fetchImpl: fetchMock });
    expect(driver.available()).toBe(false);
    await expect(driver.complete(makeRequest())).rejects.toMatchObject({ code: "model_unavailable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads SELFIMPULSE_OS_MODEL_URL/KEY when no explicit opts are given", () => {
    const prevUrl = process.env.SELFIMPULSE_OS_MODEL_URL;
    const prevKey = process.env.SELFIMPULSE_OS_MODEL_KEY;
    process.env.SELFIMPULSE_OS_MODEL_URL = "https://env.example.com/v1";
    process.env.SELFIMPULSE_OS_MODEL_KEY = "sk-env";
    try {
      const driver = new OpenAiCompatibleDriver();
      expect(driver.available()).toBe(true);
    } finally {
      if (prevUrl === undefined) delete process.env.SELFIMPULSE_OS_MODEL_URL;
      else process.env.SELFIMPULSE_OS_MODEL_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SELFIMPULSE_OS_MODEL_KEY;
      else process.env.SELFIMPULSE_OS_MODEL_KEY = prevKey;
    }
  });

  it("opens the breaker after three exhausted calls and recovers after the cooldown", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = fetchMockFrom(async () => new Response("boom", { status: 500 }));
      const driver = makeDriver(fetchMock);
      for (let i = 0; i < 3; i += 1) {
        const pending = driver.complete(makeRequest());
        const assertion = expect(pending).rejects.toMatchObject({ code: "model_unavailable" });
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.advanceTimersByTimeAsync(3_000);
        await assertion;
      }
      expect(driver.available()).toBe(false);
      const callsBefore = fetchMock.mock.calls.length;
      await expect(driver.complete(makeRequest())).rejects.toMatchObject({ code: "model_unavailable" });
      expect(fetchMock.mock.calls.length).toBe(callsBefore); // no fetch while open
      await vi.advanceTimersByTimeAsync(61_000);
      expect(driver.available()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Streaming                                                            */
/* ------------------------------------------------------------------ */

describe("OpenAiCompatibleDriver streaming", () => {
  it("parses an SSE fixture across chunk boundaries into deltas + full response", async () => {
    const encoder = new TextEncoder();
    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split mid-JSON to pin the line-buffering logic.
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"He'));
        controller.enqueue(
          encoder.encode(
            'l"}}]}\n\ndata: {"choices":[{"delta":{"content":"l"}}]}\n\ndata: {"choices":[{"delta":{"content":"o"}}]}\n\ndata: [DONE]\n\n'
          )
        );
        controller.close();
      },
    });
    const fetchMock = fetchMockFrom(
      async () => new Response(sseBody, { status: 200, headers: { "content-type": "text/event-stream" } })
    );
    const driver = makeDriver(fetchMock);
    const deltas: string[] = [];
    const result = await driver.stream(makeRequest(), (delta) => deltas.push(delta));

    expect(deltas).toEqual(["Hel", "l", "o"]);
    expect(result.text).toBe("Hello");
    expect(result.provider).toBe("openai");
    expect(result.model).toBe("gpt-4o-mini-style");
    expect(result.costUnits).toBeGreaterThanOrEqual(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = capturedBody(fetchMock);
    expect(body.stream).toBe(true);
  });

  it("accumulates streamed tool_call fragments into one parsed call", async () => {
    const lines = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_7","type":"function","function":{"name":"journal_entry_write","arguments":""}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"title\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"t\\"}"}}]}}]}',
      "data: [DONE]",
    ].join("\n\n");
    const fetchMock = fetchMockFrom(
      async () =>
        new Response(`${lines}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } })
    );
    const driver = makeDriver(fetchMock);
    const result = await driver.stream(makeRequest({ tools: TOOLS }), () => undefined);

    expect(result.toolCalls).toEqual([
      { id: "call_7", name: "journal_entry_write", args: { title: "t" } },
    ]);
    expect(result.text).toBeNull();
  });

  it("falls back to complete() when the server ignores the stream flag", async () => {
    const payload = { choices: [{ message: { content: "full answer" } }] };
    const fetchMock = fetchMockFrom(async () => jsonResponse(payload))
      .mockResolvedValueOnce(jsonResponse(payload)) // stream request, JSON answer
      .mockResolvedValueOnce(jsonResponse(payload)); // the fallback completion
    const driver = makeDriver(fetchMock);
    const deltas: string[] = [];
    const result = await driver.stream(makeRequest(), (delta) => deltas.push(delta));

    expect(result.text).toBe("full answer");
    expect(deltas).toEqual([]); // plain completion: no live deltas
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(capturedBody(fetchMock, 0).stream).toBe(true);
    expect(capturedBody(fetchMock, 1).stream).toBeUndefined();
  });
});
