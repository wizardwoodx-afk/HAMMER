import { describe, expect, it, afterAll } from "vitest";
import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { openAndMigrate, HandoffRepository } from "@co-think/storage";
import { HandoffService, HandoffLifecycle, suggestPosition } from "@co-think/selfimpulse";

const NOW = "2026-11-15T12:00:00.000Z";
const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-lifecycle-"));

afterAll(() => {
  nodeFs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new HandoffRepository(db);
  const service = new HandoffService({ repository, outputDir: dir });
  const lifecycle = new HandoffLifecycle({ repository, outputDir: dir });
  return { service, lifecycle };
}

describe("handoff lifecycle", () => {
  it("pending excludes archived and expired capsules", () => {
    const { service, lifecycle } = setup();
    const keep = service.create({ title: "Keep", summary: "Still relevant.", now: NOW });
    const expire = service.create({ title: "Expire", summary: "Gone soon.", now: NOW, ttlDays: 1 });
    const archive = service.create({ title: "Archive", summary: "Taken in.", now: NOW });

    expect(lifecycle.pending(NOW)).toHaveLength(3);
    expect(lifecycle.archive(archive.id, NOW)).toBe(true);
    expect(lifecycle.pending(NOW)).toHaveLength(2);
    const later = new Date(Date.parse(NOW) + 2 * 86_400_000).toISOString();
    expect(lifecycle.sweepExpired(later)).toEqual([expire.id]);
    expect(lifecycle.pending(later).map((capsule) => capsule.id)).toEqual([keep.id]);
    expect(lifecycle.archive(archive.id, NOW)).toBe(false);
  });

  it("sweeping removes the capsule files too", () => {
    const { service, lifecycle } = setup();
    const capsule = service.create({ title: "Short-lived", summary: "Expires immediately.", now: NOW, ttlDays: 0 });
    const file = nodePath.join(dir, `${capsule.id}.json`);
    expect(nodeFs.existsSync(file)).toBe(true);
    lifecycle.sweepExpired(NOW);
    expect(nodeFs.existsSync(file)).toBe(false);
    expect(lifecycle.pending(NOW)).toHaveLength(0);
  });

  it("archiving moves the file into the archive subdirectory", () => {
    const { service, lifecycle } = setup();
    const capsule = service.create({ title: "To archive", summary: "Done work.", now: NOW });
    const file = nodePath.join(dir, `${capsule.id}.json`);
    expect(nodeFs.existsSync(file)).toBe(true);
    lifecycle.archive(capsule.id, NOW);
    expect(nodeFs.existsSync(file)).toBe(false);
    expect(nodeFs.existsSync(nodePath.join(dir, "archive", `${capsule.id}.json`))).toBe(true);
  });

  it("the inbox scan parses valid capsules and reports broken ones with reasons", () => {
    const { service, lifecycle } = setup();
    const capsule = service.create({ title: "Valid", summary: "Readable.", now: NOW });
    nodeFs.writeFileSync(nodePath.join(dir, "broken.json"), "{ not json");
    nodeFs.writeFileSync(nodePath.join(dir, "unknown.json"), JSON.stringify({ hello: "world" }));

    const inbox = lifecycle.scanInbox();
    const valid = inbox.find((entry) => entry.capsule?.id === capsule.id);
    expect(valid?.problem).toBeNull();
    expect(inbox.find((entry) => entry.file === "broken.json")?.problem).toContain("invalid capsule");
    expect(inbox.find((entry) => entry.file === "unknown.json")?.problem).toContain("invalid capsule");
  });

  it("an empty or missing directory scans to nothing", () => {
    const empty = new HandoffLifecycle({
      repository: new HandoffRepository(openAndMigrate({ path: ":memory:" }, NOW)),
      outputDir: nodePath.join(dir, "does-not-exist"),
    });
    expect(empty.scanInbox()).toEqual([]);
    expect(empty.pending(NOW)).toEqual([]);
  });
});

describe("position suggestion", () => {
  it("an explicit request always wins", () => {
    const suggestion = suggestPosition({ runBlocked: true, requestedSurface: "controls" });
    expect(suggestion.surface).toBe("controls");
    expect(suggestion.overridden).toBe(true);
    expect(suggestion.reason).toContain("you chose");
  });

  it("a blocked run goes to activity before anything else", () => {
    const suggestion = suggestPosition({ runBlocked: true, openQuestions: ["one"], artifactCount: 2 });
    expect(suggestion.surface).toBe("activity");
    expect(suggestion.reason).toContain("blocked");
  });

  it("a pending plan goes to the plan surface", () => {
    const suggestion = suggestPosition({ awaitingPlanApproval: true, openQuestions: ["one"] });
    expect(suggestion.surface).toBe("plan");
  });

  it("open questions need conversation", () => {
    const suggestion = suggestPosition({ openQuestions: ["Who signs off?"] });
    expect(suggestion.surface).toBe("conversation");
    expect(suggestion.reason).toContain("open questions");
  });

  it("artifacts without questions go to activity", () => {
    expect(suggestPosition({ artifactCount: 3 }).surface).toBe("activity");
  });

  it("a clean completion lands on home", () => {
    expect(suggestPosition({ runCompleted: true }).surface).toBe("home");
  });

  it("no signal at all continues the conversation", () => {
    const suggestion = suggestPosition({});
    expect(suggestion.surface).toBe("conversation");
    expect(suggestion.overridden).toBe(false);
  });
});
