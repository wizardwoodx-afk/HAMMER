/**
 * SelfImpulse OS — schemas/schemas.test
 *
 * Contract tests for the whole schema layer: every zod schema (platform,
 * Home, Desk, API) parses its realistic fixture, rejects a sample with a
 * required field missing, and the parse entry points (`parseWith`,
 * `safeParseWith`) behave per contract (OsError('schema_invalid')). Fixture
 * machinery (seeded RNG, rotation, clock override) is checked for
 * determinism, variety and schema self-validation.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { isOsError, type OsError } from "@/main/os/kernel/errors";

import {
  parseWith,
  safeParseWith,
  zApprovalRecord,
  zAuditEntry,
  zCheckpointRecord,
  zConfidence,
  zConnection,
  zConversation,
  zCron,
  zCurrency,
  zDateDay,
  zFileRecord,
  zIso,
  zMemoryRecord,
  zMemoryWriteProposal,
  zMessage,
  zNotificationRecord,
  zOsUser,
  zScheduleRecord,
  zTableName,
  zTaskRecord,
  zTime,
} from "./zod";
import {
  zBill,
  zGoal,
  zHealthRecord,
  zJournalEntry,
  zMoment,
  zPerson,
  zReminder,
  zTrip,
  zVaultDoc,
} from "./home";
import {
  zClient,
  zCodeRun,
  zDeadline,
  zDocument,
  zEmailThread,
  zInvoice,
  zMeeting,
  zProject,
  zResearchReport,
  zSpreadsheet,
  zTemplate,
} from "./desk";
import {
  apiEnvelopeErr,
  apiEnvelopeOk,
  zApiErr,
  zApiOk,
  zApprovalDecideRequest,
  zChatStartRequest,
  zConnectionToggleRequest,
  zExportRequest,
  zFilesUploadMeta,
  zMemoryEditRequest,
  zTaskStopRequest,
} from "./api";
import {
  deskFixtureClient,
  deskFixtureCodeRun,
  deskFixtureDeadline,
  deskFixtureDocument,
  deskFixtureEmailThread,
  deskFixtureInvoice,
  deskFixtureMeeting,
  deskFixtureProject,
  deskFixtureResearchReport,
  deskFixtureSpreadsheet,
  deskFixtureTemplate,
  fixtureApprovalRecord,
  fixtureAuditEntry,
  fixtureCheckpointRecord,
  fixtureConnection,
  fixtureConversation,
  fixtureFileRecord,
  fixtureMemoryRecord,
  fixtureMemoryWriteProposal,
  fixtureMessage,
  fixtureNotificationRecord,
  fixtureOsUser,
  fixtureScheduleRecord,
  fixtureTaskRecord,
  homeFixtureBill,
  homeFixtureGoal,
  homeFixtureHealthRecord,
  homeFixtureJournalEntry,
  homeFixtureMoment,
  homeFixturePerson,
  homeFixtureReminder,
  homeFixtureTrip,
  homeFixtureVaultDoc,
  mulberry32,
  resetFixtureSequence,
} from "./fixtures";

/* ---------------------------------------------------------------- */
/* Table-driven: every schema × (fixture passes | required drop fails) */
/* ---------------------------------------------------------------- */

interface SchemaCase {
  name: string;
  schema: z.ZodType<unknown>;
  sample: unknown;
  dropKey: string;
}

