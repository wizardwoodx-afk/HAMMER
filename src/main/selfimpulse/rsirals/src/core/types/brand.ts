/**
 * Branded identifier types for every RSIRALS entity. Branding prevents
 * accidentally passing an episode id where a skill id is expected.
 */

/** Brand phantom type. */
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** Macro/util for defining a branded id. */
export type Id<B extends string> = Brand<string, B>;

export type SkillId = Id<'SkillId'>;
export type SkillLibraryEntryId = Id<'SkillLibraryEntryId'>;
export type EpisodeId = Id<'EpisodeId'>;
export type TrajectoryId = Id<'TrajectoryId'>;
export type StepId = Id<'StepId'>;
export type ToolCallId = Id<'ToolCallId'>;
export type ObservationId = Id<'ObservationId'>;
export type PolicyVersionId = Id<'PolicyVersionId'>;
export type HarnessVariantId = Id<'HarnessVariantId'>;
export type PatchId = Id<'PatchId'>;
export type AuditEventId = Id<'AuditEventId'>;
export type ApprovalId = Id<'ApprovalId'>;
export type BenchmarkId = Id<'BenchmarkId'>;
export type BenchmarkResultId = Id<'BenchmarkResultId'>;
export type RolloutGroupId = Id<'RolloutGroupId'>;
export type ExperienceRecordId = Id<'ExperienceRecordId'>;
export type DistillationJobId = Id<'DistillationJobId'>;
export type ReflectionId = Id<'ReflectionId'>;
export type TraceId = Id<'TraceId'>;

/** Cast a plain string into a branded id (no runtime check — schemas do that). */
export function asId<B extends string>(s: string): Id<B> {
  return s as Id<B>;
}
