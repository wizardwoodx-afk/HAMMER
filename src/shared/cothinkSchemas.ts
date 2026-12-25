import { z } from 'zod'

/** Validation schemas for the Home systems IPC. Main process only. */

const SysId = z.string().trim().min(1).max(120).regex(/^[\w.:-]+$/)
const SysText = z.string().trim().max(2_000)
const SysShort = z.string().trim().max(200)
const SysCount = z.number().int().min(0).max(1_000_000)
const SysEpoch = z.number().int().min(0).max(4_102_444_800_000)
const SysLevel = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
const SysCaps = z.object({
  compute: SysLevel,
  storage: SysLevel,
  screen: SysLevel,
  input: SysLevel,
  network: SysLevel,
  trusted: SysLevel
}).strict()

/* Mirrors @co-think/surfaces SurfaceKind: the stated-fact kinds plus the
 * memory-record kinds (a recalled memory and a stated fact share one query
 * path). Keep this list and the module's in the same order. */
const SURFACE_KINDS = [
  'decision', 'fact', 'open-loop', 'project-state', 'preference', 'commitment',
  'deadline', 'risk', 'lesson', 'owner', 'budget', 'health-note',
  'relationship-note', 'logistics', 'plan', 'measurement', 'idea', 'question',
  'tradeoff', 'milestone', 'constraint', 'availability', 'habit', 'purchase',
  'episode', 'person', 'place', 'insight', 'procedure'
] as const
const SURFACE_SOURCES = ['user-said', 'document', 'calendar', 'message', 'capture', 'inference'] as const
const ENERGY_SOURCES = [
  'sleep', 'heart_rate', 'activity', 'steps', 'self_report',
  'calendar', 'screen_time', 'weather', 'nutrition'
] as const
const WORK_SURFACES = [
  'email', 'calendar', 'messaging', 'tickets', 'documents',
  'meetings', 'commits', 'feeds', 'drive', 'notes'
] as const

const FocusEvaluateInput = z.object({}).strict()
const RadarSweepInput = z.object({
  intent: z.enum(['opportunity', 'constraint', 'both']),
  collected: z.array(z.object({
    sourceId: SysId,
    finds: z.array(z.object({
      id: SysId,
      kind: z.enum(['opportunity', 'constraint']),
      title: SysShort,
      detail: SysText,
      expectedValue: z.number().min(0).max(1),
      energyCost: z.number().min(0).max(1),
      alignsWith: z.array(SysId).max(20)
    })).max(20)
  })).max(8)
}).strict()
const PursuitTickInput = z.object({
  campaignId: SysId,
  availableSpoons: z.number().min(1).max(20),
  userReachable: z.boolean(),
  deadlinePressure: z.number().min(0).max(1),
  observations: z.array(z.object({
    metricId: SysId,
    value: z.number().min(-1_000_000).max(1_000_000),
    doneItems: z.array(SysShort).max(50).optional()
  })).max(20)
}).strict()
const EnergyAssessInput = z.object({
  signals: z.array(z.object({
    source: z.enum(ENERGY_SOURCES),
    value: z.number().min(-1_000_000).max(1_000_000),
    unit: z.string().trim().min(1).max(40),
    confidence: z.number().min(0).max(1)
  })).max(32)
}).strict()
const AmbientIngestInput = z.object({
  item: z.object({
    id: SysId,
    surface: z.enum(WORK_SURFACES),
    title: SysShort,
    body: SysText,
    participants: z.array(SysShort).max(20)
  }).strict()
}).strict()
const SurfacesWriteInput = z.object({
  kind: z.enum(SURFACE_KINDS),
  statement: SysText,
  source: z.enum(SURFACE_SOURCES)
}).strict()
const SurfacesQueryInput = z.object({
  text: z.string().max(200),
  kinds: z.array(z.enum(SURFACE_KINDS)).max(24).optional(),
  limit: z.number().int().min(1).max(20).optional()
}).strict()
const NarrativeBriefInput = z.object({
  absenceMs: z.number().int().min(0).max(2_592_000_000),
  threads: z.array(z.object({
    title: SysShort,
    moved: SysShort,
    stalled: SysShort,
    openLoop: SysShort
  }).strict()).max(10)
}).strict()
const AssayStartInput = z.object({
  hypothesis: SysText,
  changeSpec: SysText,
  reversible: z.boolean(),
  metricKey: SysShort,
  baseline: z.number().min(-100_000).max(100_000),
  windowDays: z.number().int().min(1).max(365)
}).strict()
const AssayDecideInput = z.object({
  experimentId: SysId,
  verdict: z.enum(['kept', 'rolled-back']),
  rationale: SysText
}).strict()
const SelfevolveProposeInput = z.object({
  dimensionId: SysId,
  to: z.number().min(-1_000).max(1_000),
  hypothesis: SysText,
  expectedEffect: SysText,
  assayWindowDays: z.number().int().min(1).max(365),
  reversible: z.boolean()
}).strict()
const TeachCheckInput = z.object({ sessionId: SysId }).strict()
const DeviceInput = z.object({
  profile: z.object({
    id: SysId,
    name: SysShort,
    deviceClass: SysShort,
    trusted: SysLevel,
    capabilities: SysCaps,
    costProfile: z.number().min(0).max(2),
    latencyClass: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    availability: z.array(z.object({
      startHour: z.number().int().min(0).max(23),
      endHour: z.number().int().min(0).max(24)
    }).strict()).max(24),
    syncCadenceMin: z.number().int().min(0).max(10_080),
    forbiddenDefaults: z.array(z.object({
      pattern: SysShort,
      scope: z.enum(['paths', 'apps', 'sites', 'actions']),
      reason: SysShort
    }).strict()).max(20),
    description: SysText
  }).strict(),
  lastSeenAt: SysEpoch,
  load: z.number().min(0).max(1)
}).strict()
const DevicesRouteInput = z.object({
  work: z.object({
    id: SysId,
    title: SysShort,
    detail: SysText,
    requires: SysCaps,
    localityHint: SysShort,
    spoonCost: z.number().min(0).max(20),
    leaseMinutes: z.number().int().min(1).max(10_080),
    tags: z.array(SysShort).max(20)
  }).strict(),
  machines: z.array(DeviceInput).max(16),
  zones: z.array(z.object({
    deviceId: SysId,
    pattern: SysShort,
    scope: z.enum(['paths', 'apps', 'sites', 'actions']),
    reason: SysShort
  }).strict()).max(20),
  leases: z.array(z.object({
    workId: SysId,
    holder: SysId,
    since: SysEpoch,
    expiresAt: SysEpoch,
    state: z.enum(['held', 'expired', 'stolen', 'released'])
  }).strict()).max(50)
}).strict()
const PortableExportInput = z.object({
  includes: z.array(SysShort).min(1).max(20),
  excludes: z.array(SysShort).max(20)
}).strict()

