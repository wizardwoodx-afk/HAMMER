import { describe, expect, it } from 'vitest';
import { Priority } from '@co-think/shared-contracts';
import {
  DEFAULT_PROACTIVITY_BUDGET,
  ProactiveEngine,
  SuggestionStatus,
  builtinTriggers,
} from '@co-think/proactive';
import { MorningBriefRunner, morningBriefPlaybook } from '../src/playbooks/morning-brief';

const NOW = Date.UTC(2026, 10, 20, 8, 0, 0);

function context(overrides: Record<string, unknown> = {}) {
  return {
    now: NOW,
    quietHours: null,
    energy: {
      at: NOW,
      availableSpoons: 10,
      confidence: 1,
      contributors: [],
      trend: 0,
      narrative: '',
    },
    openTasks: 10,
    overdueTasks: 10,
    minutesSinceLastInteraction: 10,
    inFocusBlock: false,
    upcomingEvent: null,
    dayKey: '2026-11-20',
    ...overrides,
  } as any;
}

function fireTrigger(id = 'test.fire') {
  return { id, description: 'test trigger', weight: 1, evaluate: () => 1 } as const;
}

function playbook(id = 'test.playbook', triggerIds: readonly string[] = ['test.fire']) {
  return {
    id,
    title: id,
    description: 'test playbook',
    triggerIds,
    priority: Priority.High,
    spoonCost: 1,
    autoRunnable: false,
    respectsQuietHours: true,
    maxPerDay: 3,
    cooldownMinutes: 60,
    preview: ['step one'],
  } as const;
}

describe('ProactiveEngine', () => {
  it('registers a library and proposes a firing playbook', () => {
    const engine = new ProactiveEngine();
    engine.registerTrigger(fireTrigger());
    engine.registerPlaybook(playbook());
    expect(engine.librarySize()).toEqual({ triggers: 1, playbooks: 1 });

    const suggestions = engine.tick(context());
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].status).toBe(SuggestionStatus.Proposed);
    expect(suggestions[0].priority).toBe(Priority.High);
    expect(suggestions[0].score).toBeGreaterThanOrEqual(0.2);
    expect(suggestions[0].score).toBeLessThanOrEqual(1);
    expect(engine.pending()).toHaveLength(1);
    expect(engine.diagnostics().suggestionsProposed).toBe(1);
  });

  it('suppresses quiet-hour-respecting playbooks and counts them', () => {
    const engine = new ProactiveEngine();
    engine.registerTrigger(fireTrigger());
    engine.registerPlaybook(playbook());
    const quiet = { start: NOW - 1000, end: NOW + 1000 };
    expect(engine.tick(context({ quietHours: quiet }))).toHaveLength(0);
    expect(engine.diagnostics().suppressedByQuietHours).toBe(1);
  });

  it('applies cooldown between repeated proposals', () => {
    const engine = new ProactiveEngine();
    engine.registerTrigger(fireTrigger());
    engine.registerPlaybook(playbook());
    expect(engine.tick(context())).toHaveLength(1);
    expect(engine.tick(context())).toHaveLength(0);
    expect(engine.diagnostics().suppressedByCooldown).toBe(1);
  });

  it('enforces the no-nag budget and tracks accepted/declined suggestions', () => {
    const engine = new ProactiveEngine({ maxDailySuggestions: 1, maxHourlySuggestions: 1 });
    engine.registerTrigger(fireTrigger());
    engine.registerPlaybook(playbook('a'));
    engine.registerPlaybook(playbook('b'));
    const first = engine.tick(context());
    expect(first).toHaveLength(1);
    expect(engine.diagnostics().suggestionsProposed).toBe(1);

    const accepted = engine.accept(first[0].id);
    expect(accepted?.status).toBe(SuggestionStatus.Accepted);
    expect(engine.accept(first[0].id)).toBeNull();

    const more = new ProactiveEngine();
    more.registerTrigger(fireTrigger());
    more.registerPlaybook(playbook());
    const s = more.tick(context())[0];
    expect(more.decline(s.id)?.status).toBe(SuggestionStatus.Declined);
    expect(more.diagnostics().suggestionsDeclined).toBe(1);
  });

  it('exposes documented builtin trigger intensities', () => {
    const triggers = builtinTriggers();
    expect(triggers.length).toBeGreaterThanOrEqual(10);
    const byId = new Map(triggers.map((t) => [t.id, t]));
    expect(byId.get('overdue.tasks.pile')!.evaluate(context())).toBe(1);
    expect(byId.get('overdue.tasks.pile')!.evaluate(context({ overdueTasks: 0 }))).toBe(0);
    expect(byId.get('energy.low.warning')!.evaluate(context())).toBe(0);
    expect(byId.get('energy.low.warning')!.evaluate(context({ energy: null }))).toBe(0);
    expect(byId.get('calendar.edge.approaching')!.evaluate(context({ upcomingEvent: { title: 'x', inMinutes: 10 } }))).toBe(1);
    expect(byId.get('calendar.edge.approaching')!.evaluate(context({ upcomingEvent: { title: 'x', inMinutes: 40 } }))).toBe(0);
    expect(DEFAULT_PROACTIVITY_BUDGET.maxDailySuggestions).toBe(6);
  });
});

describe('proactive playbook runners', () => {
  it('journals guarded step execution', () => {
    const runner = new MorningBriefRunner();
    const log = runner.run(NOW);
    expect(log.succeeded).toBe(true);
    expect(log.steps.length).toBe(3);
    expect(log.spoonsSpent).toBe(0.5);
    expect(runner.runCount).toBe(1);
    expect(runner.history()).toHaveLength(1);
    expect(morningBriefPlaybook.id).toBe('morning-brief');
    expect(MorningBriefRunner.definition().triggerIds).toEqual(['morning.brief.window']);
  });
});
