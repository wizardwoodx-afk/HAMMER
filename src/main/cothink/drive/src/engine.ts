/**
 * ----------------------------------------------------------------------------
 *
 * The /goal mode as one runtime object. Open a goal, plan steps, verify
 * acceptance criteria, escalate stalls through tactics, checkpoint, and
 * narrate. The session stops only at done, blocked, or halted — and it says
 * which, every time, in the house voice.
 *
 */

import type { HealthReport } from './foundation';
import {
  emptyDriveCounters,
  DriveStatus,
  type DriveCounters,
  type DriveCriterion,
  type DriveSession,
  type DriveState,
  type DriveTickContext,
  type DriveTickOutcome,
} from './types';
import { openGoal, planSteps, suggestSteps, transition, askUser, resumeFromUser, pauseOnBudget, resumeOnBudget, sessionReport, activateStep, completeStep, failStep } from './session/registry';
import { buildCriterion, parseCriterionString } from './criteria/registry';
import { neverStopPolicy, tickSession, verifyCriteria, type TickResult } from './loop/registry';
import { escalationLadder, pickTactic, DRIVE_TACTICS, DRIVE_TACTIC_COUNT } from './tactics/registry';
import { buildCheckpoint, createCheckpointStore, recoverFromCrash, DRIVE_CHECKPOINT_COUNT } from './checkpoints/registry';
import { narrate, narrationCadence, DRIVE_REPORT_SHAPES } from './report/registry';
import { parseSlashInput, DRIVE_SLASH_COMMANDS } from './slash/registry';
import { DRIVE_PACK_COUNT, packById, packsForClass } from './expanded/registry';

/** Drive facade version. */
export const DRIVE_VERSION = '9.0.0';

/** Options the drive engine takes at construction. */
export interface DriveEngineOptions {
  /** Deterministic clock. */
  readonly now?: () => number;
}

type CheckpointStore = ReturnType<typeof createCheckpointStore>;

/** The goal-drive engine. */
export class DriveEngine {
  private readonly now: () => number;
  private counters = emptyDriveCounters();
  private readonly sessions = new Map<string, DriveSession>();
  private readonly checkpoints = new Map<string, CheckpointStore>();
  private bootedAt: number | null = null;
  private stoppedAt: number | null = null;
  private sessionSeq = 0;

  constructor(options: DriveEngineOptions = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  /** Boot the drive engine. */
  boot(now?: number): void {
    this.bootedAt = now ?? this.now();
    this.stoppedAt = null;
  }

  /** Stop the drive engine; running sessions pause with receipts, never vanish. */
  stop(): void {
    const at = this.now();
    for (const [id, session] of this.sessions) {
      if (session.status === DriveStatus.Running || session.status === DriveStatus.Planning) {
        this.sessions.set(id, pauseOnBudget(session, at));
      }
    }
    this.stoppedAt = at;
  }

  /** Health probe. */
  health(): HealthReport {
    const healthy = this.bootedAt !== null && this.stoppedAt === null;
    const running = [...this.sessions.values()].filter((session) => session.status === DriveStatus.Running).length;
    return {
      healthy,
      detail: healthy
        ? `drive ready: ${String(this.sessions.size)} sessions, ${String(running)} running, ${String(DRIVE_TACTIC_COUNT)} tactics, ${String(DRIVE_PACK_COUNT)} goal packs`
        : 'drive not booted',
    };
  }

  /** Serialize state. */
  snapshot(): DriveState {
    return {
      counters: this.counters,
      sessions: [...this.sessions.values()],
    };
  }

  /** Restore from a snapshot. */
  restore(state: DriveState): void {
    if (typeof state !== 'object' || state === null) return;
    const candidate = state as Partial<DriveState>;
    if (candidate.counters) this.counters = { ...emptyDriveCounters(), ...candidate.counters };
    if (Array.isArray(candidate.sessions)) {
      this.sessions.clear();
      for (const session of candidate.sessions) this.sessions.set(session.id, session);
      this.sessionSeq = candidate.sessions.length;
    }
  }

  /** Parse a slash input; /goal opens a session. */
  handleSlash(text: string): { command: string | null; rest: string; matched: boolean; note: string } {
    const parsed = parseSlashInput(text);
    if (parsed.command === null) {
      return { command: null, rest: parsed.rest, matched: false, note: 'not a drive command' };
    }
    return { command: parsed.command, rest: parsed.rest, matched: parsed.matched !== null, note: 'drive command parsed' };
  }

  /** Open a goal session from a plain goal line. */
  open(text: string, scope: string, at?: number): { session: DriveSession | null; issue?: string } {
    const stamp = at ?? this.now();
    const parsed = parseSlashInput(text);
    const goalLine = parsed.command === 'goal' ? parsed.rest : text;
    const { openGoal: build } = { openGoal };
    const session = build({ goal: goalLine, scope, label: goalLine.slice(0, 40), at: stamp });
    this.sessionSeq += 1;
    const withId: DriveSession = { ...session, id: `goal-${String(this.sessionSeq)}` };
    this.sessions.set(withId.id, withId);
    this.checkpoints.set(withId.id, createCheckpointStore());
    this.counters = { ...this.counters, sessionsOpened: this.counters.sessionsOpened + 1 };
    return { session: withId };
  }

  /** Plan steps for a session (from the pack skeleton or supplied steps). */
  plan(sessionId: string, steps?: readonly { title: string; why: string }[]): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const chosen = steps ?? suggestSteps(session.goal);
    const planned = planSteps(session, chosen);
    this.sessions.set(sessionId, planned);
    return planned;
  }

