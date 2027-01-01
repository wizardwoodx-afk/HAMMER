/**
 * SelfImpulse OS — connectors/providers/microsoft
 *
 * Microsoft 365 adapter (provider 'microsoft'). Sandbox:
 * `MicrosoftMockServer` with outlook_mail_list (canned inbox threads) and
 * outlook_calendar_busy (busy blocks, no subjects — the metadata surface).
 * Live mode: Microsoft's MCP endpoint (2026 preview
 * `https://mcp.microsoft.com/mcp`, env override
 * `SELFIMPULSE_OS_MICROSOFT_MCP_URL`). Scopes are the Graph 2026 minimums
 * (offline_access for refresh-token rotation). Same as Google: an
 * AI-agent-flagged OAuth client, human-first-party consent, and every
 * response carries meta.derivedUntil = now + 30d.
 */

import type { Clock } from "@/main/os/kernel/clock";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** Microsoft Graph's 2026 minimum scopes for an agent client. */
export const MICROSOFT_DEFAULT_SCOPES: readonly string[] = [
  "Mail.Read",
  "Calendars.Read",
  "offline_access",
] as const;

/** Sandbox Microsoft "server": canned mail + busy calendar blocks. */
export class MicrosoftMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "microsoft",
      serverInfo: { name: "microsoft-365-mock", version: "2026.3" },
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
        name: "outlook_mail_list",
        title: "List Outlook mail",
        description: "Recent messages in the linked Outlook mailbox.",
        parameters: { type: "object", properties: { top: { type: "number" } } },
        run: () => ({
          messages: [
            {
              id: "AAMk1",
              subject: "Action needed: Q1 compliance attestation",
              from: "compliance@corp.example",
              snippet: "Please complete the Q1 attestation by the 24th — 15 minutes of forms.",
              received: "2027-03-11T07:55:00.000Z",
            },
            {
              id: "AAMk2",
              subject: "Re: contract redlines (v3)",
              from: "mara@studiomara.example",
              snippet: "Redlines attached. Two clauses need your sign-off before Friday.",
              received: "2027-03-10T15:22:00.000Z",
            },
          ],
        }),
      },
      {
        name: "outlook_calendar_busy",
        title: "Outlook busy blocks",
        description: "Busy blocks only — no subjects, no attendees (bridge metadata).",
        parameters: {
          type: "object",
          properties: { from: { type: "string" }, to: { type: "string" } },
          required: ["from", "to"],
        },
        run: () => ({
          busy: [
            { start: "2027-03-12T09:00:00.000Z", end: "2027-03-12T09:30:00.000Z" },
            { start: "2027-03-13T13:00:00.000Z", end: "2027-03-13T14:00:00.000Z" },
          ],
        }),
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface MicrosoftAdapterOpts {
  clock?: Clock;
}

/** The Microsoft 365 provider adapter (sandbox-capable; see file header). */
export class MicrosoftAdapter extends BaseProviderAdapter {
  readonly mockServer: MicrosoftMockServer;

  constructor(opts: MicrosoftAdapterOpts = {}) {
    const mockServer = new MicrosoftMockServer({ clock: opts.clock });
    super({
      provider: "microsoft",
      title: "Microsoft 365",
      defaultScopes: MICROSOFT_DEFAULT_SCOPES,
      authorizeBaseUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      mcpUrlEnv: "SELFIMPULSE_OS_MICROSOFT_MCP_URL",
      mcpUrlDefault: "https://mcp.microsoft.com/mcp",
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
