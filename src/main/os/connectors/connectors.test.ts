/**
 * SelfImpulse OS — connectors layer tests
 *
 * Covers the contract surface end to end against isolated `testStore`
 * spaces and a fixed clock (no filesystem traffic, deterministic stamps):
 *
 *   MCP wire: rpcRequest/isRpcError envelopes; InProcessTransport
 *   roundtrip against the Google mock (initialize handshake with tools +
 *   elicitation negotiation, tools/list = 5 tools, gmail_search = 3
 *   realistic threads with an exact derivedUntil stamp, calendar_freebusy
 *   = busy windows only); StreamableHttpTransport with an injected mock
 *   fetch (proper JSON-RPC body + headers, SSE parsing, session header
 *   capture + replay, JSON-RPC error surfacing, and the full HTTP
 *   elicitation roundtrip); elicitation over the in-proc transport through
 *   the ElicitationBridge (sealed approval-shaped notification, the
 *   user's answer returned to the server).
 *
 *   Vault: store/resolve/rotate/destroy roundtrip, sealed-at-rest check,
 *   the cross-space uniqueness rule (same provider+account on the OTHER
 *   space refuses with connector_scope; different accounts allowed), and
 *   destroy stamping derived markers with immediate expiry.
 *
 *   Sweep: disconnect removes tokens + connector-sourced memories
 *   (content-blind sourceRef match; user memories survive) + expires
 *   derived rows; sweepDerived enforces the 30-day cap on markers and
 *   memories.
 *
 *   Providers: registry completeness, travel's priced Kyoto-spring
 *   options, the bank's read-only surface, adapter derivedMarkers().
 */

import { afterAll, describe, expect, it } from "vitest";
import { fixedClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { newId } from "@/main/os/kernel/ids";
import type { MemoryRecord, NotificationRecord } from "@/main/os/schemas/shared";
import { closeAll, testStore } from "@/main/os/storage";
import type { SpaceStore } from "@/main/os/storage";
import { keyringFor } from "@/main/os/wall/keys";
import { connectorTable, type DerivedMarkerRow, type SecretRow } from "./internal";
import type { FetchResponseLike, FetchLike, McpServerChannel, McpServerHandler } from "./mcp/transport";
import {
  BankAdapter,
  DisconnectSweepImpl,
  ElicitationBridge,
  GoogleMockServer,
  GoogleWorkspaceAdapter,
  InProcessTransport,
  McpClient,
  PROVIDERS,
  StreamableHttpTransport,
  TravelAdapter,
  VaultTokenVault,
  isRpcError,
  rpcRequest,
  sweepDerived,
} from "./index";

const T0 = "2027-03-01T09:00:00.000Z";
const T0_PLUS_30D = "2027-03-31T09:00:00.000Z";
const SECRET = "connectors-test-root-secret";
const clock: Clock = fixedClock(T0);

afterAll(async () => {
  await closeAll();
});

/* ------------------------------------------------------------------ */
/* Mock-fetch helpers for the streamable HTTP transport (no network)   */
/* ------------------------------------------------------------------ */

interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function makeHeaders(values: Record<string, string>): { get(name: string): string | null } {
  return {
    get: (name: string) => values[name.toLowerCase()] ?? values[name] ?? null,
  };
}

/** One JSON response message (content-type application/json). */
function jsonMessage(message: unknown, headers: Record<string, string> = {}): FetchResponseLike {
  return {
    ok: true,
    status: 200,
    headers: makeHeaders(headers),
    text: async () => JSON.stringify(message),
  };
}

/** An SSE stream response carrying the given JSON-RPC messages. */
function sseStream(messages: unknown[], headers: Record<string, string> = {}): FetchResponseLike {
  const body = messages
    .map((message) => `event: message\r\ndata: ${JSON.stringify(message)}\r\n\r\n`)
    .join("");
  return {
    ok: true,
    status: 200,
    headers: makeHeaders(headers),
    text: async () => body,
  };
}

/** Recording wrapper around a mock fetch implementation. */
function recordingFetch(handler: FetchLike): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: { ...init.headers }, body: init.body });
    return await handler(url, init);
  };
  return { fetch, calls };
}

