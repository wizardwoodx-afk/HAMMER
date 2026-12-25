/** Calibration: isotonic fit (PAVA), Brier improvement, registry. */
import { describe, expect, it } from 'vitest';
import { isotonicFit, isotonicApply, brierScore, calibrateVerifier, CalibrationRegistry } from '../../src/safety/verifiers/calibration.js';
import { ValidationError } from '../../src/core/index.js';

describe('isotonicFit / isotonicApply', () => {
  it('fits a monotone mapping for a monotone relationship', () => {
    const samples = Array.from({ length: 100 }, (_, i) => ({ raw: i / 100, human: Math.min(1, (i / 100) * 0.8 + 0.1) }));
    const steps = isotonicFit(samples);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]!.y).toBeGreaterThanOrEqual(steps[i - 1]!.y);
    }
  });

  it('pools adjacent violators into a non-decreasing sequence', () => {
    const steps = isotonicFit([
      { raw: 0.1, human: 0.9 },
      { raw: 0.5, human: 0.2 },
      { raw: 0.9, human: 0.1 },
    ]);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]!.y).toBeGreaterThanOrEqual(steps[i - 1]!.y);
    }
  });

  it('applies as a step function over [0,1]', () => {
    const steps = [
      { x: 0.4, y: 0.1 },
      { x: 0.8, y: 0.6 },
      { x: 1.0, y: 0.95 },
    ];
    expect(isotonicApply(steps, 0.2)).toBe(0.1);
    expect(isotonicApply(steps, 0.5)).toBe(0.6);
    expect(isotonicApply(steps, 1.0)).toBe(0.95);
    expect(isotonicApply([], 0.7)).toBe(0.7); // identity fallback
  });

  it('throws on empty samples', () => {
    expect(() => isotonicFit([])).toThrow(ValidationError);
  });
});

describe('brierScore', () => {
  it('computes mean squared error', () => {
    expect(brierScore([{ predicted: 1, actual: 1 }, { predicted: 0, actual: 0 }])).toBe(0);
    expect(brierScore([{ predicted: 1, actual: 0 }, { predicted: 0, actual: 1 }])).toBe(1);
    expect(brierScore([{ predicted: 0.5, actual: 0 }])).toBeCloseTo(0.25);
  });
  it('worst-case for empty input (fail-closed)', () => {
    expect(brierScore([])).toBe(1);
  });
});

describe('calibrateVerifier', () => {
  it('improves Brier score on a miscalibrated (over-optimistic) judge', () => {
    // Judge systematically overestimates: human correctness is half the raw score.
    const samples = Array.from({ length: 200 }, (_, i) => {
      const raw = (i % 100) / 99;
      const noise = (i % 7) * 0.005;
      return { verifierId: 'judge-a', raw, human: Math.max(0, Math.min(1, raw * 0.5 + noise)) };
    });
    const report = calibrateVerifier(samples);
    expect(report.calibratedBrier).toBeLessThan(report.rawBrier);
    expect(report.samples).toBe(200);
    expect(report.verifierId).toBe('judge-a');
  });

  it('rejects mixed-verifier samples', () => {
    expect(() => calibrateVerifier([
      { verifierId: 'a', raw: 0.5, human: 1 },
      { verifierId: 'b', raw: 0.5, human: 0 },
    ])).toThrow(ValidationError);
  });

  it('reports reliability bins', () => {
    const samples = Array.from({ length: 50 }, (_, i) => ({ verifierId: 'j', raw: i / 49, human: i / 49 }));
    const report = calibrateVerifier(samples);
    expect(report.bins).toHaveLength(5);
    expect(report.bins.reduce((a, b) => a + b.count, 0)).toBe(50);
    expect(report.bins.every((b) => b.count > 0)).toBe(true);
  });
});

describe('CalibrationRegistry', () => {
  it('calibrates fitted verifiers, identity for unfitted ones', () => {
    const reg = new CalibrationRegistry();
    reg.fit(Array.from({ length: 30 }, (_, i) => ({ verifierId: 'j1', raw: i / 29, human: i / 29 })));
    expect(reg.isCalibrated('j1')).toBe(true);
    expect(reg.isCalibrated('unknown')).toBe(false);
    const calibrated = reg.calibrate('j1', 0.5);
    expect(calibrated).toBeGreaterThanOrEqual(0);
    expect(reg.calibrate('unknown', 0.7)).toBe(0.7);
  });
});
