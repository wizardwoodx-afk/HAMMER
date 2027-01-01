/**
 * MemoryServiceImpl tests — every write-rule branch and recall behaviour of
 * the contract, run against `testStore(space)` (memory driver, isolated
 * random roots, no filesystem traffic):
 *
 *   pipeline: off_record (nothing at all, not even for a card number) /
 *   redaction (Luhn card; card outranks the consent gate) / needs_consent on
 *   Home sensitive + consentWrite (which still redacts and still conflicts) /
 *   conflict on a near-duplicate (and conflictQuestion on the bus is
 *   content-blind) / written on Desk with a compartment (compartment scoping
 *   in both the conflict rule and recall); resolveConflict 'new' overwrites,
 *   'old' keeps, error cases; recall ranking ('gift ideas for Priya' beats
 *   noise, reason names the dominant factor), limit, pinnedOnly, recency
 *   decay; expiry: derivedTtlDays stamps expiresAt, sweep hard-removes,
 *   recall prunes permanently; forget soft vs deep (deep is never
 *   recallable, blanks summary + embedding); edit reruns redaction and
 *   re-embeds; list/exportAll keep envelopes intact; memoryFor factory
 *   defaults (Home asks first, Desk does not).
 */

import { afterAll, describe, expect, it } from "vitest";
import { SpaceEventBus } from "@/main/os/kernel/bus";
import { fixedClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { isOsError, OsError } from "@/main/os/kernel/errors";
import type { MemoryRecord, MemoryWriteProposal } from "@/main/os/schemas/shared";
import { closeAll, testStore } from "@/main/os/storage";
import type { SpaceStore } from "@/main/os/storage";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { CONFLICT_SIMILARITY, conflictQuestion, cosine, LocalEmbedding, memoryFor, MemoryServiceImpl } from "./index";
import type { MemoryWriteResult } from "./types";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const T0 = "2027-03-01T09:00:00.000Z";
const DAY_MS = 86_400_000;
const HOME_SECRET = "home-mem-test-secret"; // first-4 distinct → no ring cache conflation
const DESK_SECRET = "desk-mem-test-secret";

const GIFT = "Gift ideas for Priya: a lavender candle and the Miyazaki box set";
const FICUS = "Water the ficus every Sunday morning before ten";
const ESPRESSO = "Marco's espresso machine needs descaling every third week";
const CARD_CONTENT = "Payment went through on the card 4111111111111111 yesterday";

const TASTE_A =
  "Priya loves lavender soap, jasmine tea, morning walks along the river, old vinyl records, quiet sunday breakfasts, and the yellow kitchen table at her flat";
const TASTE_B =
  "Priya loves lavender soap, jasmine tea, morning walks along the river, old vinyl records, quiet sunday breakfasts, and the blue kitchen table at her flat";

const ESPRESSO_OLD = "Marco prefers a dark espresso blend in the mornings";
const ESPRESSO_NEW = "The office espresso machine grinds a light blend";

/** One fully-wired service under test: fixed clock, local embedding, bus. */
interface Harness {
  service: MemoryServiceImpl;
  clock: TestClock;
  keyring: SpaceKeyring;
  bus: SpaceEventBus;
  openContent: (envelope: string) => string;
  openEmbedding: (envelope: string) => number[];
}

/** fixedClock's declared type hides the `advance` test affordance — widen it. */
type TestClock = Clock & { advance(ms: number): void };

async function harness(space: "home" | "desk", opts: { sensitiveAskFirst?: boolean } = {}): Promise<Harness> {
  const secret = space === "home" ? HOME_SECRET : DESK_SECRET;
  const store: SpaceStore = await testStore(space, { rootSecret: secret });
  const clock = fixedClock(T0) as TestClock;
  const keyring = keyringFor(space, secret);
  const bus = new SpaceEventBus(space);
  const service = new MemoryServiceImpl(space, store, {
    clock,
    embedding: new LocalEmbedding(),
    keyring,
    bus,
    sensitiveAskFirst: opts.sensitiveAskFirst ?? false,
  });
  return {
    service,
    clock,
    keyring,
    bus,
    openContent: (envelope: string) => keyring.open(envelope),
    openEmbedding: (envelope: string) => JSON.parse(keyring.open(envelope)) as number[],
  };
}

/** Proposal with sensible defaults; every field overridable. */
function proposal(over: Partial<MemoryWriteProposal> = {}): MemoryWriteProposal {
  return {
    type: "life_fact",
    content: "Default content for the memory service test proposal",
    sourceKind: "user",
    sourceRef: null,
    sensitivity: "normal",
    confidence: 0.9,
    ...over,
  };
}

/** Assert a written result and hand back the record. */
function expectWritten(result: MemoryWriteResult): MemoryRecord {
  expect(result.status).toBe("written");
  expect(result.record).toBeDefined();
  return result.record as MemoryRecord;
}

/** Expect an OsError of a given code from an async call. */
async function expectOsError(code: string, run: () => Promise<unknown>): Promise<OsError> {
  let thrown: unknown;
  try {
    await run();
  } catch (error) {
    thrown = error;
  }
  expect(isOsError(thrown)).toBe(true);
  const osErr = thrown as OsError;
  expect(osErr.code).toBe(code);
  return osErr;
}

afterAll(async () => {
  await closeAll();
});

/* ------------------------------------------------------------------ */
/* Write pipeline                                                      */
/* ------------------------------------------------------------------ */

describe("MemoryServiceImpl — write pipeline", () => {
  it("off_record writes NOTHING, even for content that would be rejected", async () => {
    const h = await harness("home");
    const result = await h.service.proposeWrite(proposal({ content: CARD_CONTENT }), {
      offRecord: true,
    });
    expect(result).toEqual({ status: "off_record" });
    expect(await h.service.list({})).toHaveLength(0);
    expect(await h.service.exportAll()).toHaveLength(0);
    expect(h.bus.recent()).toHaveLength(0); // not even an event
  });

  it("rejects a Luhn-valid card number with the blind reason card_number", async () => {
    const h = await harness("home");
    const result = await h.service.proposeWrite(proposal({ content: CARD_CONTENT }), {
      offRecord: false,
    });
    expect(result).toEqual({ status: "rejected", rejectionReason: "card_number" });
    expect(await h.service.list({})).toHaveLength(0);
    // Both call shapes of the rule agree (static + instance delegation).
    expect(MemoryServiceImpl.redactCheck(CARD_CONTENT).ok).toBe(false);
    expect(h.service.redactCheck("completely fine content").ok).toBe(true);
  });

  it("redaction outranks the consent gate: a sensitive card write is rejected, not asked", async () => {
    const h = await harness("home", { sensitiveAskFirst: true });
    const result = await h.service.proposeWrite(
      proposal({ content: CARD_CONTENT, sensitivity: "sensitive", type: "sensitive" }),
      { offRecord: false }
    );
    expect(result.status).toBe("rejected");
    expect(result.rejectionReason).toBe("card_number");
    expect(await h.service.list({})).toHaveLength(0);
  });

  it("sensitive Home writes ask first; consentWrite then writes the record", async () => {
    const h = await harness("home", { sensitiveAskFirst: true });
    const sensitive = proposal({
      type: "sensitive",
      sensitivity: "sensitive",
      content: "Priya's therapist appointment is on Thursdays at six",
    });
    const asked = await h.service.proposeWrite(sensitive, { offRecord: false });
    expect(asked).toEqual({ status: "needs_consent" });
    expect(await h.service.list({})).toHaveLength(0); // nothing stored yet

    const written = expectWritten(await h.service.consentWrite(sensitive));
    expect(written.sensitivity).toBe("sensitive");
    expect(written.type).toBe("sensitive");
    expect(await h.service.list({})).toHaveLength(1);
  });

  it("consentWrite still enforces redaction — consent never legitimizes a card number", async () => {
    const h = await harness("home", { sensitiveAskFirst: true });
    const result = await h.service.consentWrite(
      proposal({ type: "sensitive", sensitivity: "sensitive", content: CARD_CONTENT })
    );
    expect(result.status).toBe("rejected");
    expect(result.rejectionReason).toBe("card_number");
  });

  it("Home with sensitiveAskFirst=false writes sensitive content directly", async () => {
    const h = await harness("home", { sensitiveAskFirst: false });
    const written = expectWritten(
      await h.service.proposeWrite(
        proposal({ sensitivity: "sensitive", content: "The mortgage renewal lands in October" }),
        { offRecord: false }
      )
    );
    expect(written.sensitivity).toBe("sensitive");
  });

  it("conflict blocks a near-duplicate and emits a content-blind question", async () => {
    const h = await harness("home");
    const first = expectWritten(await h.service.proposeWrite(proposal({ content: TASTE_A }), { offRecord: false }));

    // Sanity: the pair really is above the conflict threshold under the
    // actual embedding math (0.96 with the seeded FNV-1a, dim 192).
    const embedding = new LocalEmbedding();
    const [va, vb] = await embedding.embedBatch([TASTE_A, TASTE_B]);
    expect(cosine(va, vb)).toBeGreaterThan(CONFLICT_SIMILARITY);

    const conflict = await h.service.proposeWrite(proposal({ content: TASTE_B }), { offRecord: false });
    expect(conflict.status).toBe("conflict");
    expect(conflict.conflictWith?.id).toBe(first.id);
    expect(await h.service.list({})).toHaveLength(1); // new content NOT written

    const proposed = h.bus.recent().find((event) => event.name === "memory.proposed");
    expect(proposed).toBeDefined();
    const question = String((proposed?.payload as { question: string }).question);
    // Content-blind: ids/type/dates/confidence only — never the words.
    expect(question).toContain(first.id);
    expect(question).not.toContain("lavender");
    expect(question).not.toContain("yellow");
    expect(question).not.toContain("Priya");
  });

  it("distinct content never conflicts (cosine far below the threshold)", async () => {
    const h = await harness("home");
    expectWritten(await h.service.proposeWrite(proposal({ content: TASTE_A }), { offRecord: false }));
    const result = await h.service.proposeWrite(proposal({ content: ESPRESSO }), { offRecord: false });
    expect(result.status).toBe("written");
    expect(await h.service.list({})).toHaveLength(2);
  });

  it("writes on Desk with a compartment, and the same content in another compartment does NOT conflict", async () => {
    const h = await harness("desk");
    const clientNote = "Client acme requires weekly status reports and a monthly invoice breakdown";
    const acme = expectWritten(
      await h.service.proposeWrite(
        proposal({ type: "client", content: clientNote, compartment: "cli_acme" }),
        { offRecord: false }
      )
    );
    expect(acme.compartment).toBe("cli_acme");
    expect(acme.space).toBe("desk");

    // Same type + same content, different compartment → no conflict.
    const globex = expectWritten(
      await h.service.proposeWrite(
        proposal({ type: "client", content: clientNote, compartment: "cli_globex" }),
        { offRecord: false }
      )
    );
    expect(globex.compartment).toBe("cli_globex");
  });

  it("Home proposals are never stamped with a compartment", async () => {
    const h = await harness("home");
    const written = expectWritten(
      await h.service.proposeWrite(proposal({ content: GIFT, compartment: "cli_acme" }), { offRecord: false })
    );
    expect(written.compartment).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Conflict resolution                                                 */
/* ------------------------------------------------------------------ */

describe("MemoryServiceImpl — resolveConflict", () => {
  it("'new' overwrites the old row's content/embedding/summary, keeping id and createdAt", async () => {
    const h = await harness("home");
    const old = expectWritten(await h.service.proposeWrite(proposal({ content: TASTE_A }), { offRecord: false }));
    const conflict = await h.service.proposeWrite(proposal({ content: TASTE_B }), { offRecord: false });
    expect(conflict.status).toBe("conflict");

    const resolved = await h.service.resolveConflict(old.id, "new");
    expect(resolved.id).toBe(old.id);
    expect(resolved.createdAt).toBe(old.createdAt);
    expect(h.openContent(resolved.contentEnc)).toBe(TASTE_B);
    expect(resolved.summary).toBe(
      TASTE_B.replace(/\s+/g, " ").trim().slice(0, 109) + "…"
    );

    const rows = await h.service.list({});
    expect(rows).toHaveLength(1);
    expect(h.openContent(rows[0].contentEnc)).toBe(TASTE_B);
    expect(h.openEmbedding(rows[0].embeddingEnc)).toHaveLength(192);

    // The pending version was consumed: proposing B again now conflicts
    // against the updated row (cosine 1 with itself).
    const again = await h.service.proposeWrite(proposal({ content: TASTE_B }), { offRecord: false });
    expect(again.status).toBe("conflict");
  });

  it("'old' returns the live record untouched and the new version is discarded", async () => {
    const h = await harness("home");
    const old = expectWritten(await h.service.proposeWrite(proposal({ content: TASTE_A }), { offRecord: false }));
    const conflict = await h.service.proposeWrite(proposal({ content: TASTE_B }), { offRecord: false });
    expect(conflict.status).toBe("conflict");

    const kept = await h.service.resolveConflict(old.id, "old");
    expect(kept.id).toBe(old.id);
    expect(h.openContent(kept.contentEnc)).toBe(TASTE_A);
    expect(kept.summary.startsWith("Priya loves lavender")).toBe(true);
    const rows = await h.service.list({});
    expect(rows).toHaveLength(1);
    expect(h.openContent(rows[0].contentEnc)).toBe(TASTE_A);
  });

  it("errors on unknown ids and on resolutions with no pending conflict", async () => {
    const h = await harness("home");
    const written = expectWritten(await h.service.proposeWrite(proposal({ content: GIFT }), { offRecord: false }));
    await expectOsError("not_found", () => h.service.resolveConflict("mem_does_not_exist", "new"));
    await expectOsError("conflict", () => h.service.resolveConflict(written.id, "new"));
  });

  it("conflictQuestion stays content-blind (no content, no summary, no compartment echo)", () => {
    const old = fakeRecord("old");
    const nu = fakeRecord("nu");
    const question = conflictQuestion(old, nu);
    expect(question).toContain(old.id);
    expect(question).toContain("life_fact");
    expect(question).not.toContain("lavender");
    expect(question).not.toContain("summary-text");
    expect(question).toContain(old.id);
    expect(question).toContain(nu.id);
  });
});

/** Deterministic record factory for the pure conflictQuestion test. */
function fakeRecord(tag: string): MemoryRecord {
  return {
    id: `mem_fake000000${tag === "old" ? "a" : "b"}`,
    userId: "usr_test",
    space: "home",
    type: "life_fact",
    contentEnc: "iv.tag.ct",
    summary: "summary-text",
    embeddingEnc: "iv.tag.ct",
    sourceKind: "user",
    sourceRef: null,
    sensitivity: "normal",
    confidence: 0.6,
    expiresAt: null,
    compartment: null,
    pinned: false,
    createdAt: "2027-03-01T09:00:00.000Z",
    updatedAt: "2027-03-01T09:00:00.000Z",
    deletedAt: null,
  };
}

/* ------------------------------------------------------------------ */
/* Recall                                                              */
/* ------------------------------------------------------------------ */

describe("MemoryServiceImpl — recall", () => {
  it("ranks the matching record top for 'gift ideas for Priya' against noise", async () => {
    const h = await harness("home");
    const gift = expectWritten(
      await h.service.proposeWrite(proposal({ type: "people", content: GIFT }), { offRecord: false })
    );
    await h.service.proposeWrite(proposal({ type: "life_fact", content: FICUS }), { offRecord: false });
    await h.service.proposeWrite(proposal({ type: "people", content: ESPRESSO }), { offRecord: false });

    const results = await h.service.recall({ text: "gift ideas for Priya" });
    expect(results).toHaveLength(3); // limit defaults to 8
    expect(h.openContent(results[0].record.contentEnc)).toBe(GIFT);
    expect(results[0].record.id).toBe(gift.id);
    // Scores are sorted desc…
    expect(results[0].score).toBeGreaterThan(results[1].score);
    expect(results[1].score).toBeGreaterThanOrEqual(results[2].score);
    // …and the dominant factor of the winner is the semantic signal.
    expect(results[0].reason).toBe("semantic");
  });

  it("honours an explicit limit", async () => {
    const h = await harness("home");
    for (const content of [GIFT, FICUS, ESPRESSO, TASTE_A]) {
      await h.service.proposeWrite(proposal({ content }), { offRecord: false });
    }
    const results = await h.service.recall({ text: "kitchen", limit: 2 });
    expect(results).toHaveLength(2);
  });

  it("compartment filter FIRST: a scoped Desk query never sees another compartment", async () => {
    const h = await harness("desk");
    const acme = expectWritten(
      await h.service.proposeWrite(
        proposal({
          type: "client",
          content: "Client acme requires weekly status reports",
          compartment: "cli_acme",
        }),
        { offRecord: false }
      )
    );
    const globex = expectWritten(
      await h.service.proposeWrite(
        proposal({
          type: "client",
          content: "Client globex requires weekly status reports",
          compartment: "cli_globex",
        }),
        { offRecord: false }
      )
    );
    const unscoped = expectWritten(
      await h.service.proposeWrite(
        proposal({ type: "project", content: "Refactor the billing adapter to use the new SDK" }),
        { offRecord: false }
      )
    );
    expect(unscoped.compartment).toBeNull();

    const inAcme = await h.service.recall({ text: "status reports", compartment: "cli_acme" });
    const ids = inAcme.map((hit) => hit.record.id);
    expect(ids).toContain(acme.id);
    expect(ids).toContain(unscoped.id); // unscoped rows are visible to every compartment
    expect(ids).not.toContain(globex.id);

    const inGlobex = await h.service.recall({ text: "status reports", compartment: "cli_globex" });
    expect(inGlobex.map((hit) => hit.record.id)).toContain(globex.id);
    expect(inGlobex.map((hit) => hit.record.id)).not.toContain(acme.id);

    const unscopedQuery = await h.service.recall({ text: "status reports" });
    expect(unscopedQuery).toHaveLength(3); // no compartment → whole space
  });

  it("pinnedOnly returns exactly the pinned rows", async () => {
    const h = await harness("home");
    const gift = expectWritten(
      await h.service.proposeWrite(proposal({ type: "people", content: GIFT }), { offRecord: false })
    );
    await h.service.proposeWrite(proposal({ type: "life_fact", content: FICUS }), { offRecord: false });
    const pinned = await h.service.pin(gift.id, true);
    expect(pinned.pinned).toBe(true);

    const only = await h.service.recall({ text: "gift ideas", pinnedOnly: true });
    expect(only).toHaveLength(1);
    expect(only[0].record.id).toBe(gift.id);
  });

  it("a pinned but unrelated old record is recalled with reason 'pinned'", async () => {
    const h = await harness("home");
    const written = expectWritten(
      await h.service.proposeWrite(proposal({ content: FICUS }), { offRecord: false })
    );
    await h.service.pin(written.id, true);
    h.clock.advance(60 * DAY_MS); // recency decays to ~0.014

    const results = await h.service.recall({ text: "quarterly tax filings" });
    expect(results).toHaveLength(1);
    expect(results[0].reason).toBe("pinned");
    expect(results[0].score).toBeGreaterThan(0.1); // 0.10 pinned + small recency
    expect(results[0].score).toBeLessThan(0.13);
  });

  it("recency decays: the same match written now outranks the one written 60 days ago", async () => {
    const h = await harness("home");
    const old = expectWritten(
      await h.service.proposeWrite(proposal({ content: ESPRESSO_OLD }), { offRecord: false })
    );
    h.clock.advance(60 * DAY_MS);
    const fresh = expectWritten(
      await h.service.proposeWrite(proposal({ content: ESPRESSO_NEW }), { offRecord: false })
    );

    const results = await h.service.recall({ text: "espresso blend" });
    expect(results).toHaveLength(2);
    expect(results[0].record.id).toBe(fresh.id);
    expect(results[1].record.id).toBe(old.id);
    expect(results[0].score).toBeGreaterThan(results[1].score);
  });
});

/* ------------------------------------------------------------------ */
/* Expiry                                                              */
/* ------------------------------------------------------------------ */

describe("MemoryServiceImpl — expiry", () => {
  it("derivedTtlDays stamps expiresAt (isoPlusDays) and the sweep hard-removes past-TTL rows", async () => {
    const h = await harness("home");
    const withTtl = expectWritten(
      await h.service.proposeWrite(proposal({ content: GIFT }), { offRecord: false, derivedTtlDays: 30 })
    );
    expect(withTtl.expiresAt).toBe("2027-03-31T09:00:00.000Z");
    const withoutTtl = expectWritten(
      await h.service.proposeWrite(proposal({ content: FICUS }), { offRecord: false })
    );
    expect(withoutTtl.expiresAt).toBeNull();

    h.clock.advance(31 * DAY_MS);
    expect(await h.service.sweepExpiry()).toEqual({ removed: 1 });
    const live = await h.service.list({});
    expect(live).toHaveLength(1);
    expect(h.openContent(live[0].contentEnc)).toBe(FICUS);
    expect(await h.service.sweepExpiry()).toEqual({ removed: 0 }); // idempotent
  });

  it("recall drops expired rows PERMANENTLY (hard delete on sight)", async () => {
    const h = await harness("home");
    expectWritten(
      await h.service.proposeWrite(proposal({ content: GIFT }), { offRecord: false, derivedTtlDays: 30 })
    );
    h.clock.advance(31 * DAY_MS);

    expect(await h.service.recall({ text: "gift ideas for Priya" })).toHaveLength(0);
    expect(await h.service.list({})).toHaveLength(0); // gone, not hidden
    expect(await h.service.exportAll()).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* Forget / edit / list / export                                        */
/* ------------------------------------------------------------------ */

describe("MemoryServiceImpl — forget, edit, list, export", () => {
  it("deep forget is never recallable: tombstone with '[forgotten]' summary and an empty sealed vector", async () => {
    const h = await harness("home");
    const written = expectWritten(
      await h.service.proposeWrite(proposal({ content: GIFT }), { offRecord: false })
    );
    await h.service.forget(written.id, { deep: true });

    expect(await h.service.recall({ text: "gift ideas for Priya" })).toHaveLength(0);
    expect(await h.service.list({})).toHaveLength(0);

    const tombstones = await h.service.list({ includeDeleted: true });
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0].id).toBe(written.id);
    expect(tombstones[0].summary).toBe("[forgotten]");
    expect(tombstones[0].deletedAt).toBe(T0);
    expect(h.openEmbedding(tombstones[0].embeddingEnc)).toEqual([]);
    // Per the deep-forget contract only the derived artifacts are blanked:
    // the sealed content envelope itself stays (export rights can prove it).
    expect(h.openContent(tombstones[0].contentEnc)).toBe(GIFT);

    const deleted = h.bus.recent().find((event) => event.name === "memory.deleted");
    expect(deleted).toBeDefined();
    expect(deleted?.payload).toMatchObject({ id: written.id, deep: true, expired: false });
  });

  it("soft forget keeps a tombstone with the original summary and embedding intact", async () => {
    const h = await harness("home");
    const written = expectWritten(
      await h.service.proposeWrite(proposal({ content: GIFT }), { offRecord: false })
    );
    await h.service.forget(written.id, { deep: false });

    expect(await h.service.list({})).toHaveLength(0);
    const tombstones = await h.service.list({ includeDeleted: true });
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0].deletedAt).toBe(T0);
    expect(tombstones[0].summary).toBe(GIFT);
    expect(h.openEmbedding(tombstones[0].embeddingEnc)).toHaveLength(192);
  });

  it("forget on an unknown id throws not_found", async () => {
    const h = await harness("home");
    await expectOsError("not_found", () => h.service.forget("mem_missing", { deep: false }));
  });

  it("edit reruns redaction, re-embeds and recomputes the summary", async () => {
    const h = await harness("home");
    const written = expectWritten(
      await h.service.proposeWrite(proposal({ content: ESPRESSO }), { offRecord: false })
    );

    const edited = await h.service.edit(written.id, "Marco now prefers matcha tea in the afternoons");
    expect(h.openContent(edited.contentEnc)).toBe("Marco now prefers matcha tea in the afternoons");
    expect(edited.summary).toBe("Marco now prefers matcha tea in the afternoons");

    const recalled = await h.service.recall({ text: "matcha tea" });
    expect(recalled).toHaveLength(1);
    expect(h.openContent(recalled[0].record.contentEnc)).toBe("Marco now prefers matcha tea in the afternoons");

    // An edited-in card number is exactly as forbidden as a written-in one.
    const osErr = await expectOsError("bad_request", () =>
      h.service.edit(written.id, "his card is 4111111111111111")
    );
    expect(osErr.detail?.reason).toBe("card_number");
    const rows = await h.service.list({});
    expect(h.openContent(rows[0].contentEnc)).toBe("Marco now prefers matcha tea in the afternoons");

    await expectOsError("not_found", () => h.service.edit("mem_missing", "fine"));
  });

  it("list filters by type and exportAll returns live rows with envelopes intact", async () => {
    const h = await harness("home");
    const gift = expectWritten(
      await h.service.proposeWrite(proposal({ type: "people", content: GIFT }), { offRecord: false })
    );
    expectWritten(
      await h.service.proposeWrite(proposal({ type: "life_fact", content: FICUS }), { offRecord: false })
    );
    expectWritten(
      await h.service.proposeWrite(proposal({ type: "people", content: ESPRESSO }), { offRecord: false })
    );
    await h.service.forget(gift.id, { deep: false });

    expect(await h.service.list({})).toHaveLength(2);
    expect(await h.service.list({ type: "people" })).toHaveLength(1);
    expect(await h.service.list({ type: "life_fact" })).toHaveLength(1);

    const exported = await h.service.exportAll();
    expect(exported).toHaveLength(2); // tombstones are not exported
    const contents = exported.map((row) => h.openContent(row.contentEnc)).sort();
    expect(contents).toEqual([ESPRESSO, FICUS].sort());
    for (const row of exported) {
      expect(h.openEmbedding(row.embeddingEnc)).toHaveLength(192);
    }
  });

  it("summary is the whitespace-collapsed ~110-char prefix", async () => {
    const h = await harness("home");
    const long =
      "Priya keeps   a \n\n running list of gift ideas — lavender candles, the Miyazaki box set,       a silk scarf, and museum tickets — in a yellow notebook she updates every sunday";
    const written = expectWritten(await h.service.proposeWrite(proposal({ content: long }), { offRecord: false }));
    const collapsed = long.replace(/\s+/g, " ").trim();
    expect(written.summary.length).toBe(110);
    expect(written.summary.endsWith("…")).toBe(true);
    expect(written.summary.startsWith(collapsed.slice(0, 50))).toBe(true);
    expect(/\s{2,}/.test(written.summary)).toBe(false);

    const short = expectWritten(
      await h.service.proposeWrite(proposal({ content: "Short and sweet" }), { offRecord: false })
    );
    expect(short.summary).toBe("Short and sweet");
  });

  it("agent_inferred writes are confidence-capped at 0.6; user confidence passes through", async () => {
    const h = await harness("home");
    const inferred = expectWritten(
      await h.service.proposeWrite(
        proposal({ sourceKind: "agent_inferred", confidence: 0.95, content: "Marco seems to like espresso" }),
        { offRecord: false }
      )
    );
    expect(inferred.confidence).toBe(0.6);
    expect(inferred.sourceKind).toBe("agent_inferred");
    const user = expectWritten(
      await h.service.proposeWrite(
        proposal({ confidence: 0.9, content: "Marco said he likes espresso" }),
        { offRecord: false }
      )
    );
    expect(user.confidence).toBe(0.9);
  });

  it("emits content-blind memory.written events (ids and enums only)", async () => {
    const h = await harness("home");
    const written = expectWritten(
      await h.service.proposeWrite(proposal({ content: GIFT }), { offRecord: false })
    );
    const events = h.bus.recent().filter((event) => event.name === "memory.written");
    expect(events).toHaveLength(1);
    const serialized = JSON.stringify(events[0].payload);
    expect(serialized).toContain(written.id);
    expect(serialized).toContain('"type":"life_fact"');
    expect(serialized).not.toContain("Priya");
    expect(serialized).not.toContain("Miyazaki");
  });
});

/* ------------------------------------------------------------------ */
/* Factory                                                             */
/* ------------------------------------------------------------------ */

describe("memoryFor factory", () => {
  it("Home defaults to ask-first: sensitive writes need consent, then write", async () => {
    const store = await testStore("home");
    const service = memoryFor("home", store);
    const sensitive = proposal({
      type: "sensitive",
      sensitivity: "sensitive",
      content: "The therapist appointment moved to Friday mornings",
    });
    const asked = await service.proposeWrite(sensitive, { offRecord: false });
    expect(asked.status).toBe("needs_consent");
    const written = expectWritten(await service.consentWrite(sensitive));
    expect(written.space).toBe("home");
    expect(written.sensitivity).toBe("sensitive");
  });

  it("Desk defaults write sensitive data directly (no consent gate) with a stamped compartment", async () => {
    const store = await testStore("desk");
    const service = memoryFor("desk", store);
    const written = expectWritten(
      await service.proposeWrite(
        proposal({
          type: "sensitive",
          sensitivity: "sensitive",
          content: "The leadership offsite agenda is confidential until Friday",
          compartment: "cli_acme",
        }),
        { offRecord: false }
      )
    );
    expect(written.space).toBe("desk");
    expect(written.compartment).toBe("cli_acme");
    const recalled = await service.recall({ text: "offsite agenda", compartment: "cli_acme" });
    expect(recalled).toHaveLength(1);
  });
});
