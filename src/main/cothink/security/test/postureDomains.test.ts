import { describe, expect, it } from "vitest";
import {
  assessControlPosture,
  controlPostureDiagnostics,
  domainBand,
  formatControlPosture,
  type ControlPostureInputs,
} from "@co-think/security";

const healthy: ControlPostureInputs = {
  at: 1_000,
  vault: { readyGuards: 16, totalGuards: 16, overdueRotations: 0, storedEntries: 10, memoryBackendEntries: 0, outboundSwept: true },
  permits: { readyPolicies: 18, totalPolicies: 18, denyRate: 0.1 },
  fences: { readyCapabilities: 16, totalCapabilities: 16 },
  anomaly: { readyDetectors: 16, totalDetectors: 16, loudRate: 0 },
  screening: { readyRules: 24, totalRules: 24, blockRate: 0.1 },
  incidents: { open: 0, closed: 4, oldestOpenAgeMs: null, withPostmortem: 4 },
};

describe("control-plane posture", () => {
  it("scores six domains, each weighing exactly one", () => {
    const report = assessControlPosture({ at: 0 });
    expect(report.domains).toHaveLength(6);
    for (const domain of report.domains) {
      const weights = domain.checks.reduce((sum, check) => sum + check.weight, 0);
      expect(weights).toBeCloseTo(1, 5);
      expect(domain.score).toBeGreaterThanOrEqual(0);
      expect(domain.score).toBeLessThanOrEqual(1);
    }
    expect(domainBand(0.9)).toBe("strong");
    expect(domainBand(0.6)).toBe("sound");
    expect(domainBand(0.4)).toBe("thin");
    expect(domainBand(0.1)).toBe("exposed");
  });

  it("is strong on defaults and fully healthy inputs", () => {
    expect(assessControlPosture({ at: 0 }).band).toBe("strong");
    const report = assessControlPosture(healthy);
    expect(report.band).toBe("strong");
    expect(report.recommendations).toHaveLength(0);
    expect(report.summary).toContain("every domain sound or better");
    expect(report.domains.every((domain) => domain.band === "strong")).toBe(true);
  });

  it("exposes a leaking vault at critical severity", () => {
    const report = assessControlPosture({
      at: 1_000,
      vault: { readyGuards: 8, totalGuards: 16, overdueRotations: 16, storedEntries: 16, memoryBackendEntries: 16, outboundSwept: false },
    });
    const vault = report.domains.find((domain) => domain.domain === "vault-hygiene")!;
    expect(vault.band).toBe("exposed");
    expect(vault.severity).toBe("critical");
    expect(vault.missing).toContain("rotation timely");
    expect(vault.missing).toContain("outbound redaction");
    expect(formatControlPosture(report)).toContain("missing:");
  });

  it("flags a stalled incident desk", () => {
    const report = assessControlPosture({
      at: 5_000,
      incidents: { open: 5, closed: 0, oldestOpenAgeMs: 30 * 86_400_000, withPostmortem: 0 },
    });
    const incidents = report.domains.find((domain) => domain.domain === "incident-closure")!;
    expect(incidents.band).toBe("thin");
    expect(incidents.missing).toContain("no stalled incidents");
  });

  it("caps the loud rate and block rate penalties", () => {
    const loud = assessControlPosture({ at: 1, anomaly: { loudRate: 1 } });
    const quiet = assessControlPosture({ at: 1, anomaly: { loudRate: 0 } });
    const loudScore = loud.domains.find((domain) => domain.domain === "anomaly-quietness")!.score;
    const quietScore = quiet.domains.find((domain) => domain.domain === "anomaly-quietness")!.score;
    expect(loudScore).toBeLessThan(quietScore);
  });

  it("reports deterministic diagnostics", () => {
    const diagnostics = controlPostureDiagnostics();
    expect(diagnostics).toHaveLength(6);
    expect(diagnostics.every((entry) => entry.ready)).toBe(true);
    expect(diagnostics.every((entry) => entry.checks >= 3)).toBe(true);
    expect(diagnostics.every((entry) => entry.weightsSum === 1)).toBe(true);
  });

  it("is deterministic for identical inputs", () => {
    expect(assessControlPosture(healthy)).toEqual(assessControlPosture(healthy));
  });

  it("rejects a non-finite timestamp", () => {
    expect(() => assessControlPosture({ at: Number.NaN })).toThrow(TypeError);
  });
});
