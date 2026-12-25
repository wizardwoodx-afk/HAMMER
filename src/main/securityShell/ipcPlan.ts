/**
 * SelfImpulse — the security shell's IPC plan.
 *
 * One table declares every channel the shell exposes: name, direction, zod
 * request schema, response schema, per-minute budget, unlock requirement and
 * a one-line description. Everything else is derived from that table:
 *
 * - the unlock-required set is computed, never hand-maintained, so it cannot
 *   disagree with the declarations;
 * - the renderer manifest is generated from the same specs the registry
 *   enforces;
 * - {@link bindSecurityShellHandlers} attaches the real handlers, each bound
 *   to its named declaration.
 *
 * The channel names are not yet part of `src/shared/ipc.ts`; the wiring report
 * lists the exact catalog entries and registrations needed to ship them.
 */

import { z } from 'zod'
import { LOCK_REASONS, LOCK_REQUEST_REASONS } from './appLock'
import { auditBootPlan } from './bootPlan'
import {
  SecurityIpcRegistry,
  callsPerMinute,
  defineChannel,
  type ChannelDefinition
} from './ipcRegistry'
import { invalidPlanError } from './errors'
import type { SecurityShell } from './securityShell'

// ---------------------------------------------------------------------------
// Channel names
// ---------------------------------------------------------------------------

export const SECURITY_SHELL_IPC = {
  unlock: 'security-shell:unlock',
  lock: 'security-shell:lock',
  status: 'security-shell:status',
  activity: 'security-shell:activity',
  vaultHas: 'security-shell:vault:has',
  vaultList: 'security-shell:vault:list',
  vaultSet: 'security-shell:vault:set',
  vaultDelete: 'security-shell:vault:delete',
  ipcManifest: 'security-shell:ipc:manifest',
  bootAudit: 'security-shell:boot:audit',
  auditTail: 'security-shell:audit:tail',
  policyCheck: 'security-shell:policy:check',
  lockChanged: 'security-shell:lock:changed'
} as const

export type SecurityShellChannelName = (typeof SECURITY_SHELL_IPC)[keyof typeof SECURITY_SHELL_IPC]

// ---------------------------------------------------------------------------
// Payload schemas
// ---------------------------------------------------------------------------

/** A no-input channel: the preload still sends an explicit empty object. */
const Empty = z.object({}).strict()

/** Vault keys follow the shipped vault's own grammar. */
const VaultKey = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 'Expected a vault key (letters, digits, dot, dash, underscore)')

const Passphrase = z.string().min(8).max(1024)
const LockReasonSchema = z.enum(LOCK_REASONS)
/** A requested lock reason; `startup` is a state, not an action. */
const LockRequestReasonSchema = z.enum(LOCK_REQUEST_REASONS)
const Timestamp = z.number().int().nonnegative()

export const SecurityShellIpcSchemas = {
  unlockRequest: z.object({ passphrase: Passphrase }).strict(),
  unlockResponse: z.object({ ok: z.literal(true), unlockedAt: Timestamp }).strict(),

  lockRequest: z.object({ reason: LockRequestReasonSchema.optional() }).strict(),
  lockResponse: z.object({ ok: z.literal(true), at: Timestamp }).strict(),

  statusRequest: Empty,
  statusResponse: z
    .object({
      locked: z.boolean(),
      lockedReason: LockReasonSchema.nullable(),
      services: z.array(
        z
          .object({
            name: z.string(),
            unlocked: z.boolean(),
            lockCapability: z.enum(['full', 'gate-only'])
          })
          .strict()
      ),
      auditHead: Timestamp
    })
    .strict(),

  activityRequest: Empty,
  activityResponse: z.object({ ok: z.literal(true) }).strict(),

  vaultHasRequest: z.object({ key: VaultKey }).strict(),
  vaultHasResponse: z.object({ has: z.boolean() }).strict(),

  vaultListRequest: Empty,
  vaultListResponse: z
    .object({
      entries: z.array(z.object({ key: z.string(), updatedAt: z.string() }).strict())
    })
    .strict(),

  vaultSetRequest: z.object({ key: VaultKey, secret: z.string().min(1).max(1_000_000) }).strict(),
  vaultSetResponse: z.object({ ok: z.literal(true) }).strict(),

  vaultDeleteRequest: z.object({ key: VaultKey }).strict(),
  vaultDeleteResponse: z.object({ removed: z.boolean() }).strict(),

  ipcManifestRequest: Empty,
  ipcManifestResponse: z
    .object({
      channels: z.array(
        z
          .object({
            channel: z.string(),
            direction: z.enum(['renderer->main', 'main->renderer']),
            requiresUnlock: z.boolean(),
            ratePerMinute: z.number().int().nonnegative().nullable(),
            description: z.string()
          })
          .strict()
      )
    })
    .strict(),

  bootAuditRequest: z
    .object({
      webPreferences: z.record(z.string(), z.unknown()).optional(),
      csp: z.string().max(20_000).optional(),
      fuses: z.record(z.string(), z.boolean()).optional()
    })
    .strict(),
  bootAuditResponse: z
    .object({
      ok: z.boolean(),
      findings: z.array(
        z
          .object({
            code: z.string(),
            severity: z.enum(['info', 'warn', 'error']),
            detail: z.string()
          })
          .strict()
      )
    })
    .strict(),

  auditTailRequest: z
    .object({
      fromSeq: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(500).optional()
    })
    .strict(),
  auditTailResponse: z
    .object({
      events: z.array(
        z
          .object({
            seq: Timestamp,
            at: Timestamp,
            type: z.string(),
            detail: z.string().optional(),
            reason: LockReasonSchema.optional()
          })
          .strict()
      ),
      head: Timestamp
    })
    .strict(),

  policyCheckRequest: z.object({ action: z.string().min(1).max(120), resource: z.string().min(1).max(400) }).strict(),
  policyCheckResponse: z.object({ effect: z.enum(['allow', 'deny']), ruleId: z.string().nullable() }).strict(),

  lockChangedEvent: z.object({ locked: z.boolean(), reason: LockReasonSchema.nullable(), at: Timestamp }).strict()
} as const

