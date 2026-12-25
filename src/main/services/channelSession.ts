/**
 * Inbound channel admission.
 *
 * Every transport (webhook, Telegram, …) normalizes its payload into one
 * `ChannelInboundEnvelope`. This module then decides, in a fixed order:
 *
 *   1. authorization      — pairing approvals, then the allowlist, then
 *                           transport authentication; deny by default where
 *                           the channel is configured that way. Runs before
 *                           replay protection so a refused message does not
 *                           burn its transport id: the same id can still be
 *                           admitted once the sender is paired/allowed.
 *   2. replay protection  — a bounded window keyed by channel/chat/message id
 *                           over admitted messages only
 *   3. session isolation  — one session key per channel/workspace/account/chat
 *                           (plus sender for shared rooms)
 *   4. queueing           — a bounded FIFO per session so one channel cannot
 *                           flood the agent
 *   5. delivery           — through `ChannelSessionPort`
 *
 * Nothing here talks to a network or opens a listener. Replies carry their
 * origin (`outbound`) so a caller can only answer the conversation a message
 * came from. Pairing codes are issued to unknown senders but can only be
 * approved through the operator API on this class — message text is never
 * parsed for codes, so a prompt injection cannot pair itself.
 */
import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type {
  ChannelAttachmentMeta,
  ChannelAuditEntry,
  ChannelInboundEnvelope,
  ChannelPairingIssue,
  ChannelPairingRequestView,
  ChannelRecord,
  ChannelTrustLabel,
  ChannelTurnResult
} from '@shared/types'

export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const PAIRING_CODE_LENGTH = 8

export const DEFAULT_PAIRING_TTL_MS = 10 * 60_000
export const DEFAULT_PAIRING_MAX_PENDING = 3
export const DEFAULT_PAIRING_MAX_FAILURES = 10
export const DEFAULT_PAIRING_FAILURE_WINDOW_MS = 15 * 60_000
export const DEFAULT_DEDUPE_LIMIT = 5000
export const DEFAULT_DEDUPE_TTL_MS = 20 * 60_000
export const DEFAULT_SESSION_QUEUE_LIMIT = 20
export const DEFAULT_AUDIT_LIMIT = 500

const MAX_ENVELOPE_TEXT = 32_000
const MAX_SESSION_PART = 64
const MAX_ATTACHMENTS = 20

/* ── Envelope normalization ──────────────────────────────────────────────── */

function clip(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max)
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 8)
}

/**
 * A bounded, collision-resistant session-key segment. Values that need
 * rewriting (separators, overlong ids) keep a hash of the raw value so
 * `a:b` and `a-b` can never collapse onto the same session.
 */
