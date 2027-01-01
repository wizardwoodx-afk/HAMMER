/**
 * SelfImpulse OS — bridge tests
 *
 * The bridge is plain code, so every product law here is testable without
 * any model: OFF by default (busyFree refuses with bad_request); fixed
 * ISO fields only (free-text windows refused); coarse half-day windows
 * with NO titles/places/people in the answer; audit rows on BOTH sides of
 * every call (content-blind); transfers preview the exact content
 * verbatim, approve writes into the TARGET space only (sealed with the
 * TARGET keyring), decline writes nothing anywhere; the crossing content
 * is sealed at rest in the account-level bridge pool.
 */

import { afterAll, describe, expect, it } from "vitest";
import { fixedClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { closeAll, testStore } from "@/main/os/storage";
import type { SpaceStore } from "@/main/os/storage";
import type { AuditEntry } from "@/main/os/schemas/shared";
import { BridgeImpl, bridgeTable } from "./busyfree";
import { resetBridgeForTests } from "./index";

const T0 = "2027-03-01T09:00:00.000Z";
const SECRET = "bridge-test-root-secret";
const clock: Clock = fixedClock(T0);
const ring: SpaceKeyring = keyringFor("home", SECRET);

afterAll(async () => {
  resetBridgeForTests();
  await closeAll();
});

/** Full harness: three isolated stores (home, desk, bridge pool) + bridge. */
async function harness() {
  const home = await testStore("home", { rootSecret: SECRET });
  const desk = await testStore("desk", { rootSecret: SECRET });
  const pool = await testStore("home", { rootSecret: SECRET }); // account-level pool
  const impl = new BridgeImpl({
    policyStore: pool,
    storeFor: async (space) => (space === "home" ? home : desk),
    clock,
    userId: "usr_t",
    rootSecret: SECRET,
  });
  await impl.ready();
  return { home, desk, pool, impl };
}

/** Audit rows for one action from one space's audit table. */
async function auditRows(store: SpaceStore, action: string): Promise<AuditEntry[]> {
  const rows = await store.table<AuditEntry>("audit").all();
  return rows.filter((row) => row.action === action);
}

/** Calendar event row shape the tests seed (Home busy source). */
interface EventRow {
  id: string;
  userId: string;
  space: "home";
  title: string;
  at: string;
  durationMin: number;
  location: string | null;
  notesEnc: string;
  source: "home" | "connector";
  createdAt: string;
  updatedAt: string;
}

/** Trip row shape the tests seed (Home busy window source). */
interface TripRow {
  id: string;
  userId: string;
  space: "home";
  title: string;
  status: string;
  windowStart: string | null;
  windowEnd: string | null;
  budget: { currency: string; amount: number };
  options: unknown[];
  itinerary: unknown[];
  bookings: unknown[];
  companions: unknown[];
  notesEnc: string;
  createdAt: string;
  updatedAt: string;
}

/** Meeting row shape the tests seed (Desk busy source). */
interface MeetingRow {
  id: string;
  userId: string;
  space: "desk";
  title: string;
  clientId: string | null;
  at: string;
  durationMin: number;
  agenda: string[];
  prepNotesEnc: string;
  consent: { recording: boolean; obtained: boolean };
  summaryEnc: string | null;
  actionItems: unknown[];
  createdAt: string;
}

/** Reminder row shape the bridge writes (and tests assert). */
interface ReminderRow {
  id: string;
  userId: string;
  space: string;
  labelBlind: string;
  labelEnc: string;
  dueAt: string;
  recurrence: string | null;
  quietHoursRespect: boolean;
  doneAt: string | null;
  createdAt: string;
}

/** Deadline row shape the bridge writes into Desk. */
interface DeadlineRow {
  id: string;
  userId: string;
  space: string;
  projectId: string | null;
  label: string;
  dueAt: string;
  severity: string;
  dependsOn: string[];
  createdAt: string;
}

/** Moment row shape the bridge writes (sealed note captures). */
interface MomentRow {
  id: string;
  userId: string;
  space: string;
  at: string;
  kind: string;
  textEnc: string;
  offRecord: boolean;
  createdAt: string;
}

/** Seed one calendar event row into the home store (title must NOT leak). */
async function seedEvent(home: SpaceStore, at: string, durationMin: number, title: string) {
  await bridgeTable<EventRow>(home, "calendar_events").put({
    id: `evt_${at.slice(11, 16).replace(":", "")}_${durationMin}`,
    userId: "usr_t",
    space: "home",
    title,
    at,
    durationMin,
    location: null,
    notesEnc: ring.seal("sealed note"),
    source: "home",
    createdAt: T0,
    updatedAt: T0,
  });
}

/** Seed one trip window row into the home store. */
async function seedTrip(home: SpaceStore, start: string, end: string) {
  await bridgeTable<TripRow>(home, "trips").put({
    id: "trp_1",
    userId: "usr_t",
    space: "home",
    title: "Kyoto spring trip",
    status: "planning",
    windowStart: start,
    windowEnd: end,
    budget: { currency: "INR", amount: 250_000 },
    options: [],
    itinerary: [],
    bookings: [],
    companions: [],
    notesEnc: ring.seal("sealed notes"),
    createdAt: T0,
    updatedAt: T0,
  });
}

/* ------------------------------------------------------------------ */
/* Policy + busy/free                                                  */
/* ------------------------------------------------------------------ */

describe("bridge policy + busyFree", () => {
  it("is OFF by default: busyFree refuses with bad_request 'bridge disabled'", async () => {
    const { impl } = await harness();
    expect(impl.enabled).toBe(false);
    expect(impl.policy()).toMatchObject({ enabled: false, grain: "coarse" });
    await expect(
      impl.busyFree({ from: "home", windowStart: T0, windowEnd: "2027-03-02T09:00:00.000Z" })
    ).rejects.toMatchObject({ code: "bad_request" });
  });

  it("refuses non-ISO-shaped inputs with bad_request (no free text, ever)", async () => {
    const { impl } = await harness();
    impl.setPolicy({ enabled: true });
    await expect(
      impl.busyFree({
        from: "home",
        windowStart: "next Friday morning",
        windowEnd: "2027-03-02T09:00:00.000Z",
      })
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      impl.busyFree({
        from: "home",
        windowStart: "2027-03-02T09:00:00.000Z",
        windowEnd: "sometime next week",
      })
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      impl.busyFree({
        from: "attic" as unknown as Parameters<typeof impl.busyFree>[0]["from"],
        windowStart: T0,
        windowEnd: "2027-03-02T09:00:00.000Z",
      })
    ).rejects.toMatchObject({ code: "bad_request" });
  });

  it("answers coarse half-day blocks with no titles/places/people, audited on both sides", async () => {
    const { home, desk, impl } = await harness();
    await seedEvent(home, "2027-03-12T08:30:00.000Z", 45, "Dentist — checkup");
    await seedTrip(home, "2027-03-12T14:00:00.000Z", "2027-03-12T16:00:00.000Z");
    impl.setPolicy({ enabled: true });

    const answer = await impl.busyFree({
      from: "home",
      windowStart: "2027-03-12T00:00:00.000Z",
      windowEnd: "2027-03-13T00:00:00.000Z",
    });
    expect(answer.note).toBe("busy/free metadata only");
    // Morning block + afternoon trip block merge into one whole-day block.
    expect(answer.windows).toEqual([
      { start: "2027-03-12T00:00:00.000Z", end: "2027-03-13T00:00:00.000Z", busy: true },
    ]);
    // Coarse windows carry ISO instants and one boolean — nothing else.
    const json = JSON.stringify(answer.windows);
    expect(json).not.toContain("Dentist");
    expect(json).not.toContain("Kyoto");
    expect(json).not.toContain("title");
    expect(json).not.toContain("notesEnc");

    // Every bridge call is audited on BOTH sides, content-blind.
    expect(await auditRows(home, "bridge.busyfree")).toHaveLength(1);
    expect(await auditRows(desk, "bridge.busyfree")).toHaveLength(1);
    const [homeRow] = await auditRows(home, "bridge.busyfree");
    expect(homeRow.actor).toBe("bridge");
    expect(homeRow.objectRef).toBe("home:2027-03-12T00:00:00.000Z/2027-03-13T00:00:00.000Z");
    expect(JSON.stringify(homeRow)).not.toContain("Dentist");
  });

  it("desk→home derives busy from meetings; direction gating refuses the wrong side", async () => {
    const { desk, impl } = await harness();
    await bridgeTable<MeetingRow>(desk, "meetings").put({
      id: "mtg_1",
      userId: "usr_t",
      space: "desk",
      title: "Client review — Studio Mara",
      clientId: null,
      at: "2027-03-12T09:00:00.000Z",
      durationMin: 30,
      agenda: ["retainer scope"],
      prepNotesEnc: keyringFor("desk", SECRET).seal("prep"),
      consent: { recording: false, obtained: false },
      summaryEnc: null,
      actionItems: [],
      createdAt: T0,
    });
    impl.setPolicy({ enabled: true });

    const answer = await impl.busyFree({
      from: "desk",
      windowStart: "2027-03-12T00:00:00.000Z",
      windowEnd: "2027-03-13T00:00:00.000Z",
    });
    expect(answer.windows).toEqual([
      { start: "2027-03-12T00:00:00.000Z", end: "2027-03-12T12:00:00.000Z", busy: true },
    ]);
    expect(JSON.stringify(answer.windows)).not.toContain("Client review");

    // Direction gating: home_to_desk only lets HOME export.
    impl.setPolicy({ direction: "home_to_desk" });
    await expect(
      impl.busyFree({
        from: "desk",
        windowStart: "2027-03-12T00:00:00.000Z",
        windowEnd: "2027-03-13T00:00:00.000Z",
      })
    ).rejects.toMatchObject({ code: "bad_request" });
  });

  it("persists the policy in the account-level pool (a fresh bridge sees it)", async () => {
    const { pool } = await harness();
    const first = new BridgeImpl({
      policyStore: pool,
      clock,
      userId: "usr_t",
      rootSecret: SECRET,
    });
    first.setPolicy({ enabled: true, grain: "coarse" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    const second = new BridgeImpl({
      policyStore: pool,
      clock,
      userId: "usr_t",
      rootSecret: SECRET,
    });
    await second.ready();
    expect(second.enabled).toBe(true);
    expect(second.policy().updatedAt).toBe(T0);
  });
});

/* ------------------------------------------------------------------ */
/* Item transfers                                                     */
/* ------------------------------------------------------------------ */

const PREVIEW = "Pick up the studio retainer cheque before the 24th";

describe("bridge item transfers", () => {
  it("requestTransfer stages the EXACT content verbatim with audit rows on both sides", async () => {
    const { home, desk, impl } = await harness();
    const record = await impl.requestTransfer({
      from: "desk",
      contentPreview: PREVIEW,
      contentType: "reminder",
      requestedAt: "2027-03-15T10:00:00.000Z",
    });
    expect(record.request.contentPreview).toBe(PREVIEW); // verbatim, byte-for-byte
    expect(record.status).toBe("pending_user");
    expect(record.decidedAt).toBeNull();
    expect(record.audit).toEqual([{ at: T0, step: "requested" }]);
    expect(await auditRows(home, "bridge.requested")).toHaveLength(1);
    expect(await auditRows(desk, "bridge.requested")).toHaveLength(1);
    const [row] = await auditRows(desk, "bridge.requested");
    expect(row.objectRef).toBe(record.id);
    expect(JSON.stringify(row)).not.toContain("retainer");
  });

  it("approve writes the reminder into the TARGET space only, sealed with the target keyring", async () => {
    const { home, desk, impl } = await harness();
    const record = await impl.requestTransfer({
      from: "desk",
      contentPreview: PREVIEW,
      contentType: "reminder",
      requestedAt: "2027-03-15T10:00:00.000Z",
    });
    const decided = await impl.decideTransfer(record.id, "approve");

    expect(decided.status).toBe("completed");
    expect(decided.decidedAt).toBe(T0);
    expect(decided.audit.map((step) => step.step)).toEqual(["requested", "approved", "written"]);

    // Target-side write ONLY: the reminder landed in the HOME store …
    const reminders = await bridgeTable<ReminderRow>(home, "reminders").all();
    expect(reminders).toHaveLength(1);
    expect(reminders[0].space).toBe("home");
    expect(reminders[0].labelBlind).toBe("1 private item");
    expect(reminders[0].dueAt).toBe("2027-03-15T10:00:00.000Z");
    expect(keyringFor("home", SECRET).open(reminders[0].labelEnc)).toBe(PREVIEW);

    // … and nothing landed in the desk (source) store's reminders table.
    const deskReminders = await bridgeTable<ReminderRow>(desk, "reminders").all();
    expect(deskReminders).toHaveLength(0);

    // Audit rows on BOTH sides, action 'bridge.transfer', content-blind.
    expect(await auditRows(home, "bridge.transfer")).toHaveLength(1);
    expect(await auditRows(desk, "bridge.transfer")).toHaveLength(1);
    expect(JSON.stringify(await auditRows(desk, "bridge.transfer"))).not.toContain("retainer");
  });

  it("decline writes nothing to the target space and records refused audit rows", async () => {
    const { home, impl } = await harness();
    const record = await impl.requestTransfer({
      from: "desk",
      contentPreview: PREVIEW,
      contentType: "reminder",
      requestedAt: "2027-03-15T10:00:00.000Z",
    });
    const decided = await impl.decideTransfer(record.id, "decline");

    expect(decided.status).toBe("declined");
    expect(decided.audit.map((step) => step.step)).toEqual(["requested", "declined"]);
    const reminders = await bridgeTable<ReminderRow>(home, "reminders").all();
    expect(reminders).toHaveLength(0);
    const [refused] = await auditRows(home, "bridge.transfer");
    expect(refused.result).toBe("refused");

    // Already decided: re-deciding refuses with conflict; unknown ids 404.
    await expect(impl.decideTransfer(record.id, "approve")).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(impl.decideTransfer("brg_nope", "approve")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("'deadline' crossings land in the desk deadlines table; 'amount' as a sealed moment", async () => {
    const { home, desk, impl } = await harness();
    const deadline = await impl.requestTransfer({
      from: "home",
      contentPreview: "File the spring retainer attestation",
      contentType: "deadline",
      requestedAt: "2027-03-18T09:00:00.000Z",
    });
    await impl.decideTransfer(deadline.id, "approve");
    const deadlines = await bridgeTable<DeadlineRow>(desk, "deadlines").all();
    expect(deadlines).toHaveLength(1);
    expect(deadlines[0].label).toBe("File the spring retainer attestation");
    expect(deadlines[0].dueAt).toBe("2027-03-18T09:00:00.000Z");
    expect(deadlines[0].severity).toBe("info");
    expect(deadlines[0].space).toBe("desk");
    // The home (source) side got no deadline row.
    expect(await bridgeTable<DeadlineRow>(home, "deadlines").all()).toHaveLength(0);

    const amount = await impl.requestTransfer({
      from: "desk",
      contentPreview: "INR 48,000 — Studio Mara retainer, due 24th",
      contentType: "amount",
      requestedAt: "2027-03-16T09:00:00.000Z",
    });
    await impl.decideTransfer(amount.id, "approve");
    // The bridge never parses amounts out of free text: sealed moment.
    const moments = await bridgeTable<MomentRow>(home, "moments").all();
    expect(moments).toHaveLength(1);
    expect(keyringFor("home", SECRET).open(moments[0].textEnc)).toContain("INR 48,000");
    expect(moments[0].kind).toBe("reflection");
    expect(moments[0].space).toBe("home");
  });

  it("seals the crossing content at rest in the bridge pool and lists the audit log", async () => {
    const { pool, impl } = await harness();
    const first = await impl.requestTransfer({
      from: "desk",
      contentPreview: "Scale the Kyoto ryokan deposit",
      contentType: "note",
      requestedAt: "2027-03-14T09:00:00.000Z",
    });
    const second = await impl.requestTransfer({
      from: "desk",
      contentPreview: "Reply to Mara about redlines",
      contentType: "note",
      requestedAt: "2027-03-15T09:00:00.000Z",
    });
    await impl.decideTransfer(first.id, "approve");
    await impl.decideTransfer(second.id, "decline");

    // Sealed at rest: the pool row never carries the plaintext content.
    interface TransferPoolRow {
      id: string;
      scope: string;
      contentPreviewEnc: string;
    }
    const rows = await bridgeTable<TransferPoolRow>(pool, "bridge_transfers").all();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.scope).toBe("bridge");
      expect(row.contentPreviewEnc).not.toContain("Kyoto");
      expect(row.contentPreviewEnc).not.toContain("Mara");
    }
    expect(JSON.stringify(rows)).not.toContain("redlines");

    // auditLog: reverse requested order, limit respected, records complete.
    const log = await impl.auditLog(10);
    expect(log.map((record) => record.request.requestedAt)).toEqual([
      "2027-03-15T09:00:00.000Z",
      "2027-03-14T09:00:00.000Z",
    ]);
    expect(log.map((record) => record.status)).toEqual(["declined", "completed"]);
    expect(log[1].request.contentPreview).toBe("Scale the Kyoto ryokan deposit");
    expect(await impl.auditLog(1)).toHaveLength(1);
  });
});