const CASES: SchemaCase[] = [
  /* Platform entities (shared.ts). */
  { name: "zOsUser", schema: zOsUser, sample: fixtureOsUser(), dropKey: "createdAt" },
  { name: "zConversation", schema: zConversation, sample: fixtureConversation(), dropKey: "mode" },
  { name: "zMessage", schema: zMessage, sample: fixtureMessage(), dropKey: "contentEnc" },
  { name: "zMemoryRecord", schema: zMemoryRecord, sample: fixtureMemoryRecord(), dropKey: "confidence" },
  { name: "zMemoryWriteProposal", schema: zMemoryWriteProposal, sample: fixtureMemoryWriteProposal(), dropKey: "content" },
  { name: "zFileRecord", schema: zFileRecord, sample: fixtureFileRecord(), dropKey: "sizeBytes" },
  { name: "zConnection", schema: zConnection, sample: fixtureConnection(), dropKey: "provider" },
  { name: "zTaskRecord", schema: zTaskRecord, sample: fixtureTaskRecord(), dropKey: "status" },
  { name: "zApprovalRecord", schema: zApprovalRecord, sample: fixtureApprovalRecord(), dropKey: "argsHash" },
  { name: "zCheckpointRecord", schema: zCheckpointRecord, sample: fixtureCheckpointRecord(), dropKey: "stepIndex" },
  { name: "zScheduleRecord", schema: zScheduleRecord, sample: fixtureScheduleRecord(), dropKey: "cron" },
  { name: "zAuditEntry", schema: zAuditEntry, sample: fixtureAuditEntry(), dropKey: "objectRef" },
  { name: "zNotificationRecord", schema: zNotificationRecord, sample: fixtureNotificationRecord(), dropKey: "titleBlind" },
  /* Home domain. */
  { name: "zPerson", schema: zPerson, sample: homeFixturePerson(), dropKey: "kind" },
  { name: "zJournalEntry", schema: zJournalEntry, sample: homeFixtureJournalEntry(), dropKey: "textEnc" },
  { name: "zTrip", schema: zTrip, sample: homeFixtureTrip(), dropKey: "itinerary" },
  { name: "zHealthRecord", schema: zHealthRecord, sample: homeFixtureHealthRecord(), dropKey: "occurredAt" },
  { name: "zBill", schema: zBill, sample: homeFixtureBill(), dropKey: "amount" },
  { name: "zVaultDoc", schema: zVaultDoc, sample: homeFixtureVaultDoc(), dropKey: "kind" },
  { name: "zReminder", schema: zReminder, sample: homeFixtureReminder(), dropKey: "labelBlind" },
  { name: "zGoal", schema: zGoal, sample: homeFixtureGoal(), dropKey: "checkIn" },
  { name: "zMoment", schema: zMoment, sample: homeFixtureMoment(), dropKey: "textEnc" },
  /* Desk domain. */
  { name: "zClient", schema: zClient, sample: deskFixtureClient(), dropKey: "compartment" },
  { name: "zProject", schema: zProject, sample: deskFixtureProject(), dropKey: "timeline" },
  { name: "zDocument", schema: zDocument, sample: deskFixtureDocument(), dropKey: "currentEnc" },
  { name: "zSpreadsheet", schema: zSpreadsheet, sample: deskFixtureSpreadsheet(), dropKey: "totalsOk" },
  { name: "zCodeRun", schema: zCodeRun, sample: deskFixtureCodeRun(), dropKey: "result" },
  { name: "zResearchReport", schema: zResearchReport, sample: deskFixtureResearchReport(), dropKey: "claims" },
  { name: "zInvoice", schema: zInvoice, sample: deskFixtureInvoice(), dropKey: "number" },
  { name: "zEmailThread", schema: zEmailThread, sample: deskFixtureEmailThread(), dropKey: "lastAt" },
  { name: "zMeeting", schema: zMeeting, sample: deskFixtureMeeting(), dropKey: "consent" },
  { name: "zDeadline", schema: zDeadline, sample: deskFixtureDeadline(), dropKey: "severity" },
  { name: "zTemplate", schema: zTemplate, sample: deskFixtureTemplate(), dropKey: "steps" },
  /* API requests. */
  {
    name: "zChatStartRequest",
    schema: zChatStartRequest,
    sample: { message: "Plan my week calmly" },
    dropKey: "message",
  },
  {
    name: "zTaskStopRequest",
    schema: zTaskStopRequest,
    sample: { taskId: "tsk_0123abcd", reason: "taking over" },
    dropKey: "taskId",
  },
  {
    name: "zApprovalDecideRequest",
    schema: zApprovalDecideRequest,
    sample: { decision: "approved" },
    dropKey: "decision",
  },
  {
    name: "zMemoryEditRequest",
    schema: zMemoryEditRequest,
    sample: { memoryId: "mem_0123abcd", action: "update", patch: { pinned: true } },
    dropKey: "action",
  },
  {
    name: "zConnectionToggleRequest",
    schema: zConnectionToggleRequest,
    sample: { connectionId: "con_0123abcd", enabled: true },
    dropKey: "enabled",
  },
  {
    name: "zFilesUploadMeta",
    schema: zFilesUploadMeta,
    sample: { filename: "passport.pdf", mime: "application/pdf", sizeBytes: 123_456 },
    dropKey: "mime",
  },
  {
    name: "zExportRequest",
    schema: zExportRequest,
    sample: { space: "desk", format: "json", tables: ["memories", "files"] },
    dropKey: "space",
  },
  /* API response envelopes. */
  {
    name: "zApiErr",
    schema: zApiErr,
    sample: apiEnvelopeErr("not_found", "resource missing"),
    dropKey: "error",
  },
  {
    name: "zApiOk(zReminder)",
    schema: zApiOk(zReminder),
    sample: { ok: true, data: homeFixtureReminder() },
    dropKey: "data",
  },
];

