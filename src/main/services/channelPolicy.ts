import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DlpSettings } from '@shared/governance'
import { inspectSensitiveText } from '../selfimpulse/governance/dlp'

export function telegramChatAuthorized(allowedChatIds: readonly string[], chatId: string | number): boolean {
  const id = String(chatId)
  return allowedChatIds.includes(id)
}

export function protectChannelReply(
  reply: string,
  settings: DlpSettings
): { text: string | null; blocked: boolean; findings: number } {
  if (settings.mode === 'off') return { text: reply, blocked: false, findings: 0 }
  const inspection = inspectSensitiveText(reply, settings.categories)
  if (settings.mode === 'block' && inspection.total > 0) {
    return { text: null, blocked: true, findings: inspection.total }
  }
  return {
    text: settings.mode === 'redact' ? inspection.redacted : reply,
    blocked: false,
    findings: inspection.total
  }
}

/* ── Telegram long-poll policy ─────────────────────────────────────────────
 * One poller per bot token, server-side hold instead of short polling, and
 * the update offset is confirmed only after an update was handled. These
 * helpers are the pure, testable core of that contract; the HTTP loop that
 * consumes them lives in channels.ts. */

/** Long-poll hold sent to the API (seconds). Never 0: that is short polling. */
export const TELEGRAM_LONG_POLL_TIMEOUT_SECONDS = 25

const TELEGRAM_TOKEN_PATTERN = /^\d{5,}:[A-Za-z0-9_-]{20,}$/

/**
 * Shape check for a BotFather-issued token (`<bot id>:<token>`, no spaces).
 * Deliberately not pinned to an exact token length so a format revision by
 * the issuer does not lock users out; it only rejects obvious paste mistakes
 * (a chat id, the bot name, a URL) before anything is sealed or polled.
 */
export function isPlausibleTelegramBotToken(token: unknown): boolean {
  return typeof token === 'string' && TELEGRAM_TOKEN_PATTERN.test(token.trim())
}

/** Stable, secret-free identity for a token: same bot ⇒ same fingerprint. */
export function telegramTokenFingerprint(token: string): string {
  return createHash('sha256').update(String(token)).digest('hex')
}

/** Remove every occurrence of a channel token from text bound for logs/UI. */
export function scrubChannelToken(text: string, token: string | undefined): string {
  if (!token) return text
  return text.split(token).join('[redacted]')
}

/** Next unconfirmed offset after `updateId`; never moves backwards. */
export function nextTelegramOffset(current: number, updateId: number): number {
  if (!Number.isFinite(updateId)) return current
  return Math.max(current, Math.floor(updateId) + 1)
}

export type TelegramPollFailureKind = 'fatal' | 'conflict' | 'rate-limited' | 'transient'

export interface TelegramPollFailure {
  kind: TelegramPollFailureKind
  /** Server-requested wait (429 `retry_after`), clamped to a sane window. */
  retryAfterMs?: number
}

/**
 * Classify a failed getUpdates response. 401/404 mean the token itself was
 * rejected (retrying forever just hammers the API), 409 means a webhook or a
 * second poller owns the token, 429 carries `retry_after`; anything else is
 * transient and earns exponential backoff.
 */
export function classifyTelegramPollFailure(input: {
  status?: number
  errorCode?: number
  description?: string
  retryAfterSeconds?: number
} = {}): TelegramPollFailure {
  const code = input.errorCode ?? input.status
  if (code === 401 || code === 404) return { kind: 'fatal' }
  if (code === 409) return { kind: 'conflict' }
  if (code === 429) {
    const seconds = Number(input.retryAfterSeconds)
    return Number.isFinite(seconds) && seconds > 0
      ? { kind: 'rate-limited', retryAfterMs: Math.min(Math.max(seconds * 1000, 1000), 300_000) }
      : { kind: 'rate-limited' }
  }
  if (input.description && /unauthorized/i.test(input.description)) return { kind: 'fatal' }
  return { kind: 'transient' }
}

/** A poll failure carrying its classification up to the loop's backoff path. */
export class TelegramPollError extends Error {
  readonly failure: TelegramPollFailure

  constructor(message: string, failure: TelegramPollFailure) {
    super(message)
    this.name = 'TelegramPollError'
    this.failure = failure
  }
}

/**
 * Deterministic backoff between failed polls: 2s doubling to a 60s cap,
 * at least 15s after a 409 conflict (another update consumer owns the token),
 * and exactly the server-requested wait after a 429. No hot loop, ever.
 */
export function telegramPollBackoffMs(
  attempt: number,
  failure: TelegramPollFailure = { kind: 'transient' }
): number {
  if (failure.kind === 'rate-limited' && failure.retryAfterMs) {
    return Math.min(Math.max(failure.retryAfterMs, 1000), 300_000)
  }
  const step = Number.isFinite(attempt) ? Math.min(Math.max(Math.floor(attempt), 0), 10) : 0
  const exponential = Math.min(60_000, 2000 * 2 ** step)
  return failure.kind === 'conflict' ? Math.max(exponential, 15_000) : exponential
}

