/**
 * Playbook service: seeding, compilation, and routines.
 *
 * A routine is a playbook plus a cron expression. Compilation still goes
 * through the normal plan compiler and approval flow — a schedule is not a
 * standing authorization.
 */

import {
  workspaceId,
  type Playbook,
  type Routine,
} from "@co-think/contracts";
import type { PlaybookRepository, RoutineRepository } from "@co-think/storage";
import { nextCronRun, parseCron } from "@co-think/horizon";
import { BUILTIN_PLAYBOOKS } from "./library.js";
import { compilePlaybook, type CompileOptions } from "./compiler.js";
import type { PlanGeneration } from "@co-think/contracts";

export interface CreateRoutineInput {
  readonly playbookId: string;
  readonly name: string;
  readonly cron: string;
  readonly goalTemplate: string;
  readonly timezone?: string;
  readonly enabled?: boolean;
}

export class PlaybookService {
  constructor(
    private readonly playbooks: PlaybookRepository,
    private readonly routines: RoutineRepository,
  ) {}

  seedBuiltins(now: string): number {
    for (const template of BUILTIN_PLAYBOOKS) {
      const existing = this.playbooks.get(template.id);
      this.playbooks.upsert({
        ...template,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
    }
    return BUILTIN_PLAYBOOKS.length;
  }

  list(): readonly Playbook[] {
    return this.playbooks.list();
  }

  get(id: string): Playbook | null {
    return this.playbooks.get(id);
  }

  save(playbook: Playbook): void {
    this.playbooks.upsert(playbook);
  }

  compile(playbookId: string, options: CompileOptions): PlanGeneration {
    const playbook = this.playbooks.get(playbookId);
    if (playbook === null) {
      throw new Error("That playbook does not exist.");
    }
    return compilePlaybook(playbook, options);
  }

  createRoutine(input: CreateRoutineInput, now: string): Routine {
    const playbook = this.playbooks.get(input.playbookId);
    if (playbook === null) {
      throw new Error("A routine needs an existing playbook.");
    }
    const parsed = parseCron(input.cron);
    const next = nextCronRun(parsed, new Date(now)).toISOString();
    const routine: Routine = {
      id: workspaceId("routine"),
      playbookId: input.playbookId,
      name: input.name.trim().slice(0, 200) || playbook.name,
      cron: input.cron.trim(),
      timezone: input.timezone ?? "UTC",
      enabled: input.enabled ?? true,
      goalTemplate: input.goalTemplate.trim().slice(0, 2000) || playbook.name,
      lastRunAt: null,
      nextRunAt: next,
      createdAt: now,
      updatedAt: now,
    };
    this.routines.upsert(routine);
    return routine;
  }

  listRoutines(): readonly Routine[] {
    return this.routines.list();
  }

  setRoutineEnabled(id: string, enabled: boolean, now: string): boolean {
    const routine = this.routines.get(id);
    if (routine === null) {
      return false;
    }
    this.routines.setEnabled(id, enabled, now);
    return true;
  }

  /** Routines whose next slot has arrived. The engine decides whether to run. */
  dueRoutines(now: string): readonly Routine[] {
    return this.routines.due(now);
  }

  markRoutineRun(id: string, now: string): void {
    const routine = this.routines.get(id);
    if (routine === null) {
      return;
    }
    const next = nextCronRun(parseCron(routine.cron), new Date(now)).toISOString();
    this.routines.markRun(id, now, next, now);
  }
}
