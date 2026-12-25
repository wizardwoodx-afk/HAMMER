/**
 * PROPRIETARY - SelfImpulse RSIRALS
 * The self-evolution stage — one bounded pipeline woven into the existing
 * tri-loop, not a parallel brain:
 *
 *   fast-loop reconcile / app signals ──► OutcomeHarvester (ground truth)
 *        ──► ReflectionDistiller (compact lessons)
 *        ──► StrategyUpdater (bounded parameters + prompt fragments)
 *        ──► RegressionGuard (golden set must not drop, else revert + suspend)
 *        ──► evolutionStore (one JSON file beside the other cognitive stores)
 *
 * Everything the loop changes about the substrate is visible to the person as
 * a plain-language list with a switch per item, and one whole-wave revert.
 */

import type { TaskEvent } from '@shared/types';
import { subscribeTaskEvents } from '../../../emitter';
import { EVOLUTION_LIMITS } from './types';
import type { Episode, EvolutionRecord, OutcomeSignal, SubstrateTuning, TuningChange } from './types';
import { OutcomeHarvester, signalFromTaskEvent } from './episodeHarvester';
import { decayedConfidence, distillEpisodes } from './lessonDistiller';
import { proposeTuning, sanitizeTuning, DEFAULT_TUNING } from './strategyUpdater';
import { RegressionGuard } from './regressionGuard';
import { loadEvolutionRecord, saveEvolutionRecord } from './evolutionStore';

export interface SettleSummary {
  lessonsCreated: number;
  episodesConsumed: number;
  episodesPending: number;
  lessonsTotal: number;
  tuningChanges: TuningChange[];
  guard: 'nothing-to-guard' | 'committed' | 'reverted';
  guardReason: string | null;
  generation: number;
}

export interface LearnedEntry {
  id: string;
  text: string;
  enabled: boolean;
  suspendedByGuard: boolean;
  confidence: number;
  sightings: number;
  lastReinforcedAt: number;
}

export class SelfEvolutionStage {
  private readonly harvester = new OutcomeHarvester();
  private record: EvolutionRecord = emptyRecordSeed();
  private loaded = false;
  private queue: Promise<unknown> = Promise.resolve();
  private fragmentsCache: string[] = [];

  constructor(private readonly now: () => number = () => Date.now()) {}

  private async ensureLoaded(): Promise<EvolutionRecord> {
    if (!this.loaded) {
      this.record = await loadEvolutionRecord();
      this.harvester.load(this.record.episodes);
      this.fragmentsCache = [...this.record.tuning.fragments];
      this.loaded = true;
    }
    return this.record;
  }

  /** Serialize every mutation of the record onto one chain (attendant pattern). */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /* ------------------------------------------------------------------ *
   * Intake — the harvester's front door
   * ------------------------------------------------------------------ */

