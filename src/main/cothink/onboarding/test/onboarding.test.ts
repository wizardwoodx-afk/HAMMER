import { describe, expect, it } from 'vitest';
import {
  ALL_ONBOARDING_FLOWS,
  ONBOARDING_FLOW_COUNT,
  FirstDelegationFlow,
  firstDelegationFlowMeta,
  OnboardingFlowsXRegistry,
  onboardingFlowsXKeys,
} from '@co-think/onboarding';

describe('onboarding registry', () => {
  it('registers all flows with unique keys', () => {
    expect(ONBOARDING_FLOW_COUNT).toBe(ALL_ONBOARDING_FLOWS.length);
    expect(ONBOARDING_FLOW_COUNT).toBeGreaterThanOrEqual(40);
    const keys = ALL_ONBOARDING_FLOWS.map((f) => f.meta.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...Object.keys(OnboardingFlowsXRegistry)].sort()).toEqual(onboardingFlowsXKeys());
  });
});

describe('onboarding flow', () => {
  it('advances through panels and completes at most once per reset', () => {
    const flow = new FirstDelegationFlow();
    expect(flow.meta.key).toBe('first-delegation');
    expect(firstDelegationFlowMeta.panels).toBe(3);
    const panels = flow.panels();
    expect(panels).toHaveLength(3);
    expect(panels[0]?.action).toBeNull();
    expect(panels[2]?.action).toBe('done');

    expect(flow.advance()).toBe(1);
    expect(flow.advance()).toBe(2);
    expect(flow.advance()).toBeNull();
    expect(flow.advance()).toBeNull();

    const completion = flow.complete(false, 1_234);
    expect(completion.flow).toBe('first-delegation');
    expect(completion.completedAt).toBe(1_234);
    expect(completion.skipped).toBe(false);
    expect(completion.comprehension).toBe(1);
    expect(flow.stats().completions).toBe(1);
    expect(flow.panels()[0]?.index).toBe(0);

    expect(flow.complete(true, 2_000).comprehension).toBe(0.6);
    expect(flow.stats().completions).toBe(2);
    expect(panels[1]?.body).toContain('locally');
  });
});
