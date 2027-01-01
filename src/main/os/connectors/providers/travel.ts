/**
 * SelfImpulse OS — connectors/providers/travel
 *
 * Travel adapter (provider 'travel') — the flight/hotel search surface.
 * Sandbox: `TravelMockServer` with search_flights + search_hotels returning
 * realistic priced options (the Kyoto spring window: fares ₹58k–₹72k for
 * the April window, dawn departures flagged so Home can filter them).
 * Live mode: the aggregator's MCP endpoint (simulated by default at
 * `https://mcp.travel-aggregators.example/mcp`, env override
 * `SELFIMPULSE_OS_TRAVEL_MCP_URL`). Locally simulated provider → no OAuth
 * URL. Booking tools deliberately do NOT exist here: booking is an
 * irreversible external effect and lives behind the approvals API, not
 * behind a connector tool. Every response carries meta.derivedUntil =
 * now + 30d.
 */

import type { Clock } from "@/main/os/kernel/clock";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** Travel scopes (search-level access only; no booking scope exists). */
export const TRAVEL_DEFAULT_SCOPES: readonly string[] = ["fares:read", "hotels:read"] as const;

/** The Kyoto spring fare band the mock serves (documented realism). */
export const KYOTO_SPRING_FARE_BAND = { min: 58_000, max: 72_000, currency: "INR" } as const;

/** Sandbox travel "server": priced flight + hotel options. */
export class TravelMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "travel",
      serverInfo: { name: "travel-mock", version: "2026.2" },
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
        name: "search_flights",
        title: "Search flights",
        description:
          "Priced flight options for a window. Kyoto spring fares run ₹58k–₹72k in the April window.",
        parameters: {
          type: "object",
          properties: {
            origin: { type: "string" },
            destination: { type: "string" },
            dateFrom: { type: "string" },
            dateTo: { type: "string" },
          },
          required: ["origin", "destination"],
        },
        run: (args) => ({
          origin: String(args.origin ?? ""),
          destination: String(args.destination ?? ""),
          options: [
            {
              id: "flt_01",
              carrier: "NH 842",
              depart: "2027-04-02T01:40:00.000Z",
              arrive: "2027-04-02T10:05:00.000Z",
              price: { currency: "INR", amount: 58_400 },
              notes: ["dawn departure (avoid if early departures are filtered)"],
            },
            {
              id: "flt_02",
              carrier: "JL 751",
              depart: "2027-04-02T11:15:00.000Z",
              arrive: "2027-04-02T20:30:00.000Z",
              price: { currency: "INR", amount: 64_900 },
              notes: ["daytime departure", "1 stop, NRT"],
            },
            {
              id: "flt_03",
              carrier: "AI 314",
              depart: "2027-04-02T22:05:00.000Z",
              arrive: "2027-04-03T09:40:00.000Z",
              price: { currency: "INR", amount: 71_800 },
              notes: ["red-eye arrival", "0 stop"],
            },
          ],
          fareBand: { currency: KYOTO_SPRING_FARE_BAND.currency, min: KYOTO_SPRING_FARE_BAND.min, max: KYOTO_SPRING_FARE_BAND.max },
        }),
      },
      {
        name: "search_hotels",
        title: "Search hotels",
        description: "Priced hotel options near a destination for a window.",
        parameters: {
          type: "object",
          properties: {
            destination: { type: "string" },
            checkIn: { type: "string" },
            checkOut: { type: "string" },
          },
          required: ["destination"],
        },
        run: (args) => ({
          destination: String(args.destination ?? ""),
          options: [
            {
              id: "htl_01",
              name: "Ryokan Gion (room, tatami)",
              perNight: { currency: "INR", amount: 14_800 },
              rating: 4.8,
              area: "Gion",
            },
            {
              id: "htl_02",
              name: "Kyoto Station Business Hotel",
              perNight: { currency: "INR", amount: 9_200 },
              rating: 4.2,
              area: "Shimogyo",
            },
            {
              id: "htl_03",
              name: "Arashiyama riverside inn",
              perNight: { currency: "INR", amount: 21_500 },
              rating: 4.9,
              area: "Arashiyama",
            },
          ],
        }),
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface TravelAdapterOpts {
  clock?: Clock;
}

/** The travel provider adapter (sandbox-capable; see file header). */
export class TravelAdapter extends BaseProviderAdapter {
  readonly mockServer: TravelMockServer;

  constructor(opts: TravelAdapterOpts = {}) {
    const mockServer = new TravelMockServer({ clock: opts.clock });
    super({
      provider: "travel",
      title: "Travel search",
      defaultScopes: TRAVEL_DEFAULT_SCOPES,
      authorizeBaseUrl: null, // locally simulated — no OAuth entry point
      mcpUrlEnv: "SELFIMPULSE_OS_TRAVEL_MCP_URL",
      mcpUrlDefault: "https://mcp.travel-aggregators.example/mcp",
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