export function normalizeSessionPart(value: unknown, max = MAX_SESSION_PART): string {
  const raw = String(value ?? '').trim() || 'unknown'
  const lower = raw.toLowerCase()
  const safe = lower
    .replace(/[^a-z0-9._@+-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, Math.max(1, max - 9))
  const bounded = safe || 'unknown'
  const changed = bounded !== lower || raw.length > max - 9
  return changed ? `${bounded}-${shortHash(raw)}` : bounded
}

export interface ChannelEnvelopeInput {
  channelId: string
  channelKind: ChannelRecord['kind']
  workspaceId?: string
  accountId?: string
  chatId: string
  chatType?: 'direct' | 'group' | 'channel'
  senderId?: string
  messageId: string
  text: string
  attachments?: ChannelAttachmentMeta[]
  receivedAt?: string
  trust?: ChannelTrustLabel
}

function normalizeAttachments(value: ChannelAttachmentMeta[] | undefined): ChannelAttachmentMeta[] {
  if (!Array.isArray(value)) return []
  const out: ChannelAttachmentMeta[] = []
  for (const item of value.slice(0, MAX_ATTACHMENTS)) {
    if (!item || typeof item !== 'object') continue
    const name = clip(item.name, 200)
    if (!name) continue
    out.push({
      name,
      mime: item.mime ? clip(item.mime, 100) : undefined,
      sizeBytes:
        typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes >= 0
          ? Math.floor(item.sizeBytes)
          : undefined,
      id: item.id ? clip(item.id, 200) : undefined
    })
  }
  return out
}

/** Bound and sanitize a transport payload into the one typed envelope. */
export function normalizeChannelEnvelope(input: ChannelEnvelopeInput): ChannelInboundEnvelope {
  const chatId = clip(input.chatId, 120) || 'default'
  const channelId = clip(input.channelId, 120) || 'unknown'
  return {
    channelId,
    channelKind: input.channelKind,
    workspaceId: clip(input.workspaceId, 120) || 'default',
    accountId: clip(input.accountId, 120) || channelId,
    chatId,
    chatType:
      input.chatType === 'group' || input.chatType === 'channel' ? input.chatType : 'direct',
    senderId: clip(input.senderId, 120) || chatId,
    messageId: clip(input.messageId, 200) || `anon_${randomUUID()}`,
    text: clip(input.text, MAX_ENVELOPE_TEXT),
    attachments: normalizeAttachments(input.attachments),
    receivedAt: clip(input.receivedAt, 40) || new Date().toISOString(),
    trust: input.trust ?? 'untrusted'
  }
}

/**
 * The conversation identity a session is persisted under. Two chats can never
 * share it; shared rooms also separate senders so one participant cannot read
 * another's session state.
 */
export function buildChannelSessionKey(envelope: ChannelInboundEnvelope): string {
  const parts = [
    'channel',
    normalizeSessionPart(envelope.channelId),
    'ws',
    normalizeSessionPart(envelope.workspaceId),
    'acct',
    normalizeSessionPart(envelope.accountId),
    envelope.chatType,
    normalizeSessionPart(envelope.chatId)
  ]
  if (envelope.chatType !== 'direct') {
    parts.push('sender', normalizeSessionPart(envelope.senderId))
  }
  return parts.join(':')
}

/* ── Ports ───────────────────────────────────────────────────────────────── */

/** Reads and extends the persisted per-channel allowlist. */
export interface ChannelAllowlistPort {
  list(channelId: string): readonly string[]
  add(channelId: string, entry: string): Promise<void> | void
}

/** The seam to the agent runtime: create-or-get a session, then deliver text. */
export interface ChannelSessionPort {
  createOrGetSession(input: {
    sessionKey: string
    envelope: ChannelInboundEnvelope
  }): Promise<{ taskId: string }>
  deliverText(input: {
    sessionKey: string
    taskId: string
    channelId: string
    text: string
    timeoutMs?: number
  }): Promise<{ reply: string | null; pending?: boolean }>
}

export interface ChannelAuditSink {
  record(entry: ChannelAuditEntry): void | Promise<void>
}

export interface ChannelSessionPolicy {
  /** Refuse anyone the allowlist/pairing store does not know, even if authenticated. */
  denyByDefault: boolean
  /** Trust assigned when the transport itself authenticated the sender (webhook token). */
  transportTrust?: Exclude<ChannelTrustLabel, 'untrusted'>
  /** Offer a short-lived pairing code to unknown senders instead of dropping them. */
  pairingEnabled: boolean
}

export class MemoryChannelAllowlist implements ChannelAllowlistPort {
  private readonly entries = new Map<string, Set<string>>()

  list(channelId: string): readonly string[] {
    return [...(this.entries.get(channelId) ?? [])]
  }

  add(channelId: string, entry: string): void {
    const set = this.entries.get(channelId) ?? new Set<string>()
    set.add(entry)
    this.entries.set(channelId, set)
  }
}

/* ── Dedupe window ──────────────────────────────────────────────────────── */

/**
 * Bounded replay protection keyed by channel + chat + message id. Telegram
 * message ids are only unique inside a chat, hence the chat scope. The window
 * is FIFO-bounded: the oldest id is forgotten before the newest is rejected.
 */
export class InboundDedupeWindow {
  private readonly entries = new Map<string, number>()
  private readonly limit: number
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(options: { limit?: number; ttlMs?: number; now?: () => number } = {}) {
    this.limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_DEDUPE_LIMIT))
    this.ttlMs = Math.max(1, options.ttlMs ?? DEFAULT_DEDUPE_TTL_MS)
    this.now = options.now ?? Date.now
  }

  get size(): number {
    return this.entries.size
  }

  /** True when this id was already seen; records it otherwise. */
  seen(key: string): boolean {
    const now = this.now()
    this.sweep(now)
    const expires = this.entries.get(key)
    if (expires !== undefined) {
      if (expires > now) return true
      this.entries.delete(key)
    }
    this.entries.set(key, now + this.ttlMs)
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    return false
  }

  /** Release an id whose turn never ran (backpressure or a transient failure). */
  forget(key: string): void {
    this.entries.delete(key)
  }

  private sweep(now: number): void {
    for (const [key, expires] of this.entries) {
      if (expires > now) break
      this.entries.delete(key)
    }
  }
}

