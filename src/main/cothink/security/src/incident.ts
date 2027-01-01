/**
 * Incident desk: a real lifecycle for security incidents.
 *
 * An incident is not a prose report. It is a record with evidence, a
 * severity that is computed from triage facts and revised only with a
 * recorded reason, and a stage machine that refuses illegal transitions:
 *
 *   detected -> triaged -> contained -> eradicated -> recovered -> postmortem -> closed
 *
 * Containment names the action taken; eradication and recovery require a
 * note; closure requires a postmortem (root cause + lessons) and either no
 * open action items or an explicit forced reason. Recurrence is answered from
 * the correlation key, and the notification plan is derived from severity.
 *
 * Pure and deterministic: no clock reads; every `at` is supplied by callers.
 */

import { CoWorkError } from "@co-think/contracts";

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

export type IncidentSeverity = "low" | "elevated" | "high" | "critical";

export type IncidentStage = "detected" | "triaged" | "contained" | "eradicated" | "recovered" | "postmortem" | "closed";

/** The fixed stage order. */
export const INCIDENT_STAGE_ORDER: readonly IncidentStage[] = [
  "detected",
  "triaged",
  "contained",
  "eradicated",
  "recovered",
  "postmortem",
  "closed",
];

/** One piece of evidence attached to an incident. */
export interface IncidentEvidence {
  readonly id: string;
  readonly kind: string;
  readonly summary: string;
  readonly weight: number;
  readonly at: number;
}

/** One entry in the incident's timeline. */
export interface IncidentTimelineEntry {
  readonly at: number;
  readonly stage: IncidentStage;
  readonly note: string;
}

/** One follow-up action from the postmortem. */
export interface IncidentActionItem {
  readonly id: string;
  readonly summary: string;
  readonly owner: string;
  readonly dueAt: number | null;
  readonly done: boolean;
}

/** The immutable incident record; every operation returns a new one. */
export interface IncidentRecord {
  readonly id: string;
  readonly correlationKey: string;
  readonly openedAt: number;
  readonly summary: string;
  readonly severity: IncidentSeverity;
  readonly stage: IncidentStage;
  readonly evidence: readonly IncidentEvidence[];
  readonly timeline: readonly IncidentTimelineEntry[];
  readonly containment: readonly string[];
  readonly rootCause: string | null;
  readonly lessons: readonly string[];
  readonly actions: readonly IncidentActionItem[];
  readonly closedAt: number | null;
}

/** Facts from triage that decide severity. */
export interface TriageInput {
  readonly exploitable: boolean;
  readonly blastRadius: "single" | "account" | "organization";
  readonly dataSensitivity: "none" | "personal" | "secret";
  readonly confidence: number;
}

/** What opening an incident needs. */
export interface IncidentOpenInput {
  readonly id: string;
  readonly correlationKey: string;
  readonly at: number;
  readonly summary: string;
  readonly severity?: IncidentSeverity;
  readonly evidence?: readonly Omit<IncidentEvidence, "at">[];
}

/** Typed failure for an illegal stage transition or malformed operation. */
export class IncidentStateError extends CoWorkError {
  constructor(message: string) {
    super({
      code: "common/invalid-state",
      message,
      userSafeMessage: "The incident is not in a state that allows that operation.",
    });
    this.name = "IncidentStateError";
  }
}

/** Typed failure for an unknown incident id. */
export class IncidentNotFoundError extends CoWorkError {
  constructor(id: string) {
    super({
      code: "common/not-found",
      message: `incident not found: ${id}`,
      userSafeMessage: "That incident no longer exists.",
    });
    this.name = "IncidentNotFoundError";
  }
}

/* ------------------------------------------------------------------ *
 * Severity
 * ------------------------------------------------------------------ */

const SEVERITY_ORDER: Readonly<Record<IncidentSeverity, number>> = { low: 0, elevated: 1, high: 2, critical: 3 };