interface TelegramOffsetRecord {
  offset: number
  tokenFingerprint: string
}

function isOffsetRecord(value: unknown): value is TelegramOffsetRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.offset === 'number' &&
    Number.isSafeInteger(record.offset) &&
    record.offset >= 0 &&
    typeof record.tokenFingerprint === 'string' &&
    record.tokenFingerprint.length > 0
  )
}

/**
 * Durable per-channel Telegram offsets, keyed by channel id and bound to a
 * token fingerprint (update ids are per-bot sequences, so a rotated token
 * must restart at 0, not inherit the old bot's offset). Confirming an offset
 * only after handling - and persisting it here before the reply is sent -
 * is what stops a restart from redelivering (and re-answering) already-handled
 * updates. Writes are serialized through a promise chain and go through a
 * temp file + rename so a crash mid-write cannot truncate the offsets. A null
 * path keeps the store memory-only (degraded but functional).
 *
 * Delivery contract: at-least-once. Two windows can replay an update after a
 * restart: (1) handling succeeded but persisting the offset failed (disk
 * error - the in-memory offset advances and the next write heals it, logged
 * loudly), and (2) the process died between handling and the persist. The
 * session admission layer's message-id dedupe covers a same-process replay;
 * after a restart a replayed update is re-admitted, which is the honest
 * trade: losing a message is worse than answering one twice.
 */
export class TelegramOffsetStore {
  private readonly records = new Map<string, TelegramOffsetRecord>()
  private loadPromise: Promise<void> | null = null
  private writeChain: Promise<void> = Promise.resolve()
  /** The last persistence failure, kept so callers/logs can see the gap. */
  private lastPersistError: unknown = null

  constructor(private readonly filePath: string | null) {}

  /**
   * Load once, shared by every concurrent caller: two pollers starting at
   * the same moment must both await the same read instead of the second one
   * racing ahead with an empty map and overwriting the file.
   */
  load(): Promise<void> {
    if (!this.loadPromise) this.loadPromise = this.loadFromDisk()
    return this.loadPromise
  }

  private async loadFromDisk(): Promise<void> {
    if (!this.filePath) return
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as {
        offsets?: Record<string, unknown>
      }
      const offsets = parsed?.offsets
      if (offsets && typeof offsets === 'object') {
        for (const [channelId, record] of Object.entries(offsets)) {
          if (channelId && isOffsetRecord(record)) {
            this.records.set(channelId, {
              offset: record.offset,
              tokenFingerprint: record.tokenFingerprint
            })
          }
        }
      }
    } catch {
      // Missing or corrupt offsets file: start from 0. The session dedupe
      // window still guards same-process replays of any redelivery.
    }
  }

  /** Persisted offset for this channel+token, or 0 when none/rotated. */
  offsetFor(channelId: string, tokenFingerprint: string): number {
    const record = this.records.get(channelId)
    return record && record.tokenFingerprint === tokenFingerprint ? record.offset : 0
  }

  /** Advance (monotonic) and persist. Returns the effective offset. */
  async advance(channelId: string, tokenFingerprint: string, offset: number): Promise<number> {
    await this.load()
    const current = this.offsetFor(channelId, tokenFingerprint)
    if (!Number.isSafeInteger(offset) || offset <= current) return current
    this.records.set(channelId, { offset, tokenFingerprint })
    await this.persist()
    return offset
  }

  /** Drop a removed channel's offset so its id can never resurrect stale state. */
  async forget(channelId: string): Promise<void> {
    await this.load()
    if (!this.records.delete(channelId)) return
    await this.persist()
  }

  /** The last persistence failure (null when the last write landed). */
  persistError(): unknown {
    return this.lastPersistError
  }

  private persist(): Promise<void> {
    if (!this.filePath) return Promise.resolve()
    const text = JSON.stringify({
      version: 1,
      offsets: Object.fromEntries(this.records)
    })
    const filePath = this.filePath
    const run = async (): Promise<void> => {
      await mkdir(dirname(filePath), { recursive: true })
      const tmp = `${filePath}.${process.pid}.tmp`
      await writeFile(tmp, text, 'utf8')
      await rename(tmp, filePath)
    }
    const next = this.writeChain
      .catch(() => undefined)
      .then(run)
      .then(
        () => {
          this.lastPersistError = null
        },
        (error: unknown) => {
          this.lastPersistError = error
          console.error('[channel-offsets] could not persist Telegram offsets:', error)
        }
      )
    this.writeChain = next
    // Persistence stays best-effort for the caller: the in-memory offset
    // advanced, the failure is logged and reported via persistError(), and
    // the next advance rewrites the whole file.
    return next
  }
}