/* ── Per-session queue ──────────────────────────────────────────────────── */

export class ChannelQueueFullError extends Error {
  constructor(readonly sessionKey: string) {
    super(`Channel session queue is full for ${sessionKey}.`)
    this.name = 'ChannelQueueFullError'
  }
}

/**
 * A FIFO per session key with a hard depth cap. Work for one session runs one
 * at a time; other sessions are independent. A full queue rejects instead of
 * growing, so a flood becomes backpressure rather than unbounded memory.
 */
export class SessionInboundQueue {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly depths = new Map<string, number>()
  private readonly limit: number

  constructor(limit = DEFAULT_SESSION_QUEUE_LIMIT) {
    this.limit = Math.max(1, Math.floor(limit))
  }

  depth(sessionKey: string): number {
    return this.depths.get(sessionKey) ?? 0
  }

  run<T>(sessionKey: string, work: () => Promise<T>): Promise<T> {
    const depth = this.depth(sessionKey)
    if (depth >= this.limit) return Promise.reject(new ChannelQueueFullError(sessionKey))
    this.depths.set(sessionKey, depth + 1)
    const previous = this.tails.get(sessionKey) ?? Promise.resolve()
    const result = previous.then(work)
    const tail = result.then(
      () => undefined,
      () => undefined
    )
    this.tails.set(sessionKey, tail)
    void tail.then(() => {
      const remaining = (this.depths.get(sessionKey) ?? 1) - 1
      if (remaining <= 0) {
        this.depths.delete(sessionKey)
        this.tails.delete(sessionKey)
      } else {
        this.depths.set(sessionKey, remaining)
      }
    })
    return result
  }
}

/* ── Pairing ────────────────────────────────────────────────────────────── */