/** The higher of two severities. */
export function maxSeverity(a: IncidentSeverity, b: IncidentSeverity): IncidentSeverity {
  return SEVERITY_ORDER[a] >= SEVERITY_ORDER[b] ? a : b;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Severity from triage facts: exploitability, blast radius, data, confidence. */
export function severityFromTriage(triage: TriageInput): IncidentSeverity {
  if (!Number.isFinite(triage.confidence)) return "high";
  const confidence = Math.max(0, Math.min(1, triage.confidence));
  const blast = triage.blastRadius === "organization" ? 0.3 : triage.blastRadius === "account" ? 0.15 : 0;
  const data = triage.dataSensitivity === "secret" ? 0.3 : triage.dataSensitivity === "personal" ? 0.15 : 0;
  const score = round2((triage.exploitable ? 0.5 : 0.1) + blast + data + confidence * 0.1);
  if (score >= 0.85) return "critical";
  if (score >= 0.6) return "high";
  if (score >= 0.35) return "elevated";
  return "low";
}

/** A conservative severity from evidence weights alone (pre-triage). */
export function severityFromEvidence(evidence: readonly Pick<IncidentEvidence, "weight">[]): IncidentSeverity {
  const total = evidence.reduce((sum, entry) => sum + Math.max(0, entry.weight), 0);
  if (total >= 2.5) return "critical";
  if (total >= 1.5) return "high";
  if (total >= 0.5) return "elevated";
  return "low";
}

/** Channels that must hear about an incident at its current severity. */
export function notificationPlan(record: Pick<IncidentRecord, "severity" | "stage">): readonly string[] {
  if (record.stage === "closed") return ["log"];
  switch (record.severity) {
    case "critical":
      return ["log", "inbox", "push", "page"];
    case "high":
      return ["log", "inbox", "push"];
    case "elevated":
      return ["log", "inbox"];
    case "low":
      return ["log"];
  }
}

/** The next stage in the lifecycle, or null when closed. */
export function nextIncidentStage(stage: IncidentStage): IncidentStage | null {
  const index = INCIDENT_STAGE_ORDER.indexOf(stage);
  return index < 0 || index === INCIDENT_STAGE_ORDER.length - 1 ? null : INCIDENT_STAGE_ORDER[index + 1]!;
}

/* ------------------------------------------------------------------ *
 * Desk
 * ------------------------------------------------------------------ */

function requireStage(record: IncidentRecord, expected: IncidentStage, operation: string): void {
  if (record.stage !== expected) {
    throw new IncidentStateError(`${operation} requires stage ${expected}, incident ${record.id} is ${record.stage}`);
  }
}

function withTimeline(record: IncidentRecord, at: number, stage: IncidentStage, note: string): IncidentTimelineEntry[] {
  return [...record.timeline, { at, stage, note }];
}

export interface IncidentDrill {
  readonly id: string;
  readonly at: number;
  readonly scenario: string;
  readonly findings: readonly string[];
}

export interface IncidentDeskStats {
  readonly total: number;
  readonly open: number;
  readonly closed: number;
  readonly bySeverity: Readonly<Record<IncidentSeverity, number>>;
  readonly byStage: Readonly<Record<IncidentStage, number>>;
  readonly meanClosureMs: number | null;
}

/** Holds incident records and enforces the lifecycle. */
export class IncidentDesk {
  private readonly records = new Map<string, IncidentRecord>();
  private readonly drills: IncidentDrill[] = [];

  /** Open an incident in the detected stage. */
  open(input: IncidentOpenInput): IncidentRecord {
    if (input.id.trim().length === 0) throw new IncidentStateError("incident id is empty");
    if (input.summary.trim().length === 0) throw new IncidentStateError("incident summary is empty");
    if (!Number.isFinite(input.at) || input.at <= 0) throw new IncidentStateError("incident openedAt must be a positive timestamp");
    if (this.records.has(input.id)) throw new IncidentStateError(`incident ${input.id} already exists`);
    const evidence: IncidentEvidence[] = (input.evidence ?? []).map((entry) => ({ ...entry, at: input.at }));
    const record: IncidentRecord = {
      id: input.id,
      correlationKey: input.correlationKey,
      openedAt: input.at,
      summary: input.summary,
      severity: input.severity ?? severityFromEvidence(evidence),
      stage: "detected",
      evidence,
      timeline: [{ at: input.at, stage: "detected", note: "Incident opened." }],
      containment: [],
      rootCause: null,
      lessons: [],
      actions: [],
      closedAt: null,
    };
    this.records.set(record.id, record);
    return record;
  }

  get(id: string): IncidentRecord {
    const record = this.records.get(id);
    if (record === undefined) throw new IncidentNotFoundError(id);
    return record;
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  /** Attach evidence; severity never drops from evidence alone. */
  addEvidence(id: string, evidence: Omit<IncidentEvidence, "at">, at: number): IncidentRecord {
    const record = this.get(id);
    if (record.stage === "closed") throw new IncidentStateError("cannot add evidence to a closed incident");
    if (record.evidence.some((entry) => entry.id === evidence.id)) {
      throw new IncidentStateError(`evidence ${evidence.id} is already attached to ${id}`);
    }
    const attached: IncidentEvidence = { ...evidence, at };
    const evidenceList = [...record.evidence, attached];
    const raised = maxSeverity(record.severity, severityFromEvidence(evidenceList));
    const next: IncidentRecord = {
      ...record,
      evidence: evidenceList,
      severity: raised,
      timeline: withTimeline(record, at, record.stage, `Evidence ${evidence.id} attached (${evidence.kind}).`),
    };
    this.records.set(id, next);
    return next;
  }

  /** First real severity estimate; moves detected -> triaged. */
  triage(id: string, triage: TriageInput, at: number, note = "Triaged."): IncidentRecord {
    const record = this.get(id);
    requireStage(record, "detected", "triage");
    const severity = severityFromTriage(triage);
    const next: IncidentRecord = {
      ...record,
      severity,
      stage: "triaged",
      timeline: withTimeline(
        record,
        at,
        "triaged",
        `${note} exploitable=${String(triage.exploitable)} blast=${triage.blastRadius} data=${triage.dataSensitivity} confidence=${round2(triage.confidence)}`,
      ),
    };
    this.records.set(id, next);
    return next;
  }

  /** Record a containment action; moves triaged -> contained. */
  contain(id: string, action: string, at: number): IncidentRecord {
    const record = this.get(id);
    requireStage(record, "triaged", "contain");
    if (action.trim().length === 0) throw new IncidentStateError("containment action is empty");
    const next: IncidentRecord = {
      ...record,
      stage: "contained",
      containment: [...record.containment, action],
      timeline: withTimeline(record, at, "contained", `Containment: ${action}`),
    };
    this.records.set(id, next);
    return next;
  }

  /** Additional containment while already contained. */
  reinforceContainment(id: string, action: string, at: number): IncidentRecord {
    const record = this.get(id);
    if (record.stage === "detected" || record.stage === "triaged" || record.stage === "closed") {
      throw new IncidentStateError(`reinforceContainment is not valid at stage ${record.stage}`);
    }
    if (action.trim().length === 0) throw new IncidentStateError("containment action is empty");
    const next: IncidentRecord = {
      ...record,
      containment: [...record.containment, action],
      timeline: withTimeline(record, at, record.stage, `Containment reinforced: ${action}`),
    };
    this.records.set(id, next);
    return next;
  }

  /** Remove the cause; moves contained -> eradicated. */
  eradicate(id: string, note: string, at: number): IncidentRecord {
    const record = this.get(id);
    requireStage(record, "contained", "eradicate");
    if (note.trim().length === 0) throw new IncidentStateError("eradication note is empty");
    const next: IncidentRecord = {
      ...record,
      stage: "eradicated",
      timeline: withTimeline(record, at, "eradicated", note),
    };
    this.records.set(id, next);
    return next;
  }

  /** Restore service; moves eradicated -> recovered. */
  recover(id: string, note: string, at: number): IncidentRecord {
    const record = this.get(id);
    requireStage(record, "eradicated", "recover");
    if (note.trim().length === 0) throw new IncidentStateError("recovery note is empty");
    const next: IncidentRecord = {
      ...record,
      stage: "recovered",
      timeline: withTimeline(record, at, "recovered", note),
    };
    this.records.set(id, next);
    return next;
  }

  /** Record root cause and lessons; moves recovered -> postmortem. */
  postmortem(id: string, input: { readonly rootCause: string; readonly lessons: readonly string[] }, at: number): IncidentRecord {
    const record = this.get(id);
    requireStage(record, "recovered", "postmortem");
    if (input.rootCause.trim().length === 0) throw new IncidentStateError("postmortem root cause is empty");
    const next: IncidentRecord = {
      ...record,
      stage: "postmortem",
      rootCause: input.rootCause,
      lessons: [...input.lessons],
      timeline: withTimeline(record, at, "postmortem", `Root cause recorded; ${input.lessons.length} lesson(s).`),
    };
    this.records.set(id, next);
    return next;
  }

  /** Add a follow-up action item to an open incident. */
  addAction(id: string, action: Omit<IncidentActionItem, "done">, at: number): IncidentRecord {
    const record = this.get(id);
    if (record.stage === "closed") throw new IncidentStateError("cannot add actions to a closed incident");
    if (record.actions.some((entry) => entry.id === action.id)) {
      throw new IncidentStateError(`action ${action.id} already exists on ${id}`);
    }
    const next: IncidentRecord = {
      ...record,
      actions: [...record.actions, { ...action, done: false }],
      timeline: withTimeline(record, at, record.stage, `Action ${action.id} opened for ${action.owner}.`),
    };
    this.records.set(id, next);
    return next;
  }

  /** Mark an action done. */
  completeAction(id: string, actionId: string, at: number): IncidentRecord {
    const record = this.get(id);
    const target = record.actions.find((entry) => entry.id === actionId);
    if (target === undefined) throw new IncidentStateError(`action ${actionId} is not on ${id}`);
    if (target.done) return record;
    const next: IncidentRecord = {
      ...record,
      actions: record.actions.map((entry) => (entry.id === actionId ? { ...entry, done: true } : entry)),
      timeline: withTimeline(record, at, record.stage, `Action ${actionId} completed.`),
    };
    this.records.set(id, next);
    return next;
  }

  /** Raise severity; escalation never lowers it. */
  escalate(id: string, severity: IncidentSeverity, reason: string, at: number): IncidentRecord {
    const record = this.get(id);
    if (record.stage === "closed") throw new IncidentStateError("cannot escalate a closed incident");
    if (SEVERITY_ORDER[severity] <= SEVERITY_ORDER[record.severity]) {
      throw new IncidentStateError(`escalation must raise severity (current ${record.severity}, got ${severity})`);
    }
    if (reason.trim().length === 0) throw new IncidentStateError("escalation reason is empty");
    const next: IncidentRecord = {
      ...record,
      severity,
      timeline: withTimeline(record, at, record.stage, `Escalated ${record.severity} -> ${severity}: ${reason}`),
    };
    this.records.set(id, next);
    return next;
  }

  /** Revise severity in either direction, always with a recorded reason. */
  reviseSeverity(id: string, severity: IncidentSeverity, reason: string, at: number): IncidentRecord {
    const record = this.get(id);
    if (record.stage === "closed") throw new IncidentStateError("cannot revise a closed incident");
    if (reason.trim().length === 0) throw new IncidentStateError("revision reason is empty");
    const next: IncidentRecord = {
      ...record,
      severity,
      timeline: withTimeline(record, at, record.stage, `Severity ${record.severity} -> ${severity}: ${reason}`),
    };
    this.records.set(id, next);
    return next;
  }

  /**
   * Close after the postmortem. Open action items block closure unless
   * `force` names why they can wait; the forced reason is recorded.
   */
  close(id: string, note: string, at: number, force?: string): IncidentRecord {
    const record = this.get(id);
    requireStage(record, "postmortem", "close");
    const openActions = record.actions.filter((action) => !action.done);
    if (openActions.length > 0 && (force === undefined || force.trim().length === 0)) {
      throw new IncidentStateError(`${openActions.length} action item(s) still open; complete them or force closure with a reason`);
    }
    if (note.trim().length === 0) throw new IncidentStateError("closure note is empty");
    const suffix = openActions.length > 0 ? ` Forced with ${openActions.length} open action(s): ${force}` : "";
    const next: IncidentRecord = {
      ...record,
      stage: "closed",
      closedAt: at,
      timeline: withTimeline(record, at, "closed", `${note}${suffix}`),
    };
    this.records.set(id, next);
    return next;
  }

  /** Earlier incidents sharing this one's correlation key. */
  recurrenceOf(id: string): readonly IncidentRecord[] {
    const record = this.get(id);
    return [...this.records.values()].filter((entry) => entry.id !== id && entry.correlationKey === record.correlationKey);
  }

  /** Whether the same correlation key has been seen before. */
  isRecurrence(id: string): boolean {
    return this.recurrenceOf(id).length > 0;
  }

  /** Record a tabletop drill; drills never create incidents. */
  recordDrill(drill: IncidentDrill): void {
    if (drill.id.trim().length === 0) throw new IncidentStateError("drill id is empty");
    if (this.drills.some((entry) => entry.id === drill.id)) throw new IncidentStateError(`drill ${drill.id} already recorded`);
    this.drills.push({ ...drill, findings: [...drill.findings] });
  }

  drillsLog(): readonly IncidentDrill[] {
    return [...this.drills];
  }

  list(): readonly IncidentRecord[] {
    return [...this.records.values()].sort((a, b) => a.openedAt - b.openedAt);
  }

  stats(): IncidentDeskStats {
    const all = [...this.records.values()];
    const closed = all.filter((entry) => entry.stage === "closed");
    const closureTimes = closed
      .map((entry) => (entry.closedAt === null ? null : entry.closedAt - entry.openedAt))
      .filter((value): value is number => value !== null);
    const bySeverity: Record<IncidentSeverity, number> = { low: 0, elevated: 0, high: 0, critical: 0 };
    const byStage: Record<IncidentStage, number> = {
      detected: 0,
      triaged: 0,
      contained: 0,
      eradicated: 0,
      recovered: 0,
      postmortem: 0,
      closed: 0,
    };
    for (const entry of all) {
      bySeverity[entry.severity] += 1;
      byStage[entry.stage] += 1;
    }
    return {
      total: all.length,
      open: all.length - closed.length,
      closed: closed.length,
      bySeverity,
      byStage,
      meanClosureMs:
        closureTimes.length === 0 ? null : Math.round(closureTimes.reduce((sum, value) => sum + value, 0) / closureTimes.length),
    };
  }

  reset(): void {
    this.records.clear();
    this.drills.length = 0;
  }
}
