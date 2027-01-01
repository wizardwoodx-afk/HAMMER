/**
 * The trigger engine.
 *
 * One admission pipeline, in this order:
 *   1. the trigger exists, is enabled, and matches the delivery kind
 *   2. the manifest belongs to this workspace
 *   3. the source authenticates (HMAC + size for webhooks) and its envelope
 *      matches the trigger (connector/app id, event glob, cron slot, merge)
 *   4. the deterministic pre-LLM filter passes
 *   5. the event is fingerprinted, then - in one atomic state write - the
 *      webhook nonce is consumed, the fingerprint is deduplicated, the
 *      cooldown and concurrency caps are checked, and the event is enqueued
 *
 * Only step 5 makes an event runnable. Everything that fails earlier is
 * refused and logged; no runtime is ever called from here.
 */
import { randomUUID } from 'node:crypto'
import { nextCronFire, parseCronExpression } from '../coworkEngine/engine/flows/cron'
import { matchesFilter } from './filter'
import { evaluateTriggerCondition } from './condition'
import {
  isPlainRecord,
  triggerEventFingerprint,
  type TriggerDelivery,
  type TriggerDeliveryKind
} from './events'
import { globMatches } from './policy'
import {
  TRIGGER_LIMITS,
  TriggerIdSchema,
  type TriggerManifest,
  type Trigger
} from './schemas'
import type { TriggerManifestRevision } from './manifest'
import type { TriggerStore } from './store'
import {
  countActiveLeases,
  pruneTriggerState,
  reclaimExpiredLeases,
  type QueuedTriggerEvent
} from './state'
import { verifyTriggerWebhook } from './webhook'

export type TriggerAdmissionReason =
  | 'unknown-trigger'
  | 'disabled'
  | 'type-mismatch'
  | 'workspace-mismatch'
  | 'invalid-payload'
  | 'missing-secret'
  | 'too-large'
  | 'malformed-webhook'
  | 'invalid-signature'
  | 'stale-timestamp'
  | 'not-scheduled'
  | 'source-mismatch'
  | 'not-merged'
  | 'filtered'
  | 'replay'
  | 'duplicate'
  | 'cooldown'
  | 'busy'
  | 'queue-full'

export type TriggerAdmissionResult =
  | {
      admitted: true
      triggerId: string
      eventId: string
      fingerprint: string
      queuedAt: string
    }
  | {
      admitted: false
      triggerId: string
      reason: TriggerAdmissionReason
      detail: string
    }

export interface TriggerLeaseRequest {
  /** Identifies the process/run holding the lease. */
  owner: string
  leaseMs?: number
  triggerId?: string
}

export interface TriggerLeasedEvent {
  event: QueuedTriggerEvent
  leaseId: string
  expiresAt: string
}

export type TriggerLeaseOutcome = { leased: true; event: QueuedTriggerEvent; leaseId: string; expiresAt: string } | { leased: false }

export interface TriggerAckRequest {
  leaseId: string
  owner: string
  outcome?: string
}

export type TriggerAckOutcome =
  | { acked: true; eventId: string }
  | { acked: false; reason: 'unknown-lease' | 'already-acked' | 'lease-owner-mismatch' | 'lease-expired' }

export interface TriggerReleaseRequest {
  leaseId: string
  owner: string
  reason?: string
}

export type TriggerReleaseOutcome =
  | { released: true; eventId: string }
  | { released: false; reason: 'unknown-lease' | 'already-acked' | 'lease-owner-mismatch' | 'lease-expired' }

export interface TriggerEngineOptions {
  store: TriggerStore
  /** The revision to admit against. Callers pass a loader's `revision`. */
  manifest: () => TriggerManifestRevision
  /** Resolves a secret name to its value; secrets never live in the manifest. */
  secrets?: (name: string) => string | undefined
  clock?: () => number
  idFactory?: (prefix: string) => string
}

const TRIGGER_TYPE_FOR_DELIVERY: Record<TriggerDeliveryKind, Trigger['type']> = {
  schedule: 'schedule',
  webhook: 'webhook',
  connector: 'connector_event',
  app: 'app_event',
  change_request: 'change_request'
}

interface VerifiedDelivery {
  payload: Record<string, unknown>
  /** The object a trigger filter reads. Envelope fields are authoritative. */
  filterSubject: unknown
  webhookNonce: { key: string; expiresAt: number } | null
}

