/**
 * Teach mode: record demonstrations, compile them into a draft, and install
 * the result under an approval gate.
 *
 * Ids derive from content hashes and a monotonic sequence, so the same input
 * sequence produces the same ids. All timestamps are inputs.
 */

import { err, ok, stableHash } from "./types.js";
import type { EpochMs, Spoons } from "./types.js";
import {
  ImportErrorCode,
  ImportPipelineStage,
  TEACH_DEMO_FORMAT_ID,
  TeachSessionState,
  clamp01,
  demoStep,
  demonstration,
  stageFailure,
} from "./types.js";
import type {
  CompiledSkill,
  CompilerMatch,
  CompileOptions,
  ConfirmationFlag,
  Demonstration,
  DemoOutcomeValue,
  DemoStep,
  InstalledSkill,
  SkillOrigin,
  StageResult,
  TeachApproval,
  TeachModeKindValue,
  TeachOutcomeValue,
  TeachSession,
} from "./types.js";
import { compileDemonstrations, consistencyAcross } from "./compiler.js";
import { TEACH_COMPILERS } from "./compiler-registry.js";
import type { TeachCompiler } from "./types.js";
import { isTeachApprovalExpired } from "./approval.js";

export function summarizeDemonstration(demo: Demonstration): string {
  const spoons = energyOfDemonstration(demo);
  return `${demo.goal} — ${demo.steps.length} steps, ${spoons} spoons, ended ${demo.outcome}`;
}

export function energyOfDemonstration(demo: Demonstration): Spoons {
  return Math.round(demo.steps.reduce((sum, step) => sum + step.spoonCost, 0) * 100) / 100;
}

export function durationOfDemonstration(demo: Demonstration): number {
  return Math.max(0, demo.endedAt - demo.startedAt);
}

export function contextsOf(demos: readonly Demonstration[]): readonly string[] {
  const tags = new Set<string>();
  for (const demo of demos) {
    for (const tag of demo.context) tags.add(tag.toLowerCase());
  }
  return [...tags];
}

export function matchDomainCompiler(
  demos: readonly Demonstration[],
  compilers: readonly TeachCompiler[] = TEACH_COMPILERS,
): { compiler: TeachCompiler; match: CompilerMatch } | null {
  if (demos.length === 0) return null;
  let best: { compiler: TeachCompiler; match: CompilerMatch } | null = null;
  for (const compiler of compilers) {
    const match = compiler.matches(demos);
    if (match.score < 0.5) continue;
    if (best === null || match.score > best.match.score) best = { compiler, match };
  }
  return best;
}

export interface TeachReview {
  readonly sessionId: string;
  readonly compiled: CompiledSkill | null;
  readonly matchingCompiler: string | null;
  readonly matchScore: number;
  readonly needsConfirmation: readonly ConfirmationFlag[];
  readonly demonstrationCount: number;
  readonly stepCount: number;
  readonly energyPerRun: Spoons;
  readonly consistency: number;
  readonly openQuestions: readonly string[];
}

export interface DemoStepInput {
  readonly action: string;
  readonly target: string;
  readonly input?: string;
  readonly observed?: string;
  readonly durationMs?: number;
  readonly spoonCost?: number;
  readonly outcome?: DemoOutcomeValue;
}

export class TeachMode {
  private readonly sessions = new Map<string, TeachSession>();
  private seq = 0;

  beginSession(title: string, mode: TeachModeKindValue, now: EpochMs): TeachSession {
    this.seq++;
    const id = `tch_${this.seq}_${stableHash(`${title}:${now}:${this.seq}`).toString(36)}`;
    const session: TeachSession = {
      id,
      title: title.trim().length > 0 ? title.trim() : "Untitled lesson",
      mode,
      createdAt: now,
      state: TeachSessionState.Recording,
      goal: "",
      context: [],
      demoStartedAt: now,
      recording: [],
      demonstrations: [],
      compiled: null,
      notes: [],
    };
    this.sessions.set(id, session);
    return session;
  }

  getSession(sessionId: string): TeachSession | null {
    return this.sessions.get(sessionId) ?? null;
  }