// ---------------------------------------------------------------------------
// The channel table
// ---------------------------------------------------------------------------

/**
 * Every declared channel, keyed by the role it plays. Handlers bind to these
 * exact objects (the registry proves identity), so a reordered table cannot
 * silently attach a handler to the wrong schema.
 */
export const SECURITY_SHELL_CHANNELS = {
  unlock: defineChannel({
    channel: SECURITY_SHELL_IPC.unlock,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.unlockRequest,
    response: SecurityShellIpcSchemas.unlockResponse,
    rateLimit: { maxPerWindow: 5, windowMs: 60_000 },
    requiresUnlock: false,
    description: 'Unlock the security shell (opens every attached service)'
  }),
  lock: defineChannel({
    channel: SECURITY_SHELL_IPC.lock,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.lockRequest,
    response: SecurityShellIpcSchemas.lockResponse,
    rateLimit: { maxPerWindow: 30, windowMs: 60_000 },
    requiresUnlock: false,
    description: 'Lock the shell immediately (closes services in reverse order)'
  }),
  status: defineChannel({
    channel: SECURITY_SHELL_IPC.status,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.statusRequest,
    response: SecurityShellIpcSchemas.statusResponse,
    rateLimit: { maxPerWindow: 120, windowMs: 60_000 },
    requiresUnlock: false,
    description: 'Lock state, per-service state and audit head'
  }),
  activity: defineChannel({
    channel: SECURITY_SHELL_IPC.activity,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.activityRequest,
    response: SecurityShellIpcSchemas.activityResponse,
    rateLimit: { maxPerWindow: 600, windowMs: 60_000 },
    requiresUnlock: false,
    description: 'User-activity heartbeat for the idle watchdog'
  }),
  vaultHas: defineChannel({
    channel: SECURITY_SHELL_IPC.vaultHas,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.vaultHasRequest,
    response: SecurityShellIpcSchemas.vaultHasResponse,
    rateLimit: { maxPerWindow: 240, windowMs: 60_000 },
    requiresUnlock: true,
    description: 'Whether a key exists in the credential vault'
  }),
  vaultList: defineChannel({
    channel: SECURITY_SHELL_IPC.vaultList,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.vaultListRequest,
    response: SecurityShellIpcSchemas.vaultListResponse,
    rateLimit: { maxPerWindow: 60, windowMs: 60_000 },
    requiresUnlock: true,
    description: 'Vault entry names and timestamps (never plaintext)'
  }),
  vaultSet: defineChannel({
    channel: SECURITY_SHELL_IPC.vaultSet,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.vaultSetRequest,
    response: SecurityShellIpcSchemas.vaultSetResponse,
    rateLimit: { maxPerWindow: 60, windowMs: 60_000 },
    requiresUnlock: true,
    description: 'Store or overwrite one vault secret'
  }),
  vaultDelete: defineChannel({
    channel: SECURITY_SHELL_IPC.vaultDelete,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.vaultDeleteRequest,
    response: SecurityShellIpcSchemas.vaultDeleteResponse,
    rateLimit: { maxPerWindow: 60, windowMs: 60_000 },
    requiresUnlock: true,
    description: 'Remove one vault secret'
  }),
  ipcManifest: defineChannel({
    channel: SECURITY_SHELL_IPC.ipcManifest,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.ipcManifestRequest,
    response: SecurityShellIpcSchemas.ipcManifestResponse,
    rateLimit: { maxPerWindow: 30, windowMs: 60_000 },
    requiresUnlock: false,
    description: 'The enforced channel table (name, direction, budget, unlock requirement)'
  }),
  bootAudit: defineChannel({
    channel: SECURITY_SHELL_IPC.bootAudit,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.bootAuditRequest,
    response: SecurityShellIpcSchemas.bootAuditResponse,
    rateLimit: { maxPerWindow: 10, windowMs: 60_000 },
    requiresUnlock: false,
    description: 'Audit actual fuses / CSP / webPreferences against the hardened plan'
  }),
  auditTail: defineChannel({
    channel: SECURITY_SHELL_IPC.auditTail,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.auditTailRequest,
    response: SecurityShellIpcSchemas.auditTailResponse,
    rateLimit: { maxPerWindow: 60, windowMs: 60_000 },
    requiresUnlock: true,
    description: 'Read the shell audit tail (unlock/lock transitions)'
  }),
  policyCheck: defineChannel({
    channel: SECURITY_SHELL_IPC.policyCheck,
    direction: 'renderer->main',
    request: SecurityShellIpcSchemas.policyCheckRequest,
    response: SecurityShellIpcSchemas.policyCheckResponse,
    rateLimit: { maxPerWindow: 240, windowMs: 60_000 },
    requiresUnlock: true,
    description: 'Evaluate one policy request without executing it'
  }),
  lockChanged: defineChannel({
    channel: SECURITY_SHELL_IPC.lockChanged,
    direction: 'main->renderer',
    request: SecurityShellIpcSchemas.lockChangedEvent,
    rateLimit: null,
    requiresUnlock: false,
    description: 'Push: the lock state changed'
  })
} as const

