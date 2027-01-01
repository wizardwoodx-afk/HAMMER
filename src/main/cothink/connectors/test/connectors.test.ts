import { describe, expect, it } from "vitest";
import {
  openAndMigrate,
  ConnectorRepository,
  ConnectorSyncStateRepository,
} from "@co-think/storage";
import {
  CalendarIcsAdapter,
  ConnectorService,
  LocalTasksAdapter,
  FileChangesAdapter,
  parseIcs,
  parseIcsDate,
} from "@co-think/connectors";

const NOW = "2026-11-15T12:00:00.000Z";

function setup(options: { syncStates?: boolean } = {}) {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ConnectorRepository(db);
  const syncStates = options.syncStates === false ? null : new ConnectorSyncStateRepository(db);
  return {
    db,
    repository,
    syncStates,
    service: new ConnectorService({ repository, syncStates }),
  };
}

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:budget-review@example
SUMMARY:Budget review with finance
DESCRIPTION:Walk through the revised totals
DTSTART:20261116T090000Z
END:VEVENT
BEGIN:VEVENT
UID:old-event@example
SUMMARY:Old meeting
DTSTART:20261110T090000Z
END:VEVENT
END:VCALENDAR
`;

describe("calendar adapter", () => {
  it("parses ICS dates and events", () => {
    expect(parseIcsDate("20261116T090000Z")).toBe("2026-11-16T09:00:00.000Z");
    const events = parseIcs(ICS);
    expect(events).toHaveLength(2);
    expect(events[0]?.summary).toBe("Budget review with finance");
  });

  it("emits only events inside the 72-hour horizon", async () => {
    const adapter = new CalendarIcsAdapter();
    const account = {
      id: "conn-1",
      connectorId: "calendar.ics",
      displayName: "Work calendar",
      status: "connected" as const,
      scopes: ["calendar.read"],
      kind: "calendar" as const,
      lastSyncAt: null,
      lastError: null,
      createdAt: NOW,
      updatedAt: NOW,
      metadata: {},
    };
    const drafts = (await adapter.sync({ account, now: NOW, payload: ICS, consentScope: "/w", cursor: null, providerRevision: null })).drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.title).toBe("Budget review with finance");
    expect(drafts[0]?.provenance.kind).toBe("connector");
  });
});

describe("task and file adapters", () => {
  it("turns overdue tasks into deadline signals", async () => {
    const adapter = new LocalTasksAdapter();
    const drafts = (
      await adapter.sync({
        account: {
          id: "conn-2",
          connectorId: "tasks.local",
          displayName: "Tasks",
          status: "connected",
          scopes: ["tasks.read"],
          kind: "tasks",
          lastSyncAt: null,
          lastError: null,
          createdAt: NOW,
          updatedAt: NOW,
          metadata: {},
        },
        now: NOW,
        payload: JSON.stringify([
          { id: "t1", title: "Send budget", status: "open", dueAt: "2026-11-14T10:00:00.000Z" },
          { id: "t2", title: "Old finished", status: "done", dueAt: "2026-11-14T10:00:00.000Z" },
        ]),
        consentScope: "/w",
        cursor: null,
        providerRevision: null,
      })
    ).drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.kind).toBe("deadline-approaching");
    expect(drafts[0]?.title).toContain("Overdue");
  });

  it("turns file changes into sourced signals", async () => {
    const adapter = new FileChangesAdapter();
    const drafts = (
      await adapter.sync({
        account: {
          id: "conn-3",
          connectorId: "files.watch",
          displayName: "Notes",
          status: "connected",
          scopes: ["files.read"],
          kind: "files",
          lastSyncAt: null,
          lastError: null,
          createdAt: NOW,
          updatedAt: NOW,
          metadata: {},
        },
        now: NOW,
        payload: JSON.stringify([{ path: "/w/notes/budget.md", change: "modified" }]),
        consentScope: "/w",
        cursor: null,
        providerRevision: null,
      })
    ).drafts;
    expect(drafts[0]?.kind).toBe("file-changed");
    expect(drafts[0]?.provenance.uri).toBe("/w/notes/budget.md");
  });
});

describe("connector service", () => {
  it("requires a consent scope and marks syncs", async () => {
    const { service, repository } = setup();
    const account = service.addAccount({ connectorId: "calendar.ics", displayName: "Work", now: NOW });
    await expect(service.sync(account.id, ICS, "", NOW)).rejects.toThrow(/consent/i);
    const result = await service.sync(account.id, ICS, "/w", NOW);
    expect(result.signals).toHaveLength(1);
    expect(result.signals[0]?.consentScope).toBe("/w");
    expect(repository.get(account.id)?.lastSyncAt).toBe(NOW);
  });

  it("marks an account as errored when the payload is invalid", async () => {
    const { service, repository } = setup();
    const account = service.addAccount({ connectorId: "tasks.local", displayName: "Tasks", now: NOW });
    await expect(service.sync(account.id, "{not json", "/w", NOW)).rejects.toThrow();
    expect(repository.get(account.id)?.status).toBe("error");
  });
});
