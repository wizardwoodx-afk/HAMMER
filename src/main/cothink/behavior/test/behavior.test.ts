import { describe, expect, it } from 'vitest';
import {
  BehaviorEngine,
  BehaviorChannel,
  BehaviorEventKind,
  InteractionFeedbackKind,
  BEHAVIOR_TRACKERS,
  BEHAVIOR_SIGNALS,
  STYLE_REGISTERS,
  VOICE_RECIPES,
  MESSAGE_TYPES,
  PRIVACY_GUARDS,
  TRACKER_COUNT,
  SIGNAL_COUNT,
  STYLE_REGISTER_COUNT,
  VOICE_RECIPE_COUNT,
  RHYTHM_MINER_COUNT,
  WORKING_STYLE_LENS_COUNT,
  LEARNING_MODE_COUNT,
  PRIVACY_GUARD_COUNT,
  PROFILE_AUDITOR_COUNT,
  extractAllSignals,
  screenThroughGuards,
  guardSummary,
  allTrackerReadings,
  anomalousTrackers,
  mineAllRhythms,
  classifyWorkingStyle,
  auditProfile,
  draftWithRecipe,
  fallbackWithRecipe,
  subjectWithRecipe,
  type BehaviorEvent,
  type BehaviorChannelValue,
} from '@co-think/behavior';

// Guard screens bound events by the wall clock, so anchor fixtures to now.
const NOW = Date.now();
const HOUR = 3_600_000;

function event(id: string, kind: BehaviorEvent['kind'], at: number, channel: BehaviorChannelValue = BehaviorChannel.Email, metadata: BehaviorEvent['metadata'] = {}): BehaviorEvent {
  return { id, kind, at, channel, metadata: { consent: true, ...metadata } };
}

function engine(): BehaviorEngine {
  return new BehaviorEngine({ now: () => NOW, consentedChannels: ['*'] });
}

describe('behavior registry catalogs', () => {
  it('declares every real module family with consistent counts', () => {
    expect(TRACKER_COUNT).toBe(BEHAVIOR_TRACKERS.length);
    expect(SIGNAL_COUNT).toBe(BEHAVIOR_SIGNALS.length);
    expect(STYLE_REGISTER_COUNT).toBe(STYLE_REGISTERS.length);
    expect(VOICE_RECIPE_COUNT).toBe(VOICE_RECIPES.length);
    expect(PRIVACY_GUARD_COUNT).toBe(PRIVACY_GUARDS.length);
    expect(TRACKER_COUNT).toBeGreaterThanOrEqual(60);
    expect(SIGNAL_COUNT).toBeGreaterThanOrEqual(40);
    expect(RHYTHM_MINER_COUNT).toBeGreaterThanOrEqual(40);
    expect(WORKING_STYLE_LENS_COUNT).toBeGreaterThanOrEqual(20);
    expect(LEARNING_MODE_COUNT).toBe(28);
    expect(PROFILE_AUDITOR_COUNT).toBeGreaterThanOrEqual(20);
    expect(MESSAGE_TYPES.length).toBeGreaterThan(5);
  });

  it('keeps guard ids unique and blocking guards present', () => {
    const ids = PRIVACY_GUARDS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(PRIVACY_GUARDS.filter((g) => g.blocking).length).toBeGreaterThan(10);
  });
});

