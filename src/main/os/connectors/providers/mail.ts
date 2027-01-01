/**
 * SelfImpulse OS — connectors/providers/mail
 *
 * Generic mail adapter (provider 'mail') — for plain IMAP/SMTP-style
 * accounts that have no vendor MCP endpoint of their own (the 'google' and
 * 'microsoft' providers cover those suites). Sandbox: `MailMockServer`
 * with mail_search (canned threads) and mail_send (records the intent,
 * returns queued:false — a real send requires an approved approval
 * upstream, per product law #4). Live mode: the mail bridge's MCP
 * endpoint (simulated by default at
 * `https://mcp.mail-bridge.example/mcp`, env override
 * `SELFIMPULSE_OS_MAIL_MCP_URL`). Every response carries
 * meta.derivedUntil = now + 30d.
 */

import type { Clock } from "@/main/os/kernel/clock";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** Generic mail scopes — read + compose only. */
export const MAIL_DEFAULT_SCOPES: readonly string[] = ["imap.read", "smtp.send"] as const;

/** Sandbox generic mail "server". */
export class MailMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;
  /** mail_send intents recorded by the mock (never actually sent). */
  readonly sendIntents: { to: string; subject: string }[] = [];

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "mail",
      serverInfo: { name: "mail-mock", version: "2026.1" },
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
        name: "mail_search",
        title: "Search mail",
        description: "Search the linked mailbox.",
        parameters: { type: "object", properties: { query: { type: "string" } } },
        run: () => ({
          threads: [
            {
              id: "mth_01",
              subject: "Water bill — March",
              from: "utilities@city.example",
              snippet: "Your March water bill is INR 612.",
              date: "2027-03-08T06:00:00.000Z",
              unread: false,
            },
            {
              id: "mth_02",
              subject: "Library hold ready",
              from: "notices@library.example",
              snippet: "The Miyazaki box set you requested is at the front desk until Friday.",
              date: "2027-03-09T10:30:00.000Z",
              unread: true,
            },
          ],
        }),
      },
      {
        name: "mail_send",
        title: "Compose and send mail",
        description:
          "Compose an email. Intent is recorded only; a real send requires an approved approval upstream.",
        parameters: {
          type: "object",
          properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } },
          required: ["to", "subject", "body"],
        },
        run: (args) => {
          this.sendIntents.push({ to: String(args.to ?? ""), subject: String(args.subject ?? "") });
          return {
            sentId: "mth_03",
            queued: false,
            note: "recorded intent only; requires an approved approval upstream before any real send",
          };
        },
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface MailAdapterOpts {
  clock?: Clock;
}

/** The generic mail provider adapter (sandbox-capable; see file header). */
export class MailAdapter extends BaseProviderAdapter {
  readonly mockServer: MailMockServer;

  constructor(opts: MailAdapterOpts = {}) {
    const mockServer = new MailMockServer({ clock: opts.clock });
    super({
      provider: "mail",
      title: "Mail (generic)",
      defaultScopes: MAIL_DEFAULT_SCOPES,
      authorizeBaseUrl: null, // locally simulated — no direct OAuth entry point
      mcpUrlEnv: "SELFIMPULSE_OS_MAIL_MCP_URL",
      mcpUrlDefault: "https://mcp.mail-bridge.example/mcp",
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
