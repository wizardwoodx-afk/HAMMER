import { describe, expect, it } from 'vitest';
import { FOCUS_RULE_CATALOG, ruleById } from '../catalog/rules.js';

describe('focus rule catalog', () => {
  it('ships the full tuning catalog with unique ids', () => {
    expect(FOCUS_RULE_CATALOG.length).toBeGreaterThanOrEqual(100);
    expect(new Set(FOCUS_RULE_CATALOG.map((rule) => rule.id)).size).toBe(FOCUS_RULE_CATALOG.length);
  });

  it('keeps every record inside bounded ranges', () => {
    for (const rule of FOCUS_RULE_CATALOG) {
      expect(rule.threshold).toBeGreaterThan(0);
      expect(rule.maxLevel).toBeGreaterThanOrEqual(1);
      expect(rule.maxLevel).toBeLessThanOrEqual(10);
      expect(rule.cooldownMinutes).toBeGreaterThan(0);
      expect(rule.cooldownMinutes).toBeLessThanOrEqual(10_000);
      expect(rule.premise.length).toBeGreaterThan(0);
    }
  });

  it('resolves a rule by id and reports unknown ids', () => {
    const first = FOCUS_RULE_CATALOG[0]!;
    expect(ruleById(first.id)).toBe(first);
    expect(ruleById('not-a-rule')).toBeUndefined();
  });
});