/* ------------------------------------------------------------------ */
/* MCP protocol envelope helpers                                      */
/* ------------------------------------------------------------------ */

describe("mcp protocol envelopes", () => {
  it("rpcRequest builds JSON-RPC 2.0 requests (params omitted when empty)", () => {
    const withParams = rpcRequest(7, "tools/call", { name: "gmail_search" });
    expect(withParams).toEqual({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "gmail_search" },
    });
    const empty = rpcRequest(1, "tools/list");
    expect(empty).toEqual({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(empty.params).toBeUndefined();
  });

  it("isRpcError recognizes failure envelopes and nothing else", () => {
    expect(
      isRpcError({ jsonrpc: "2.0", id: 2, error: { code: -32601, message: "method not found" } })
    ).toBe(true);
    expect(isRpcError({ jsonrpc: "2.0", id: 2, result: { tools: [] } })).toBe(false);
    expect(isRpcError({ jsonrpc: "2.0", id: 2, error: { code: "nope", message: 1 } })).toBe(false);
    expect(isRpcError(null)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* InProcessTransport roundtrip against the Google mock                */
/* ------------------------------------------------------------------ */

describe("McpClient over InProcessTransport (google mock)", () => {
  it("initialize negotiates tools + elicitation and echoes the protocol version", async () => {
    const transport = new InProcessTransport(new GoogleMockServer({ clock }));
    const client = new McpClient(transport);
    const init = await client.initialize();
    expect(init.protocolVersion).toBe("2026-07-28");
    expect(init.capabilities.tools).toBeDefined();
    expect(init.capabilities.elicitation).toBeDefined();
    expect(init.serverInfo.name).toBe("google-workspace-mock");
    client.close();
  });

  it("tools/list reports exactly the five sandbox tools", async () => {
    const transport = new InProcessTransport(new GoogleMockServer({ clock }));
    const client = new McpClient(transport);
    const tools = await client.listTools();
    expect(tools.map((tool) => tool.remoteName)).toEqual([
      "gmail_search",
      "gmail_send",
      "calendar_events_list",
      "calendar_freebusy",
      "drive_files_list",
    ]);
    expect(tools[0].title).toBe("Search Gmail");
    expect(tools[0].parameters).toHaveProperty("properties");
    client.close();
  });

  it("gmail_search returns three realistic threads with an exact derivedUntil stamp", async () => {
    const transport = new InProcessTransport(new GoogleMockServer({ clock }));
    const client = new McpClient(transport);
    const result = (await client.callTool("gmail_search", { query: "invoice" })) as {
      threads: { id: string; subject: string }[];
      meta: { provider: string; derivedUntil: string };
    };
    expect(result.threads).toHaveLength(3);
    expect(result.threads[0].subject).toContain("Dentist");
    // Google's derived-data rule baked in: now + 30 days, exactly.
    expect(result.meta.provider).toBe("google");
    expect(result.meta.derivedUntil).toBe(T0_PLUS_30D);
    client.close();
  });

  it("gmail_send records the intent and stays queued:false (approval upstream)", async () => {
    const mock = new GoogleMockServer({ clock });
    const client = new McpClient(new InProcessTransport(mock));
    const result = (await client.callTool("gmail_send", {
      to: "accounts@studiomara.example",
      subject: "Payment date",
      body: "Hi — paying the INV-2041 balance on Friday.",
    })) as { sentId: string; queued: boolean; note: string };
    expect(result.queued).toBe(false);
    expect(mock.sendIntents).toHaveLength(1);
    expect(mock.sendIntents[0].to).toBe("accounts@studiomara.example");
    client.close();
  });

  it("calendar_freebusy answers busy windows ONLY (no titles anywhere)", async () => {
    const client = new McpClient(new InProcessTransport(new GoogleMockServer({ clock })));
    const result = (await client.callTool("calendar_freebusy", {
      timeMin: T0,
      timeMax: "2027-05-01T00:00:00.000Z",
    })) as { busy: { start: string; end: string }[]; meta: { derivedUntil: string } };
    expect(result.busy).toHaveLength(3);
    for (const window of result.busy) {
      expect(typeof window.start).toBe("string");
      expect(typeof window.end).toBe("string");
    }
    const json = JSON.stringify(result);
    expect(json).not.toContain("Dentist");
    expect(json).not.toContain("title");
    client.close();
  });
});

/* ------------------------------------------------------------------ */
/* StreamableHttpTransport with an injected mock fetch                */
/* ------------------------------------------------------------------ */

describe("StreamableHttpTransport (mock fetch, no network)", () => {
  it("posts a proper JSON-RPC body with the right headers and parses a JSON response", async () => {
    const { fetch, calls } = recordingFetch(async () =>
      jsonMessage({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "gmail_search" }] } })
    );
    const transport = new StreamableHttpTransport({
      url: "https://mcp.googleapis.com/mcp",
      headers: { authorization: "Bearer tok" },
      fetchImpl: fetch,
    });
    const response = await transport.send(rpcRequest(1, "tools/list"));
    expect(response).toMatchObject({ jsonrpc: "2.0", id: 1 });
    expect((response as { result: unknown }).result).toMatchObject({ tools: [{ name: "gmail_search" }] });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://mcp.googleapis.com/mcp");
    const body = JSON.parse(calls[0].body) as { jsonrpc: string; id: number; method: string };
    expect(body).toEqual({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(calls[0].headers["content-type"]).toBe("application/json");
    expect(calls[0].headers.accept).toBe("application/json, text/event-stream");
    expect(calls[0].headers.authorization).toBe("Bearer tok");
    transport.close();
  });

  it("parses SSE data lines into responses (notifications skipped)", async () => {
    const { fetch } = recordingFetch(async () =>
      sseStream([
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 42, result: { tools: [{ name: "calendar_freebusy" }] } },
      ])
    );
    const transport = new StreamableHttpTransport({
      url: "https://mcp.googleapis.com/mcp",
      headers: {},
      fetchImpl: fetch,
    });
    const response = await transport.send(rpcRequest(42, "tools/list"));
    expect((response as { result: unknown }).result).toMatchObject({
      tools: [{ name: "calendar_freebusy" }],
    });
    transport.close();
  });

  it("captures the session header and replays it on later requests", async () => {
    const { fetch, calls } = recordingFetch(async (_url, init) => {
      const request = JSON.parse(init.body) as { id: number };
      return jsonMessage(
        { jsonrpc: "2.0", id: request.id, result: { tools: [] } },
        { "mcp-session-id": "sess_1a2b" }
      );
    });
    const transport = new StreamableHttpTransport({
      url: "https://mcp.googleapis.com/mcp",
      headers: {},
      fetchImpl: fetch,
    });
    await transport.send(rpcRequest(1, "tools/list"));
    expect(transport.capturedSessionId()).toBe("sess_1a2b");
    expect(calls[0].headers["mcp-session-id"]).toBeUndefined();

    await transport.send(rpcRequest(2, "tools/list"));
    expect(calls[1].headers["mcp-session-id"]).toBe("sess_1a2b");
    transport.close();
  });

  it("surfaces JSON-RPC error envelopes as OsError('connector_disconnected')", async () => {
    const { fetch } = recordingFetch(async (_url, init) => {
      const request = JSON.parse(init.body) as { id: number };
      return jsonMessage({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32601, message: "method not found" },
      });
    });
    const transport = new StreamableHttpTransport({
      url: "https://mcp.googleapis.com/mcp",
      headers: {},
      fetchImpl: fetch,
    });
    const client = new McpClient(transport);
    await expect(client.call("tools/call", { name: "nope" })).rejects.toMatchObject({
      code: "connector_disconnected",
    });
    transport.close();
  });

  it("answers a mid-stream elicitation request over HTTP and returns the tool result", async () => {
    const { fetch, calls } = recordingFetch(async (_url, init) => {
      const body = JSON.parse(init.body) as { id: number; method?: string };
      if (body.method === "tools/call") {
        // The server pauses the tool call with an elicitation request.
        return sseStream([
          {
            jsonrpc: "2.0",
            id: 901,
            method: "elicitation/create",
            params: { message: "Seat preference?", requestedSchema: { type: "object" } },
          },
        ]);
      }
      // The answer POST gets the (now unblocked) tool result.
      return sseStream([
        { jsonrpc: "2.0", id: 1, result: { content: [], structuredContent: { booked: true } } },
      ]);
    });
    const transport = new StreamableHttpTransport({
      url: "https://mcp.googleapis.com/mcp",
      headers: {},
      fetchImpl: fetch,
    });
    transport.onServerRequest(async () => ({ action: "accept", content: { seat: "window" } }));
    const response = await transport.send(rpcRequest(1, "tools/call", { name: "trip_book" }));
    expect((response as { result: unknown }).result).toMatchObject({
      structuredContent: { booked: true },
    });

    // The elicitation answer went back as a JSON-RPC response envelope.
    expect(calls).toHaveLength(2);
    const answerBody = JSON.parse(calls[1].body) as {
      jsonrpc: string;
      id: number;
      result: unknown;
    };
    expect(answerBody).toEqual({
      jsonrpc: "2.0",
      id: 901,
      result: { action: "accept", content: { seat: "window" } },
    });
    transport.close();
  });
});

/* ------------------------------------------------------------------ */
/* Elicitation over the in-proc transport, via the ElicitationBridge   */
/* ------------------------------------------------------------------ */

/** A sandbox server whose tool needs the user's answer before proceeding. */
class SeatChoiceServer implements McpServerHandler {
  private channel: McpServerChannel | null = null;

  bind(channel: McpServerChannel): void {
    this.channel = channel;
  }

  async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === "initialize") {
      return {
        protocolVersion: "2026-07-28",
        capabilities: { tools: { listChanged: false }, elicitation: {} },
        serverInfo: { name: "travel-mock", version: "test" },
      };
    }
    if (method === "tools/list") {
      return {
        tools: [
          { name: "trip_seat", title: "Pick seat", description: "Pick a seat", inputSchema: {} },
        ],
      };
    }
    if (method === "tools/call" && params.name === "trip_seat") {
      const answer = await this.channel!.elicit({
        message: "Window or aisle?",
        requestedSchema: {
          type: "object",
          properties: { seat: { type: "string", enum: ["window", "aisle"] } },
        },
      });
      return { content: [], structuredContent: { booked: true, choice: answer } };
    }
    throw new Error(`unexpected method ${method}`);
  }
}

describe("elicitation: ElicitationBridge + McpClient.onElicitation", () => {
  it("queues a sealed approval-shaped notification and returns the user's answer to the server", async () => {
    const store = await testStore("home", { rootSecret: SECRET });
    const bridge = new ElicitationBridge({
      space: "home",
      userId: "usr_t",
      store,
      clock,
      rootSecret: SECRET,
      pollMs: 5,
    });
    const client = new McpClient(new InProcessTransport(new SeatChoiceServer()));
    client.onElicitation(async (req) => {
      const id = bridge.enqueue(req);
      // The approvals API answers a tick later — never the model.
      setTimeout(() => bridge.resolve(id, { action: "accept", content: { seat: "window" } }), 10);
      return await bridge.awaitAnswer(id, 2_000);
    });

    const result = (await client.callTool("trip_seat", {})) as {
      booked: boolean;
      choice: unknown;
    };
    expect(result.booked).toBe(true);
    expect(result.choice).toEqual({ action: "accept", content: { seat: "window" } });

    // The queued notification: kind 'system', content-blind title, sealed body.
    const notifications = await store.table<NotificationRecord>("notifications").all();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].kind).toBe("system");
    expect(notifications[0].titleBlind).toBe("A linked service needs your answer");
    expect(notifications[0].titleBlind).not.toContain("Window");
    const opened = keyringFor("home", SECRET).open(notifications[0].bodyEnc);
    const parsed = JSON.parse(opened) as { elicitationId: string; message: string; form: unknown };
    expect(parsed.message).toBe("Window or aisle?");
    expect(parsed.form).toHaveProperty("properties");
    client.close();
  });

  it("awaitAnswer times out with OsError('approval_expired') when nobody answers", async () => {
    const store = await testStore("home", { rootSecret: SECRET });
    const bridge = new ElicitationBridge({
      space: "home",
      userId: "usr_t",
      store,
      clock,
      rootSecret: SECRET,
      pollMs: 5,
    });
    const id = bridge.enqueue({ message: "Seat?", form: {} });
    await expect(bridge.awaitAnswer(id, 30)).rejects.toMatchObject({
      code: "approval_expired",
    });
  });
});