describe("schema contract table", () => {
  for (const entry of CASES) {
    it(`${entry.name} parses its fixture`, () => {
      const parsed = entry.schema.safeParse(entry.sample);
      expect(parsed.success).toBe(true);
    });

    it(`${entry.name} rejects a sample missing "${entry.dropKey}"`, () => {
      const bad = { ...(entry.sample as Record<string, unknown>) };
      delete bad[entry.dropKey];
      const parsed = entry.schema.safeParse(bad);
      expect(parsed.success).toBe(false);
    });
  }
});

/* ---------------------------------------------------------------- */
/* Primitive shapes                                                   */
/* ---------------------------------------------------------------- */

describe("schema primitives", () => {
  it("zIso accepts real ISO instants", () => {
    expect(zIso.safeParse("2027-01-04T09:00:00.000Z").success).toBe(true);
    expect(zIso.safeParse("2027-01-04T09:00:00Z").success).toBe(true);
    expect(zIso.safeParse("2027-01-04T09:00:00+02:00").success).toBe(true);
  });

  it("zIso rejects non-ISO strings", () => {
    expect(zIso.safeParse("2027-01-04").success).toBe(false);
    expect(zIso.safeParse("tomorrow").success).toBe(false);
    expect(zIso.safeParse(1767546000000).success).toBe(false);
  });

  it("zDateDay and zTime accept and reject correctly", () => {
    expect(zDateDay.safeParse("2027-01-04").success).toBe(true);
    expect(zDateDay.safeParse("2027-13-40").success).toBe(false);
    expect(zTime.safeParse("09:30").success).toBe(true);
    expect(zTime.safeParse("9:30").success).toBe(false);
    expect(zTime.safeParse("25:00").success).toBe(false);
  });

  it("zCron enforces 5 or 6 fields", () => {
    expect(zCron.safeParse("30 9 * * 1").success).toBe(true);
    expect(zCron.safeParse("0 9 * * 1 2027").success).toBe(true);
    expect(zCron.safeParse("30 9").success).toBe(false);
    expect(zCron.safeParse("* * *").success).toBe(false);
  });

  it("zConfidence is bounded to [0,1]", () => {
    expect(zConfidence.safeParse(0).success).toBe(true);
    expect(zConfidence.safeParse(1).success).toBe(true);
    expect(zConfidence.safeParse(0.6).success).toBe(true);
    expect(zConfidence.safeParse(1.5).success).toBe(false);
    expect(zConfidence.safeParse(-0.1).success).toBe(false);
  });

  it("zCurrency requires an uppercase ISO code", () => {
    expect(zCurrency.safeParse("EUR").success).toBe(true);
    expect(zCurrency.safeParse("eur").success).toBe(false);
    expect(zCurrency.safeParse("EURO").success).toBe(false);
  });

  it("zTableName only accepts real table names", () => {
    expect(zTableName.safeParse("memories").success).toBe(true);
    expect(zTableName.safeParse("memory").success).toBe(false);
  });
});

/* ---------------------------------------------------------------- */
/* parseWith / safeParseWith                                          */
/* ---------------------------------------------------------------- */