  listSessions(): readonly TeachSession[] {
    return [...this.sessions.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  setGoal(sessionId: string, goal: string, context: readonly string[] = [], now: EpochMs = 0): TeachSession | null {
    return this.update(sessionId, (session) => ({
      ...session,
      goal: goal.trim(),
      context: [...context],
      demoStartedAt: now > 0 ? now : session.demoStartedAt,
      state: session.state === TeachSessionState.Reviewing ? TeachSessionState.Recording : session.state,
    }));
  }

  addNote(sessionId: string, note: string): TeachSession | null {
    return this.update(sessionId, (session) => ({ ...session, notes: [...session.notes, note] }));
  }

  recordStep(sessionId: string, step: DemoStepInput): DemoStep | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null) return null;
    if (session.state === TeachSessionState.Installed || session.state === TeachSessionState.Discarded) return null;
    const recorded = demoStep(
      session.recording.length,
      step.action.trim(),
      step.target.trim(),
      step.input ?? "",
      step.observed ?? "",
      step.durationMs ?? 0,
      step.spoonCost ?? 0.25,
      step.outcome ?? "ok",
    );
    this.sessions.set(sessionId, {
      ...session,
      recording: [...session.recording, recorded],
      state: session.state === TeachSessionState.Reviewing ? TeachSessionState.Recording : session.state,
    });
    return recorded;
  }

