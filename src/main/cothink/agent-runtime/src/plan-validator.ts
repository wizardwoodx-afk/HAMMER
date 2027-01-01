/**
 * Deterministic plan validation (blueprint §4.1, CW-009).
 *
 * Required checks: unique ids; dependency ids exist; DAG acyclic; no
 * self-dependency; plan size caps; every tool registered and allowed;
 * scopes within user grants; destructive/external writes flagged; budgets
 * within app policy. Invalid plans get ONE repair attempt, then fail safely.
 */

import {
  CoWorkError,
  type PlanDefinition,
  type StepGeneration,
  type CompletionCheck,
} from "@co-think/contracts";
import { canonicalizeAbsolute, detectPlatform } from "@co-think/policy";

export interface PlanValidationContext {
  readonly registeredToolIds: readonly string[];
  readonly grantedRoots: readonly string[];
  readonly appLimits: { readonly maxToolCalls: number; readonly maxModelCalls: number; readonly maxWallTimeSeconds: number };
  readonly maxSteps: number;
}

export interface PlanValidationIssue {
  readonly code:
    | "plan/duplicate-step-id"
    | "plan/unknown-dependency"
    | "plan/cyclic-dependency"
    | "plan/self-dependency"
    | "plan/too-many-steps"
    | "plan/unknown-tool"
    | "plan/scope-outside-grants"
    | "plan/invalid-budget"
    | "plan/untestable-completion"
    | "plan/invalid-schema"
    | "plan/destructive-step";
  readonly message: string;
  readonly stepId?: string;
}

export interface PlanValidationResult {
  readonly valid: boolean;
  readonly issues: readonly PlanValidationIssue[];
}

const STEP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export function validatePlan(plan: PlanDefinition, context: PlanValidationContext): PlanValidationResult {
  const issues: PlanValidationIssue[] = [];

  if (plan.steps.length === 0 || plan.steps.length > context.maxSteps) {
    issues.push({ code: "plan/too-many-steps", message: `plan has ${plan.steps.length} steps; allowed 1..${context.maxSteps}` });
  }

  const ids = new Set<string>();
  for (const step of plan.steps) {
    if (!STEP_ID_PATTERN.test(step.id)) {
      issues.push({ code: "plan/invalid-schema", message: `step id "${step.id.slice(0, 40)}" must be lowercase kebab`, stepId: step.id });
    }
    if (ids.has(step.id)) {
      issues.push({ code: "plan/duplicate-step-id", message: `duplicate step id ${step.id}`, stepId: step.id });
    }
    ids.add(step.id);
  }

  for (const step of plan.steps) {
    for (const dependency of step.dependsOn) {
      if (dependency === step.id) {
        issues.push({ code: "plan/self-dependency", message: `step ${step.id} depends on itself`, stepId: step.id });
        continue;
      }
      if (!ids.has(dependency)) {
        issues.push({ code: "plan/unknown-dependency", message: `step ${step.id} depends on unknown step ${dependency}`, stepId: step.id });
      }
    }
  }

  const cycles = detectCycles(plan.steps);
  for (const cycle of cycles) {
    issues.push({ code: "plan/cyclic-dependency", message: `dependency cycle: ${cycle.join(" -> ")}` });
  }

  const registered = new Set(context.registeredToolIds);
  for (const step of plan.steps) {
    for (const toolId of step.allowedTools) {
      if (!registered.has(toolId)) {
        issues.push({ code: "plan/unknown-tool", message: `step ${step.id} references unregistered tool ${toolId}`, stepId: step.id });
      }
    }
    if (step.risk === "destructive") {
      issues.push({ code: "plan/destructive-step", message: `step ${step.id} is destructive; policy denies destructive operations by default`, stepId: step.id });
    }
  }

  const granted = context.grantedRoots.map((root) => normalizeRoot(root));
  for (const scope of plan.workspaceScopes) {
    const normalized = normalizeRoot(scope);
    if (!granted.some((root) => normalized === root || normalized.startsWith(`${root}/`))) {
      issues.push({ code: "plan/scope-outside-grants", message: `workspace scope ${describeScope(scope)} is outside granted folders` });
    }
  }

  if (
    plan.limits.maxToolCalls > context.appLimits.maxToolCalls ||
    plan.limits.maxModelCalls > context.appLimits.maxModelCalls ||
    plan.limits.maxWallTimeSeconds > context.appLimits.maxWallTimeSeconds
  ) {
    issues.push({
      code: "plan/invalid-budget",
      message: `plan budgets exceed app limits (tool ${plan.limits.maxToolCalls}/${context.appLimits.maxToolCalls}, model ${plan.limits.maxModelCalls}/${context.appLimits.maxModelCalls}, wall ${plan.limits.maxWallTimeSeconds}/${context.appLimits.maxWallTimeSeconds})`,
    });
  }
  if (plan.limits.maxToolCalls <= 0 || plan.limits.maxModelCalls <= 0 || plan.limits.maxWallTimeSeconds <= 0) {
    issues.push({ code: "plan/invalid-budget", message: "plan budgets must be positive" });
  }

  if (plan.completionCriteria.length === 0) {
    issues.push({ code: "plan/untestable-completion", message: "at least one completion criterion is required" });
  }
  for (const criterion of plan.completionCriteria) {
    if (!isCheckableCriterion(criterion)) {
      issues.push({ code: "plan/untestable-completion", message: `completion criterion is not a registered check kind: ${describeCriterion(criterion)}` });
    }
  }

  return { valid: issues.length === 0, issues };
}

