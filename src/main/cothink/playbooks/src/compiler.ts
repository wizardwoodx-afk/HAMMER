/**
 * Playbook compiler.
 *
 * Compilation is deterministic and total: it either returns a complete
 * PlanGeneration that the existing plan compiler already understands, or it
 * throws a specific error. Unknown tools and missing inputs are rejected here,
 * not at execution time.
 */

import {
  PlanGenerationSchema,
  type PlanGeneration,
  type Playbook,
  type PlaybookStep,
} from "@co-think/contracts";

export const SAFE_PLAYBOOK_TOOLS: readonly string[] = [
  "fs.list",
  "fs.search",
  "fs.read",
  "fs.create",
  "fs.edit",
  "fs.move",
  "net.fetch",
  "analysis.summarize",
  "analysis.extract",
  "data.csv",
  "data.json",
];

export interface CompileOptions {
  readonly inputs?: Readonly<Record<string, string>>;
  readonly workspaceScopes: readonly string[];
  /** Extra tools the host explicitly permits for custom playbooks. */
  readonly extraTools?: readonly string[];
  readonly goalOverride?: string;
}

export function compilePlaybook(playbook: Playbook, options: CompileOptions): PlanGeneration {
  const inputs = options.inputs ?? {};
  const missing = playbook.inputs.filter((input) => input.required && (inputs[input.key] ?? "").trim().length === 0);
  if (missing.length > 0) {
    throw new Error(`Missing playbook input: ${missing.map((input) => input.label || input.key).join(", ")}`);
  }
  const known = new Set([...SAFE_PLAYBOOK_TOOLS, ...(options.extraTools ?? [])]);
  for (const step of playbook.steps) {
    for (const tool of step.allowedTools) {
      if (!known.has(tool)) {
        throw new Error(`Playbook ${playbook.id} asks for unknown tool: ${tool}`);
      }
    }
  }
  if (options.workspaceScopes.length === 0) {
    throw new Error("A playbook needs at least one granted workspace scope.");
  }

  const inputSummary = playbook.inputs
    .map((input) => {
      const value = inputs[input.key];
      return value !== undefined && value.trim().length > 0 ? `${input.label}: ${value.trim()}` : null;
    })
    .filter((line): line is string => line !== null)
    .join("; ");

  const goal =
    options.goalOverride?.trim() ||
    `${playbook.name}${inputSummary.length > 0 ? ` — ${inputSummary}` : ""}`;

  const steps = playbook.steps.map((step, index) => ({
    id: step.id,
    title: fill(step.title, inputs).slice(0, 200),
    objective: fill(step.objective, inputs).slice(0, 2000),
    dependsOn: index === 0 ? [] : [playbook.steps[index - 1]!.id],
    optional: step.optional,
    allowedTools: [...step.allowedTools],
    expectedOutputs: step.expectedOutputs.map((value) => fill(value, inputs).slice(0, 500)),
    verification: step.verification.map((value) => fill(value, inputs).slice(0, 500)),
    risk: step.risk,
  }));

  const criteria =
    playbook.completionCriteria.length > 0
      ? [...playbook.completionCriteria]
      : [`The playbook "${playbook.name}" produced its declared outputs`];

  return PlanGenerationSchema.parse({
    goal: goal.slice(0, 20_000),
    assumptions: [
      `Playbook ${playbook.id} v${playbook.version} is being followed.`,
      `Workspace scope is ${options.workspaceScopes[0]}.`,
    ],
    questionsForUser: [],
    workspaceScopes: [...options.workspaceScopes],
    steps,
    completionCriteria: criteria,
    limits: {
      maxToolCalls: Math.min(200, Math.max(12, steps.length * 8)),
      maxWallTimeSeconds: Math.min(3600, Math.max(120, steps.length * 300)),
      maxModelCalls: Math.min(120, Math.max(8, steps.length * 6)),
    },
  });
}

export function fill(template: string, inputs: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/gu, (_match, key: string) => {
    const value = inputs[key];
    return typeof value === "string" ? value.slice(0, 1000) : "";
  });
}

/** Structural checks used by the Controls surface when authoring a playbook. */
export function validatePlaybookShape(playbook: Playbook): readonly string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const step of playbook.steps) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(step.id)) {
      problems.push(`Step id "${step.id}" must be lowercase kebab-case.`);
    }
    if (ids.has(step.id)) {
      problems.push(`Duplicate step id "${step.id}".`);
    }
    ids.add(step.id);
    if (step.allowedTools.length === 0) {
      problems.push(`Step "${step.id}" has no allowed tools.`);
    }
  }
  if (playbook.inputs.some((input) => input.key.trim().length === 0)) {
    problems.push("Every playbook input needs a key.");
  }
  return problems;
}

/** Convenience for the UI: the steps that will become plan steps. */
export function previewSteps(playbook: Playbook, inputs: Readonly<Record<string, string>> = {}): readonly PlaybookStep[] {
  return playbook.steps.map((step) => ({
    ...step,
    title: fill(step.title, inputs),
    objective: fill(step.objective, inputs),
  }));
}