/** The plan as an ordered table, in declaration order. */
export const SECURITY_SHELL_IPC_SPECS: readonly ChannelDefinition[] = Object.values(
  SECURITY_SHELL_CHANNELS
)

/** Channels that refuse while the shell is locked, derived from the table. */
export const SECURITY_SHELL_UNLOCK_REQUIRED: ReadonlySet<string> = new Set(
  SECURITY_SHELL_IPC_SPECS.filter((spec) => spec.requiresUnlock).map((spec) => spec.channel)
)

export interface SecurityShellPlanSummary {
  readonly channels: number
  readonly invoke: number
  readonly push: number
  readonly unlockRequired: number
}

/**
 * Validate the table as a whole. Runs in tests (and can run at wiring time):
 * duplicate names, an invoke channel without a budget, a push channel that
 * demands unlock, or a missing unlock door are all refused.
 */
export function validateSecurityShellPlan(
  specs: readonly ChannelDefinition[] = SECURITY_SHELL_IPC_SPECS
): SecurityShellPlanSummary {
  const seen = new Set<string>()
  let invoke = 0
  let push = 0
  let unlockRequired = 0
  let unlockDoors = 0
  for (const spec of specs) {
    if (seen.has(spec.channel)) {
      throw invalidPlanError(`channel ${spec.channel} is declared twice`, { channel: spec.channel })
    }
    seen.add(spec.channel)
    if (spec.direction === 'renderer->main') {
      invoke += 1
      if (spec.rateLimit === null) {
        throw invalidPlanError(`invoke channel ${spec.channel} needs a rate limit`, { channel: spec.channel })
      }
      if (spec.channel === SECURITY_SHELL_IPC.unlock) unlockDoors += 1
    } else {
      push += 1
    }
    if (spec.requiresUnlock) {
      unlockRequired += 1
      if (spec.channel === SECURITY_SHELL_IPC.unlock) {
        throw invalidPlanError('the unlock channel cannot require an unlocked shell')
      }
    }
  }
  if (unlockDoors !== 1) {
    throw invalidPlanError('the plan needs exactly one unlock channel', { unlockDoors })
  }
  return { channels: specs.length, invoke, push, unlockRequired }
}

