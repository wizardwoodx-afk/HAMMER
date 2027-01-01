/**
 * The resilience registry: every family member wired together behind one
 * injectable object.
 *
 * Construction takes a Clock (and optionally a Scheduler for the watchdog);
 * nothing here reads the wall clock or creates a timer. `diagnostics(at)`
 * is a pure snapshot over the current state of the health registry, the
 * breaker wall, the ladders, the SLO ledger, the watchdog, and the timeline.
 */

import { ManualClock, ManualScheduler, systemClock, systemScheduler, type Clock, type Scheduler } from './clock.js'
import { BreakerWall } from './breaker.js'
import { LadderRegistry } from './degrade.js'
import { HealthRegistry } from './health.js'
import { SloTracker } from './slo.js'
import { Timeline } from './timeline.js'
import { StallWatch, Watchdog } from './watchdog.js'

/** Version of this resilience library. */
export const RESILIENCE_VERSION = '0.1.0'

/** Construction options for the registry. */
export interface ResilienceOptions {
  readonly clock?: Clock
  readonly scheduler?: Scheduler
  readonly watchdogDeadlineMs?: number
  readonly timelineCapacity?: number
  readonly stallRecordLimit?: number
  readonly sloMaxSamples?: number
}

/** One snapshot of the whole family. */
export interface ResilienceDiagnostics {
  readonly version: string
  readonly at: number
  readonly health: {
    readonly probes: number
    readonly healthy: number
    readonly flaky: number
    readonly failing: number
    readonly worst: string
  }
  readonly breakers: {
    readonly breakers: number
    readonly closed: number
    readonly open: number
    readonly halfOpen: number
    readonly anyOpen: boolean
  }
  readonly ladders: {
    readonly ladders: number
    readonly atFull: number
    readonly degraded: number
    readonly worst: string | null
  }
  readonly slos: {
    readonly objectives: number
    readonly samples: number
    readonly burning: number
  }
  readonly watchdog: {
    readonly guards: number
    readonly timeouts: number
    readonly aborts: number
    readonly stalls: number
    readonly interventions: number
  }
  readonly timeline: {
    readonly records: number
    readonly capacity: number
  }
}

/** The resilience family as one object. */
export class ResilienceRegistry {
  readonly clock: Clock
  readonly health: HealthRegistry
  readonly breakers: BreakerWall
  readonly ladders: LadderRegistry
  readonly slos: SloTracker
  readonly watchdog: Watchdog
  readonly stalls: StallWatch
  readonly timeline: Timeline

  constructor(options: ResilienceOptions = {}) {
    this.clock = options.clock ?? systemClock
    this.health = new HealthRegistry()
    this.breakers = new BreakerWall()
    this.ladders = new LadderRegistry()
    this.slos = new SloTracker({ maxSamplesPerObjective: options.sloMaxSamples })
    this.watchdog = new Watchdog({
      clock: this.clock,
      scheduler: options.scheduler ?? systemScheduler,
      defaultDeadlineMs: options.watchdogDeadlineMs
    })
    this.stalls = new StallWatch({ recordLimit: options.stallRecordLimit })
    this.timeline = new Timeline({ capacity: options.timelineCapacity })
  }

  /** Snapshot every family member at `at` (defaults to the injected clock). */
  diagnostics(at: number = this.clock.now()): ResilienceDiagnostics {
    const health = this.health.rollup()
    const breakers = this.breakers.rollup()
    const ladders = this.ladders.rollup()
    const slos = this.slos.stats()
    const watchdog = this.watchdog.stats()
    const stalls = this.stalls.stats()
    return {
      version: RESILIENCE_VERSION,
      at,
      health: {
        probes: this.health.ids().length,
        healthy: health.healthy,
        flaky: health.flaky,
        failing: health.failing,
        worst: health.worst
      },
      breakers: {
        breakers: this.breakers.ids().length,
        closed: breakers.closed,
        open: breakers.open,
        halfOpen: breakers.halfOpen,
        anyOpen: breakers.anyOpen
      },
      ladders: {
        ladders: ladders.ladders,
        atFull: ladders.atFull,
        degraded: ladders.degraded,
        worst: ladders.worst === null ? null : ladders.worst.subsystem
      },
      slos: {
        objectives: slos.objectives,
        samples: slos.samples,
        burning: this.slos.burning(at).length
      },
      watchdog: {
        guards: watchdog.guards,
        timeouts: watchdog.timeouts,
        aborts: watchdog.aborts,
        stalls: stalls.guards,
        interventions: stalls.interventions
      },
      timeline: {
        records: this.timeline.size(),
        capacity: this.timeline.capacityOf()
      }
    }
  }
}

/** Build a registry on a hand-driven clock and scheduler; the shape tests and drills use. */
export function manualResilience(
  options: Omit<ResilienceOptions, 'clock' | 'scheduler'> & { startAt?: number } = {}
): { registry: ResilienceRegistry; clock: ManualClock; scheduler: ManualScheduler } {
  const { startAt = 0, ...rest } = options
  const clock = new ManualClock(startAt)
  const scheduler = new ManualScheduler(clock)
  return { registry: new ResilienceRegistry({ ...rest, clock, scheduler }), clock, scheduler }
}