  undoLastStep(sessionId: string): DemoStep | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null || session.recording.length === 0) return null;
    const removed = session.recording[session.recording.length - 1];
    this.sessions.set(sessionId, { ...session, recording: session.recording.slice(0, -1) });
    return removed;
  }

  finishDemonstration(sessionId: string, outcome: TeachOutcomeValue, now: EpochMs): Demonstration | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null || session.recording.length === 0) return null;
    this.seq++;
    const id = `demo_${this.seq}_${stableHash(`${session.goal}:${session.recording.length}:${this.seq}`).toString(36)}`;
    const demo = demonstration(
      id,
      session.goal.length > 0 ? session.goal : "untitled demonstration",
      session.recording,
      session.demoStartedAt,
      now,
      session.context,
      outcome,
    );
    this.sessions.set(sessionId, {
      ...session,
      demonstrations: [...session.demonstrations, demo],
      recording: [],
      goal: "",
      state: TeachSessionState.Reviewing,
    });
    return demo;
  }

  discardDemonstration(sessionId: string, demoId: string): Demonstration | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null) return null;
    const removed = session.demonstrations.find((demo) => demo.id === demoId) ?? null;
    if (removed === null) return null;
    this.sessions.set(sessionId, {
      ...session,
      demonstrations: session.demonstrations.filter((demo) => demo.id !== demoId),
    });
    return removed;
  }

  compileSession(sessionId: string, options: CompileOptions = { now: 0 }): StageResult<CompiledSkill> {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null) {
      return err(
        stageFailure(
          ImportPipelineStage.Compile,
          ImportErrorCode.NotEnoughDemos,
          `no teach session "${sessionId}"`,
          "start a session before compiling",
        ),
      );
    }
    if (session.demonstrations.length === 0) {
      return err(
        stageFailure(
          ImportPipelineStage.Compile,
          ImportErrorCode.NotEnoughDemos,
          `session "${session.title}" has no finished demonstrations`,
          "record steps and finish the demonstration before compiling",
        ),
      );
    }
    const matched = matchDomainCompiler(session.demonstrations);
    const result =
      matched !== null && matched.match.score >= 0.6
        ? matched.compiler.compile(session.demonstrations, options)
        : compileDemonstrations(session.demonstrations, options);
    if (result.ok) {
      this.sessions.set(sessionId, { ...session, compiled: result.value, state: TeachSessionState.Compiled });
    }
    return result;
  }

  reviewSession(sessionId: string): TeachReview {
    const session = this.sessions.get(sessionId);
    const empty: TeachReview = {
      sessionId,
      compiled: null,
      matchingCompiler: null,
      matchScore: 0,
      needsConfirmation: [],
      demonstrationCount: 0,
      stepCount: 0,
      energyPerRun: 0,
      consistency: 1,
      openQuestions: [],
    };
    if (session === undefined || session === null) return empty;
    const matched = matchDomainCompiler(session.demonstrations);
    const stepCount = session.demonstrations.reduce((sum, demo) => sum + demo.steps.length, 0);
    const openQuestions: string[] = [];
    if (session.demonstrations.length < 2) {
      openQuestions.push("only one demonstration was recorded; a second run would confirm which parts vary");
    }
    for (const demo of session.demonstrations) {
      const errored = demo.steps.filter((step) => step.outcome === "error").length;
      if (errored > 0) {
        openQuestions.push(`demonstration "${demo.goal}" had ${errored} error step(s); confirm the failure branches`);
      }
    }
    if (session.compiled !== null) {
      for (const precondition of session.compiled.preconditions) {
        if (precondition.needsConfirmation) {
          openQuestions.push(`confirm the precondition: ${precondition.statement}`);
        }
      }
    }
    return {
      sessionId,
      compiled: session.compiled,
      matchingCompiler: matched !== null ? matched.compiler.id : null,
      matchScore: matched !== null ? Math.round(matched.match.score * 100) / 100 : 0,
      needsConfirmation: session.compiled?.confirmations ?? [],
      demonstrationCount: session.demonstrations.length,
      stepCount,
      energyPerRun: session.compiled?.draft.spoonCost ?? 0,
      consistency: Math.round(consistencyAcross(session.demonstrations) * 100) / 100,
      openQuestions,
    };
  }

  install(sessionId: string, approval: TeachApproval, now: EpochMs): StageResult<InstalledSkill> {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null) {
      return err(
        stageFailure(
          ImportPipelineStage.Install,
          ImportErrorCode.ApprovalMissing,
          `no teach session "${sessionId}"`,
          "start a session first",
        ),
      );
    }
    if (session.compiled === null) {
      return err(
        stageFailure(
          ImportPipelineStage.Install,
          ImportErrorCode.ApprovalMissing,
          `"${session.title}" has no compiled skill`,
          "compile the session before installing",
        ),
      );
    }
    if (!approval.decided || approval.decision !== "approved") {
      return err(
        stageFailure(
          ImportPipelineStage.Install,
          ImportErrorCode.ApprovalMissing,
          "the approval has not been decided",
          "have the user approve the install first",
        ),
      );
    }
    if (isTeachApprovalExpired(approval, now)) {
      return err(
        stageFailure(
          ImportPipelineStage.Install,
          ImportErrorCode.ApprovalExpired,
          "the approval expired",
          "stage a fresh approval and decide again",
          false,
        ),
      );
    }
    if (approval.skillKey !== session.compiled.draft.key) {
      return err(
        stageFailure(
          ImportPipelineStage.Install,
          ImportErrorCode.ApprovalMismatch,
          `the approval is for "${approval.skillKey}", not "${session.compiled.draft.key}"`,
          "stage the approval from this session's compiled draft",
          false,
        ),
      );
    }
    const origin: SkillOrigin = session.compiled.draft.origin;
    const installed: InstalledSkill = {
      key: session.compiled.draft.key,
      name: session.compiled.draft.name,
      version: session.compiled.draft.version,
      installedAt: now,
      origin,
    };
    this.sessions.set(sessionId, { ...session, state: TeachSessionState.Installed });
    return ok(installed);
  }

  discardSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null) return false;
    this.sessions.set(sessionId, { ...session, state: TeachSessionState.Discarded });
    return true;
  }

  allDemonstrations(): readonly Demonstration[] {
    const out: Demonstration[] = [];
    for (const session of this.sessions.values()) {
      out.push(...session.demonstrations);
    }
    return out;
  }

  reset(): void {
    this.sessions.clear();
    this.seq = 0;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  private update(sessionId: string, fn: (session: TeachSession) => TeachSession): TeachSession | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session === null) return null;
    const next = fn(session);
    this.sessions.set(sessionId, next);
    return next;
  }
}

export const TEACH_FORMAT_ID = TEACH_DEMO_FORMAT_ID;

export function scoreAgainstCompiler(demo: Demonstration, compiler: TeachCompiler): number {
  const match = compiler.matches([demo]);
  return clamp01(match.score);
}