  /** Attach criteria to a session (built from parsed criterion strings). */
  addCriteria(sessionId: string, lines: readonly string[]): { session: DriveSession | null; issues: string[] } {
    const session = this.sessions.get(sessionId);
    if (!session) return { session: null, issues: ['no such session'] };
    const issues: string[] = [];
    const criteria: DriveCriterion[] = [];
    let seq = session.criteria.length + 1;
    for (const line of lines) {
      const parsed = parseCriterionString(line);
      if (!parsed.ok) {
        issues.push(parsed.issue);
        continue;
      }
      const built = buildCriterion(parsed.kind, line, parsed.params, { seq });
      if (built) criteria.push(built);
      else issues.push(`cannot build criterion: ${line}`);
      seq += 1;
    }
    const withCriteria: DriveSession = { ...session, criteria: [...session.criteria, ...criteria] };
    this.sessions.set(sessionId, withCriteria);
    return { session: withCriteria, issues };
  }

  /** Activate a step. */
  startStep(sessionId: string, stepId: string, at?: number): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const next = activateStep(session, stepId, at ?? this.now());
    this.sessions.set(sessionId, next);
    return next;
  }

  /** Complete a step with a receipt. */
  finishStep(sessionId: string, stepId: string, receipt: string, at?: number): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const next = completeStep(session, stepId, receipt, at ?? this.now());
    this.sessions.set(sessionId, next);
    this.counters = { ...this.counters, stepsDone: this.counters.stepsDone + 1 };
    return next;
  }

  /** Fail a step (feeds the stall ladder). */
  stepFailed(sessionId: string, stepId: string, reason: string, at?: number): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const next = failStep(session, stepId, reason, at ?? this.now());
    this.sessions.set(sessionId, next);
    this.counters = { ...this.counters, stepsFailed: this.counters.stepsFailed + 1 };
    return next;
  }

  /** Verify the session's criteria with the supplied check results. */
  verify(sessionId: string, checks: Readonly<Record<string, boolean>>): { allDone: boolean; lines: string[] } {
    const session = this.sessions.get(sessionId);
    if (!session) return { allDone: false, lines: ['no such session'] };
    const ctx: DriveTickContext = { now: this.now(), budgetLeft: 1, checks, safetyFlags: [] };
    const report = verifyCriteria(session, ctx);
    return { allDone: report.allDone, lines: report.results.map((line) => `${line.id}: ${line.satisfied ? 'verified' : 'held'} — ${line.detail}`) };
  }

  /** One tick over one session. */
  tickSession(sessionId: string, options?: { budgetLeft?: number; checks?: Readonly<Record<string, boolean>>; safetyFlags?: readonly string[]; at?: number }): TickResult | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const ctx: DriveTickContext = {
      now: options?.at ?? this.now(),
      budgetLeft: options?.budgetLeft ?? 4,
      checks: options?.checks ?? {},
      safetyFlags: options?.safetyFlags ?? [],
    };
    const result = tickSession(session, ctx, neverStopPolicy);
    this.applyOutcome(sessionId, result.outcome, ctx.now);
    this.counters = { ...this.counters, ticks: this.counters.ticks + 1 };
    return result;
  }

  /** Heartbeat tick: advance every running session one tick. */
  tick(now: number, budget: number): readonly string[] {
    const lines: string[] = [];
    for (const [id, session] of this.sessions) {
      if (session.status !== DriveStatus.Running) continue;
      const result = this.tickSession(id, { at: now, budgetLeft: budget });
      if (result) {
        for (const line of result.outcome.narrate) lines.push(`drive: ${line}`);
      }
    }
    return lines;
  }

  private applyOutcome(sessionId: string, outcome: DriveTickOutcome, at: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    let next = transition(session, outcome.status, at, outcome.narrate[0] ?? '');
    if (outcome.ask) {
      next = askUser(next, outcome.ask, at);
      this.counters = { ...this.counters, asksIssued: this.counters.asksIssued + 1 };
    }
    if (outcome.halt) {
      next = { ...next, haltReason: outcome.halt };
      this.counters = { ...this.counters, halts: this.counters.halts + 1 };
    }
    if (outcome.status === DriveStatus.Done) {
      this.counters = { ...this.counters, completions: this.counters.completions + 1 };
    }
    this.sessions.set(sessionId, next);
  }

  /** Answer the session's open question. */
  answer(sessionId: string, answerLine: string, at?: number): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const next = resumeFromUser(session, answerLine, at ?? this.now());
    this.sessions.set(sessionId, next);
    return next;
  }

  /** Pause and resume on budget (manual controls). */
  pause(sessionId: string, at?: number): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const next = pauseOnBudget(session, at ?? this.now());
    this.sessions.set(sessionId, next);
    return next;
  }

  unpause(sessionId: string, at?: number): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const next = resumeOnBudget(session, at ?? this.now());
    this.sessions.set(sessionId, next);
    return next;
  }

  /** Checkpoint a session now. */
  checkpoint(sessionId: string, note: string, at?: number): string | null {
    const session = this.sessions.get(sessionId);
    const store = this.checkpoints.get(sessionId);
    if (!session || !store) return null;
    const card = buildCheckpoint(session, at ?? this.now(), note);
    store.add(card);
    const withCp: DriveSession = { ...session, checkpoints: [...session.checkpoints, card] };
    this.sessions.set(sessionId, withCp);
    this.counters = { ...this.counters, checkpoints: this.counters.checkpoints + 1 };
    return card.id;
  }

  /** Recover a session from its latest checkpoint. */
  recover(sessionId: string, at?: number): { session: DriveSession | null; lines: readonly string[] } {
    const session = this.sessions.get(sessionId);
    const store = this.checkpoints.get(sessionId);
    if (!session || !store) return { session: null, lines: ['no such session'] };
    const recovered = recoverFromCrash(session, store, at ?? this.now());
    this.sessions.set(sessionId, recovered.session);
    this.counters = { ...this.counters, resumes: this.counters.resumes + 1 };
    return { session: recovered.session, lines: recovered.lines };
  }

  /** Cancel is the user's command only. */
  cancel(sessionId: string, at?: number): DriveSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const next = transition(session, DriveStatus.Cancelled, at ?? this.now(), 'cancelled by the user');
    this.sessions.set(sessionId, next);
    return next;
  }

  /** Progress narration lines for a session. */
  report(sessionId: string): readonly string[] {
    const session = this.sessions.get(sessionId);
    return session ? sessionReport(session) : ['no such session'];
  }

  /** Full narration cadence (milestones, stalls, pauses, resume, done). */
  narrateSession(sessionId: string): readonly string[] {
    const session = this.sessions.get(sessionId);
    return session ? narrationCadence(session) : ['no such session'];
  }

  /** Tactic ladder for a stall level. */
  tacticsFor(level: Parameters<typeof escalationLadder>[0]) {
    return escalationLadder(level);
  }

  /** Next tactic for a session's stall state. */
  nextTactic(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return pickTactic(session, escalationLadder(session.stall.level));
  }

  /** All tactics. */
  get tactics(): readonly (typeof DRIVE_TACTICS)[number][] {
    return DRIVE_TACTICS;
  }

  /** Report shapes. */
  get reportShapes(): readonly (typeof DRIVE_REPORT_SHAPES)[number][] {
    return DRIVE_REPORT_SHAPES;
  }

  /** Slash commands. */
  get slashCommands(): readonly (typeof DRIVE_SLASH_COMMANDS)[number][] {
    return DRIVE_SLASH_COMMANDS;
  }

  /** Goal packs by class. */
  packsFor(goalClass: string) {
    return packsForClass(goalClass);
  }

  /** One pack by id. */
  pack(id: string) {
    return packById(id);
  }

  /** All sessions. */
  allSessions(): readonly DriveSession[] {
    return [...this.sessions.values()];
  }

  /** One session. */
  get(sessionId: string): DriveSession | null {
    return this.sessions.get(sessionId) ?? null;
  }

  /** Counters. */
  getCounterValues(): DriveCounters {
    return this.counters;
  }
}

void DRIVE_CHECKPOINT_COUNT;
