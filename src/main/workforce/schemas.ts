/**
 * SelfImpulse Specialist Workforce schemas (Zod-validated).
 *
 * Vocabulary:
 * - Workforce: the Principal's team of Specialists
 * - Specialist: an autonomous worker with a short name, primary job, standing note, and Chamber
 * - Lead: the coordinating Specialist that decomposes goals and merges results
 * - Chamber: isolated local work surface (files, queue, browser state) per Specialist
 * - Charter: human-readable, versionable manifest file on disk defining a Specialist
 * - Dispatch Board: mission tasks across queued / active / blocked / done
 * - Allotment: hard token/cost budget per mission
 * - Relay: governed Specialist-to-Specialist handoff
 */
import { z } from 'zod'
import { EngineIdSchema } from '@shared/engines'

export const CompartmentSchema = z.enum(['work', 'personal', 'shared'])
export type Compartment = z.infer<typeof CompartmentSchema>

export const SpecialistRoleSchema = z.enum(['lead', 'specialist'])
export type SpecialistRole = z.infer<typeof SpecialistRoleSchema>

export const SpecialistStatusSchema = z.enum(['idle', 'active', 'paused', 'stopped'])
export type SpecialistStatus = z.infer<typeof SpecialistStatusSchema>

export const ModelBindingSchema = z.object({
  providerId: z.string().trim().min(1).max(64),
  modelId: z.string().trim().min(1).max(128),
  endpointUrl: z.string().url().optional()
})
export type ModelBinding = z.infer<typeof ModelBindingSchema>

export const SpecialistCharterSchema = z.object({
  id: z.string().trim().min(1).max(128),
  slug: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/),
  shortName: z.string().trim().min(1).max(48),
  primaryJob: z.string().trim().min(1).max(240),
  standingNote: z.string().trim().max(2000),
  role: SpecialistRoleSchema,
  compartment: CompartmentSchema,
  /** The Engine this specialist was created under - chosen once, immutable. */
  engineId: EngineIdSchema.optional(),
  chamberPath: z.string().trim().min(1),
  modelBinding: ModelBindingSchema,
  skills: z.array(z.string().trim().min(1)).max(32),
  connectors: z.array(z.string().trim().min(1)).max(32),
  allotmentCents: z.number().int().min(0).max(10_000_000),
  status: SpecialistStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string()
})
export type SpecialistCharter = z.infer<typeof SpecialistCharterSchema>

export const SpawnSpecialistInputSchema = z.object({
  shortName: z.string().trim().min(1).max(48),
  primaryJob: z.string().trim().min(1).max(240),
  standingNote: z.string().trim().max(2000).default(''),
  role: SpecialistRoleSchema.default('specialist'),
  compartment: CompartmentSchema.default('work'),
  /** One-time Engine choice at creation; omitted callers get no engine. */
  engineId: EngineIdSchema.optional(),
  modelBinding: ModelBindingSchema.default({
    providerId: 'local',
    modelId: 'default'
  }),
  skills: z.array(z.string().trim().min(1)).max(32).default([]),
  connectors: z.array(z.string().trim().min(1)).max(32).default([]),
  allotmentCents: z.number().int().min(0).max(10_000_000).default(500)
})
export type SpawnSpecialistInput = z.infer<typeof SpawnSpecialistInputSchema>

export const DispatchTaskStateSchema = z.enum(['queued', 'active', 'blocked', 'done'])
export type DispatchTaskState = z.infer<typeof DispatchTaskStateSchema>

export const DispatchTaskSchema = z.object({
  id: z.string().trim().min(1).max(128),
  missionId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(240),
  state: DispatchTaskStateSchema,
  ownerSpecialistId: z.string().trim().min(1).max(128),
  compartment: CompartmentSchema,
  receiptIds: z.array(z.string()).default([]),
  spentCents: z.number().int().min(0).default(0),
  budgetCents: z.number().int().min(0).default(500),
  createdAt: z.string(),
  updatedAt: z.string()
})
export type DispatchTask = z.infer<typeof DispatchTaskSchema>

export const RelayMessageSchema = z.object({
  id: z.string().trim().min(1).max(128),
  fromSpecialistId: z.string().trim().min(1).max(128),
  toSpecialistId: z.string().trim().min(1).max(128),
  missionId: z.string().trim().min(1).max(128),
  summary: z.string().trim().min(1).max(4000),
  payloadDigest: z.string().trim().min(1).max(128),
  createdAt: z.string()
})
export type RelayMessage = z.infer<typeof RelayMessageSchema>

export const CompartmentKillStateSchema = z.object({
  workPaused: z.boolean(),
  personalPaused: z.boolean(),
  updatedAt: z.string()
})
export type CompartmentKillState = z.infer<typeof CompartmentKillStateSchema>

export interface MorningBrief {
  generatedAt: string
  headline: string
  workSummary: string
  personalSummary: string
  activeTasks: number
  blockedTasks: number
  proactiveHighlights: Array<{ id: string; title: string; compartment: Compartment }>
}

export interface WorkforceSnapshot {
  specialists: SpecialistCharter[]
  tasks: DispatchTask[]
  relays: RelayMessage[]
  killState: CompartmentKillState
  totalBudgetCents: number
  totalSpentCents: number
}