type Verification =
  | { ok: true; delivery: VerifiedDelivery }
  | { ok: false; reason: TriggerAdmissionReason; detail: string }

type AdmissionMutation =
  | { kind: 'admitted'; event: QueuedTriggerEvent }
  | { kind: 'replay' }
  | { kind: 'duplicate' }
  | { kind: 'cooldown'; retryAt: string }
  | { kind: 'busy' }
  | { kind: 'queue-full' }

interface LeaseMutation {
  reclaimed: QueuedTriggerEvent[]
  leased: TriggerLeasedEvent | null
}

export class TriggerEngine {
  private readonly store: TriggerStore
  private readonly manifest: () => TriggerManifestRevision
  private readonly secrets: (name: string) => string | undefined
  private readonly clock: () => number
  private readonly idFactory: (prefix: string) => string

  constructor(options: TriggerEngineOptions) {
    if (!options?.store) throw new Error('TriggerEngine needs a store.')
    if (typeof options.manifest !== 'function') throw new Error('TriggerEngine needs a manifest source.')
    this.store = options.store
    this.manifest = options.manifest
    this.secrets = options.secrets ?? (() => undefined)
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)
  }

  /** Recover expired leases at startup, then return a ready engine. */
  static async open(options: TriggerEngineOptions): Promise<TriggerEngine> {
    const engine = new TriggerEngine(options)
    await engine.recover()
    return engine
  }

  private now(): number {
    return this.clock()
  }

  private iso(at: number): string {
    return new Date(at).toISOString()
  }

  private async refuse(
    triggerId: string,
    reason: TriggerAdmissionReason,
    detail: string
  ): Promise<TriggerAdmissionResult> {
    const safeTriggerId = TriggerIdSchema.safeParse(triggerId).success ? triggerId : null
    await this.store.log({
      kind: 'rejected',
      triggerId: safeTriggerId,
      eventId: null,
      fingerprint: null,
      reason,
      detail: detail.slice(0, 500)
    })
    return { admitted: false, triggerId, reason, detail }
  }

  /** Admit one delivery, or refuse it with a reason. Never starts a run. */
  async admit(delivery: TriggerDelivery): Promise<TriggerAdmissionResult> {
    const revision = this.manifest()
    const manifest = revision.manifest
    const trigger = manifest.triggers.find((candidate) => candidate.id === delivery.triggerId)
    if (!trigger) {
      return this.refuse(
        delivery.triggerId,
        'unknown-trigger',
        `trigger "${delivery.triggerId}" is not declared in manifest revision ${revision.revision}`
      )
    }
    if (!trigger.enabled) {
      return this.refuse(trigger.id, 'disabled', `trigger "${trigger.id}" is disabled`)
    }
    if (trigger.type !== TRIGGER_TYPE_FOR_DELIVERY[delivery.kind]) {
      return this.refuse(
        trigger.id,
        'type-mismatch',
        `trigger "${trigger.id}" is ${trigger.type}, not ${TRIGGER_TYPE_FOR_DELIVERY[delivery.kind]}`
      )
    }
    if (
      manifest.workspace.id !== this.store.workspaceId ||
      manifest.workspace.tenant !== this.store.tenantId
    ) {
      return this.refuse(
        trigger.id,
        'workspace-mismatch',
        `manifest is tenant "${manifest.workspace.tenant}" / workspace "${manifest.workspace.id}", store is "${this.store.tenantId}" / "${this.store.workspaceId}"`
      )
    }
    if (!isPlainRecord(delivery.payload)) {
      return this.refuse(trigger.id, 'invalid-payload', 'delivery payload must be a JSON object')
    }
    if (
      delivery.sourceEventId !== undefined &&
      (typeof delivery.sourceEventId !== 'string' || delivery.sourceEventId.length > 200)
    ) {
      return this.refuse(trigger.id, 'invalid-payload', 'sourceEventId must be a string of at most 200 chars')
    }

    const verified = this.verifyDelivery(delivery, trigger)
    if (!verified.ok) return this.refuse(trigger.id, verified.reason, verified.detail)
    const { payload, filterSubject, webhookNonce } = verified.delivery

    if (!matchesFilter(trigger.filter, filterSubject)) {
      return this.refuse(trigger.id, 'filtered', `payload does not match the filter of trigger "${trigger.id}"`)
    }

    if (trigger.condition !== undefined) {
      const condition = evaluateTriggerCondition(trigger.condition, filterSubject)
      if (!condition.compiled) {
        const detail = condition.errors[0] ?? 'condition did not compile'
        return this.refuse(trigger.id, 'filtered', `condition of trigger "${trigger.id}" is invalid: ${detail}`)
      }
      if (!condition.ok) {
        return this.refuse(trigger.id, 'filtered', `payload does not satisfy the condition of trigger "${trigger.id}"`)
      }
    }

    let fingerprint: string
    try {
      fingerprint = triggerEventFingerprint({
        triggerId: trigger.id,
        kind: delivery.kind,
        sourceEventId: delivery.sourceEventId,
        payload,
        scheduledFor: delivery.kind === 'schedule' ? delivery.scheduledFor : undefined
      })
    } catch (error) {
      return this.refuse(
        trigger.id,
        'invalid-payload',
        error instanceof Error ? error.message : 'payload cannot be fingerprinted'
      )
    }

    const agent = manifest.agents.find((candidate) => candidate.id === trigger.agent)
    if (!agent) {
      return this.refuse(
        trigger.id,
        'unknown-trigger',
        `trigger "${trigger.id}" names agent "${trigger.agent}", which is not declared`
      )
    }

    const now = this.now()
    const nowIso = this.iso(now)
    const outcome = await this.store.mutate<AdmissionMutation>((state) => {
      pruneTriggerState(state, now)
      let changed = false
      if (webhookNonce !== null) {
        const seen = state.webhookNonces[webhookNonce.key]
        if (seen !== undefined && Date.parse(seen) > now) {
          return { changed: false, result: { kind: 'replay' } }
        }
        state.webhookNonces[webhookNonce.key] = this.iso(webhookNonce.expiresAt)
        changed = true
      }
      if (state.dedupe[fingerprint] !== undefined) {
        return { changed, result: { kind: 'duplicate' } }
      }
      const lastAdmitted = state.cooldowns[trigger.id]
      if (trigger.cooldownSeconds > 0 && lastAdmitted !== undefined) {
        const retryAt = Date.parse(lastAdmitted) + trigger.cooldownSeconds * 1000
        if (retryAt > now) {
          return { changed, result: { kind: 'cooldown', retryAt: this.iso(retryAt) } }
        }
      }
      const active = countActiveLeases(state, now).get(trigger.id) ?? 0
      if (active >= trigger.concurrency) {
        return { changed, result: { kind: 'busy' } }
      }
      if (state.queue.length >= TRIGGER_LIMITS.queueEvents) {
        return { changed, result: { kind: 'queue-full' } }
      }

      state.sequence += 1
      state.dedupe[fingerprint] = this.iso(now + trigger.dedupeWindowSeconds * 1000)
      state.cooldowns[trigger.id] = nowIso
      const event: QueuedTriggerEvent = {
        id: this.idFactory('evt'),
        sequence: state.sequence,
        fingerprint,
        triggerId: trigger.id,
        agentId: agent.id,
        kind: delivery.kind,
        sourceEventId: delivery.sourceEventId ?? null,
        payload,
        enqueuedAt: nowIso,
        status: 'pending',
        attempts: 0,
        lease: null,
        ackedAt: null,
        outcome: null
      }
      state.queue.push(event)
      return { changed: true, result: { kind: 'admitted', event } }
    })

    if (outcome.kind === 'admitted') {
      const event = outcome.event
      await this.store.log({
        kind: 'admitted',
        triggerId: trigger.id,
        eventId: event.id,
        fingerprint,
        reason: null,
        detail: null
      })
      return {
        admitted: true,
        triggerId: trigger.id,
        eventId: event.id,
        fingerprint,
        queuedAt: event.enqueuedAt
      }
    }
    if (outcome.kind === 'cooldown') {
      return this.refuse(trigger.id, 'cooldown', `trigger "${trigger.id}" is cooling down until ${outcome.retryAt}`)
    }
    if (outcome.kind === 'replay') {
      return this.refuse(trigger.id, 'replay', 'webhook nonce was already used')
    }
    if (outcome.kind === 'busy') {
      return this.refuse(
        trigger.id,
        'busy',
        `trigger "${trigger.id}" already has ${trigger.concurrency} active run(s)`
      )
    }
    if (outcome.kind === 'queue-full') {
      return this.refuse(trigger.id, 'queue-full', `the event queue holds ${TRIGGER_LIMITS.queueEvents} events`)
    }
    return this.refuse(trigger.id, 'duplicate', `event fingerprint ${fingerprint.slice(0, 12)} was already admitted`)
  }

  private verifyDelivery(delivery: TriggerDelivery, trigger: Trigger): Verification {
    switch (delivery.kind) {
      case 'webhook': {
        if (trigger.type !== 'webhook') {
          return { ok: false, reason: 'type-mismatch', detail: 'trigger is not a webhook trigger' }
        }
        if (typeof delivery.rawBody !== 'string') {
          return { ok: false, reason: 'invalid-payload', detail: 'rawBody must be the signed request text' }
        }
        const secret = this.secrets(trigger.secretEnv)
        if (secret === undefined || secret === '') {
          return {
            ok: false,
            reason: 'missing-secret',
            detail: `secret "${trigger.secretEnv}" is not available to this process`
          }
        }
        const verification = verifyTriggerWebhook({
          secret,
          rawBody: delivery.rawBody,
          headers: delivery.headers,
          now: this.now(),
          toleranceSeconds: trigger.timestampToleranceSeconds,
          maxBodyBytes: trigger.maxBodyBytes
        })
        if (!verification.ok) {
          const reason: TriggerAdmissionReason =
            verification.reason === 'too-large'
              ? 'too-large'
              : verification.reason === 'stale-timestamp'
                ? 'stale-timestamp'
                : verification.reason === 'invalid-signature'
                  ? 'invalid-signature'
                  : verification.reason === 'replay'
                    ? 'replay'
                    : 'malformed-webhook'
          return { ok: false, reason, detail: verification.detail }
        }
        let payload: Record<string, unknown> = {}
        if (delivery.rawBody.trim() !== '') {
          try {
            const parsed: unknown = JSON.parse(delivery.rawBody)
            if (!isPlainRecord(parsed)) {
              return { ok: false, reason: 'invalid-payload', detail: 'webhook body must be a JSON object' }
            }
            payload = parsed
          } catch {
            return { ok: false, reason: 'invalid-payload', detail: 'webhook body is not valid JSON' }
          }
        }
        return {
          ok: true,
          delivery: {
            payload,
            filterSubject: payload,
            webhookNonce: {
              key: `${trigger.id}:${verification.nonce}`,
              expiresAt: verification.nonceExpiresAt
            }
          }
        }
      }
      case 'schedule': {
        if (trigger.type !== 'schedule') {
          return { ok: false, reason: 'type-mismatch', detail: 'trigger is not a schedule trigger' }
        }
        if (!Number.isSafeInteger(delivery.scheduledFor) || delivery.scheduledFor <= 0) {
          return { ok: false, reason: 'invalid-payload', detail: 'scheduledFor must be epoch milliseconds' }
        }
        try {
          const parsed = parseCronExpression(trigger.cron)
          const due = nextCronFire(parsed, delivery.scheduledFor - 1000, 1)
          if (due !== delivery.scheduledFor) {
            return {
              ok: false,
              reason: 'not-scheduled',
              detail: `${this.iso(delivery.scheduledFor)} is not a "${trigger.cron}" slot`
            }
          }
        } catch (error) {
          return {
            ok: false,
            reason: 'not-scheduled',
            detail: error instanceof Error ? error.message : 'invalid cron'
          }
        }
        return {
          ok: true,
          delivery: {
            payload: delivery.payload,
            filterSubject: {
              ...delivery.payload,
              scheduledFor: this.iso(delivery.scheduledFor)
            },
            webhookNonce: null
          }
        }
      }
      case 'connector': {
        if (trigger.type !== 'connector_event') {
          return { ok: false, reason: 'type-mismatch', detail: 'trigger is not a connector event trigger' }
        }
        if (delivery.connector !== trigger.connector) {
          return {
            ok: false,
            reason: 'source-mismatch',
            detail: `event came from connector "${delivery.connector}", trigger watches "${trigger.connector}"`
          }
        }
        if (!globMatches(trigger.event, delivery.event)) {
          return {
            ok: false,
            reason: 'source-mismatch',
            detail: `event "${delivery.event}" does not match "${trigger.event}"`
          }
        }
        return {
          ok: true,
          delivery: {
            payload: delivery.payload,
            filterSubject: {
              ...delivery.payload,
              connector: trigger.connector,
              event: delivery.event
            },
            webhookNonce: null
          }
        }
      }
      case 'app': {
        if (trigger.type !== 'app_event') {
          return { ok: false, reason: 'type-mismatch', detail: 'trigger is not an app event trigger' }
        }
        if (delivery.app !== trigger.app) {
          return {
            ok: false,
            reason: 'source-mismatch',
            detail: `event came from app "${delivery.app}", trigger watches "${trigger.app}"`
          }
        }
        if (!globMatches(trigger.event, delivery.event)) {
          return {
            ok: false,
            reason: 'source-mismatch',
            detail: `event "${delivery.event}" does not match "${trigger.event}"`
          }
        }
        return {
          ok: true,
          delivery: {
            payload: delivery.payload,
            filterSubject: {
              ...delivery.payload,
              app: trigger.app,
              event: delivery.event
            },
            webhookNonce: null
          }
        }
      }
      case 'change_request': {
        if (trigger.type !== 'change_request') {
          return { ok: false, reason: 'type-mismatch', detail: 'trigger is not a change request trigger' }
        }
        if (!delivery.merged) {
          return { ok: false, reason: 'not-merged', detail: 'only merged change requests fire triggers' }
        }
        if (trigger.base !== undefined && trigger.base !== delivery.base) {
          return {
            ok: false,
            reason: 'source-mismatch',
            detail: `change request targets "${delivery.base}", trigger watches "${trigger.base}"`
          }
        }
        return {
          ok: true,
          delivery: {
            payload: delivery.payload,
            filterSubject: {
              ...delivery.payload,
              changeRequestId: delivery.changeRequestId,
              base: delivery.base,
              merged: true
            },
            webhookNonce: null
          }
        }
      }
      default:
        return { ok: false, reason: 'invalid-payload', detail: 'unknown delivery kind' }
    }
  }

  /** Return expired leases to the pending pool, logging each one. */
  async recover(): Promise<QueuedTriggerEvent[]> {
    const now = this.now()
    const reclaimed = await this.store.mutate((state) => {
      const events = reclaimExpiredLeases(state, now)
      return { changed: events.length > 0, result: events }
    })
    for (const event of reclaimed) {
      await this.store.log({
        kind: 'lease-expired',
        triggerId: event.triggerId,
        eventId: event.id,
        fingerprint: event.fingerprint,
        reason: null,
        detail: event.lease === null ? null : `lease ${event.lease.id} expired at ${event.lease.expiresAt}`
      })
    }
    return reclaimed
  }

  /**
   * Lease the oldest runnable event. Expired leases are reclaimed first; a
   * still-valid lease is never handed out twice, which is what makes a restart
   * safe. Per-trigger concurrency caps apply here.
   */
  async lease(request: TriggerLeaseRequest): Promise<TriggerLeaseOutcome> {
    const owner = typeof request?.owner === 'string' ? request.owner.trim() : ''
    if (owner.length === 0 || owner.length > 120) {
      throw new Error('lease owner must be 1-120 characters.')
    }
    const leaseMs = request.leaseMs ?? 60_000
    if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > TRIGGER_LIMITS.leaseMs) {
      throw new Error(`leaseMs must be an integer between 1000 and ${TRIGGER_LIMITS.leaseMs}.`)
    }
    const manifest = this.manifest().manifest
    const now = this.now()
    const outcome = await this.store.mutate<LeaseMutation>((state) => {
      const reclaimed = reclaimExpiredLeases(state, now)
      const changed = reclaimed.length > 0
      const active = countActiveLeases(state, now)
      const candidate = state.queue.find(
        (event) =>
          event.status === 'pending' &&
          (request.triggerId === undefined || event.triggerId === request.triggerId) &&
          (active.get(event.triggerId) ?? 0) < concurrencyOf(manifest, event.triggerId)
      )
      if (!candidate) return { changed, result: { reclaimed, leased: null } }
      const lease = {
        id: this.idFactory('lease'),
        owner,
        expiresAt: this.iso(now + leaseMs)
      }
      candidate.status = 'leased'
      candidate.attempts += 1
      candidate.lease = lease
      return {
        changed: true,
        result: {
          reclaimed,
          leased: { event: structuredClone(candidate), leaseId: lease.id, expiresAt: lease.expiresAt }
        }
      }
    })
    for (const event of outcome.reclaimed) {
      await this.store.log({
        kind: 'lease-expired',
        triggerId: event.triggerId,
        eventId: event.id,
        fingerprint: event.fingerprint,
        reason: null,
        detail: event.lease === null ? null : `lease ${event.lease.id} expired at ${event.lease.expiresAt}`
      })
    }
    if (outcome.leased === null) return { leased: false }
    await this.store.log({
      kind: 'leased',
      triggerId: outcome.leased.event.triggerId,
      eventId: outcome.leased.event.id,
      fingerprint: outcome.leased.event.fingerprint,
      reason: null,
      detail: `lease ${outcome.leased.leaseId} held by ${owner}`
    })
    return {
      leased: true,
      event: outcome.leased.event,
      leaseId: outcome.leased.leaseId,
      expiresAt: outcome.leased.expiresAt
    }
  }

  /** Mark a leased event done. Refuses a stale, expired or foreign lease. */
  async ack(request: TriggerAckRequest): Promise<TriggerAckOutcome> {
    const now = this.now()
    const outcome = await this.store.mutate<TriggerAckOutcome>((state) => {
      const event = state.queue.find((candidate) => candidate.lease?.id === request.leaseId)
      if (!event) return { changed: false, result: { acked: false, reason: 'unknown-lease' } }
      if (event.status === 'done') return { changed: false, result: { acked: false, reason: 'already-acked' } }
      if (event.lease === null || event.lease.owner !== request.owner) {
        return { changed: false, result: { acked: false, reason: 'lease-owner-mismatch' } }
      }
      if (Date.parse(event.lease.expiresAt) <= now) {
        return { changed: false, result: { acked: false, reason: 'lease-expired' } }
      }
      event.status = 'done'
      event.ackedAt = this.iso(now)
      event.outcome = request.outcome?.slice(0, 500) ?? null
      return { changed: true, result: { acked: true, eventId: event.id } }
    })
    if (outcome.acked) {
      await this.store.log({
        kind: 'acked',
        triggerId: null,
        eventId: outcome.eventId,
        fingerprint: null,
        reason: null,
        detail: request.outcome?.slice(0, 500) ?? null
      })
    } else {
      await this.store.log({
        kind: 'rejected',
        triggerId: null,
        eventId: null,
        fingerprint: null,
        reason: `ack:${outcome.reason}`,
        detail: `lease ${request.leaseId}`
      })
    }
    return outcome
  }

  /** Give a lease back so the event can be retried without waiting to expire. */
  async release(request: TriggerReleaseRequest): Promise<TriggerReleaseOutcome> {
    const now = this.now()
    const outcome = await this.store.mutate<TriggerReleaseOutcome>((state) => {
      const event = state.queue.find((candidate) => candidate.lease?.id === request.leaseId)
      if (!event) return { changed: false, result: { released: false, reason: 'unknown-lease' } }
      if (event.status === 'done') return { changed: false, result: { released: false, reason: 'already-acked' } }
      if (event.lease === null || event.lease.owner !== request.owner) {
        return { changed: false, result: { released: false, reason: 'lease-owner-mismatch' } }
      }
      if (Date.parse(event.lease.expiresAt) <= now) {
        return { changed: false, result: { released: false, reason: 'lease-expired' } }
      }
      event.status = 'pending'
      event.lease = null
      return { changed: true, result: { released: true, eventId: event.id } }
    })
    await this.store.log({
      kind: outcome.released ? 'released' : 'rejected',
      triggerId: null,
      eventId: outcome.released ? outcome.eventId : null,
      fingerprint: null,
      reason: outcome.released ? null : `release:${outcome.reason}`,
      detail: request.reason?.slice(0, 500) ?? null
    })
    return outcome
  }

  /** The persisted state, for callers that only read. */
  async snapshot(): Promise<Awaited<ReturnType<TriggerStore['load']>>> {
    return this.store.load()
  }

  /** The append-only trigger log, oldest first. */
  async log(): Promise<Awaited<ReturnType<TriggerStore['readLog']>>> {
    return this.store.readLog()
  }
}

function concurrencyOf(manifest: TriggerManifest, triggerId: string): number {
  return manifest.triggers.find((trigger) => trigger.id === triggerId)?.concurrency ?? 1
}
