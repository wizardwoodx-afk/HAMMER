import { describe, expect, it } from "vitest";
import type { ConnectorAccount } from "@co-think/contracts";
import {
  fleetAttention,
  fleetHasProblems,
  fleetHealth,
  sinceLastSync,
  worstConnector,
  describePayload,
  inspectPayload,
  isImportable
} from "@co-think/connectors";

const NOW = "2026-11-15T12:00:00.000Z";
const DAY = 86_400_000;

function account(overrides: Partial<ConnectorAccount> = {}): ConnectorAccount {
  return {
    id: "conn-1",
    connectorId: "calendar.ics",
    displayName: "Calendar",
    status: "connected",
    scopes: ["calendar.read"],
    kind: "calendar",
    lastSyncAt: NOW,
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
    metadata: {},
    ...overrides
  };
}

describe("connector fleet health", () => {
  it("counts by status and kind", () => {
    const fleet = fleetHealth(
      [
        account({ id: "a", status: "connected" }),
        account({ id: "b", status: "connected", kind: "files", connectorId: "files.watch" }),
        account({ id: "c", status: "error" }),
        account({ id: "d", status: "disconnected" }),
        account({ id: "e", status: "needs-auth" })
      ],
      NOW
    );
    expect(fleet.total).toBe(5);
    expect(fleet.counts.connected).toBe(2);
    expect(fleet.counts.error).toBe(1);
    expect(fleet.counts.disconnected).toBe(1);
    expect(fleet.counts.needsAuth).toBe(1);
    expect(fleet.byKind.calendar).toBe(4);
    expect(fleet.byKind.files).toBe(1);
  });

  it("flags stale connections and computes healthy count", () => {
    const staleMs = 7 * DAY;
    const old = new Date(Date.parse(NOW) - 10 * DAY).toISOString();
    const fleet = fleetHealth(
      [
        account({ id: "fresh", lastSyncAt: NOW }),
        account({ id: "stale", lastSyncAt: old }),
        account({ id: "never", lastSyncAt: null })
      ],
      NOW,
      { staleAfterMs: staleMs }
    );
    expect(fleet.stale.map((a) => a.id)).toEqual(["stale"]);
    // fresh is healthy; never-synced is not counted stale (no lastSyncAt)
    expect(fleet.healthy).toBe(2);
  });

  it("orders attention error > auth > stale", () => {
    const old = new Date(Date.parse(NOW) - 30 * DAY).toISOString();
    const attention = fleetAttention(
      [
        account({ id: "stale", lastSyncAt: old }),
        account({ id: "auth", status: "needs-auth" }),
        account({ id: "err", status: "error", lastError: "boom" })
      ],
      NOW
    );
    expect(attention.map((a) => a.account.id)).toEqual(["err", "auth", "stale"]);
    expect(attention[0]!.reason).toBe("boom");
  });

  it("picks the worst connector and reports problems", () => {
    expect(worstConnector([account({ id: "ok" }), account({ id: "bad", status: "error" })], NOW)?.id).toBe("bad");
    expect(worstConnector([account({ id: "ok" })], NOW)).toBeNull();
    expect(fleetHasProblems([account({ id: "ok" })], NOW)).toBe(false);
    expect(fleetHasProblems([account({ id: "bad", status: "error" })], NOW)).toBe(true);
  });

  it("computes time since last sync", () => {
    const old = new Date(Date.parse(NOW) - 2 * DAY).toISOString();
    expect(sinceLastSync(account({ lastSyncAt: old }), NOW)).toBe(2 * DAY);
    expect(sinceLastSync(account({ lastSyncAt: null }), NOW)).toBeNull();
  });

  it("writes a summary line", () => {
    const empty = fleetHealth([], NOW);
    expect(empty.summary).toContain("No connectors");
    const summary = fleetHealth([account({ id: "a" }), account({ id: "b", status: "error" })], NOW).summary;
    expect(summary).toContain("1 connected");
    expect(summary).toContain("1 need attention");
  });
});

describe("connector payload inspection", () => {
  it("detects an empty payload", () => {
    const inspection = inspectPayload("   ");
    expect(inspection.format).toBe("empty");
    expect(inspection.records).toBe(0);
    expect(isImportable("   ")).toBe(false);
  });

  it("detects and counts ICS events", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:1",
      "SUMMARY:Standup",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:2",
      "SUMMARY:Review",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\n");
    const inspection = inspectPayload(ics);
    expect(inspection.format).toBe("ics");
    expect(inspection.records).toBe(2);
    expect(inspection.warnings).toHaveLength(0);
    expect(describePayload(inspection)).toContain("2 events");
    expect(isImportable(ics)).toBe(true);
  });

  it("detects a JSON array and counts records", () => {
    const json = JSON.stringify([{ title: "a" }, { title: "b" }, { title: "c" }]);
    const inspection = inspectPayload(json);
    expect(inspection.format).toBe("json");
    expect(inspection.records).toBe(3);
  });

  it("warns on malformed JSON instead of throwing", () => {
    const inspection = inspectPayload('{"broken": ');
    expect(inspection.format).toBe("json");
    expect(inspection.warnings.some((w) => w.includes("does not parse"))).toBe(true);
  });

  it("detects EML and markdown", () => {
    const eml = "From: a@example.com\nMIME-Version: 1.0\nContent-Type: text/plain\n\nhello";
    expect(inspectPayload(eml).format).toBe("eml");
    expect(inspectPayload("# Title\n\nbody").format).toBe("markdown");
  });

  it("flags an oversized payload as not importable", () => {
    const big = "x".repeat(100);
    const inspection = inspectPayload(big, { maxBytes: 10 });
    expect(inspection.oversized).toBe(true);
    expect(inspection.warnings.some((w) => w.includes("over the"))).toBe(true);
    expect(isImportable(big, { maxBytes: 10 })).toBe(false);
  });

  it("never parses an oversized JSON payload", () => {
    const big = JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ i })));
    const inspection = inspectPayload(big, { maxBytes: 10 });
    expect(inspection.format).toBe("json");
    expect(inspection.oversized).toBe(true);
    // Parsed, this array would report 40 records; oversized means no parsing.
    expect(inspection.records).toBe(0);
    expect(inspection.warnings.some((w) => w.includes("over the"))).toBe(true);
    expect(inspection.warnings.some((w) => w.includes("does not parse"))).toBe(false);
  });

  it("does not report malformed JSON as a parse problem when oversized", () => {
    const broken = '{"broken": '.padEnd(100, "x");
    const inspection = inspectPayload(broken, { maxBytes: 10 });
    expect(inspection.format).toBe("json");
    expect(inspection.oversized).toBe(true);
    expect(inspection.warnings.some((w) => w.includes("does not parse"))).toBe(false);
  });

  it("reports a byte-aware size in the description", () => {
    expect(describePayload(inspectPayload("hello"))).toContain("B");
    const kb = "y".repeat(2048);
    expect(describePayload(inspectPayload(kb))).toContain("KB");
  });
});