/* ── WhatsApp Cloud API transport ───────────────────────────────────────────
 * Pure helpers for the webhook plane: signature verification (HMAC-SHA256
 * over the RAW body — re-serializing JSON would break it), the subscribe
 * handshake echo, inbound payload normalization, and the outbound message
 * shape. The HTTP loop that consumes them lives in channels.ts.
 *
 * Sealed-secret convention for a WhatsApp channel record: the channel's
 * sealed token is `${appSecret}\n${accessToken}` — the WhatsApp app secret
 * (verifies inbound signatures) and the WhatsApp access token (sends
 * outbound) are two different credentials the store's single sealed slot
 * carries together. splitWhatsAppSecret is the one reader. */

export interface WhatsAppInboundMessage {
  from: string
  text: string
  messageId: string
  timestamp?: string
}

/** Split a WhatsApp channel's sealed token into its two credentials. */
export function splitWhatsAppSecret(sealed: string | undefined): {
  appSecret: string
  accessToken: string
} {
  const raw = String(sealed ?? '')
  const nl = raw.indexOf('\n')
  if (nl < 0) return { appSecret: '', accessToken: raw }
  return { appSecret: raw.slice(0, nl), accessToken: raw.slice(nl + 1) }
}

/** Join the two WhatsApp credentials for sealing (app secret first). */
export function joinWhatsAppSecret(appSecret: string, accessToken: string): string {
  return `${String(appSecret ?? '').trim()}\n${String(accessToken ?? '').trim()}`
}

/**
 * Verify an `X-Hub-Signature-256: sha256=<hex>` header against the app
 * secret over the raw request body. Timing-safe; any malformed input
 * (missing header, non-hex, length mismatch, empty secret) is false —
 * fail closed, never throw.
 */
export function whatsappSignatureValid(
  rawBody: string | Buffer,
  signatureHeader: string | string[] | undefined,
  appSecret: string
): boolean {
  const secret = String(appSecret ?? '')
  if (!secret) return false
  const header = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader
  if (!header || !header.startsWith('sha256=')) return false
  const providedHex = header.slice('sha256='.length).trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false
  try {
    const expected = createHmac('sha256', secret).update(rawBody).digest()
    const provided = Buffer.from(providedHex, 'hex')
    return provided.length === expected.length && timingSafeEqual(provided, expected)
  } catch {
    return false
  }
}

/**
 * The webhook subscribe handshake: when mode=subscribe and the supplied
 * verify token matches ours (timing-safe on equal-length buffers via hash
 * equality — tokens are operator-chosen strings, compared exactly),
 * return the challenge to echo; otherwise null.
 */
export function whatsappVerifyChallenge(
  query: { mode?: string | null; token?: string | null; challenge?: string | null },
  verifyToken: string | undefined
): string | null {
  const expected = String(verifyToken ?? '')
  if (!expected) return null
  if (query.mode !== 'subscribe') return null
  const provided = String(query.token ?? '')
  if (provided.length !== expected.length) return null
  const a = createHash('sha256').update(provided).digest()
  const b = createHash('sha256').update(expected).digest()
  if (!timingSafeEqual(a, b)) return null
  const challenge = String(query.challenge ?? '')
  return challenge ? challenge : null
}

/**
 * Normalize a WhatsApp webhook payload to text messages. Only
 * `messages[]` text entries are surfaced; delivery statuses, reactions,
 * and non-text types are ignored (the caller still answers 200 so Meta
 * does not retry receipts as if they were failures). Bounded and
 * defensive: any malformed shape yields an empty list, never a throw.
 */
export function parseWhatsAppInbound(payload: unknown): WhatsAppInboundMessage[] {
  const out: WhatsAppInboundMessage[] = []
  const root = payload as { entry?: unknown } | null
  const entries = Array.isArray(root?.entry) ? root.entry : []
  for (const entry of entries.slice(0, 5)) {
    const changes = Array.isArray((entry as { changes?: unknown })?.changes)
      ? ((entry as { changes: unknown[] }).changes)
      : []
    for (const change of changes.slice(0, 5)) {
      const value = (change as { value?: { messages?: unknown } })?.value
      const messages = Array.isArray(value?.messages) ? value.messages : []
      for (const raw of messages.slice(0, 20)) {
        const msg = raw as {
          from?: unknown
          id?: unknown
          timestamp?: unknown
          type?: unknown
          text?: { body?: unknown }
        }
        if (!msg || typeof msg !== 'object') continue
        if (msg.type !== undefined && msg.type !== 'text') continue
        const text = typeof msg.text?.body === 'string' ? msg.text.body.trim() : ''
        const from = typeof msg.from === 'string' ? msg.from.trim() : ''
        if (!text || !from) continue
        out.push({
          from,
          text: text.slice(0, 8000),
          messageId: typeof msg.id === 'string' && msg.id ? msg.id : '',
          ...(typeof msg.timestamp === 'string' ? { timestamp: msg.timestamp } : {})
        })
        if (out.length >= 25) return out
      }
    }
  }
  return out
}

/** Outbound Cloud API message body for a plain text reply. */
export function buildWhatsAppTextMessage(to: string, body: string): Record<string, unknown> {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(to ?? ''),
    type: 'text',
    text: { body: String(body ?? '').slice(0, 4096) }
  }
}
