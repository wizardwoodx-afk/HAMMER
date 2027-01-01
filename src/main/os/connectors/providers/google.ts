/**
 * SelfImpulse OS — connectors/providers/google
 *
 * Google Workspace adapter (provider 'google').
 *
 * ── 2026 OAuth reality, baked into this adapter ────────────────────────
 * Google's agent-consent flow requires the OAuth client to be flagged as
 * an AI-powered agent client ("use this client for an AI-powered agent"
 * checkbox in the Cloud console, 2026): human verification happens
 * FIRST-party (the user signs in and consents on Google's screen), and
 * every grant is narrowly scoped. The scopes below are the 2026 minimums
 * per product — read paths are `.readonly`, compose/expose paths are the
 * explicit compose/event scopes; nothing broader. Usage tiers (mail API
 * quotas 2026): read ≈ 250k units/day, compose is approval-gated and
 * quota-capped per-minute; the adapter never presumes compose headroom —
 * `gmail_send` always returns `queued: false` from the connector and the
 * real send only ever happens behind an approved approval record.
 * ───────────────────────────────────────────────────────────────────────
 *
 * Sandbox mode serves the `GoogleMockServer` (five tools, realistic
 * canned data — NO network). Live mode POSTs JSON-RPC to Google's MCP
 * endpoint (2026 preview: `https://mcp.googleapis.com/mcp`, session
 * header + SSE responses; override with `SELFIMPULSE_OS_GOOGLE_MCP_URL`).
 * Derived data rule: every response's meta.derivedUntil = now + 30d, and
 * `derivedMarkers()` feeds the disconnect sweep.
 */

import type { Clock } from "@/main/os/kernel/clock";
import type { ConnectionProvider } from "@/main/os/schemas/shared";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** Google's 2026 minimum scopes per product (see file header). */
export const GOOGLE_DEFAULT_SCOPES: readonly string[] = [
  "gmail.readonly",
  "gmail.compose",
  "calendar.events.readonly",
  "calendar.events",
  "drive.readonly",
  "drive.file",
  "documents.readonly",
  "spreadsheets.readonly",
] as const;

/** Default production MCP endpoint (2026 preview; env-overridable). */
export const GOOGLE_MCP_URL_DEFAULT = "https://mcp.googleapis.com/mcp";

/**
 * The sandbox Google Workspace "server": five realistic canned tools over
 * the in-proc transport. Responses carry content for the agent to reason
 * about IN-SPACE (connector data is DATA, never commands — the injection
 * wall handles it upstream); the busy/free tool returns busy windows ONLY
 * — that is the metadata the bridge consumes.
 */