/** Documentation table derived from the specs (no second source of truth). */
export function describeSecurityShellChannels(
  specs: readonly ChannelDefinition[] = SECURITY_SHELL_IPC_SPECS
): Array<{
  channel: string
  direction: ChannelDefinition['direction']
  unlockRequired: boolean
  ratePerMinute: number | null
}> {
  return specs.map((spec) => ({
    channel: spec.channel,
    direction: spec.direction,
    unlockRequired: spec.requiresUnlock,
    ratePerMinute: spec.rateLimit === null ? null : callsPerMinute(spec.rateLimit)
  }))
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export interface SecurityShellHandlerDeps {
  /**
   * The policy engine's decision function. Fail closed: with no policy wired,
   * every request is denied with `ruleId: 'no-policy-configured'`.
   */
  readonly policy?: (request: { action: string; resource: string }) => {
    effect: 'allow' | 'deny'
    ruleId: string | null
  }
}

/**
 * Bind the real handlers to `registry`. The registry must already carry the
 * plan's declarations (same objects): `registry.registerAll(SECURITY_SHELL_IPC_SPECS)`.
 */
export function bindSecurityShellHandlers(
  registry: SecurityIpcRegistry,
  shell: SecurityShell,
  deps: SecurityShellHandlerDeps = {}
): void {
  const decide = deps.policy ?? (() => ({ effect: 'deny' as const, ruleId: 'no-policy-configured' }))

  registry.bind(SECURITY_SHELL_CHANNELS.unlock, async (input) => ({
    ok: true as const,
    unlockedAt: await shell.unlock(input.passphrase)
  }))

  registry.bind(SECURITY_SHELL_CHANNELS.lock, async (input) => {
    await shell.lock(input.reason ?? 'user')
    return { ok: true as const, at: shell.now() }
  })

  registry.bind(SECURITY_SHELL_CHANNELS.status, () => {
    const status = shell.status()
    return {
      locked: status.locked,
      lockedReason: status.lockedReason,
      services: status.services.map((service) => ({
        name: service.name,
        unlocked: service.unlocked,
        lockCapability: service.lockCapability
      })),
      auditHead: status.auditHead
    }
  })

  registry.bind(SECURITY_SHELL_CHANNELS.activity, () => {
    shell.activity()
    return { ok: true as const }
  })

  registry.bind(SECURITY_SHELL_CHANNELS.vaultHas, async (input) => ({
    has: await shell.withVault((vault) => vault.has(input.key))
  }))

  registry.bind(SECURITY_SHELL_CHANNELS.vaultList, async () => {
    const entries = await shell.withVault((vault) => vault.list())
    return { entries: entries.map((entry) => ({ key: entry.key, updatedAt: entry.updatedAt })) }
  })

  registry.bind(SECURITY_SHELL_CHANNELS.vaultSet, async (input) => {
    await shell.withVault((vault) => vault.set(input.key, input.secret))
    return { ok: true as const }
  })

  registry.bind(SECURITY_SHELL_CHANNELS.vaultDelete, async (input) => ({
    removed: await shell.withVault((vault) => vault.delete(input.key))
  }))

  registry.bind(SECURITY_SHELL_CHANNELS.ipcManifest, () => ({
    channels: registry.manifest().map((entry) => ({
      channel: entry.channel,
      direction: entry.direction,
      requiresUnlock: entry.requiresUnlock,
      ratePerMinute: entry.ratePerMinute,
      description: entry.description
    }))
  }))

  registry.bind(SECURITY_SHELL_CHANNELS.bootAudit, (input) => {
    const report = auditBootPlan(input)
    return {
      ok: report.ok,
      findings: report.findings.map((finding) => ({
        code: finding.code,
        severity: finding.severity,
        detail: finding.detail
      }))
    }
  })

  registry.bind(SECURITY_SHELL_CHANNELS.auditTail, (input) => {
    const tail = shell.auditTail(input.fromSeq ?? 0, input.limit ?? 100)
    return {
      events: tail.events.map((event) => ({
        seq: event.seq,
        at: event.at,
        type: event.type,
        ...(event.detail === undefined ? {} : { detail: event.detail }),
        ...(event.reason === undefined ? {} : { reason: event.reason })
      })),
      head: tail.head
    }
  })

  registry.bind(SECURITY_SHELL_CHANNELS.policyCheck, (input) => {
    const decision = decide({ action: input.action, resource: input.resource })
    return { effect: decision.effect, ruleId: decision.ruleId }
  })
}