export const CothinkSystemsRequestSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('focus.evaluate'), input: FocusEvaluateInput }).strict(),
  z.object({ op: z.literal('radar.sweep'), input: RadarSweepInput }).strict(),
  z.object({ op: z.literal('pursuit.tick'), input: PursuitTickInput }).strict(),
  z.object({ op: z.literal('energy.assess'), input: EnergyAssessInput }).strict(),
  z.object({ op: z.literal('ambient.ingest'), input: AmbientIngestInput }).strict(),
  z.object({ op: z.literal('surfaces.write'), input: SurfacesWriteInput }).strict(),
  z.object({ op: z.literal('surfaces.query'), input: SurfacesQueryInput }).strict(),
  z.object({ op: z.literal('narrative.brief'), input: NarrativeBriefInput }).strict(),
  z.object({ op: z.literal('assay.start'), input: AssayStartInput }).strict(),
  z.object({ op: z.literal('assay.decide'), input: AssayDecideInput }).strict(),
  z.object({ op: z.literal('selfevolve.propose'), input: SelfevolveProposeInput }).strict(),
  z.object({ op: z.literal('teach.check'), input: TeachCheckInput }).strict(),
  z.object({ op: z.literal('devices.route'), input: DevicesRouteInput }).strict(),
  z.object({ op: z.literal('portable.export'), input: PortableExportInput }).strict()
])

