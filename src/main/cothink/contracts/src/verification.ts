/**
 * Adaptive verification contracts (blueprint §17.5): mapping
 * (tool, operation class, artifact type) to registered check bundles.
 * Higher risk means stronger verification — never more model autonomy.
 */

import { z } from "zod/v3";

export const CHECK_KINDS = [
  "file-exists",
  "content-hash",
  "json-schema",
  "table-constraints",
  "read-after-write",
  "remote-state",
  "row-count",
  "header-compatibility",
  "parse-ok",
  "human-review",
  "not-independently-verifiable",
] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

export const CheckSpecSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file-exists"), artifactId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("content-hash"), artifactId: z.string().min(1), sha256: z.string().min(8) }).strict(),
  z.object({ kind: z.literal("json-schema"), artifactId: z.string().min(1), schemaId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("table-constraints"), artifactId: z.string().min(1), constraintsId: z.string().min(1) }).strict(),
  z.object({
    kind: z.literal("remote-state"),
    connectorId: z.string().min(1),
    recordId: z.string().min(1),
    expectedVersion: z.string().min(1).optional(),
  }).strict(),
  z.object({ kind: z.literal("human-review"), prompt: z.string().min(1).max(2000) }).strict(),
  z.object({
    kind: z.literal("row-count"),
    artifactId: z.string().min(1),
    minRows: z.number().int().nonnegative().optional(),
    maxRows: z.number().int().nonnegative().optional(),
    exactRows: z.number().int().nonnegative().optional(),
  }).strict(),
  z.object({ kind: z.literal("parse-ok"), artifactId: z.string().min(1), format: z.string().min(1) }).strict(),
  z.object({
    kind: z.literal("header-compatibility"),
    artifactId: z.string().min(1),
    expectedHeaders: z.array(z.string().min(1)).max(200),
  }).strict(),
  z.object({
    kind: z.literal("read-after-write"),
    artifactId: z.string().min(1),
    expectedHash: z.string().min(8),
  }).strict(),
]);
export type CheckSpec = z.infer<typeof CheckSpecSchema>;

/** Distributive omit so each union member drops artifactId individually. */
export type CheckTemplate<T> = T extends { artifactId: string } ? Omit<T, "artifactId"> : never;
export type CheckTemplateSpec = CheckTemplate<CheckSpec>;

/** Bundle checks may also reference human-review / remote-state directly. */
export type BundleCheck =
  | CheckTemplateSpec
  | Extract<CheckSpec, { kind: "human-review" }>
  | Extract<CheckSpec, { kind: "remote-state" }>;

export interface VerificationBundle {
  readonly id: string;
  readonly appliesTo: {
    readonly toolIds: readonly string[];
    readonly operationClasses: readonly string[];
    readonly mimeTypes: readonly string[];
  };
  readonly checks: readonly BundleCheck[];
  readonly requireHumanReview: boolean;
  readonly description: string;
}

/**
 * The default bundle table. Resolution order: exact tool id match first,
 * then operation class, then mime type; more specific wins.
 */