describe('BehaviorEngine ingestion and privacy', () => {
  it('blocks sensitive events through the real privacy chain before storing them', () => {
    const e = engine();
    const sensitive = event('health-1', BehaviorEventKind.MessageSent, NOW, BehaviorChannel.Chat, { topic: 'doctor appointment' });
    const benign = event('ok-1', BehaviorEventKind.MessageSent, NOW, BehaviorChannel.Chat, { topic: 'plain' });

    const verdict = screenThroughGuards(sensitive);
    expect(verdict.allowed).toBe(false);
    expect(verdict.blockedBy).toContain('health');

    expect(e.observe(sensitive).accepted).toBe(false);
    expect(e.observe(benign).accepted).toBe(true);
    const diag = e.diagnostics();
    expect(diag.accepted).toBe(1);
    expect(diag.rejected).toBe(1);
    expect(diag.events).toBe(1);
    expect(diag.guards).toBe(PRIVACY_GUARD_COUNT);
  });

  it('requires consent per channel and honors revoke', () => {
    const e = new BehaviorEngine({ now: () => NOW, consentedChannels: [BehaviorChannel.Email] });
    expect(e.observe(event('em', BehaviorEventKind.MessageSent, NOW, BehaviorChannel.Email)).accepted).toBe(true);
    const blocked = e.observe(event('ch', BehaviorEventKind.MessageSent, NOW, BehaviorChannel.Chat));
    expect(blocked.accepted).toBe(false);
    expect(blocked.reason).toContain('consent');

    e.grantConsent(BehaviorChannel.Chat);
    expect(e.observe(event('ch2', BehaviorEventKind.MessageSent, NOW, BehaviorChannel.Chat)).accepted).toBe(true);
    e.revokeConsent(BehaviorChannel.Chat);
    expect(e.observe(event('ch3', BehaviorEventKind.MessageSent, NOW, BehaviorChannel.Chat)).accepted).toBe(false);
  });

  it('keeps text observation behind the consent guard and extracts features only', () => {
    const e = engine();
    // The engine's text probe carries no per-event consent metadata, so the real
    // consent gate screens it out. No raw text is persisted on the rejection path.
    const result = e.observeText(BehaviorChannel.Email, 'Hi team! Could you review this? 🎉', NOW);
    expect(result.accepted).toBe(false);
    expect(result.reason).toContain('blocked by');
    expect(e.diagnostics().events).toBe(0);

    const blocked = e.observeText(BehaviorChannel.Email, 'my diagnosis and medication', NOW);
    expect(blocked.accepted).toBe(false);

    // The signal extractor itself is the real feature boundary.
    const features = extractAllSignals(['Hi team! Could you review this? 🎉']);
    const keys = Object.keys(features);
    expect(keys.length).toBeGreaterThan(40);
    const exclaimKey = keys.find((k) => /exclaim/i.test(k))!;
    const emojiKey = keys.find((k) => /emoji/i.test(k))!;
    const questionKey = keys.find((k) => /question/i.test(k))!;
    expect(features[exclaimKey]!.raw).toBeGreaterThan(0);
    expect(features[emojiKey]!.raw).toBeGreaterThan(0);
    expect(features[questionKey]!.raw).toBeGreaterThan(0);
    expect(features[exclaimKey]!.confidence).toBeGreaterThanOrEqual(0);
  });

  it('enforces deterministic retention and lossless snapshot/restore', () => {
    const t0 = NOW - 60 * 86_400_000;
    const e = new BehaviorEngine({ now: () => NOW, consentedChannels: ['*'], retentionDays: 30 });
    e.observe(event('old', BehaviorEventKind.MessageSent, t0));
    e.observe(event('fresh', BehaviorEventKind.MessageSent, NOW));
    expect(e.sweepRetention()).toBe(1);
    expect(e.diagnostics().events).toBe(1);
    expect(e.diagnostics().purgedEvents).toBe(1);

    const e2 = engine();
    e2.observe(event('a', BehaviorEventKind.MessageSent, NOW));
    e2.recordFeedback(InteractionFeedbackKind.Rewarded, 's1', 'email', 0.8);
    const before = e2.snapshot();
    const e3 = engine();
    e3.restore(before);
    expect(e3.snapshot()).toEqual(before);
    expect(e3.diagnostics()).toEqual(e2.diagnostics());
  });
});

describe('learned profile and voice', () => {
  it('builds a profile with evidenced attributes and bounded axes', () => {
    const e = engine();
    expect(e.observe(event('e1', BehaviorEventKind.MessageSent, NOW)).accepted).toBe(true);
    expect(e.observe(event('e2', BehaviorEventKind.MessageSent, NOW + 1)).accepted).toBe(true);
    e.recordFeedback(InteractionFeedbackKind.Accepted, 'd1', 'email', 1);
    const p = e.profile();
    for (const axis of Object.values(p.styleVector)) {
      expect(axis).toBeGreaterThanOrEqual(0);
      expect(axis).toBeLessThanOrEqual(1);
    }
    expect(p.version).toBe(2);
    expect(p.attributes.length).toBeGreaterThanOrEqual(1);
    for (const a of p.attributes) {
      expect(a.confidence).toBeGreaterThanOrEqual(0);
      expect(a.sampleSize).toBeGreaterThanOrEqual(0);
      expect(['observed', 'stated', 'inferred']).toContain(a.source);
    }
    expect(p.attributes.find((a) => a.key === 'preference.email')?.source).toBe('inferred');
    expect(p.updatedAt).toBe(NOW);
  });

  it('learns feedback direction and keeps counts', () => {
    const e = engine();
    e.recordFeedback(InteractionFeedbackKind.Accepted, 's', 'chat', 1);
    const up = e.profile().attributes.find((a) => a.key === 'preference.chat')!.value as number;
    e.recordFeedback(InteractionFeedbackKind.Annoyed, 's', 'chat', 1);
    const down = e.profile().attributes.find((a) => a.key === 'preference.chat')!.value as number;
    expect(up).toBeGreaterThan(0.5);
    expect(down).toBeLessThan(up);
    expect(e.feedbackCounts().accepted).toBe(1);
    expect(e.feedbackCounts().annoyed).toBe(1);
  });

  it('matches style and drafts real recipes with bounded scores', () => {
    const e = engine();
    const loud = e.styleMatch('HEY!!! 🎉');
    const quiet = e.styleMatch('Regarding the attached document.');
    expect(loud.overall).toBeGreaterThanOrEqual(0);
    expect(loud.overall).toBeLessThanOrEqual(1);
    expect(loud.axisDeltas.length).toBe(6);
    expect(loud.verdict.length).toBeGreaterThan(0);
    expect(loud.punctuationDelta).toBeGreaterThanOrEqual(0);
    expect(quiet.punctuationDelta).toBeGreaterThanOrEqual(0);
    // The extractor distinguishes the two texts even before they reach the cache.
    const loudFeatures = extractAllSignals(['HEY!!! 🎉']);
    const quietFeatures = extractAllSignals(['Regarding the attached document.']);
    const exclaimKey = Object.keys(loudFeatures).find((k) => /exclaim/i.test(k))!;
    expect(loudFeatures[exclaimKey]!.raw).toBeGreaterThan(quietFeatures[exclaimKey]!.raw);

    const type = MESSAGE_TYPES[0]!;
    const request = { messageType: type, channel: BehaviorChannel.Email, facts: ['The build finished', 'All checks passed'] };
    const draft = e.draftInVoice(request);
    expect(draft).not.toBeNull();
    expect(draft!.text.length).toBeGreaterThan(0);
    expect(draft!.matchScore).toBeGreaterThanOrEqual(0);
    expect(draft!.matchScore).toBeLessThanOrEqual(1);
    expect(e.subjectFor(request).length).toBeGreaterThan(0);
    expect(e.draftableMessageTypes()).toEqual(MESSAGE_TYPES);
  });

  it('keeps recipe drafting deterministic and fallback non-empty', () => {
    const recipe = VOICE_RECIPES[0]!;
    const voice = { formality: 0.5, warmth: 0.5, brevity: 0.5, intensity: 0.5, playfulness: 0.5, precision: 0.5 };
    const request = { messageType: recipe.messageType, channel: BehaviorChannel.Chat, facts: ['fact one', 'fact two'] };
    expect(draftWithRecipe(recipe.id, request, voice)).toBe(draftWithRecipe(recipe.id, request, voice));
    expect(fallbackWithRecipe(recipe.id, request.facts).length).toBeGreaterThan(0);
    expect(subjectWithRecipe(recipe.id, request).length).toBeGreaterThan(0);
  });
});