  public observe(signal: OutcomeSignal): Promise<Episode | null> {
    const intake = this.enqueue(async () => {
      const record = await this.ensureLoaded();
      const episode = this.harvester.record(signal, this.now());
      if (!episode) return null;
      record.episodes = this.harvester.snapshot();
      await saveEvolutionRecord(record, this.now());
      return episode;
    });

    /* Nothing else ever ran the wave: evolveNow() had no non-test caller, so
     * episodes accumulated and were never distilled. Settling is queued, not
     * awaited, because settle() takes the same queue this call is still on. */
    return intake.then((episode) => {
      if (episode && this.harvester.pending().length >= EVOLUTION_LIMITS.episodesPerSettle) {
        this.settle().catch((error: unknown) => {
          console.error(
            `[rsirals-evolve] settle wave failed: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      }
      return episode;
    });
  }

  /**
   * Hook the process-wide task event seam. Only measured failures are
   * harvestable from it; accept/reject/undo arrive through explicit observe()
   * calls at their owning seams. Returns the unsubscribe handle.
   */
  public attachTaskEventFeed(): () => void {
    return subscribeTaskEvents((event: TaskEvent) => {
      const signal = signalFromTaskEvent(event as unknown as { type: string });
      if (!signal) return;
      this.observe(signal).catch((error: unknown) => {
        console.error(`[rsirals-evolve] event intake failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    });
  }

  /* ------------------------------------------------------------------ *
   * Settlement — distill, propose, guard, commit
   * ------------------------------------------------------------------ */

  public settle(): Promise<SettleSummary> {
    return this.enqueue(async () => {
      const record = await this.ensureLoaded();
      const at = this.now();

      const distilled = distillEpisodes(this.harvester.pending(), record.lessons, at);
      this.harvester.discard(distilled.consumedEpisodeIds);
      let lessons = distilled.lessons;

      const proposal = proposeTuning(record.tuning, lessons, at);
      let guard: SettleSummary['guard'] = 'nothing-to-guard';
      let guardReason: string | null = null;

      if (proposal.changes.length > 0) {
        const baseline = record.guard.baselinePassRate ?? RegressionGuard.initialBaseline();
        const verdict = new RegressionGuard(baseline).assess(proposal.tuning, proposal.batchLessonIds, at);
        record.guard.baselinePassRate = baseline;
        if (verdict.committed) {
          record.tuningHistory = [...record.tuningHistory, record.tuning].slice(-EVOLUTION_LIMITS.tuningHistoryCap);
          record.tuning = verdictAppliedTuning(proposal.tuning);
          record.changes = [...record.changes, ...proposal.changes].slice(-EVOLUTION_LIMITS.changeLogCap);
          guard = 'committed';
        } else {
          const suspended = new Set(verdict.suspendLessonIds);
          lessons = lessons.map((lesson) =>
            suspended.has(lesson.id) ? { ...lesson, suspendedByGuard: true } : lesson
          );
          if (verdict.event) {
            record.guard.events = [...record.guard.events, verdict.event].slice(-EVOLUTION_LIMITS.guardEventCap);
            guardReason = verdict.event.reason;
          }
          guard = 'reverted';
        }
      }

      record.episodes = this.harvester.snapshot();
      record.lessons = lessons;
      this.fragmentsCache = [...record.tuning.fragments];
      await saveEvolutionRecord(record, at);

      return {
        lessonsCreated: distilled.created.length,
        episodesConsumed: distilled.consumedEpisodeIds.length,
        episodesPending: record.episodes.length,
        lessonsTotal: record.lessons.length,
        tuningChanges: guard === 'committed' ? proposal.changes : [],
        guard,
        guardReason,
        generation: record.tuning.generation
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * The person's controls — visible, plain, effective immediately
   * ------------------------------------------------------------------ */

  public learned(): Promise<LearnedEntry[]> {
    return this.enqueue(async () => {
      const record = await this.ensureLoaded();
      const at = this.now();
      return record.lessons
        .map((lesson) => ({
          id: lesson.id,
          text: lesson.text,
          enabled: lesson.enabled,
          suspendedByGuard: lesson.suspendedByGuard,
          confidence: Number(decayedConfidence(lesson, at).toFixed(3)),
          sightings: lesson.sightings,
          lastReinforcedAt: lesson.lastReinforcedAt
        }))
        .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.confidence - a.confidence || b.lastReinforcedAt - a.lastReinforcedAt);
    });
  }

  /**
   * The switch in Settings. Turning a lesson back on also clears the guard's
   * suspension — the person's word outranks the guard, and the next settle
   * re-gates it. The text of a disabled lesson is pulled from live fragments.
   */
  public setLessonEnabled(id: string, enabled: boolean): Promise<boolean> {
    return this.enqueue(async () => {
      const record = await this.ensureLoaded();
      const lesson = record.lessons.find((candidate) => candidate.id === id);
      if (!lesson) return false;
      lesson.enabled = enabled;
      if (enabled) lesson.suspendedByGuard = false;
      else {
        record.tuning.fragments = record.tuning.fragments.filter((fragment) => fragment !== lesson.text);
        this.fragmentsCache = [...record.tuning.fragments];
      }
      await saveEvolutionRecord(record, this.now());
      return true;
    });
  }

  /** One-step revert of the last committed wave. Auditable as a change row. */
  public revertTuning(): Promise<boolean> {
    return this.enqueue(async () => {
      const record = await this.ensureLoaded();
      const previous = record.tuningHistory[record.tuningHistory.length - 1];
      if (!previous) return false;
      record.tuningHistory = record.tuningHistory.slice(0, -1);
      // Defense in depth: a history entry is re-bounded before it can drive anything.
      record.tuning = sanitizeTuning(previous);
      record.changes = [
        ...record.changes,
        {
          id: `chg-revert-${this.now()}`,
          at: this.now(),
          generation: record.tuning.generation,
          param: 'revert',
          from: 'current wave',
          to: `generation ${record.tuning.generation}`,
          lessonIds: [],
          bound: 'whole-wave revert requested'
        }
      ].slice(-EVOLUTION_LIMITS.changeLogCap);
      this.fragmentsCache = [...record.tuning.fragments];
      await saveEvolutionRecord(record, this.now());
      return true;
    });
  }

  /* ------------------------------------------------------------------ *
   * Reads the substrate uses while it acts
   * ------------------------------------------------------------------ */

  /** Sync by design: the fast loop cannot await on a learning read. */
  public tuningSync(): SubstrateTuning {
    return this.loaded ? this.record.tuning : DEFAULT_TUNING;
  }

  public fragmentsSync(): string[] {
    return [...this.fragmentsCache].slice(0, 2);
  }

  public async status(): Promise<{
    generation: number;
    probeBias: number;
    safetyEscalation: boolean;
    skillAutoRoute: boolean;
    fragments: string[];
    baselinePassRate: number | null;
    lastGuardReason: string | null;
    pendingEpisodes: number;
    lessonCount: number;
  }> {
    return this.enqueue(async () => {
      const record = await this.ensureLoaded();
      return {
        generation: record.tuning.generation,
        probeBias: record.tuning.probeBias,
        safetyEscalation: record.tuning.safetyEscalation,
        skillAutoRoute: record.tuning.skillAutoRoute,
        fragments: [...record.tuning.fragments],
        baselinePassRate: record.guard.baselinePassRate,
        lastGuardReason: record.guard.events[record.guard.events.length - 1]?.reason ?? null,
        pendingEpisodes: record.episodes.length,
        lessonCount: record.lessons.length
      };
    });
  }

  /** Test/reset seam only. */
  public async resetForTests(): Promise<void> {
    return this.enqueue(async () => {
      this.record = emptyRecordSeed();
      this.harvester.load([]);
      this.fragmentsCache = [];
      this.loaded = true;
      await saveEvolutionRecord(this.record, this.now());
    });
  }
}

function emptyRecordSeed(): EvolutionRecord {
  return {
    version: 1,
    episodes: [],
    lessons: [],
    tuning: { ...DEFAULT_TUNING },
    tuningHistory: [],
    changes: [],
    guard: { baselinePassRate: null, events: [] },
    updatedAt: 0
  };
}

/** The committed tuning is re-sanitized at the door — defense in depth. */
function verdictAppliedTuning(tuning: SubstrateTuning): SubstrateTuning {
  return {
    ...tuning,
    probeBias: Math.max(EVOLUTION_LIMITS.probeBias.min, Math.min(EVOLUTION_LIMITS.probeBias.max, tuning.probeBias)),
    fragments: tuning.fragments.slice(0, EVOLUTION_LIMITS.fragmentCap).map((f) => f.slice(0, EVOLUTION_LIMITS.fragmentChars))
  };
}

/** Process-wide stage: the engine's loop and the Settings surface share one brain. */
export const rsiralsEvolution = new SelfEvolutionStage();