const FocusEvaluateResult = z.object({
  verdict: z.enum(['aligned', 'drifting', 'storm']),
  driftScore: z.number().min(0).max(1),
  contextSwitchesLastHour: SysCount,
  distractionMinutesLastHour: z.number().min(0).max(1_000_000),
  starvingGoalCount: SysCount,
  overfedGoalCount: SysCount
}).strict()
const RadarSweepResult = z.object({
  at: SysEpoch,
  intent: z.enum(['opportunity', 'constraint', 'both']),
  sources: SysCount,
  finds: SysCount,
  deduped: SysCount,
  surfaced: SysCount,
  held: SysCount,
  ranks: z.array(z.number().int().min(0).max(1000)).max(8)
}).strict()
const PursuitTickResult = z.object({
  campaignId: SysId,
  at: SysEpoch,
  score: z.number().min(0).max(100),
  grade: z.enum(['far', 'closing', 'near', 'at-ideal']),
  stallCount: SysCount,
  plannedSteps: SysCount,
  skippedSteps: SysCount,
  actions: SysCount,
  events: SysCount
}).strict()
const EnergyAssessResult = z.object({
  at: SysEpoch,
  band: z.enum(['low', 'moderate', 'high']),
  availableSpoons: z.number().min(0).max(1_000),
  confidence: z.number().min(0).max(1),
  trend: z.number().min(-1_000).max(1_000),
  contributorCount: z.number().int().min(0).max(100)
}).strict()
const AmbientIngestResult = z.object({
  id: SysId,
  at: SysEpoch,
  surface: z.enum(WORK_SURFACES),
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  signalCount: SysCount,
  dedupedCount: SysCount
}).strict()
const SurfacesWriteResult = z.object({
  id: SysId,
  kind: z.enum(SURFACE_KINDS),
  source: z.enum(SURFACE_SOURCES),
  at: SysEpoch,
  confidenceValue: z.number().min(0).max(1),
  freshnessTier: z.enum(['fresh', 'recent', 'aging', 'stale', 'expired']),
  quarantined: z.boolean()
}).strict()
const SurfacesQueryResult = z.object({
  total: SysCount,
  hits: z.array(z.object({
    id: SysId,
    kind: z.enum(SURFACE_KINDS),
    at: SysEpoch,
    reliability: z.enum(['weak', 'usable', 'trusted', 'quarantined']),
    score: z.number().min(0).max(1)
  }).strict()).max(20)
}).strict()
const NarrativeBriefResult = z.object({
  id: SysId,
  awayTier: z.enum(['hours', 'overnight', 'weekend', 'week-long', 'longer']),
  since: SysEpoch,
  now: SysEpoch,
  sectionCount: SysCount,
  lineCount: SysCount,
  openLoopCount: SysCount,
  wordBudget: SysCount,
  styleKey: SysShort
}).strict()
const AssayStartResult = z.object({
  experimentId: SysId,
  state: z.enum(['running', 'measuring', 'decided']),
  startedAt: SysEpoch,
  windowDays: z.number().int().min(1).max(365)
}).strict()
const AssayDecideResult = z.object({
  experimentId: SysId,
  verdict: z.enum(['kept', 'rolled-back']),
  decidedAt: SysEpoch
}).strict()
const SelfevolveProposeResult = z.object({
  proposalId: SysId,
  status: z.enum(['queued', 'enacted']),
  dimensionId: SysId,
  from: z.number().min(-1_000).max(1_000),
  to: z.number().min(-1_000).max(1_000),
  createdAt: SysEpoch
}).strict()
const TeachCheckResult = z.object({
  sessionId: SysId,
  compiled: z.boolean(),
  matchingCompiler: z.string().max(120).nullable(),
  matchScore: z.number().min(0).max(1),
  needsConfirmationCount: SysCount,
  demonstrationCount: SysCount,
  stepCount: SysCount,
  energyPerRun: z.number().min(0).max(1_000),
  consistency: z.number().min(0).max(1),
  openQuestionCount: SysCount
}).strict()
const DevicesRouteResult = z.object({
  workId: SysId,
  chosen: SysId.nullable(),
  ranked: z.array(z.object({ deviceId: SysId, score: z.number().int().min(0).max(1000) }).strict()).max(16),
  excludedCount: SysCount
}).strict()
const PortableExportResult = z.object({
  packId: SysId,
  version: z.string().max(40),
  createdAt: SysEpoch,
  includeCount: z.number().int().min(1).max(20),
  excludeCount: z.number().int().min(0).max(20),
  checksum: z.string().max(120),
  imported: z.boolean()
}).strict()

export const CothinkSystemsResponseSchema = z.union([
  z.discriminatedUnion('op', [
    z.object({ ok: z.literal(true), op: z.literal('focus.evaluate'), result: FocusEvaluateResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('radar.sweep'), result: RadarSweepResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('pursuit.tick'), result: PursuitTickResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('energy.assess'), result: EnergyAssessResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('ambient.ingest'), result: AmbientIngestResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('surfaces.write'), result: SurfacesWriteResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('surfaces.query'), result: SurfacesQueryResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('narrative.brief'), result: NarrativeBriefResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('assay.start'), result: AssayStartResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('assay.decide'), result: AssayDecideResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('selfevolve.propose'), result: SelfevolveProposeResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('teach.check'), result: TeachCheckResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('devices.route'), result: DevicesRouteResult }).strict(),
    z.object({ ok: z.literal(true), op: z.literal('portable.export'), result: PortableExportResult }).strict()
  ]),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.string().min(1).max(120),
      message: z.string().max(2_000),
      retryable: z.boolean()
    }).strict()
  }).strict()
])


export type CothinkSystemsRequest = z.infer<typeof CothinkSystemsRequestSchema>
export type CothinkSystemsOperation = CothinkSystemsRequest['op']
export type CothinkSystemsResponse = z.infer<typeof CothinkSystemsResponseSchema>