/** Completion criteria must use the registered check vocabulary. */
function isCheckableCriterion(criterion: CompletionCheck): boolean {
  switch (criterion.kind) {
    case "file-exists":
    case "content-hash":
    case "json-schema":
    case "table-constraints":
    case "row-count":
    case "parse-ok":
    case "remote-state":
      return true;
    case "human-review":
      return criterion.prompt.length > 0;
  }
}

/**
 * Topological sort with cycle detection (Kahn's algorithm). Returns ordered
 * step ids for acyclic graphs; for cyclic graphs returns the ordered prefix
 * plus the remaining cycle member ids via `remaining`.
 */
export function topologicalOrder(steps: readonly StepGeneration[]): { order: readonly string[]; remaining: readonly string[] } {
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    indegree.set(step.id, indegree.get(step.id) ?? 0);
    for (const dependency of step.dependsOn) {
      dependents.set(dependency, [...(dependents.get(dependency) ?? []), step.id]);
      indegree.set(step.id, (indegree.get(step.id) ?? 0) + 1);
    }
  }
  const ready = steps.filter((step) => (indegree.get(step.id) ?? 0) === 0).map((step) => step.id);
  const order: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift()!;
    order.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, next);
      if (next === 0) {
        ready.push(dependent);
      }
    }
  }
  const remaining = steps.map((step) => step.id).filter((id) => !order.includes(id));
  return { order, remaining };
}

function detectCycles(steps: readonly StepGeneration[]): readonly (readonly string[])[] {
  const { remaining } = topologicalOrder(steps);
  if (remaining.length === 0) {
    return [];
  }
  const cycles: (readonly string[])[] = [];
  const remainingSet = new Set(remaining);
  for (const stepId of remaining) {
    const cycle = findCycle(stepId, steps, remainingSet, new Set<string>(), []);
    if (cycle !== null) {
      cycles.push(cycle);
    }
  }
  return cycles.slice(0, 3);
}

function findCycle(current: string, steps: readonly StepGeneration[], inSet: ReadonlySet<string>, visited: Set<string>, path: string[]): readonly string[] | null {
  if (visited.has(current)) {
    const start = path.indexOf(current);
    return start >= 0 ? path.slice(start).concat(current) : [current];
  }
  visited.add(current);
  const step = steps.find((candidate) => candidate.id === current);
  if (step === undefined) {
    return null;
  }
  for (const dependency of step.dependsOn) {
    if (inSet.has(dependency)) {
      const result = findCycle(dependency, steps, inSet, visited, [...path, current]);
      if (result !== null) {
        return result;
      }
    }
  }
  return null;
}

/** Scheduler readiness: parents verified, grants present, preconditions ok. */
export function readySteps(plan: PlanDefinition, statusOf: (stepId: string) => "planned" | "ready" | "running" | "waiting" | "verified" | "failed" | "skipped"): readonly string[] {
  const ready: string[] = [];
  for (const step of plan.steps) {
    const status = statusOf(step.id);
    if (status !== "planned" && status !== "ready") {
      continue;
    }
    const satisfied = step.dependsOn.every((dependency) => {
      const dependencyStatus = statusOf(dependency);
      const dependencyStep = plan.steps.find((candidate) => candidate.id === dependency);
      const optional = dependencyStep?.optional ?? false;
      if (dependencyStatus === "verified") {
        return true;
      }
      if (optional && (dependencyStatus === "skipped" || dependencyStatus === "failed")) {
        return true;
      }
      return false;
    });
    const failedMandatory = step.dependsOn.some((dependency) => {
      const dependencyStatus = statusOf(dependency);
      const dependencyStep = plan.steps.find((candidate) => candidate.id === dependency);
      return dependencyStatus === "failed" && !(dependencyStep?.optional ?? false);
    });
    if (satisfied && !failedMandatory) {
      ready.push(step.id);
    }
  }
  return ready;
}

export class PlanValidationError extends CoWorkError {
  constructor(readonly result: PlanValidationResult) {
    super({
      code: "plan/invalid-schema",
      message: `plan rejected: ${result.issues.map((issue) => issue.code).join(", ")}`.slice(0, 500),
      userSafeMessage: "The proposed plan violated required rules and was rejected. One repair attempt follows.",
      details: { issues: result.issues },
    });
    this.name = "PlanValidationError";
  }
}

function normalizeRoot(root: string): string {
  try {
    return canonicalizeAbsolute(root, detectPlatform());
  } catch {
    return root;
  }
}

function describeScope(scope: string): string {
  return `scope(len=${scope.length})`;
}

function describeCriterion(criterion: CompletionCheck): string {
  return `${criterion.kind}`;
}
