/**
 * SelfImpulse OS — tools/desk/templates
 *
 * The template cluster — `templates` table. `template_save` registers a
 * reusable playbook/checklist with sealed step details; `template_use`
 * applies one (bumps usageCount, stamps lastUsedAt) and returns the step
 * labels so the loop can follow it. Templates are the Desk "method" memory
 * made executable.
 */

import { newId } from "@/main/os/kernel/ids";
import type { Template, TemplateKind, TemplateStep } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk, sealDesk } from "./support";

const TEMPLATE_KINDS = ["document", "playbook", "checklist", "email"] as const satisfies readonly TemplateKind[];

/** Resolve a template by id, then exact title match. */
async function resolveTemplate(
  tctx: ToolContext,
  opts: { templateId?: string; title?: string | null }
): Promise<Template | null> {
  const templates = tctx.store.table<Template>("templates");
  if (opts.templateId !== undefined) {
    const row = await templates.get(opts.templateId);
    return row !== null && row.space === "desk" ? row : null;
  }
  if (opts.title !== null && opts.title !== undefined && opts.title !== "") {
    const rows = await templates.find({ where: { title: opts.title, space: "desk" } });
    return rows[0] ?? null;
  }
  return null;
}

/* ---------------------------------------------------------------- */
/* template_save                                                      */
/* ---------------------------------------------------------------- */

const TemplateSaveInput = z
  .object({
    kind: z.enum(TEMPLATE_KINDS).optional(),
    title: z.string().min(1),
    /** Full steps: label + optional sealed detail text. */
    steps: z
      .array(z.object({ label: z.string().min(1), detail: z.string().min(1).optional() }))
      .optional(),
    /** Shorthand: bare step labels. */
    labels: z.array(z.string().min(1)).optional(),
  })
  .passthrough();
type TemplateSaveArgs = z.infer<typeof TemplateSaveInput>;

/**
 * `template_save` — save a reusable template; step details (prompts,
 * snippets) are sealed (`detailEnc`). Level `notify` (seed).
 */
const templateSave: ToolDef<TemplateSaveArgs> = {
  name: "template_save",
  title: "Template save",
  description: "Save a reusable template/playbook with sealed step details.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: TemplateSaveInput,
  preview: (args) => ({
    headline: `Save template '${args.title}' (${args.kind ?? "playbook"})`,
    recipient: null,
    amountOrCount: `${args.steps?.length ?? args.labels?.length ?? 3} steps`,
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("template_save", async () => {
      const templates = tctx.store.table<Template>("templates");
      const existing = await resolveTemplate(tctx, { title: args.title });
      if (existing !== null) {
        return errDesk("conflict", `a template titled '${args.title}' already exists (${existing.id})`, {
          tool: "template_save",
        });
      }
      const steps: TemplateStep[] =
        args.steps !== undefined
          ? args.steps.map((step) => ({ label: step.label, detailEnc: step.detail !== undefined ? sealDesk(step.detail) : null }))
          : (args.labels ?? ["Gather inputs", "Draft", "Verify before delivery"]).map((label) => ({
              label,
              detailEnc: null,
            }));
      const now = deskNow();
      const template: Template = {
        id: newId.templateId(),
        userId: tctx.ctx.userId,
        space: "desk",
        kind: args.kind ?? "playbook",
        title: args.title,
        steps,
        usageCount: 0,
        lastUsedAt: null,
        createdAt: now,
      };
      await templates.put(template);
      return okDesk(`template '${template.title}' saved (${template.id}, ${steps.length} steps)`, {
        templateId: template.id,
        steps: steps.length,
        kind: template.kind,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* template_use                                                       */
/* ---------------------------------------------------------------- */

const TemplateUseInput = z
  .object({
    templateId: zId.optional(),
    title: z.string().min(1).optional(),
  })
  .passthrough();
type TemplateUseArgs = z.infer<typeof TemplateUseInput>;

/**
 * `template_use` — apply a template: bump `usageCount`, stamp `lastUsedAt`
 * and return the step labels for the loop to follow. Level `notify` (it
 * writes usage bookkeeping, which only affects the user themselves).
 */
const templateUse: ToolDef<TemplateUseArgs> = {
  name: "template_use",
  title: "Template use",
  description: "Apply a saved template — returns its step labels and records the usage.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: TemplateUseInput,
  preview: (args) => ({
    headline: `Apply template ${args.title ?? args.templateId ?? ""}`,
    recipient: null,
    amountOrCount: "1 template",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("template_use", async () => {
      const templates = tctx.store.table<Template>("templates");
      const template = await resolveTemplate(tctx, { templateId: args.templateId, title: args.title ?? null });
      if (template === null) {
        return errDesk("not_found", "template not found (no id/title match)", { tool: "template_use" });
      }
      const now = deskNow();
      const updated: Template = { ...template, usageCount: template.usageCount + 1, lastUsedAt: now };
      await templates.put(updated);
      return okDesk(`template '${updated.title}' applied (${updated.usageCount} lifetime uses)`, {
        templateId: updated.id,
        title: updated.title,
        kind: updated.kind,
        usageCount: updated.usageCount,
        steps: updated.steps.map((step) => step.label),
      });
    }),
};

/** The templates cluster. */
export const TEMPLATES_TOOLS: readonly ToolDef[] = [templateSave, templateUse];