describe("parse entry points", () => {
  it("parseWith returns the parsed value on success", () => {
    const bill = homeFixtureBill();
    const parsed = parseWith(zBill, bill);
    expect(parsed.name).toBe(bill.name);
    expect(parsed.amount.value).toBe(bill.amount.value);
  });

  it("parseWith throws OsError('schema_invalid') on failure", () => {
    let thrown: unknown;
    try {
      parseWith(zBill, { id: "bll_1", userId: "usr_1" });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeDefined();
    expect(isOsError(thrown)).toBe(true);
    expect((thrown as OsError).code).toBe("schema_invalid");
    expect((thrown as OsError).detail?.issueCount).toBeGreaterThan(0);
  });

  it("safeParseWith returns ok(value) on success", () => {
    const reminder = homeFixtureReminder();
    const result = safeParseWith(zReminder, reminder);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.value.labelBlind).toBe(reminder.labelBlind);
    expect(result.value.dueAt).toBe(reminder.dueAt);
  });

  it("safeParseWith returns err(OsError) on failure — never throws", () => {
    const result = safeParseWith(zReminder, { labelBlind: "x", dueAt: "tomorrow" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(isOsError(result.error)).toBe(true);
    expect(result.error.code).toBe("schema_invalid");
  });

  it("parseWith round-trips envelope helpers through zApiOk", () => {
    const invoice = deskFixtureInvoice();
    const envelope = apiEnvelopeOk(invoice);
    const parsed = parseWith(zApiOk(zInvoice), envelope);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.number).toBe(invoice.number);
  });
});

/* ---------------------------------------------------------------- */
/* API contracts                                                      */
/* ---------------------------------------------------------------- */

describe("api contracts", () => {
  it("apiEnvelopeErr builds the failure envelope", () => {
    const err = apiEnvelopeErr("wall_violation", "cross-space access refused", { from: "home" });
    expect(err.ok).toBe(false);
    expect(err.error.code).toBe("wall_violation");
    expect(err.error.detail).toEqual({ from: "home" });
    expect(zApiErr.safeParse(err).success).toBe(true);
  });

  it("zApprovalDecideRequest rejects an unknown decision", () => {
    expect(zApprovalDecideRequest.safeParse({ decision: "maybe" }).success).toBe(false);
  });

  it("zMemoryEditRequest requires a patch when action is update", () => {
    const noPatch = { memoryId: "mem_0123abcd", action: "update" };
    expect(zMemoryEditRequest.safeParse(noPatch).success).toBe(false);
    const withPatch = { memoryId: "mem_0123abcd", action: "update", patch: { pinned: true } };
    expect(zMemoryEditRequest.safeParse(withPatch).success).toBe(true);
  });

  it("zExportRequest rejects cross-space payloads and unknown tables", () => {
    expect(zExportRequest.safeParse({ space: "both", format: "json" }).success).toBe(false);
    expect(zExportRequest.safeParse({ space: "desk", format: "pdf" }).success).toBe(false);
    expect(zExportRequest.safeParse({ space: "desk", format: "json", tables: ["nope"] }).success).toBe(false);
  });
});

/* ---------------------------------------------------------------- */
/* Domain invariants beyond shape                                     */
/* ---------------------------------------------------------------- */

describe("domain invariants", () => {
  it("home fixtures are always stamped 'home'", () => {
    expect(homeFixturePerson().space).toBe("home");
    expect(homeFixtureTrip().space).toBe("home");
    expect(homeFixtureJournalEntry().space).toBe("home");
  });

  it("desk fixtures are always stamped 'desk'", () => {
    expect(deskFixtureClient().space).toBe("desk");
    expect(deskFixtureProject().space).toBe("desk");
    expect(deskFixtureInvoice().space).toBe("desk");
  });

  it("a client's compartment is its own cli_-prefixed id", () => {
    const client = deskFixtureClient();
    expect(client.compartment).toBe(client.id);
    expect(client.compartment.startsWith("cli_")).toBe(true);
  });

  it("invoice totals always equal the sum of the lines", () => {
    for (let i = 0; i < 5; i += 1) {
      const invoice = deskFixtureInvoice();
      const sum = invoice.lines.reduce((acc, line) => acc + line.qty * line.unitPrice.value, 0);
      expect(invoice.total.value).toBe(Math.round(sum * 100) / 100);
      expect(invoice.total.currency).toBe(invoice.lines[0]?.unitPrice.currency ?? "EUR");
    }
  });

  it("spreadsheet totalsOk agrees with its checks", () => {
    for (let i = 0; i < 5; i += 1) {
      const sheet = deskFixtureSpreadsheet();
      const allOk = sheet.checks.every((check) => check.ok);
      expect(sheet.totalsOk).toBe(allOk);
    }
  });

  it("goal check-ins are always gentle", () => {
    for (let i = 0; i < 4; i += 1) {
      expect(homeFixtureGoal().checkIn.gentle).toBe(true);
    }
  });

  it("off-record moments set offRecord=true", () => {
    const moment = homeFixtureMoment();
    expect(moment.offRecord).toBe(moment.kind === "off_record");
  });

  it("approval previewJson is valid JSON with the ApprovalPreview shape", () => {
    const approval = fixtureApprovalRecord();
    const preview = JSON.parse(approval.previewJson) as Record<string, unknown>;
    expect(typeof preview.headline).toBe("string");
    expect(typeof preview.reversible).toBe("boolean");
  });
});

/* ---------------------------------------------------------------- */
/* Fixture machinery                                                  */
/* ---------------------------------------------------------------- */

describe("fixture machinery", () => {
  it("rotates curated values across consecutive calls", () => {
    const a = homeFixturePerson();
    const b = homeFixturePerson();
    expect(a.name).not.toBe(b.name);

    const tripA = homeFixtureTrip();
    const tripB = homeFixtureTrip();
    expect(tripA.title).not.toBe(tripB.title);

    const clientA = deskFixtureClient();
    const clientB = deskFixtureClient();
    expect(clientA.name).not.toBe(clientB.name);
  });

  it("is deterministic for a fixed seed and reset sequence", () => {
    resetFixtureSequence();
    const first = homeFixturePerson({ seed: 99 });
    resetFixtureSequence();
    const second = homeFixturePerson({ seed: 99 });
    expect(first.name).toBe(second.name);
    expect(first.birthday).toBe(second.birthday);
    expect(first.kind).toBe(second.kind);
    expect(first.tags).toEqual(second.tags);
    expect(first.importantDates).toEqual(second.importantDates);
    expect(first.giftIdeas).toEqual(second.giftIdeas);
  });

  it("different seeds yield different content", () => {
    resetFixtureSequence();
    const seeded = homeFixturePerson({ seed: 7 });
    resetFixtureSequence();
    const other = homeFixturePerson({ seed: 1234 });
    expect(seeded.notesEnc).not.toBe(other.notesEnc);
  });

  it("mulberry32 is deterministic per seed and divergent across seeds", () => {
    const stream1a = mulberry32(7);
    const stream1b = mulberry32(7);
    const stream2 = mulberry32(1234);
    const draws1a = [stream1a(), stream1a(), stream1a(), stream1a(), stream1a()];
    const draws1b = [stream1b(), stream1b(), stream1b(), stream1b(), stream1b()];
    const draws2 = [stream2(), stream2(), stream2(), stream2(), stream2()];
    expect(draws1a).toEqual(draws1b);
    expect(draws1a).not.toEqual(draws2);
  });

  it("honors the `at` clock override", () => {
    const reminder = homeFixtureReminder({ at: "2028-06-01T08:30:00.000Z" });
    expect(reminder.createdAt).toBe("2028-06-01T08:30:00.000Z");
    const invoice = deskFixtureInvoice({ at: "2026-03-02T10:00:00.000Z" });
    expect(invoice.number.startsWith("INV-2026-")).toBe(true);
  });

  it("honors the userId override", () => {
    const person = homeFixturePerson({ userId: "usr_fixed001" });
    expect(person.userId).toBe("usr_fixed001");
  });

  it("uses the default fixture clock when no override is given", () => {
    const moment = homeFixtureMoment();
    expect(moment.at).toBe("2027-01-04T09:00:00.000Z");
  });

  it("stamps shared-entity fixtures with the requested space", () => {
    expect(fixtureConversation({ space: "desk" }).space).toBe("desk");
    expect(fixtureMemoryRecord({ space: "desk" }).space).toBe("desk");
    expect(fixtureAuditEntry({ space: "home" }).space).toBe("home");
  });
});
