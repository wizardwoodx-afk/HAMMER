/**
 * SelfImpulse OS — connectors/providers/slack
 *
 * Slack adapter (provider 'slack'). Sandbox: `SlackMockServer` with
 * channels_list (realistic canned channels) and message_post (records the
 * intent, returns `queued: false` — the real post happens ONLY behind an
 * approved approval upstream, per product law #4). Live mode: Slack's MCP
 * endpoint (2026 preview `https://mcp.slack.com/mcp`, env override
 * `SELFIMPULSE_OS_SLACK_MCP_URL`). Scopes are the 2026 minimums: read +
 * write-in-channels only; no admin scopes, ever. Every response carries
 * meta.derivedUntil = now + 30d and the adapter exposes derivedMarkers().
 */

import type { Clock } from "@/main/os/kernel/clock";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** Slack's 2026 minimum scopes for an agent client. */
export const SLACK_DEFAULT_SCOPES: readonly string[] = [
  "channels:read",
  "chat:write",
  "users:read.email",
] as const;

/** Sandbox Slack "server": canned channels + intent-recording message_post. */
export class SlackMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;
  /** message_post intents recorded by the mock (never actually posted). */
  readonly postIntents: { channel: string; textLength: number }[] = [];

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "slack",
      serverInfo: { name: "slack-mock", version: "2026.2" },
      clock: opts.clock,
      tools: this.tools(),
    });
  }

  async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    return await this.server.handle(method, params);
  }

  private tools(): MockTool[] {
    return [
      {
        name: "channels_list",
        title: "List Slack channels",
        description: "Public channels the linked workspace membership can see.",
        parameters: { type: "object", properties: { limit: { type: "number" } } },
        run: () => ({
          channels: [
            { id: "C01", name: "general", members: 128, isPrivate: false },
            { id: "C02", name: "studio-mara", members: 6, isPrivate: false },
            { id: "C03", name: "release-train", members: 14, isPrivate: false },
          ],
        }),
      },
      {
        name: "message_post",
        title: "Post a Slack message",
        description:
          "Post one message to a channel. Intent is recorded only; a real post requires an approved approval upstream.",
        parameters: {
          type: "object",
          properties: { channel: { type: "string" }, text: { type: "string" } },
          required: ["channel", "text"],
        },
        run: (args) => {
          const text = String(args.text ?? "");
          this.postIntents.push({ channel: String(args.channel ?? ""), textLength: text.length });
          return {
            postedId: "msg_9c2f",
            queued: false,
            note: "recorded intent only; requires an approved approval upstream before any real post",
          };
        },
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface SlackAdapterOpts {
  clock?: Clock;
}

/** The Slack provider adapter (sandbox-capable; see file header). */
export class SlackAdapter extends BaseProviderAdapter {
  readonly mockServer: SlackMockServer;

  constructor(opts: SlackAdapterOpts = {}) {
    const mockServer = new SlackMockServer({ clock: opts.clock });
    super({
      provider: "slack",
      title: "Slack",
      defaultScopes: SLACK_DEFAULT_SCOPES,
      authorizeBaseUrl: "https://slack.com/oauth/v2/authorize",
      mcpUrlEnv: "SELFIMPULSE_OS_SLACK_MCP_URL",
      mcpUrlDefault: "https://mcp.slack.com/mcp",
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