describe('trackers, rhythms, working style and audit', () => {
  it('computes tracker readings and anomalies from real events', () => {
    const events: BehaviorEvent[] = [];
    for (let i = 0; i < 12; i++) {
      events.push(event(`m${i}`, BehaviorEventKind.MessageSent, NOW - i * HOUR, BehaviorChannel.Chat));
    }
    const readings = allTrackerReadings(events, NOW - 24 * HOUR, NOW);
    expect(readings.length).toBe(TRACKER_COUNT);
    expect(readings.some((r) => r.trackerId === 'message-sent')).toBe(true);
    expect(readings.every((r) => r.anomaly >= 0 && r.anomaly <= 1)).toBe(true);
    expect(Array.isArray(anomalousTrackers(events, NOW - 24 * HOUR, NOW))).toBe(true);

    const e = engine();
    events.forEach((ev) => e.observe(ev));
    expect(e.trackers().length).toBe(TRACKER_COUNT);
    expect(e.trackersFor(BehaviorEventKind.MessageSent).length).toBeGreaterThan(0);
  });

  it('mines rhythms and classifies working style from synthetic history', () => {
    // Rhythm miners bound their histograms by the wall clock, so anchor the
    // synthetic history to the current day rather than a fixed calendar date.
    const base = Date.now();
    const events: BehaviorEvent[] = [];
    for (let day = 0; day < 10; day++) {
      for (let h = 9; h < 12; h++) {
        events.push(event(`f${day}-${h}`, BehaviorEventKind.AppFocus, base - (10 - day) * 86_400_000 + h * HOUR, BehaviorChannel.Docs, { durationMs: 45 * 60_000 }));
      }
      events.push(event(`s${day}`, BehaviorEventKind.SessionStart, base - (10 - day) * 86_400_000 + 9 * HOUR));
    }
    const rhythms = mineAllRhythms(events);
    expect(rhythms.length).toBe(RHYTHM_MINER_COUNT);
    expect(rhythms.some((r) => r.strength > 0)).toBe(true);
    expect(rhythms.every((r) => r.windows.every((w) => w.startHour >= 0 && w.endHour <= 24))).toBe(true);
    const lenses = classifyWorkingStyle(events, NOW);
    expect(lenses.length).toBe(WORKING_STYLE_LENS_COUNT);
    expect(lenses.every((l) => l.confidence >= 0 && l.confidence <= 1)).toBe(true);
  });

  it('audits the profile and reports guard coverage', () => {
    const e = engine();
    e.observeText(BehaviorChannel.Email, 'Hi team, please review the attached plan.', NOW);
    const audit = e.audit();
    expect(audit.score).toBeGreaterThanOrEqual(0);
    expect(audit.score).toBeLessThanOrEqual(1);
    expect(Array.isArray(audit.findings)).toBe(true);
    expect(auditProfile(e.profile(), NOW).length).toBe(PROFILE_AUDITOR_COUNT);

    expect(e.guardInventory().length).toBe(PRIVACY_GUARD_COUNT);
    const report = e.privacyReport();
    expect(Object.keys(report).length).toBe(PRIVACY_GUARD_COUNT);
    const summary = guardSummary([event('x', BehaviorEventKind.MessageSent, NOW, BehaviorChannel.Email)]);
    expect(summary['health-category'].total).toBe(1);
    expect(summary['health-category'].rejected).toBe(0);
  });
});
