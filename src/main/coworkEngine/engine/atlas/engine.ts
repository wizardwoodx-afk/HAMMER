// Atlas composition: one facade over the pure aggregation services.

/**
 * Wires the atlas-owned services against a single in-memory state container,
 * one injected clock and one id factory. There are no subscriptions, timers
 * or host adapters here: the caller feeds envelopes with `ingest`, bus event
 * types with `observe`, and invokes `dispatch` for palette commands.
 */

import { DashboardAggregator } from './dashboard';
import { executePaletteCommand, type ActionRouterDeps } from './actions';
import { resolveAtlasConfig, type AtlasConfig } from './config';
import { OnboardingEngine } from './onboarding';
import { PaletteRegistry } from './palette';
import { PinService } from './pins';
import { NotesService } from './notes';
import { createAtlasState, type AtlasState } from './state';
import { TimelineIngest, TimelineQuery, type TimelineEnvelope } from './timeline';
import type {
  AtlasOptions,
  BusHistoryFacade,
  JsonObject,
  JsonValue,
  Millis,
  PaletteExecutionResult,
} from './types';

/** Options accepted by the atlas composition. */
export interface CreateAtlasOptions {
  readonly facades?: AtlasOptions;
  readonly config?: Partial<AtlasConfig>;
  readonly now: () => Millis;
  readonly newId: (prefix: string) => string;
}

/** The assembled aggregation facade. */
export interface AtlasEngine {
  readonly config: AtlasConfig;
  readonly state: AtlasState;
  readonly dashboard: DashboardAggregator;
  readonly timeline: TimelineQuery;
  readonly palette: PaletteRegistry;
  readonly onboarding: OnboardingEngine;
  readonly pins: PinService;
  readonly notes: NotesService;
  /** Feed one bus envelope into the timeline. */
  ingest(event: TimelineEnvelope, fallbackTs?: Millis): boolean;
  /** Replay a bounded window from an injected history seam. */
  backfill(history: BusHistoryFacade): number;
  /** Feed one bus event type into the onboarding evidence pool. */
  observe(eventType: string): void;
  /** Dispatch one palette command through the action router. */
  dispatch(commandId: string, argsOverride?: JsonObject): PaletteExecutionResult;
  /** Apply timeline retention. */
  sweep(): number;
  /** JSON-safe rollup counters for diagnostics. */
  stats(): JsonObject;
}

/** JSON round-trip used at the router boundary; null on unsupported values. */
function asJson(value: unknown): JsonValue {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
  } catch {
    return null;
  }
}

/** Assemble the atlas facade. */
export function createAtlasEngine(options: CreateAtlasOptions): AtlasEngine {
  const state = createAtlasState();
  const config = resolveAtlasConfig(options.config);
  const facades: AtlasOptions = options.facades ?? {};
  const now = options.now;
  const newId = options.newId;

  const ingest = new TimelineIngest(state);
  const timeline = new TimelineQuery(state, config, now);
  const dashboard = new DashboardAggregator(facades, config, () => timeline.stats(config.dashboardActivityDays));
  const onboarding = new OnboardingEngine(state, facades, now);
  const palette = new PaletteRegistry(state, config, now, newId);
  const pins = new PinService(state, config, now, newId);
  const notes = new NotesService(state, config, now, newId);

  const routerDeps: ActionRouterDeps = {
    ...(facades.missions !== undefined ? { missions: facades.missions } : {}),
    ...(facades.agent !== undefined ? { agent: facades.agent } : {}),
    ...(facades.approvals !== undefined ? { approvals: facades.approvals } : {}),
    pinOps: {
      list: () =>
        pins.list().map((pin) => ({
          id: pin.id,
          kind: pin.kind,
          targetId: pin.targetId,
          label: pin.label,
          createdAt: pin.createdAt,
        })),
      add: (input) => {
        const result = pins.add(input);
        return result.ok ? { ok: true, message: 'pin added' } : { ok: false, message: result.error.message };
      },
      remove: (kind, targetId) => {
        const result = pins.removeByTarget(kind, targetId);
        return result.ok ? { ok: true, message: 'pin removed' } : { ok: false, message: result.error.message };
      },
    },
    noteOps: {
      search: (query) =>
        notes.search({ query, limit: 10 }).map((note) => ({
          id: note.id,
          title: note.title,
          updatedAt: note.updatedAt,
        })),
      create: (input) => {
        const result = notes.create(input);
        return result.ok
          ? { ok: true, id: result.value.id, message: 'note created' }
          : { ok: false, message: result.error.message };
      },
    },
    dashboard: () => asJson(dashboard.snapshot(now())),
    timelinePage: (limit) => asJson(timeline.page({ limit })),
    onboarding: () => asJson(onboarding.refresh()),
  };

  return {
    config,
    state,
    dashboard,
    timeline,
    palette,
    onboarding,
    pins,
    notes,
    ingest: (event, fallbackTs) => ingest.ingestEnvelope(event, fallbackTs ?? now()),
    backfill: (history) => ingest.backfill(history, config.backfillMaxEvents),
    observe: (eventType) => onboarding.observe(eventType),
    dispatch: (commandId, argsOverride) =>
      palette.execute(commandId, argsOverride, (command, args) =>
        executePaletteCommand(command.id, command.kind, args, routerDeps),
      ),
    sweep: () => timeline.sweep(config.timelineRetentionMs, config.timelineMaxRows),
    stats: () => ({
      timelineEntries: timeline.stats(config.dashboardActivityDays).persistedEntries,
      notes: notes.count(),
      pins: asJson(pins.counts()),
      onboardingProgress: onboarding.refresh().progress,
      customCommands: state.customCommandCount(),
    }),
  };
}
