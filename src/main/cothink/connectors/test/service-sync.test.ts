import { describe, expect, it } from "vitest";
import { openAndMigrate, ConnectorRepository, ConnectorSyncStateRepository } from "@co-think/storage";
import {
  ConnectorService,
  type ConnectorAdapter,
  type ConnectorSignalDraft,
  type ConnectorSyncInput,
  type ConnectorSyncOutput,
} from "@co-think/connectors";

const NOW = "2026-11-15T12:00:00.000Z";

/** A scripted adapter that can succeed, fail, or report a cursor. */
function scripted(behavior: "ok" | "fail" | "cursor"): ConnectorAdapter {
  return {
    connectorId: "calendar.ics",
    async sync(input: ConnectorSyncInput): Promise<ConnectorSyncOutput> {
      if (behavior === "fail") throw new Error("provider unreachable");
      const draft: ConnectorSignalDraft = {
        kind: "calendar-reminder",
        at: input.now,
        title: "Event",
        summary: "An event",
        dedupeKey: `evt-${behavior}`,
        provenance: { kind: "connector", id: input.account.id, label: "test", uri: null, observedAt: input.now },
      };
      return behavior === "cursor" ? { drafts: [draft], cursor: "cursor-7", providerRevision: "rev-2" } : { drafts: [draft] };
    },
  };
}

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ConnectorRepository(db);
  const syncStates = new ConnectorSyncStateRepository(db);
  const service = new ConnectorService({ repository, syncStates });
  return { db, repository, syncStates, service };
}

describe("service sync integration", () => {
  it("persists the adapter's cursor and provider revision on success", async () => {
    const { service, syncStates } = setup();
    service.register(scripted("cursor"));
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Cal", now: NOW });
    const result = await service.sync(account.id, "payload", "calendar.read", NOW);
    expect(result.backedOff).toBe(false);
    expect(result.drafts).toHaveLength(1);
    const state = syncStates.get(account.id);
    expect(state?.cursor).toBe("cursor-7");
    expect(state?.providerRevision).toBe("rev-2");
    expect(state?.lastSuccessAt).toBe(NOW);
  });

  it("hands the previous cursor to the adapter on the next sync", async () => {
    const { service } = setup();
    let seenCursor: string | null = "unset";
    const adapter = scripted("cursor");
    const wrapped: ConnectorAdapter = {
      connectorId: "calendar.ics",
      async sync(input) {
        seenCursor = input.cursor;
        return adapter.sync(input);
      },
    };
    service.register(wrapped);
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Cal", now: NOW });
    await service.sync(account.id, "payload", "calendar.read", NOW);
    expect(seenCursor).toBeNull();
    await service.sync(account.id, "payload", "calendar.read", NOW);
    expect(seenCursor).toBe("cursor-7");
  });

  it("a failing sync enters backoff and the next sync is skipped", async () => {
    const { service } = setup();
    service.register(scripted("fail"));
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Cal", now: NOW });
    await expect(service.sync(account.id, "payload", "calendar.read", NOW)).rejects.toThrow(/provider unreachable/);
    const result = await service.sync(account.id, "payload", "calendar.read", NOW);
    expect(result.backedOff).toBe(true);
    expect(result.drafts).toHaveLength(0);
    expect(result.retryAfterMs).toBeGreaterThan(0);
    expect(service.list().find((entry) => entry.id === account.id)?.status).toBe("error");
  });

  it("keeps a legacy cursor-less adapter working", async () => {
    const { service } = setup();
    service.register(scripted("ok"));
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Cal", now: NOW });
    const result = await service.sync(account.id, "payload", "calendar.read", NOW);
    expect(result.signals).toHaveLength(1);
    expect(result.signals[0]?.dedupeKey).toBe("evt-ok");
  });

  it("still refuses to sync a disconnected account", async () => {
    const { service } = setup();
    service.register(scripted("ok"));
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Cal", now: NOW });
    service.disconnect(account.id, "retain-per-consent", NOW);
    await expect(service.sync(account.id, "payload", "calendar.read", NOW)).rejects.toThrow(/Connect the account/);
  });
});
