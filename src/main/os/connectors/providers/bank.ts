/**
 * SelfImpulse OS — connectors/providers/bank
 *
 * Bank adapter (provider 'bank') — READ-ONLY by construction. Sandbox:
 * `BankMockServer` with accounts_summary (masked account numbers, balances,
 * upcoming debits — enough for Home's money view, nothing more). Live mode
 * (env override `SELFIMPULSE_OS_BANK_MCP_URL`): the account aggregator's
 * read-only MCP endpoint. There is deliberately NO payment tool, NO
 * transfer tool, NO write scope: payments are irreversible external
 * effects and only ever happen behind an approved approval record in the
 * Home money tools — never through a connector. Derived data: balances
 * and summaries are derived indexes — every response carries
 * meta.derivedUntil = now + 30d and the adapter exposes derivedMarkers()
 * for the sweep (30-day cap, delete on disconnect).
 */

import type { Clock } from "@/main/os/kernel/clock";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** Bank scopes — read-only identity + balances, nothing else exists here. */
export const BANK_DEFAULT_SCOPES: readonly string[] = [
  "accounts:read",
  "balances:read",
  "transactions:read",
] as const;

/** Sandbox bank "server": read-only masked summary (no write tools). */
export class BankMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "bank",
      serverInfo: { name: "bank-mock", version: "2026.1" },
      clock: opts.clock,
      tools: this.tools(),
    });
  }

  async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    return await this.server.handle(method, params);
  }

  /** The only tool this provider serves (read-only by design). */
  private tools(): MockTool[] {
    return [
      {
        name: "accounts_summary",
        title: "Accounts summary (read-only)",
        description: "Masked accounts, balances and upcoming debits — read-only.",
        parameters: { type: "object", properties: {} },
        run: () => ({
          accounts: [
            {
              id: "acc_01",
              maskedNumber: "•••• 4821",
              type: "savings",
              balance: { currency: "INR", amount: 214_500 },
            },
            {
              id: "acc_02",
              maskedNumber: "•••• 9930",
              type: "current",
              balance: { currency: "INR", amount: 61_240 },
            },
          ],
          upcomingDebits: [
            { name: "Studio Mara retainer", dueOn: "2027-03-25", amount: { currency: "INR", amount: 48_000 } },
          ],
        }),
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface BankAdapterOpts {
  clock?: Clock;
}

/** The bank provider adapter — read-only by construction (file header). */
export class BankAdapter extends BaseProviderAdapter {
  readonly mockServer: BankMockServer;

  constructor(opts: BankAdapterOpts = {}) {
    const mockServer = new BankMockServer({ clock: opts.clock });
    super({
      provider: "bank",
      title: "Bank (read-only)",
      defaultScopes: BANK_DEFAULT_SCOPES,
      authorizeBaseUrl: null, // aggregator-linked, no direct OAuth entry point
      mcpUrlEnv: "SELFIMPULSE_OS_BANK_MCP_URL",
      mcpUrlDefault: "https://mcp.bank-aggregators.example/mcp",
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