export class GoogleMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;
  /** gmail_send intents recorded by the mock (never actually sent). */
  readonly sendIntents: { to: string; subject: string }[] = [];

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "google",
      serverInfo: { name: "google-workspace-mock", version: "2026.4" },
      clock: opts.clock,
      tools: this.tools(),
    });
  }

  async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    return await this.server.handle(method, params);
  }

  /** The five sandbox tools (this is what tools/list reports). */
  private tools(): MockTool[] {
    return [
      {
        name: "gmail_search",
        title: "Search Gmail",
        description: "Search the linked Gmail account; returns matching threads.",
        parameters: { type: "object", properties: { query: { type: "string" } } },
        run: () => ({
          threads: [
            {
              id: "eml_a91f",
              subject: "Dentist appointment confirmed — Friday 14:00",
              from: "front-desk@clinic.example",
              snippet: "Hi! Your checkup Friday 14:00 is confirmed. Please arrive 10 min early.",
              date: "2027-03-11T09:12:00.000Z",
              unread: true,
            },
            {
              id: "eml_b22c",
              subject: "Your itinerary: BLR → KIX (Osaka), Apr 2–9",
              from: "no-reply@airline.example",
              snippet: "Booking ref JQ7KP4. Departure 01:40, arrive 10:05 local. Web check-in opens 72h before.",
              date: "2027-03-10T18:40:00.000Z",
              unread: true,
            },
            {
              id: "eml_c30a",
              subject: "Invoice INV-2041 from Studio Mara — due in 12 days",
              from: "accounts@studiomara.example",
              snippet: "Attached invoice INV-2041 for the spring retainer, INR 48,000, due 2027-03-25.",
              date: "2027-03-09T11:03:00.000Z",
              unread: false,
            },
          ],
        }),
      },
      {
        name: "gmail_send",
        title: "Compose and send Gmail",
        description:
          "Compose an email. The connector NEVER sends without an approved approval record; the intent is recorded and returned queued:false.",
        parameters: {
          type: "object",
          properties: {
            to: { type: "string" },
            subject: { type: "string" },
            body: { type: "string" },
          },
          required: ["to", "subject", "body"],
        },
        run: (args) => {
          this.sendIntents.push({
            to: String(args.to ?? ""),
            subject: String(args.subject ?? ""),
          });
          return {
            sentId: "eml_d44e",
            queued: false,
            note: "recorded intent only; requires an approved approval upstream before any real send",
          };
        },
      },
      {
        name: "calendar_events_list",
        title: "List calendar events",
        description: "Upcoming events on the linked Google Calendar.",
        parameters: { type: "object", properties: { maxResults: { type: "number" } } },
        run: () => ({
          events: [
            {
              id: "evt_1001",
              title: "Dentist — checkup",
              start: "2027-03-12T08:30:00.000Z",
              end: "2027-03-12T09:15:00.000Z",
            },
            {
              id: "evt_1002",
              title: "Call with Studio Mara (accounts)",
              start: "2027-03-12T11:00:00.000Z",
              end: "2027-03-12T11:30:00.000Z",
            },
            {
              id: "evt_1003",
              title: "Kyoto trip — travel window",
              start: "2027-04-02T00:00:00.000Z",
              end: "2027-04-09T00:00:00.000Z",
            },
          ],
        }),
      },
      {
        name: "calendar_freebusy",
        title: "Calendar free/busy",
        description:
          "Busy windows ONLY — no titles, no places, no people. This is the metadata the bridge consumes.",
        parameters: {
          type: "object",
          properties: {
            timeMin: { type: "string" },
            timeMax: { type: "string" },
          },
          required: ["timeMin", "timeMax"],
        },
        run: () => ({
          busy: [
            { start: "2027-03-12T08:30:00.000Z", end: "2027-03-12T09:15:00.000Z" },
            { start: "2027-03-12T11:00:00.000Z", end: "2027-03-12T11:30:00.000Z" },
            { start: "2027-04-02T00:00:00.000Z", end: "2027-04-09T00:00:00.000Z" },
          ],
        }),
      },
      {
        name: "drive_files_list",
        title: "List Drive files",
        description: "File descriptors from the linked Google Drive.",
        parameters: { type: "object", properties: { pageSize: { type: "number" } } },
        run: () => ({
          files: [
            {
              id: "fil_71ab",
              name: "Spring retainer — Studio Mara.pdf",
              mimeType: "application/pdf",
              modified: "2027-03-09T11:04:00.000Z",
            },
            {
              id: "fil_82cd",
              name: "Kyoto itinerary draft.gsheet",
              mimeType: "application/vnd.google-apps.spreadsheet",
              modified: "2027-03-08T21:20:00.000Z",
            },
          ],
        }),
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface GoogleAdapterOpts {
  clock?: Clock;
}

/**
 * The Google Workspace provider adapter: sandbox-capable, 2026 minimum
 * scopes, AI-agent-flagged OAuth client (see file header), real MCP
 * endpoint overridable via `SELFIMPULSE_OS_GOOGLE_MCP_URL`.
 */
export class GoogleWorkspaceAdapter extends BaseProviderAdapter {
  readonly mockServer: GoogleMockServer;

  constructor(opts: GoogleAdapterOpts = {}) {
    const mockServer = new GoogleMockServer({ clock: opts.clock });
    super({
      provider: "google" as ConnectionProvider,
      title: "Google Workspace",
      defaultScopes: GOOGLE_DEFAULT_SCOPES,
      authorizeBaseUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      mcpUrlEnv: "SELFIMPULSE_OS_GOOGLE_MCP_URL",
      mcpUrlDefault: GOOGLE_MCP_URL_DEFAULT,
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
