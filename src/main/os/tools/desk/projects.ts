/**
 * SelfImpulse OS — tools/desk/projects
 *
 * The project cluster — `projects` table. `project_create` opens a project
 * with its definition-of-done; `project_timeline_edit` (the seed's canonical
 * name for timeline edits) moves start/end and appends milestones;
 * `project_milestone_complete` stamps a milestone done. Nothing here leaves
 * the workspace — all three sit at `notify`.
 */

import { newId } from "@/main/os/kernel/ids";
import type { Milestone, Project, ProjectStatus } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId, zIso } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk } from "./support";

const PROJECT_STATUSES = ["planning", "active", "blocked", "review", "done", "archived"] as const satisfies readonly ProjectStatus[];

/* ---------------------------------------------------------------- */
/* project_create                                                     */
/* ---------------------------------------------------------------- */

const ProjectCreateInput = z
  .object({
    name: z.string().min(1),
    goal: z.string().min(1),
    clientId: zId.nullable().optional(),
    start: zIso.nullable().optional(),
    end: zIso.nullable().optional(),
    status: z.enum(PROJECT_STATUSES).optional(),
  })
  .passthrough();
type ProjectCreateArgs = z.infer<typeof ProjectCreateInput>;

/**
 * `project_create` — open a project with a one-sentence definition of done
 * and an optional timeline window. Level `notify`.
 */
const projectCreate: ToolDef<ProjectCreateArgs> = {
  name: "project_create",
  title: "Project create",
  description: "Create a project with its goal (definition of done), optional client and timeline window.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ProjectCreateInput,
  preview: (args) => ({
    headline: `Open project '${args.name}' — ${args.goal}`,
    recipient: null,
    amountOrCount: "1 project",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("project_create", async () => {
      const projects = tctx.store.table<Project>("projects");
      const now = deskNow();
      const project: Project = {
        id: newId.projectId(),
        userId: tctx.ctx.userId,
        space: "desk",
        clientId: args.clientId ?? null,
        name: args.name,
        goal: args.goal,
        status: args.status ?? "planning",
        timeline: { start: args.start ?? null, end: args.end ?? null, milestones: [] },
        riskNotes: [],
        createdAt: now,
        updatedAt: now,
      };
      await projects.put(project);
      return okDesk(`project '${project.name}' opened (${project.id}, status ${project.status})`, {
        projectId: project.id,
        status: project.status,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* project_timeline_edit (seed name)                                  */
/* ---------------------------------------------------------------- */

const ProjectTimelineEditInput = z
  .object({
    projectId: zId,
    start: zIso.nullable().optional(),
    end: zIso.nullable().optional(),
    /** Append one milestone (label + due date). */
    milestoneLabel: z.string().min(1).optional(),
    milestoneDueAt: zIso.optional(),
  })
  .passthrough();
type ProjectTimelineEditArgs = z.infer<typeof ProjectTimelineEditInput>;

/**
 * `project_timeline_edit` — move the project window and/or append a milestone
 * to the timeline. Existing milestones are never rewritten. Level `notify`
 * (seed).
 */
const projectTimelineEdit: ToolDef<ProjectTimelineEditArgs> = {
  name: "project_timeline_edit",
  title: "Project timeline edit",
  description: "Edit a project's timeline: move start/end dates and append milestones.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ProjectTimelineEditInput,
  preview: (args) => ({
    headline: `Edit the timeline of project ${args.projectId}${args.milestoneLabel !== undefined ? ` (+ milestone '${args.milestoneLabel}')` : ""}`,
    recipient: null,
    amountOrCount: "1 timeline",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("project_timeline_edit", async () => {
      const projects = tctx.store.table<Project>("projects");
      const project = await projects.get(args.projectId);
      if (project === null || project.space !== "desk") {
        return errDesk("not_found", `project '${args.projectId}' not found`, { tool: "project_timeline_edit" });
      }
      const milestones: Milestone[] =
        args.milestoneLabel !== undefined && args.milestoneDueAt !== undefined
          ? [...project.timeline.milestones, { label: args.milestoneLabel, dueAt: args.milestoneDueAt, doneAt: null }]
          : project.timeline.milestones;
      const updated: Project = {
        ...project,
        timeline: {
          start: args.start !== undefined ? args.start : project.timeline.start,
          end: args.end !== undefined ? args.end : project.timeline.end,
          milestones,
        },
        updatedAt: deskNow(),
      };
      await projects.put(updated);
      return okDesk(`timeline updated for project ${updated.id} (${milestones.length} milestones)`, {
        projectId: updated.id,
        milestones: milestones.length,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* project_milestone_complete                                         */
/* ---------------------------------------------------------------- */

const ProjectMilestoneCompleteInput = z
  .object({
    projectId: zId,
    milestoneLabel: z.string().min(1).optional(),
    milestoneIndex: z.number().int().min(0).optional(),
  })
  .passthrough();
type ProjectMilestoneCompleteArgs = z.infer<typeof ProjectMilestoneCompleteInput>;

/**
 * `project_milestone_complete` — stamp `doneAt` on one milestone (by label
 * substring or index). Level `notify`.
 */
const projectMilestoneComplete: ToolDef<ProjectMilestoneCompleteArgs> = {
  name: "project_milestone_complete",
  title: "Project milestone complete",
  description: "Mark one project milestone complete by label or index (doneAt stamped).",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ProjectMilestoneCompleteInput,
  preview: (args) => ({
    headline: `Mark milestone ${args.milestoneLabel ?? `#${args.milestoneIndex ?? 0}`} of project ${args.projectId} complete`,
    recipient: null,
    amountOrCount: "1 milestone",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("project_milestone_complete", async () => {
      const projects = tctx.store.table<Project>("projects");
      const project = await projects.get(args.projectId);
      if (project === null || project.space !== "desk") {
        return errDesk("not_found", `project '${args.projectId}' not found`, { tool: "project_milestone_complete" });
      }
      const milestones = project.timeline.milestones;
      let index = args.milestoneIndex ?? -1;
      if (index < 0 && args.milestoneLabel !== undefined) {
        index = milestones.findIndex(
          (milestone) => milestone.doneAt === null && milestone.label.toLowerCase().includes(args.milestoneLabel!.toLowerCase())
        );
      }
      if (index < 0 || index >= milestones.length) {
        return errDesk("not_found", "milestone not found (or already done) on this project", {
          tool: "project_milestone_complete",
        });
      }
      const now = deskNow();
      const updatedMilestones = milestones.map((milestone, i) => (i === index ? { ...milestone, doneAt: now } : milestone));
      const updated: Project = { ...project, timeline: { ...project.timeline, milestones: updatedMilestones }, updatedAt: now };
      await projects.put(updated);
      return okDesk(`milestone '${updatedMilestones[index].label}' complete on project ${updated.id}`, {
        projectId: updated.id,
        milestone: updatedMilestones[index].label,
        doneAt: now,
      });
    }),
};

/** The projects cluster. */
export const PROJECTS_TOOLS: readonly ToolDef[] = [projectCreate, projectTimelineEdit, projectMilestoneComplete];
