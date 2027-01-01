import { describe, expect, it } from "vitest";
import { openAndMigrate, ConnectorRepository, ConnectorSyncStateRepository } from "@co-think/storage";
import { ConnectorLifecycle, ConnectorService, type ContentPurger, type SourceRevoker } from "@co-think/connectors";

const NOW = "2026-11-15T12:00:00.000Z";

function revoker(log: string[] = []): SourceRevoker {
  return { revoke: (sourceId: string) => void log.push(`revoke:${sourceId}`) };
}

function purger(count: number, log: string[] = []): ContentPurger {
  return { purge: (sourceId: string) => { log.push(`purge:${sourceId}`); return count; } };
}

function setup(revoke?: SourceRevoker, purge?: ContentPurger) {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ConnectorRepository(db);
  const syncStates = new ConnectorSyncStateRepository(db);
  const service = new ConnectorService({ repository, syncStates, sourceRevoker: revoke ?? null, contentPurger: purge ?? null });
  return { db, repository, syncStates, service };
}

describe("disconnect lifecycle", () => {
  it("revokes grants immediately on either choice", () => {
    const { service } = setup(revoker(), purger(3));
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Calendar", now: NOW });
    const result = service.lifecycle.disconnect(account.id, "retain-per-consent", NOW);
    expect(result.revokedGrants).toBe(true);
    expect(result.account?.status).toBe("disconnected");
    expect(result.account?.scopes).toEqual([]);
  });

  it("purge removes indexed content through the ports", () => {
    const log: string[] = [];
    const { service } = setup(revoker(log), purger(7, log));
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Calendar", now: NOW });
    const result = service.lifecycle.disconnect(account.id, "purge", NOW);
    expect(result.purgedItems).toBe(7);
    expect(result.revokedSource).toBe(true);
    expect(log.some((entry) => entry.startsWith(`purge:connector:calendar.ics:${account.id}`))).toBe(true);
  });

  it("retain-per-consent keeps content and sync memory under consent rules", () => {
    const log: string[] = [];
    const { service, syncStates } = setup(revoker(log), purger(7, log));
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Calendar", now: NOW });
    syncStates.ensure(account.id, NOW);
    const result = service.lifecycle.disconnect(account.id, "retain-per-consent", NOW);
    expect(result.purgedItems).toBe(0);
    expect(result.revokedSource).toBe(false);
    expect(log).toEqual([]);
    expect(syncStates.get(account.id)?.accountId).toBe(account.id);
  });

  it("reports a missing account without throwing", () => {
    const { service } = setup();
    const result = service.lifecycle.disconnect("nope", "purge", NOW);
    expect(result.account).toBeNull();
    expect(result.revokedGrants).toBe(false);
  });

  it("service.disconnect with purge also forgets sync state", () => {
    const { service, syncStates } = setup(revoker(), purger(0));
    const account = service.addAccount({ connectorId: "tasks.local", displayName: "Tasks", now: NOW });
    syncStates.ensure(account.id, NOW);
    expect(service.disconnect(account.id, "purge", NOW)).toBe(true);
    expect(syncStates.get(account.id)).toBeNull();
  });
});