/* ------------------------------------------------------------------ */
/* The OAuth token vault                                              */
/* ------------------------------------------------------------------ */

describe("VaultTokenVault", () => {
  it("stores sealed, resolves, rotates and destroys a token", async () => {
    const home = await testStore("home", { rootSecret: SECRET });
    const desk = await testStore("desk", { rootSecret: SECRET });
    const vault = new VaultTokenVault("home", {
      store: home,
      clock,
      rootSecret: SECRET,
      openOther: async () => desk,
    });

    await vault.store("tok_1", "google-refresh-token-plaintext", {
      provider: "google",
      account: "me@gmail.example",
    });
    expect(await vault.resolve("tok_1")).toBe("google-refresh-token-plaintext");

    // Sealed at rest: the row never carries the plaintext.
    const row = await connectorTable<SecretRow>(home, "secrets").get("tok_1");
    expect(row).not.toBeNull();
    expect(row!.valueEnc).not.toContain("google-refresh-token-plaintext");
    expect(row!.space).toBe("home");

    await vault.rotate("tok_1", "rotated-refresh-token");
    expect(await vault.resolve("tok_1")).toBe("rotated-refresh-token");

    expect((await vault.handles()).map((h) => h.account)).toEqual(["me@gmail.example"]);

    await vault.destroy("tok_1");
    expect(await vault.resolve("tok_1")).toBeNull();
    expect(await vault.handles()).toHaveLength(0);
  });

  it("refuses to link one account to both spaces (connector_scope); different accounts pass", async () => {
    const home = await testStore("home", { rootSecret: SECRET });
    const desk = await testStore("desk", { rootSecret: SECRET });
    const homeVault = new VaultTokenVault("home", {
      store: home,
      clock,
      rootSecret: SECRET,
      openOther: async () => desk,
    });
    const deskVault = new VaultTokenVault("desk", {
      store: desk,
      clock,
      rootSecret: SECRET,
      openOther: async () => home,
    });

    await homeVault.store("tok_h", "home-token", { provider: "google", account: "me@gmail.example" });

    // Same provider + same account on the OTHER space: refused.
    await expect(
      deskVault.store("tok_d", "desk-token", { provider: "google", account: "me@gmail.example" })
    ).rejects.toMatchObject({ code: "connector_scope" });
    // Nothing leaked through on refusal:
    expect(await deskVault.resolve("tok_d")).toBeNull();

    // A genuinely different account of the same provider is allowed.
    await deskVault.store("tok_d2", "desk-token", { provider: "google", account: "work@corp.example" });
    expect(await deskVault.resolve("tok_d2")).toBe("desk-token");
  });

  it("destroy stamps derived markers with immediate expiry for the sweep", async () => {
    const home = await testStore("home", { rootSecret: SECRET });
    const desk = await testStore("desk", { rootSecret: SECRET });
    const vault = new VaultTokenVault("home", {
      store: home,
      clock,
      rootSecret: SECRET,
      openOther: async () => desk,
    });
    await vault.store("tok_g", "s", { provider: "google", account: "me@gmail.example" });
    await vault.destroy("tok_g");

    const markers = await connectorTable<DerivedMarkerRow>(home, "derived").all();
    expect(markers.length).toBeGreaterThanOrEqual(1);
    for (const marker of markers) {
      expect(marker.provider).toBe("google");
      expect(marker.space).toBe("home");
      expect(Date.parse(marker.expiresAt) <= Date.parse(T0)).toBe(true);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Disconnect sweep + the 30-day derived cap                           */
/* ------------------------------------------------------------------ */

/** Seed one memory row into a store. */
async function seedMemory(
  store: SpaceStore,
  ring: ReturnType<typeof keyringFor>,
  overrides: { sourceKind: MemoryRecord["sourceKind"]; sourceRef: string | null }
): Promise<MemoryRecord> {
  const record: MemoryRecord = {
    id: newId.memoryId(),
    userId: "usr_t",
    space: store.space,
    type: "moment",
    contentEnc: ring.seal("connector-derived detail"),
    summary: "connector-derived summary",
    embeddingEnc: ring.seal("[0.1, 0.2]"),
    sourceKind: overrides.sourceKind,
    sourceRef: overrides.sourceRef,
    sensitivity: "normal",
    confidence: 0.8,
    expiresAt: null,
    compartment: null,
    pinned: false,
    createdAt: T0,
    updatedAt: T0,
    deletedAt: null,
  };
  await store.table<MemoryRecord>("memories").put(record);
  return record;
}

describe("DisconnectSweepImpl + sweepDerived", () => {
  it("removes tokens, expires derived rows and hard-deletes connector memories (user memories survive)", async () => {
    const home = await testStore("home", { rootSecret: SECRET });
    const desk = await testStore("desk", { rootSecret: SECRET });
    const ring = keyringFor("home", SECRET);
    const vault = new VaultTokenVault("home", {
      store: home,
      clock,
      rootSecret: SECRET,
      openOther: async () => desk,
    });
    await vault.store("tok_g", "s", { provider: "google", account: "me@gmail.example" });

    const connectorMemory = await seedMemory(home, ring, {
      sourceKind: "connector",
      sourceRef: "google:eml_a91f",
    });
    const userMemory = await seedMemory(home, ring, { sourceKind: "user", sourceRef: null });

    const adapter = new GoogleWorkspaceAdapter({ clock });
    await adapter.connect({
      space: "home",
      tokenRef: "tok_g",
      scopes: [],
      resolveToken: async () => null,
    });

    const sweep = new DisconnectSweepImpl({
      vault,
      store: home,
      clock,
      providers: { google: adapter },
    });
    const counts = await sweep.for("google", "home");

    expect(counts.tokensRemoved).toBe(1);
    expect(counts.derivedExpired).toBeGreaterThanOrEqual(1);
    expect(await vault.resolve("tok_g")).toBeNull();

    const memories = await home.table<MemoryRecord>("memories").all();
    expect(memories.some((m) => m.id === connectorMemory.id)).toBe(false);
    expect(memories.some((m) => m.id === userMemory.id && m.sourceKind === "user")).toBe(true);

    // The sweep is space-scoped — the other space goes through its own layer.
    await expect(sweep.for("google", "desk")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("sweepDerived hard-deletes markers and memories past expiry (30-day cap)", async () => {
    const home = await testStore("home", { rootSecret: SECRET });
    const ring = keyringFor("home", SECRET);
    const derived = connectorTable<DerivedMarkerRow>(home, "derived");
    await derived.put({
      id: "dvm_stale",
      provider: "google",
      space: "home",
      expiresAt: "2027-02-27T09:00:00.000Z", // T0 - 2d
      scope: "all",
      note: "stale marker",
    });
    await derived.put({
      id: "dvm_live",
      provider: "google",
      space: "home",
      expiresAt: T0_PLUS_30D,
      scope: "memories",
      note: "live marker",
    });

    const staleMemory: MemoryRecord = {
      id: newId.memoryId(),
      userId: "usr_t",
      space: "home",
      type: "moment",
      contentEnc: ring.seal("derived detail"),
      summary: "derived summary",
      embeddingEnc: ring.seal("[0.1]"),
      sourceKind: "connector",
      sourceRef: "google:eml_b22c",
      sensitivity: "normal",
      confidence: 0.8,
      expiresAt: "2027-02-28T09:00:00.000Z", // past
      compartment: null,
      pinned: false,
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
    };
    const liveMemory: MemoryRecord = { ...staleMemory, id: newId.memoryId(), expiresAt: T0_PLUS_30D };
    await home.table<MemoryRecord>("memories").put(staleMemory);
    await home.table<MemoryRecord>("memories").put(liveMemory);

    const counts = await sweepDerived(home, clock);
    expect(counts.markersDeleted).toBe(1);
    expect(counts.memoriesDeleted).toBe(1);

    const markers = await derived.all();
    expect(markers.map((m) => m.id)).toEqual(["dvm_live"]);
    const memories = await home.table<MemoryRecord>("memories").all();
    expect(memories.map((m) => m.id)).toEqual([liveMemory.id]);
  });
});

/* ------------------------------------------------------------------ */
/* Provider registry + realism checks                                 */
/* ------------------------------------------------------------------ */

describe("providers registry + mock realism", () => {
  it("registers an adapter for every ConnectionProvider with google's 2026 scopes", () => {
    for (const provider of [
      "google",
      "microsoft",
      "slack",
      "github",
      "notion",
      "travel",
      "bank",
      "mail",
    ] as const) {
      expect(PROVIDERS[provider].provider).toBe(provider);
      expect(PROVIDERS[provider].sandboxCapable).toBe(true);
      expect(PROVIDERS[provider].defaultScopes.length).toBeGreaterThan(0);
    }
    expect(PROVIDERS.google.defaultScopes).toContain("gmail.readonly");
    expect(PROVIDERS.google.defaultScopes).toContain("calendar.events.readonly");
    expect(PROVIDERS.google.title).toBe("Google Workspace");
  });

  it("travel serves priced Kyoto-spring options inside the documented fare band", async () => {
    const adapter = new TravelAdapter({ clock });
    const session = await adapter.connect({
      space: "home",
      tokenRef: "tok_t",
      scopes: [],
      resolveToken: async () => null, // no token → sandbox mode
    });
    const flightsResult = (await session.call("tools/call", {
      name: "search_flights",
      arguments: { origin: "BLR", destination: "KIX" },
    })) as {
      structuredContent: {
        options: { price: { amount: number; currency: string } }[];
        fareBand: { min: number; max: number; currency: string };
        meta: { derivedUntil: string };
      };
    };
    const flights = flightsResult.structuredContent;
    expect(flights.options.length).toBeGreaterThanOrEqual(2);
    for (const option of flights.options) {
      expect(option.price.amount).toBeGreaterThan(0);
      expect(option.price.currency).toBe("INR");
    }
    expect(flights.fareBand).toEqual({ min: 58_000, max: 72_000, currency: "INR" });
    expect(flights.meta.derivedUntil).toBe(T0_PLUS_30D);

    const hotelsResult = (await session.call("tools/call", {
      name: "search_hotels",
      arguments: { destination: "Kyoto" },
    })) as {
      structuredContent: { options: { perNight: { amount: number } }[] };
    };
    const hotels = hotelsResult.structuredContent;
    expect(hotels.options.length).toBeGreaterThanOrEqual(2);
    expect(hotels.options.every((h) => h.perNight.amount > 0)).toBe(true);
    session.close();

    // The adapter recorded a 30-day derived marker for the served session.
    const markers = adapter.derivedMarkers("home");
    expect(markers).toHaveLength(1);
    expect(markers[0].expiresAt).toBe(T0_PLUS_30D);
    expect(markers[0].scope).toBe("all");
  });

  it("bank is read-only: one summary tool, no write tools anywhere", async () => {
    const adapter = new BankAdapter({ clock });
    const session = await adapter.connect({
      space: "home",
      tokenRef: "tok_b",
      scopes: [],
      resolveToken: async () => null,
    });
    const tools = await session.listTools();
    expect(tools.map((tool) => tool.remoteName)).toEqual(["accounts_summary"]);
    const summaryResult = (await session.call("tools/call", {
      name: "accounts_summary",
      arguments: {},
    })) as {
      structuredContent: {
        accounts: { maskedNumber: string; balance: { amount: number } }[];
      };
    };
    const summary = summaryResult.structuredContent;
    expect(summary.accounts).toHaveLength(2);
    expect(summary.accounts[0].maskedNumber.startsWith("••••")).toBe(true);
    expect(summary.accounts[0].balance.amount).toBeGreaterThan(0);
    session.close();
  });
});