function hashPairingCode(channelId: string, code: string): string {
  return createHash('sha256').update(`channel-pairing:v1:${channelId}:${code}`).digest('hex')
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex')
  const b = Buffer.from(right, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

function normalizePairingCode(code: unknown): string {
  return String(code ?? '')
    .toUpperCase()
    .replace(/[\s-]+/g, '')
}

export type PairingApproval =
  | { ok: true; channelId: string; senderKey: string }
  | { ok: false; reason: 'unknown-code' | 'expired' | 'invalid-code' | 'locked-out' }

interface PendingPairing {
  codeHash: string
  channelId: string
  senderKey: string
  createdAt: number
  expiresAt: number
}

export interface ChannelPairingOptions {
  allowlist?: ChannelAllowlistPort
  now?: () => number
  ttlMs?: number
  maxPendingPerChannel?: number
  maxFailuresPerChannel?: number
  failureWindowMs?: number
  codeFactory?: () => string
}

/**
 * Short-lived pairing codes for unknown senders.
 *
 * The code is stored as a hash, shown to the sender once, and can only be
 * redeemed through `approve` (an operator surface). Brute force is bounded by
 * a per-channel failure budget; nothing in an inbound message can approve.
 */
export class ChannelPairingService {
  private readonly pending = new Map<string, PendingPairing>()
  private readonly bySender = new Map<string, string>()
  private readonly approved = new Map<string, Set<string>>()
  private readonly failures = new Map<string, number[]>()
  private readonly allowlist: ChannelAllowlistPort
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly maxPendingPerChannel: number
  private readonly maxFailuresPerChannel: number
  private readonly failureWindowMs: number
  private readonly codeFactory: () => string

  constructor(options: ChannelPairingOptions = {}) {
    this.allowlist = options.allowlist ?? new MemoryChannelAllowlist()
    this.now = options.now ?? Date.now
    this.ttlMs = Math.max(1, options.ttlMs ?? DEFAULT_PAIRING_TTL_MS)
    this.maxPendingPerChannel = Math.max(1, options.maxPendingPerChannel ?? DEFAULT_PAIRING_MAX_PENDING)
    this.maxFailuresPerChannel = Math.max(1, options.maxFailuresPerChannel ?? DEFAULT_PAIRING_MAX_FAILURES)
    this.failureWindowMs = Math.max(1, options.failureWindowMs ?? DEFAULT_PAIRING_FAILURE_WINDOW_MS)
    this.codeFactory = options.codeFactory ?? generatePairingCode
  }

  /** Issue one code per sender; repeats while pending return no code. */
  request(input: { channelId: string; senderKey: string }): ChannelPairingIssue {
    const channelId = clip(input.channelId, 120) || 'unknown'
    const senderKey = clip(input.senderKey, 120) || 'unknown'
    this.purge()
    const senderMapKey = `${channelId}\u0000${senderKey}`
    const existingHash = this.bySender.get(senderMapKey)
    if (existingHash) {
      const existing = this.pending.get(existingHash)
      if (existing) {
        return { status: 'pending', expiresAt: new Date(existing.expiresAt).toISOString() }
      }
      this.bySender.delete(senderMapKey)
    }
    let forChannel = 0
    for (const record of this.pending.values()) {
      if (record.channelId === channelId) forChannel++
    }
    if (forChannel >= this.maxPendingPerChannel) return { status: 'capped' }

    let code = this.codeFactory()
    let codeHash = hashPairingCode(channelId, code)
    // A colliding code would attach to somebody else's request; redraw.
    for (let attempt = 0; attempt < 4 && this.pending.has(codeHash); attempt++) {
      code = this.codeFactory()
      codeHash = hashPairingCode(channelId, code)
    }
    if (this.pending.has(codeHash)) return { status: 'capped' }

    const at = this.now()
    const record: PendingPairing = {
      codeHash,
      channelId,
      senderKey,
      createdAt: at,
      expiresAt: at + this.ttlMs
    }
    this.pending.set(codeHash, record)
    this.bySender.set(senderMapKey, codeHash)
    return { status: 'issued', code, expiresAt: new Date(record.expiresAt).toISOString() }
  }

  /** Operator-only redemption. Never reachable from inbound message text. */
  async approve(input: { channelId: string; code: string }): Promise<PairingApproval> {
    const channelId = clip(input.channelId, 120) || 'unknown'
    this.purge()
    if (this.isLockedOut(channelId)) return { ok: false, reason: 'locked-out' }
    const code = normalizePairingCode(input.code)
    if (!code) {
      this.recordFailure(channelId)
      return { ok: false, reason: 'invalid-code' }
    }
    const codeHash = hashPairingCode(channelId, code)
    const record = this.pending.get(codeHash)
    if (!record || record.channelId !== channelId) {
      this.recordFailure(channelId)
      return { ok: false, reason: 'unknown-code' }
    }
    if (record.expiresAt <= this.now()) {
      this.drop(record)
      return { ok: false, reason: 'expired' }
    }
    // Stored and submitted hashes derive from the same input; this keeps the
    // comparison constant-time even if lookup changes later.
    if (!sameHash(record.codeHash, codeHash)) {
      this.recordFailure(channelId)
      return { ok: false, reason: 'invalid-code' }
    }
    this.drop(record)
    const approved = this.approved.get(channelId) ?? new Set<string>()
    approved.add(record.senderKey)
    this.approved.set(channelId, approved)
    await this.allowlist.add(channelId, record.senderKey)
    return { ok: true, channelId, senderKey: record.senderKey }
  }

  /**
   * Operator dismissal: forget one pending request without approving it.
   * The sender can ask again (a fresh code), which is the point of a reject.
   */
  reject(input: { channelId: string; senderKey: string }): boolean {
    this.purge()
    const channelId = clip(input.channelId, 120) || 'unknown'
    const senderKey = clip(input.senderKey, 120) || 'unknown'
    const hash = this.bySender.get(`${channelId}\u0000${senderKey}`)
    const record = hash ? this.pending.get(hash) : undefined
    if (!record || record.channelId !== channelId) return false
    this.drop(record)
    return true
  }

  isApproved(channelId: string, senderKey: string): boolean {
    return this.approved.get(channelId)?.has(senderKey) ?? false
  }

  /** Operator-facing queue: sender identity and expiry, never the code. */
  pendingRequests(channelId?: string): ChannelPairingRequestView[] {
    this.purge()
    const out: ChannelPairingRequestView[] = []
    for (const record of this.pending.values()) {
      if (channelId && record.channelId !== channelId) continue
      out.push({
        channelId: record.channelId,
        senderKey: record.senderKey,
        requestedAt: new Date(record.createdAt).toISOString(),
        expiresAt: new Date(record.expiresAt).toISOString()
      })
    }
    return out
  }

  private drop(record: PendingPairing): void {
    this.pending.delete(record.codeHash)
    this.bySender.delete(`${record.channelId}\u0000${record.senderKey}`)
  }

  private purge(): void {
    const now = this.now()
    for (const record of [...this.pending.values()]) {
      if (record.expiresAt <= now) this.drop(record)
    }
    for (const [channelId, stamps] of this.failures) {
      const recent = stamps.filter((stamp) => now - stamp < this.failureWindowMs)
      if (recent.length) this.failures.set(channelId, recent)
      else this.failures.delete(channelId)
    }
  }

  private isLockedOut(channelId: string): boolean {
    const now = this.now()
    const stamps = this.failures.get(channelId) ?? []
    return stamps.filter((stamp) => now - stamp < this.failureWindowMs).length >= this.maxFailuresPerChannel
  }

  private recordFailure(channelId: string): void {
    const now = this.now()
    const stamps = (this.failures.get(channelId) ?? []).filter(
      (stamp) => now - stamp < this.failureWindowMs
    )
    stamps.push(now)
    this.failures.set(channelId, stamps)
  }
}

/** Eight characters from a 32-symbol alphabet without 0/O/1/I. */
export function generatePairingCode(): string {
  let code = ''
  for (let index = 0; index < PAIRING_CODE_LENGTH; index++) {
    code += PAIRING_CODE_ALPHABET[randomInt(0, PAIRING_CODE_ALPHABET.length)]
  }
  return code
}

/* ── Router ─────────────────────────────────────────────────────────────── */

function redactDetail(value: string): string {
  return value
    .replace(/\b(?:si|sk|ghp|gho|xox[abprs])_[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bBearer\s+[^\s]+/gi, 'Bearer [redacted]')
    .slice(0, 300)
}

export interface ChannelSessionRouterOptions {
  port: ChannelSessionPort
  allowlist?: ChannelAllowlistPort
  audit?: ChannelAuditSink
  now?: () => number
  queueLimit?: number
  dedupeLimit?: number
  dedupeTtlMs?: number
  pairingTtlMs?: number
  pairingMaxPending?: number
  pairingCodeFactory?: () => string
  auditLimit?: number
}

/**
 * The admission gate in front of every channel agent turn. Transports only
 * build an envelope and send the returned reply back through `outbound`.
 */
export class ChannelSessionRouter {
  private readonly port: ChannelSessionPort
  private readonly allowlist: ChannelAllowlistPort
  private readonly auditSink?: ChannelAuditSink
  private readonly nowMs: () => number
  private readonly dedupe: InboundDedupeWindow
  private readonly queue: SessionInboundQueue
  private readonly pairingService: ChannelPairingService
  private readonly auditLimit: number
  private readonly journal: ChannelAuditEntry[] = []

  constructor(options: ChannelSessionRouterOptions) {
    this.port = options.port
    this.allowlist = options.allowlist ?? new MemoryChannelAllowlist()
    this.auditSink = options.audit
    this.nowMs = options.now ?? Date.now
    this.dedupe = new InboundDedupeWindow({
      limit: options.dedupeLimit,
      ttlMs: options.dedupeTtlMs,
      now: this.nowMs
    })
    this.queue = new SessionInboundQueue(options.queueLimit)
    this.pairingService = new ChannelPairingService({
      allowlist: this.allowlist,
      now: this.nowMs,
      ttlMs: options.pairingTtlMs,
      maxPendingPerChannel: options.pairingMaxPending,
      codeFactory: options.pairingCodeFactory
    })
    this.auditLimit = Math.max(1, Math.floor(options.auditLimit ?? DEFAULT_AUDIT_LIMIT))
  }

  get pairing(): ChannelPairingService {
    return this.pairingService
  }

  /** Recent audit entries, oldest first (bounded). */
  auditTrail(): ChannelAuditEntry[] {
    return [...this.journal]
  }

  /** Operator-only redemption of a pairing code. */
  async approvePairing(input: {
    channelId: string
    code: string
  }): Promise<{ ok: boolean; reason?: string; senderKey?: string }> {
    const result = await this.pairingService.approve(input)
    await this.audit({
      channelId: input.channelId,
      event: result.ok ? 'pairing-approved' : 'pairing-rejected',
      chatId: result.ok ? result.senderKey : undefined,
      detail: result.ok ? 'operator approved' : result.reason
    })
    return result.ok
      ? { ok: true, senderKey: result.senderKey }
      : { ok: false, reason: result.reason }
  }

  /** Operator-only dismissal of a pending pairing request (never approves). */
  async rejectPairing(input: { channelId: string; senderKey: string }): Promise<{ ok: boolean }> {
    const ok = this.pairingService.reject(input)
    await this.audit({
      channelId: input.channelId,
      event: 'pairing-rejected',
      chatId: input.senderKey,
      detail: ok ? 'operator rejected' : 'no matching request'
    })
    return { ok }
  }

  /**
   * Admit one normalized message. Exactly one agent turn runs per admitted
   * message, serialized with the rest of its session.
   */
  async admit(input: {
    envelope: ChannelInboundEnvelope
    policy: ChannelSessionPolicy
    timeoutMs?: number
  }): Promise<ChannelTurnResult> {
    const envelope = normalizeChannelEnvelope(input.envelope)
    const sessionKey = buildChannelSessionKey(envelope)
    const dedupeKey = `${envelope.channelId}\u0000${envelope.chatId}\u0000${envelope.messageId}`

    // Authorization first: a refused/pairing-required message must not record
    // its id in the replay window, or the redelivery that follows a pairing
    // approval would be silently dropped as a "duplicate" instead of admitted.
    const trust = this.authorize(envelope, input.policy)
    if (!trust) {
      await this.audit({
        channelId: envelope.channelId,
        event: 'refused',
        sessionKey,
        chatId: envelope.chatId,
        senderId: envelope.senderId,
        messageId: envelope.messageId,
        detail: input.policy.denyByDefault ? 'sender is not allowlisted' : 'no authorization path'
      })
      let pairing: ChannelPairingIssue | undefined
      if (input.policy.pairingEnabled) {
        pairing = this.pairingService.request({
          channelId: envelope.channelId,
          senderKey: envelope.chatId
        })
        if (pairing.status === 'issued') {
          await this.audit({
            channelId: envelope.channelId,
            event: 'pairing-issued',
            sessionKey,
            chatId: envelope.chatId,
            senderId: envelope.senderId,
            detail: 'pairing code issued'
          })
        }
      }
      return { status: pairing ? 'pairing-required' : 'refused', sessionKey, pairing }
    }

    if (this.dedupe.seen(dedupeKey)) {
      await this.audit({
        channelId: envelope.channelId,
        event: 'duplicate',
        sessionKey,
        chatId: envelope.chatId,
        senderId: envelope.senderId,
        messageId: envelope.messageId,
        detail: 'message id already admitted'
      })
      return { status: 'duplicate', sessionKey }
    }

    envelope.trust = trust
    const outbound = {
      channelId: envelope.channelId,
      accountId: envelope.accountId,
      chatId: envelope.chatId
    }
    try {
      const turn = await this.queue.run(sessionKey, async () => {
        const session = await this.port.createOrGetSession({ sessionKey, envelope })
        const delivered = await this.port.deliverText({
          sessionKey,
          taskId: session.taskId,
          channelId: envelope.channelId,
          text: envelope.text,
          timeoutMs: input.timeoutMs
        })
        return { taskId: session.taskId, ...delivered }
      })
      await this.audit({
        channelId: envelope.channelId,
        event: 'admitted',
        sessionKey,
        chatId: envelope.chatId,
        senderId: envelope.senderId,
        messageId: envelope.messageId,
        taskId: turn.taskId,
        trust,
        detail: turn.pending ? 'reply pending' : undefined
      })
      return {
        status: turn.pending ? 'pending' : 'delivered',
        sessionKey,
        taskId: turn.taskId,
        reply: turn.reply ?? undefined,
        pending: turn.pending,
        outbound
      }
    } catch (error) {
      if (error instanceof ChannelQueueFullError) {
        // The turn never ran, so a retry after backpressure is not a replay.
        this.dedupe.forget(dedupeKey)
        await this.audit({
          channelId: envelope.channelId,
          event: 'queue-full',
          sessionKey,
          chatId: envelope.chatId,
          senderId: envelope.senderId,
          messageId: envelope.messageId
        })
        return { status: 'queue-full', sessionKey, outbound }
      }
      // A failed turn may be retried under the same transport id; keeping the
      // dedupe entry would turn a transient error into a silent drop.
      this.dedupe.forget(dedupeKey)
      const detail = redactDetail(error instanceof Error ? error.message : String(error))
      await this.audit({
        channelId: envelope.channelId,
        event: 'delivery-failed',
        sessionKey,
        chatId: envelope.chatId,
        senderId: envelope.senderId,
        messageId: envelope.messageId,
        detail
      })
      return { status: 'failed', sessionKey, detail, outbound }
    }
  }

  private authorize(
    envelope: ChannelInboundEnvelope,
    policy: ChannelSessionPolicy
  ): ChannelTrustLabel | null {
    if (this.pairingService.isApproved(envelope.channelId, envelope.chatId)) return 'paired'
    if (this.allowlist.list(envelope.channelId).includes(envelope.chatId)) return 'allowlisted'
    if (!policy.denyByDefault && policy.transportTrust) return policy.transportTrust
    return null
  }

  private async audit(entry: Omit<ChannelAuditEntry, 'at'>): Promise<void> {
    const full: ChannelAuditEntry = { at: new Date(this.nowMs()).toISOString(), ...entry }
    this.journal.push(full)
    while (this.journal.length > this.auditLimit) this.journal.shift()
    try {
      await this.auditSink?.record(full)
    } catch {
      // Evidence is best-effort on the delivery path; the turn must still run.
    }
  }
}
