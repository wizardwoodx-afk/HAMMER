import { describe, expect, it } from "vitest";
import {
  BudgetBurnDetector,
  BurstVolumeDetector,
  DETECTOR_SPECS,
  DenialSpikeDetector,
  DetectorWall,
  DormantReturnDetector,
  EscalationAttemptsDetector,
  FirstUseDetector,
  GeoDriftDetector,
  OddHoursDetector,
  PayloadAnomalyDetector,
  RepeatFailuresDetector,
  RetryStormDetector,
  ScopeCreepDetector,
  SequenceJumpDetector,
  SessionAnomalyDetector,
  TimeTravelDetector,
  ValueSpikeDetector,
  anomalyDiagnostics,
  type AnomalyEvent,
  type AnomalyReading,
} from "@co-think/security";

function event(overrides: Partial<AnomalyEvent> = {}): AnomalyEvent {
  return { id: "e-1", at: 1_000, kind: "tool", tool: "fs.read", magnitude: 1, ok: true, ...overrides };
}

function readingFor(readings: readonly AnomalyReading[], detectorId: string): AnomalyReading {
  const found = readings.find((reading) => reading.detectorId === detectorId);
  if (found === undefined) throw new Error(`missing reading for ${detectorId}`);
  return found;
}

describe("anomaly wall", () => {
  it("declares sixteen unique detectors with ready diagnostics", () => {
    expect(DETECTOR_SPECS).toHaveLength(16);
    expect(new Set(DETECTOR_SPECS.map((spec) => spec.id)).size).toBe(16);
    const diagnostics = anomalyDiagnostics();
    expect(diagnostics).toHaveLength(16);
    expect(diagnostics.every((entry) => entry.ready)).toBe(true);
  });

  it("returns one reading per detector per event", () => {
    const wall = new DetectorWall();
    const readings = wall.observe(event());
    expect(readings).toHaveLength(16);
    expect(new Set(readings.map((reading) => reading.detectorId)).size).toBe(16);
  });

  it("fires burst volume on many events in a minute", () => {
    const detector = new BurstVolumeDetector();
    let last = detector.observe(event({ at: 0 }));
    for (let index = 1; index <= 12; index += 1) {
      last = detector.observe(event({ at: index * 1_000 }));
    }
    expect(last.band).toBe("loud");
    expect(last.score).toBe(1);
  });

  it("scores odd hours from the UTC clock", () => {
    const detector = new OddHoursDetector();
    expect(detector.observe(event({ at: Date.UTC(2026, 0, 5, 3, 0, 0) })).score).toBe(0.9);
    expect(detector.observe(event({ at: Date.UTC(2026, 0, 5, 12, 0, 0) })).score).toBe(0);
  });

  it("remembers first use and goes quiet on repeats", () => {
    const detector = new FirstUseDetector();
    const first = detector.observe(event({ tool: "mail.send", kind: "send" }));
    expect(first.band).toBe("loud");
    const second = detector.observe(event({ tool: "mail.send", kind: "send" }));
    expect(second.score).toBe(0);
  });

  it("counts consecutive failures and resets on success", () => {
    const detector = new RepeatFailuresDetector();
    let last = detector.observe(event({ ok: false }));
    for (let index = 0; index < 4; index += 1) last = detector.observe(event({ ok: false }));
    expect(last.score).toBe(1);
    expect(detector.observe(event({ ok: true })).score).toBe(0);
  });

  it("catches magnitude spikes even from a flat baseline", () => {
    const detector = new ValueSpikeDetector();
    for (let index = 0; index < 5; index += 1) detector.observe(event({ magnitude: 10 }));
    const spike = detector.observe(event({ magnitude: 100 }));
    expect(spike.band).toBe("loud");
  });

  it("catches sequence gaps and backwards steps", () => {
    const detector = new SequenceJumpDetector();
    detector.observe(event({ sequence: 1 }));
    expect(detector.observe(event({ sequence: 5 })).score).toBe(0.8);
    expect(detector.observe(event({ sequence: 2 })).score).toBe(1);
  });

  it("scores location changes by travel time", () => {
    const detector = new GeoDriftDetector();
    detector.observe(event({ at: 0, location: "home" }));
    expect(detector.observe(event({ at: 1_000, location: "office" })).score).toBe(1);
    expect(detector.observe(event({ at: 3_000_000, location: "home" })).score).toBe(0.6);
  });

  it("catches session storms", () => {
    const detector = new SessionAnomalyDetector();
    let last = detector.observe(event({ at: 0, session: "s1" }));
    last = detector.observe(event({ at: 1_000, session: "s2" }));
    last = detector.observe(event({ at: 2_000, session: "s3" }));
    last = detector.observe(event({ at: 3_000, session: "s4" }));
    expect(last.score).toBe(0.9);
  });

  it("counts escalation-shaped events", () => {
    const detector = new EscalationAttemptsDetector();
    let last = detector.observe(event({ kind: "permission.denied" }));
    last = detector.observe(event({ kind: "permission.denied" }));
    last = detector.observe(event({ kind: "permission.denied" }));
    expect(last.score).toBe(1);
  });

  it("catches payload size outliers", () => {
    const detector = new PayloadAnomalyDetector();
    for (let index = 0; index < 5; index += 1) detector.observe(event({ payloadBytes: 100 }));
    expect(detector.observe(event({ payloadBytes: 5_000 })).band).toBe("loud");
    expect(detector.observe(event({ payloadBytes: 6_000_000 })).score).toBe(1);
  });

  it("catches retry storms", () => {
    const detector = new RetryStormDetector();
    let last = detector.observe(event({ tool: "web.fetch", at: 0 }));
    for (let index = 1; index < 6; index += 1) last = detector.observe(event({ tool: "web.fetch", at: index }));
    expect(last.score).toBe(1);
  });

  it("catches budget burn inside a window", () => {
    const detector = new BudgetBurnDetector(100);
    let last = detector.observe(event({ at: 0, magnitude: 40 }));
    last = detector.observe(event({ at: 1_000, magnitude: 40 }));
    last = detector.observe(event({ at: 2_000, magnitude: 40 }));
    expect(last.score).toBe(1);
    expect(detector.observe(event({ at: 63_000, magnitude: 0 })).score).toBe(0);
  });

  it("catches denial spikes", () => {
    const detector = new DenialSpikeDetector();
    let last = detector.observe(event({ ok: false }));
    for (let index = 0; index < 4; index += 1) last = detector.observe(event({ ok: false }));
    expect(last.score).toBe(1);
  });

  it("notices a dormant tool returning", () => {
    const detector = new DormantReturnDetector();
    detector.observe(event({ tool: "keys.sign", at: 0 }));
    expect(detector.observe(event({ tool: "keys.sign", at: 25 * 3_600_000 })).score).toBe(1);
    expect(detector.observe(event({ tool: "keys.sign", at: 25 * 3_600_000 + 1_000 })).score).toBe(0);
  });

  it("catches timestamps moving backwards", () => {
    const detector = new TimeTravelDetector();
    detector.observe(event({ at: 100 }));
    expect(detector.observe(event({ at: 50 })).score).toBe(1);
  });

  it("catches scope creep across many tools", () => {
    const detector = new ScopeCreepDetector();
    let last = detector.observe(event({ tool: "t0" }));
    for (let index = 1; index < 15; index += 1) last = detector.observe(event({ tool: `t${index}` }));
    expect(last.score).toBe(1);
  });

  it("is deterministic for a replayed stream and resets cleanly", () => {
    const stream: AnomalyEvent[] = Array.from({ length: 30 }, (_, index) =>
      event({ id: `e-${index}`, at: index * 2_000, magnitude: (index % 7) + 1, ok: index % 5 !== 0, sequence: index }),
    );
    const left = new DetectorWall();
    const right = new DetectorWall();
    const leftReadings = stream.map((entry) => left.observe(entry));
    const rightReadings = stream.map((entry) => right.observe(entry));
    expect(leftReadings).toEqual(rightReadings);
    expect(left.rollup().readings).toBe(30);
    left.reset();
    expect(left.rollup().readings).toBe(0);
  });

  it("returns the loudest non-quiet reading or null", () => {
    const wall = new DetectorWall();
    expect(wall.loudest(event({ at: 0 }))).not.toBeNull();
    const quietWall = new DetectorWall();
    const noon = Date.UTC(2026, 0, 5, 12);
    quietWall.observe(event({ at: noon, tool: "notes.read", kind: "read", magnitude: 0 }));
    const quiet = quietWall.loudest(event({ at: noon, tool: "notes.read", kind: "read", magnitude: 0 }));
    expect(quiet).toBeNull();
  });

  it("keeps the wall's counters honest", () => {
    const wall = new DetectorWall();
    wall.observe(event({ at: 0, payloadBytes: 10 }));
    wall.observe(event({ at: 1, payloadBytes: 10 }));
    const rollup = wall.rollup();
    expect(rollup.readings).toBe(2);
    expect(rollup.loudRate).toBeGreaterThanOrEqual(0);
    expect(rollup.loudRate).toBeLessThanOrEqual(1);
  });
});
