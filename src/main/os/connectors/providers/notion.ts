/**
 * SelfImpulse OS — connectors/providers/notion
 *
 * Notion adapter (provider 'notion'). Sandbox: `NotionMockServer` with
 * pages_search (realistic canned page hits). Live mode: Notion's MCP
 * endpoint (2026 preview `https://mcp.notion.com/mcp`, env override
 * `SELFIMPULSE_OS_NOTION_MCP_URL`). Scope: read-content only — the 2026
 * public integration minimum; writes stay behind the approvals API. Every
 * response carries meta.derivedUntil = now + 30d; derivedMarkers() feeds
 * the disconnect sweep.
 */

import type { Clock } from "@/main/os/kernel/clock";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** Notion's 2026 minimum scopes for an agent client (read only). */
export const NOTION_DEFAULT_SCOPES: readonly string[] = ["read_content", "read_user"] as const;

/** Sandbox Notion "server": canned page search results. */
export class NotionMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "notion",
      serverInfo: { name: "notion-mock", version: "2026.1" },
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
        name: "pages_search",
        title: "Search Notion pages",
        description: "Full-text search across the linked workspace's shared pages.",
        parameters: { type: "object", properties: { query: { type: "string" } } },
        run: () => ({
          results: [
            {
              id: "pg_71aa",
              title: "Kyoto 2027 — plan & bookings",
              url: "https://notion.example/kyoto-2027",
              snippet: "Window Apr 2–9. Ryokan shortlist in Gion; rail pass math in §3.",
            },
            {
              id: "pg_71ab",
              title: "Studio Mara — retainer notes",
              url: "https://notion.example/studio-mara",
              snippet: "Spring retainer scope + the 4-clause redline history.",
            },
          ],
        }),
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface NotionAdapterOpts {
  clock?: Clock;
}

/** The Notion provider adapter (sandbox-capable; see file header). */
export class NotionAdapter extends BaseProviderAdapter {
  readonly mockServer: NotionMockServer;

  constructor(opts: NotionAdapterOpts = {}) {
    const mockServer = new NotionMockServer({ clock: opts.clock });
    super({
      provider: "notion",
      title: "Notion",
      defaultScopes: NOTION_DEFAULT_SCOPES,
      authorizeBaseUrl: "https://api.notion.com/v1/oauth/authorize",
      mcpUrlEnv: "SELFIMPULSE_OS_NOTION_MCP_URL",
      mcpUrlDefault: "https://mcp.notion.com/mcp",
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
