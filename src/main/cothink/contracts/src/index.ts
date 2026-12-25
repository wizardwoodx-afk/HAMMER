/**
 * @co-think/contracts — shared schemas and DTOs.
 *
 * Dependency direction: this package is the base. It imports nothing from
 * other workspace packages and stays importable from renderer code (pure
 * TypeScript; hashing is implemented locally in canonical.ts).
 */

export * from "./ids.js";
export * from "./errors.js";
export * from "./canonical.js";
export * from "./time.js";
export * from "./risk.js";
export * from "./run.js";
export * from "./events.js";
export * from "./plan.js";
export * from "./action.js";
export * from "./policy.js";
export * from "./tools.js";
export * from "./context.js";
export * from "./artifacts.js";
export * from "./capsule.js";
export * from "./skills.js";
export * from "./skill-descriptor.js";
export * from "./provider.js";
export * from "./ipc.js";
export * from "./tables.js";
export * from "./json-schema.js";
export * from "./telemetry.js";
export * from "./settings.js";
export * from "./retention.js";
export * from "./secrets.js";
export * from "./verification.js";
export * from "./replanning.js";
export * from "./markdown.js";
export * from "./workforce.js";
export * from "./expr.js";
export * from "./workspace.js";

import { z } from "zod/v3";

/** Aggregate schema-version stamp recorded in storage metadata. */
export const CONTRACTS_SCHEMA_VERSIONS = {
  events: 1,
  plan: 2,
  actions: 1,
  capsule: 1,
  skills: 1,
} as const;

export const SchemaVersionsSchema = z
  .object({
    events: z.number().int().nonnegative(),
    plan: z.number().int().nonnegative(),
    actions: z.number().int().nonnegative(),
    capsule: z.number().int().nonnegative(),
    skills: z.number().int().nonnegative(),
  })
  .strict();
export type SchemaVersions = z.infer<typeof SchemaVersionsSchema>;
