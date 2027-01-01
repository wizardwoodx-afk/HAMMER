/**
 * Security sentinel: one facade binding the module's mechanisms.
 *
 * Inbound screening, the outbound vault sweep, the permit ladder, the
 * capability fences, the anomaly wall, the incident desk, and the control
 * posture are each useful alone; the sentinel is the single object a runtime
 * holds so every signal passes the same set of gates and the counters agree.
 *
 * The facade adds no detection logic of its own - it routes, counts, and
 * reports. All decisions come from the family modules.
 */

import { DetectorWall, DETECTOR_SPECS, type AnomalyEvent, type AnomalyReading } from "./anomaly.js";
import { FenceWall, fencedCapabilities, type FenceCall, type FenceDecision } from "./payloadFences.js";
import { IncidentDesk, type IncidentOpenInput, type IncidentRecord } from "./incident.js";
import { assessControlPosture, type ControlPosture, type ControlPostureInputs } from "./postureDomains.js";
import { SCREENING_RULES, screenInbound, type InboundBand, type InboundScreenResult, type InboundSignal } from "./inboundScreen.js";
import { OutboundSweep, VAULT_GUARDS, type LeakReport } from "./vaultGuard.js";
import { PERMIT_POLICIES, PermitDesk, type PermitRequest, type RiskAssessment } from "./permits.js";

/** Version of the sentinel facade. */
export const SECURITY_SENTINEL_VERSION = "1.0.0";

/** Counter block the sentinel reports. */
export interface SentinelCounters {
  readonly signalsScreened: number;
  readonly blockedSignals: number;
  readonly outboundSwept: number;
  readonly leaksCaught: number;
  readonly permitsAssessed: number;
  readonly permitsDenied: number;
  readonly callsGated: number;
  readonly callsDenied: number;
  readonly anomaliesObserved: number;
  readonly anomaliesLoud: number;
  readonly incidentsOpened: number;
  readonly incidentsClosed: number;
}

/** Empty counter block. */
export function emptySentinelCounters(): SentinelCounters {
  return {
    signalsScreened: 0,
    blockedSignals: 0,
    outboundSwept: 0,
    leaksCaught: 0,
    permitsAssessed: 0,
    permitsDenied: 0,
    callsGated: 0,
    callsDenied: 0,
    anomaliesObserved: 0,
    anomaliesLoud: 0,
    incidentsOpened: 0,
    incidentsClosed: 0,
  };
}

/** Full diagnostics across the bound families. */
export interface SentinelDiagnostics {
  readonly version: string;
  readonly screeningRules: number;
  readonly vaultGuards: number;
  readonly permitPolicies: number;
  readonly fenceCapabilities: number;
  readonly anomalyDetectors: number;
  readonly postureDomains: number;
  readonly counters: SentinelCounters;
  readonly ready: boolean;
}

/**
 * The sentinel facade. Deterministic given the same calls: counters are the
 * only mutable state, and every decision is delegated.
 */
export class SecuritySentinel {
  private counters: SentinelCounters = emptySentinelCounters();
  private readonly wall = new DetectorWall();
  private readonly fences = new FenceWall();
  private readonly vault = new OutboundSweep();
  private readonly permits = new PermitDesk();
  private readonly incidents = new IncidentDesk();

  /** Screen one inbound signal; blocks at the block band by default. */
  screen(signal: InboundSignal, holdAt?: Exclude<InboundBand, "clean">): InboundScreenResult {
    const result = screenInbound(signal, holdAt === undefined ? {} : { holdAt });
    this.counters = {
      ...this.counters,
      signalsScreened: this.counters.signalsScreened + 1,
      blockedSignals: this.counters.blockedSignals + (result.blocked ? 1 : 0),
    };
    return result;
  }

  /** Sweep outbound text; returns the redacted text and per-guard reports. */
  sweep(text: string, at: number): { text: string; reports: readonly LeakReport[]; held: boolean } {
    const result = this.vault.inspect(text, at);
    this.counters = {
      ...this.counters,
      outboundSwept: this.counters.outboundSwept + 1,
      leaksCaught: this.counters.leaksCaught + result.reports.filter((report) => report.findings.length > 0).length,
    };
    return result;
  }

  /** Assess one permit request through the ladder. */
  permit(request: PermitRequest): RiskAssessment {
    const assessment = this.permits.assess(request);
    this.counters = {
      ...this.counters,
      permitsAssessed: this.counters.permitsAssessed + 1,
      permitsDenied: this.counters.permitsDenied + (assessment.requirement === "deny" ? 1 : 0),
    };
    return assessment;
  }

  /** Gate one tool call through every capability fence. */
  gate(call: FenceCall & { readonly at: number }): FenceDecision {
    const decision = this.fences.guard(call);
    this.counters = {
      ...this.counters,
      callsGated: this.counters.callsGated + 1,
      callsDenied: this.counters.callsDenied + (decision.effect === "deny" ? 1 : 0),
    };
    return decision;
  }

  /** Observe one runtime event across the anomaly wall. */
  observe(event: AnomalyEvent): readonly AnomalyReading[] {
    const readings = this.wall.observe(event);
    const loud = readings.some((entry) => entry.band === "loud");
    this.counters = {
      ...this.counters,
      anomaliesObserved: this.counters.anomaliesObserved + 1,
      anomaliesLoud: this.counters.anomaliesLoud + (loud ? 1 : 0),
    };
    return readings;
  }

  /** Produce the control-plane posture report. */
  posture(inputs: ControlPostureInputs): ControlPosture {
    return assessControlPosture(inputs);
  }

  /** Open an incident. */
  openIncident(input: IncidentOpenInput): IncidentRecord {
    const record = this.incidents.open(input);
    this.counters = { ...this.counters, incidentsOpened: this.counters.incidentsOpened + 1 };
    return record;
  }

  /** Close an incident after its postmortem. */
  closeIncident(id: string, note: string, at: number, force?: string): IncidentRecord {
    const record = this.incidents.close(id, note, at, force);
    this.counters = { ...this.counters, incidentsClosed: this.counters.incidentsClosed + 1 };
    return record;
  }

  /** The incident desk, for the full lifecycle. */
  incidentDesk(): IncidentDesk {
    return this.incidents;
  }

  /** The anomaly wall, for direct detector access. */
  anomalyWall(): DetectorWall {
    return this.wall;
  }

  /** Current counters. */
  stats(): SentinelCounters {
    return this.counters;
  }

  /** Subsystem rollups for dashboards. */
  rollups(): { anomaly: ReturnType<DetectorWall["rollup"]>; fences: ReturnType<FenceWall["stats"]>; vault: ReturnType<OutboundSweep["stats"]>; permits: ReturnType<PermitDesk["stats"]> } {
    return {
      anomaly: this.wall.rollup(),
      fences: this.fences.stats(),
      vault: this.vault.stats(),
      permits: this.permits.stats(),
    };
  }

  /** Diagnostics across every bound family. */
  diagnostics(): SentinelDiagnostics {
    const posture = assessControlPosture({ at: 0 });
    return {
      version: SECURITY_SENTINEL_VERSION,
      screeningRules: SCREENING_RULES.length,
      vaultGuards: VAULT_GUARDS.length,
      permitPolicies: PERMIT_POLICIES.length,
      fenceCapabilities: fencedCapabilities().length,
      anomalyDetectors: DETECTOR_SPECS.length,
      postureDomains: posture.domains.length,
      counters: this.counters,
      ready: posture.domains.every((domain) => domain.band === "strong" || domain.band === "sound"),
    };
  }
}
