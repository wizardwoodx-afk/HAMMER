import { describe, expect, it, afterAll } from "vitest";
import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { openAndMigrate, HandoffRepository } from "@co-think/storage";
import { HandoffService, SURFACE_POSITIONS, mappingFor } from "@co-think/selfimpulse";

const NOW = "2026-11-15T12:00:00.000Z";
const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-handoff-"));

afterAll(() => {
  nodeFs.rmSync(dir, { recursive: true, force: true });
});

describe("surface positions", () => {
  it("maps every Co-THINK surface onto a SelfImpulse position", () => {
    expect(Object.keys(SURFACE_POSITIONS)).toEqual(["home", "conversation", "plan", "activity", "controls"]);
    expect(mappingFor("plan").selfimpulseRoute).toBe("task");
    expect(mappingFor("plan").selfimpulseMode).toBe("cowork");
    expect(mappingFor("conversation").selfimpulseMode).toBe("chat");
  });
});

describe("handoff capsules", () => {
  it("writes an atomic capsule that can be read back independently", () => {
    const db = openAndMigrate({ path: ":memory:" }, NOW);
    const service = new HandoffService({ repository: new HandoffRepository(db), outputDir: dir });
    const capsule = service.create({
      title: "Budget review",
      summary: "The budget run produced a verified draft and needs finance sign-off.",
      surface: "activity",
      runId: "run-1",
      artifactIds: ["art-1"],
      openQuestions: ["Who signs off on the EUR totals?"],
      now: NOW,
    });
    expect(capsule.selfimpulseMode).toBe("cowork");
    expect(capsule.positions[0]).toContain("receipts");
    const file = nodePath.join(dir, `${capsule.id}.json`);
    expect(nodeFs.existsSync(file)).toBe(true);
    const read = service.read(file);
    expect(read.id).toBe(capsule.id);
    expect(read.openQuestions).toHaveLength(1);
    expect(service.latest()?.id).toBe(capsule.id);
    expect(service.goalFromCapsule(capsule)).toContain("Budget review");
    expect(service.goalFromCapsule(capsule)).toContain("Who signs off");
  });

  it("rejects a capsule without a summary", () => {
    const db = openAndMigrate({ path: ":memory:" }, NOW);
    const service = new HandoffService({ repository: new HandoffRepository(db), outputDir: dir });
    expect(() => service.create({ title: "Empty", summary: "", now: NOW })).toThrow(/summary/);
  });
});
