/**
 * Trigger deliveries and their identity.
 *
 * A delivery is the raw thing a source hands the engine: a cron slot, a signed
 * webhook, a connector event, an app event or a merged change request. The
 * engine authenticates and filters it, then fingerprints it so a retry from
 * the source cannot become a second run.
 */
import { createHash } from 'node:crypto'
import type { TriggerWebhookHeaders } from './webhook'

export const TRIGGER_DELIVERY_KINDS = [
  'schedule',
  'webhook',
  'connector',
  'app',
  'change_request'
] as const
export type TriggerDeliveryKind = (typeof TRIGGER_DELIVERY_KINDS)[number]

interface TriggerDeliveryBase {
  triggerId: string
  /**
   * Stable id from the source when it has one (provider delivery id, merge
   * commit, cron slot key). It is preferred over the payload for fingerprinting.
   */
  sourceEventId?: string
  /** Source-specific data. Filtered on, never trusted as an identity by itself. */
  payload: Record<string, unknown>
}

export interface ScheduleDelivery extends TriggerDeliveryBase {
  kind: 'schedule'
  /** Epoch milliseconds of the cron slot being delivered. */
  scheduledFor: number
}

export interface WebhookDelivery extends TriggerDeliveryBase {
  kind: 'webhook'
  /** The exact bytes that were signed. */
  rawBody: string
  headers: TriggerWebhookHeaders
}

export interface ConnectorDelivery extends TriggerDeliveryBase {
  kind: 'connector'
  connector: string
  event: string
}

export interface AppDelivery extends TriggerDeliveryBase {
  kind: 'app'
  app: string
  event: string
}

export interface ChangeRequestDelivery extends TriggerDeliveryBase {
  kind: 'change_request'
  changeRequestId: string
  base: string
  merged: boolean
  mergeCommit?: string
}

export type TriggerDelivery =
  | ScheduleDelivery
  | WebhookDelivery
  | ConnectorDelivery
  | AppDelivery
  | ChangeRequestDelivery

/** A JSON object, not an array or scalar. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Stable JSON: object keys sorted, arrays kept in order. Two payloads that
 * mean the same thing fingerprint the same regardless of key order.
 */
export function canonicalJson(value: unknown, seen: WeakSet<object> = new WeakSet()): string {
  if (value === null) return 'null'
  const type = typeof value
  if (type === 'string') return JSON.stringify(value)
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (type === 'boolean') return value ? 'true' : 'false'
  if (type === 'undefined') return 'null'
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error('cannot fingerprint a cyclic value')
    seen.add(value)
    const out = `[${value.map((entry) => canonicalJson(entry, seen)).join(',')}]`
    seen.delete(value)
    return out
  }
  if (type === 'object') {
    const record = value as Record<string, unknown>
    if (seen.has(record)) throw new Error('cannot fingerprint a cyclic value')
    seen.add(record)
    const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const out = `{${keys
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key], seen)}`)
      .join(',')}}`
    seen.delete(record)
    return out
  }
  return 'null'
}

export interface FingerprintInput {
  triggerId: string
  kind: TriggerDeliveryKind
  sourceEventId?: string | null
  payload: Record<string, unknown>
  /** Included for schedule deliveries so the same cron slot dedupes. */
  scheduledFor?: number
}

/** SHA-256 over the delivery's stable identity. */
export function triggerEventFingerprint(input: FingerprintInput): string {
  const identity =
    input.sourceEventId !== undefined && input.sourceEventId !== null && input.sourceEventId !== ''
      ? `id:${input.sourceEventId}`
      : `payload:${canonicalJson(input.payload)}`
  const slot = input.scheduledFor === undefined ? '' : `\nslot:${input.scheduledFor}`
  return createHash('sha256')
    .update(`${input.triggerId}\n${input.kind}\n${identity}${slot}`, 'utf8')
    .digest('hex')
}