export const DEFAULT_VERIFICATION_BUNDLES: readonly VerificationBundle[] = [
  {
    id: "bundle:file-write",
    appliesTo: { toolIds: ["fs.create", "fs.edit"], operationClasses: ["filesystem.create", "filesystem.edit"], mimeTypes: [] },
    checks: [{ kind: "read-after-write", expectedHash: "$output.newHash" }],
    requireHumanReview: false,
    description: "Read-back after local write; compare against the committed hash.",
  },
  {
    id: "bundle:file-delete",
    appliesTo: { toolIds: ["fs.delete"], operationClasses: ["filesystem.delete"], mimeTypes: [] },
    checks: [{ kind: "human-review", prompt: "Confirm the deletion was intended." }],
    requireHumanReview: true,
    description: "Destructive actions always demand human review evidence.",
  },
  {
    id: "bundle:table-output",
    appliesTo: { toolIds: [], operationClasses: [], mimeTypes: ["text/csv", "text/tab-separated-values"] },
    checks: [{ kind: "parse-ok", format: "csv" }],
    requireHumanReview: false,
    description: "CSV outputs must parse with a header row.",
  },
  {
    id: "bundle:json-output",
    appliesTo: { toolIds: [], operationClasses: [], mimeTypes: ["application/json"] },
    checks: [{ kind: "parse-ok", format: "json" }],
    requireHumanReview: false,
    description: "JSON outputs must parse.",
  },
  {
    id: "bundle:external-write",
    appliesTo: { toolIds: [], operationClasses: ["network.send", "external.service.write", "mcp.call"], mimeTypes: [] },
    checks: [{ kind: "remote-state", connectorId: "$action.connector", recordId: "$action.target" }],
    requireHumanReview: false,
    description: "Remote writes reconcile via read-back when the service supports it; otherwise they are labeled not independently verified.",
  },
];

export interface BundleResolution {
  readonly bundle: VerificationBundle;
  readonly matchedBy: "tool-id" | "operation-class" | "mime-type";
}

export function resolveVerificationBundle(input: {
  toolId: string;
  operationClasses: readonly string[];
  mimeType: string | null;
  bundles?: readonly VerificationBundle[];
}): BundleResolution | null {
  const bundles = input.bundles ?? DEFAULT_VERIFICATION_BUNDLES;
  for (const bundle of bundles) {
    if (bundle.appliesTo.toolIds.includes(input.toolId)) {
      return { bundle, matchedBy: "tool-id" };
    }
  }
  for (const bundle of bundles) {
    if (input.operationClasses.some((operation) => bundle.appliesTo.operationClasses.includes(operation))) {
      return { bundle, matchedBy: "operation-class" };
    }
  }
  if (input.mimeType !== null) {
    for (const bundle of bundles) {
      if (bundle.appliesTo.mimeTypes.includes(input.mimeType)) {
        return { bundle, matchedBy: "mime-type" };
      }
    }
  }
  return null;
}

/**
 * Template substitution for check specs produced from bundles: "$output.x"
 * resolves from tool output, "$action.x" from action context. Unknown
 * placeholders fail verification rather than fabricating values.
 */
export function instantiateCheckSpec(
  template: BundleCheck,
  bindings: { readonly artifactId: string; readonly output: Record<string, unknown>; readonly action: Record<string, unknown> },
): CheckSpec {
  const resolved = JSON.parse(JSON.stringify(template)) as Record<string, unknown>;
  const stack: Record<string, unknown>[] = [resolved];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string" && value.startsWith("$")) {
        node[key] = resolvePlaceholder(value, bindings);
        continue;
      }
      if (value !== null && typeof value === "object") {
        stack.push(value as Record<string, unknown>);
      }
    }
  }
  return { ...resolved, artifactId: bindings.artifactId } as CheckSpec;
}

function resolvePlaceholder(placeholder: string, bindings: { readonly output: Record<string, unknown>; readonly action: Record<string, unknown> }): string {
  const body = placeholder.slice(1);
  const [scope, ...pathParts] = body.split(".");
  const source = scope === "output" ? bindings.output : scope === "action" ? bindings.action : undefined;
  if (source === undefined) {
    throw new Error(`unknown placeholder scope: ${placeholder}`);
  }
  let cursor: unknown = source;
  for (const part of pathParts) {
    if (cursor !== null && typeof cursor === "object" && part in (cursor as Record<string, unknown>)) {
      cursor = (cursor as Record<string, unknown>)[part];
    } else {
      throw new Error(`unresolvable placeholder: ${placeholder}`);
    }
  }
  if (typeof cursor !== "string" && typeof cursor !== "number") {
    throw new Error(`placeholder ${placeholder} did not resolve to a primitive`);
  }
  return String(cursor);
}
