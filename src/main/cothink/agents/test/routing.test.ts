import { describe, expect, it } from 'vitest';
import {
  ALL_ROLE_CLASSES,
  ROLE_COUNT,
  extendedRoster,
  specResearcherScore,
  specResearcherRank,
  specResearcherValidate,
  specResearcherDescribe,
  routingStandardFiveRender,
  routingStandardFiveMissing,
  routingStandardFiveFires,
  AgentRoutingTemplatesRegistry,
  agentRoutingTemplatesKeys,
} from '@co-think/agents';

describe('role registry', () => {
  it('enumerates every role class and exposes a roster', () => {
    expect(ROLE_COUNT).toBe(ALL_ROLE_CLASSES.length);
    expect(ROLE_COUNT).toBeGreaterThan(100);
    const roster = extendedRoster();
    expect(roster).toHaveLength(ROLE_COUNT);
    expect(roster[0]?.descriptor.name).toBeTruthy();
    expect(new Set(roster.map((r) => r.descriptor.name)).size).toBe(ROLE_COUNT);
  });
});

describe('role profiles', () => {
  it('scores and ranks items stably', () => {
    const score = specResearcherScore({ id: 'a', metrics: { depth: 1, citation: 1, speed: 0 } });
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThanOrEqual(1);
    expect(specResearcherScore({ id: 'b', metrics: {} })).toBe(0);

    const ranked = specResearcherRank([
      { id: 'low', metrics: { depth: 0.1 } },
      { id: 'high', metrics: { depth: 1, citation: 1 } },
      { id: 'tie-a', metrics: { depth: 1, citation: 1 } },
      { id: 'tie-b', metrics: { depth: 1, citation: 1 } },
    ]);
    expect(ranked[0]?.id).toBe('high');
    expect(ranked[1]?.id).toBe('tie-a');
    expect(ranked[2]?.id).toBe('tie-b');
    expect(specResearcherValidate()).toEqual([]);
    expect(specResearcherDescribe()).toContain('budget');
  });
});

describe('routing templates', () => {
  it('renders sections, reports missing required ones, and matches triggers', () => {
    const rendered = routingStandardFiveRender({
      planner: '  structure first \n second line ',
      researcher: 'evidence',
    });
    expect(rendered.title).toBe('Standard Five Roles');
    expect(rendered.sections.length).toBeGreaterThan(0);
    expect(routingStandardFiveMissing({ planner: 'done' })).toContain('researcher');
    expect(routingStandardFiveFires(['default'])).toBe(true);
    expect(routingStandardFiveFires(['unknown'])).toBe(false);
    const keys = agentRoutingTemplatesKeys();
    expect(keys).toHaveLength(6);
    expect([...Object.keys(AgentRoutingTemplatesRegistry)].sort()).toEqual(keys);
  });
});
