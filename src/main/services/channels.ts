import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type {
  ChannelAttachmentMeta,
  ChannelAuditEntry,
  ChannelInboundEnvelope,
  ChannelInput,
  ChannelPairingRequestView,
  ChannelRecord,
  ChannelState,
  Task
} from '@shared/types'
import { join } from 'node:path'
import { agentRuntime } from '../agent/runtime'
import { runtimeAudit } from '../audit/runtime'
import { subscribeTaskEvents } from '../emitter'
import { getPaths } from '../paths'
import { store } from '../store'
import { nowIso, truncate } from '../util'
import {
  TELEGRAM_LONG_POLL_TIMEOUT_SECONDS,
  TelegramOffsetStore,
  TelegramPollError,
  buildWhatsAppTextMessage,
  classifyTelegramPollFailure,
  isPlausibleTelegramBotToken,
  nextTelegramOffset,
  parseWhatsAppInbound,
  protectChannelReply,
  scrubChannelToken,
  splitWhatsAppSecret,
  telegramChatAuthorized,
  telegramPollBackoffMs,
  telegramTokenFingerprint,
  whatsappSignatureValid,
  whatsappVerifyChallenge,
  type TelegramPollFailure
} from './channelPolicy'
import {
  ChannelSessionRouter,
  normalizeChannelEnvelope,
  normalizeSessionPart,
  type ChannelAllowlistPort,
  type ChannelSessionPort
} from './channelSession'
import { agentLabel } from '../agentLabel'

const MAX_BODY = 64 * 1024
const WEBHOOK_TIMEOUT = 180_000
const TELEGRAM_TIMEOUT = 300_000
const MAX_TEXT = 8000

/** The webhook transport is already authenticated by its bearer token. */
const WEBHOOK_POLICY = {
  denyByDefault: false,
  transportTrust: 'authenticated',
  pairingEnabled: false
} as const

/** Telegram chats are deny-by-default and can pair an unknown chat explicitly. */
const TELEGRAM_POLICY = {
  denyByDefault: true,
  pairingEnabled: true
} as const

function readAttachments(value: unknown): ChannelAttachmentMeta[] {
  if (!Array.isArray(value)) return []
  const out: ChannelAttachmentMeta[] = []
  for (const item of value.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name : ''
    if (!name) continue
    out.push({
      name,
      mime: typeof record.mime === 'string' ? record.mime : undefined,
      sizeBytes: typeof record.sizeBytes === 'number' ? record.sizeBytes : undefined,
      id: typeof record.id === 'string' ? record.id : undefined
    })
  }
  return out
}

function replyForChannel(reply: string | null): string | null {
  if (reply === null) return null
  const protectedReply = protectChannelReply(reply, store.getGovernanceSettings().dlp)
  return protectedReply.text ?? 'SelfImpulse blocked this response under the enterprise DLP policy.'
}

/** The one outbound reply a handled Telegram update owes, if any. */
interface TelegramReply {
  chatId: number
  text: string
  /** False only for the pairing-code hint, sent to an unpaired chat. */
  requireAuthorized?: boolean
}

function lastAssistant(task: Task): string {
  for (let index = task.messages.length - 1; index >= 0; index--) {
    const message = task.messages[index]
    if (message.role === 'assistant' && !message.hidden && message.content.trim()) {
      return message.content.trim()
    }
  }
  return ''
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      // Detach so a long-lived poller signal does not accumulate one stale
      // abort listener per backoff/redelivery cycle.
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

class ChannelService {
  private server: Server | null = null
  private port: number | null = null
  private pollers = new Map<string, AbortController>()
  private conversationTasks = new Map<string, string>()
  private offsets: TelegramOffsetStore | null = null
  private readonly sessions: ChannelSessionRouter

  constructor() {
    const allowlist: ChannelAllowlistPort = {
      list: (channelId) => store.getChannel(channelId)?.allowedChatIds ?? [],
      add: async (channelId, entry) => {
        const channel = store.getChannel(channelId)
        // Only Telegram has a persisted allowlist in the channel contract today.
        if (!channel || channel.kind !== 'telegram') return
        if (channel.allowedChatIds.includes(entry)) return
        await store.upsertChannel({
          id: channel.id,
          kind: channel.kind,
          name: channel.name,
          enabled: channel.enabled,
          allowedChatIds: [...channel.allowedChatIds, entry]
        })
      }
    }
    this.sessions = new ChannelSessionRouter({
      port: this.createSessionPort(),
      allowlist,
      audit: { record: (entry) => this.recordChannelAudit(entry) }
    })
  }

  getState(): ChannelState {
    return {
      channels: store.listChannels(),
      running: Boolean(this.server) || this.pollers.size > 0,
      port: this.port,
      pairingRequests: this.sessions.pairing.pendingRequests()
    }
  }

  async start(): Promise<void> {
    this.stop()
    const channels = store.listChannels()
    const webhooks = channels.filter(
      (channel) =>
        (channel.kind === 'webhook' || channel.kind === 'whatsapp') &&
        channel.enabled &&
        channel.hasToken
    )
    if (webhooks.length) await this.startServer(webhooks)
    // Telegram direct polling is live again (bot token sealed in the store,
    // deny-by-default chat allowlist + pairing). WhatsApp/email have no direct
    // transport in this build — a gateway must translate them into the local
    // webhook's JSON shape; nothing here polls or verifies them directly.
    // Exactly one poller per bot token may run: a second getUpdates consumer
    // makes the API answer 409 to both, so duplicate-token channels are
    // refused here instead of fighting over the same bot.
    const pollingFingerprints = new Set<string>()
    for (const channel of channels) {
      if (channel.kind === 'telegram' && channel.enabled) {
        const token = store.getChannelToken(channel.id)
        if (!token) {
          await store.updateChannel(channel.id, {
            error: 'Telegram token missing — re-add the bot token to start polling.'
          })
        } else if (pollingFingerprints.has(telegramTokenFingerprint(token))) {
          await store.updateChannel(channel.id, {
            error:
              'Another enabled channel is already polling this bot token. Disable or remove one of them — only one poller per bot token can run.'
          })
        } else {
          pollingFingerprints.add(telegramTokenFingerprint(token))
          this.startTelegram(channel, token)
        }
      } else if (channel.kind === 'whatsapp' && channel.enabled) {
        await store.updateChannel(channel.id, {
          error:
            'Unsupported: WhatsApp has no direct transport in this build (no verification handshake or signature check). Route it through a gateway that posts to a local webhook channel.'
        })
      } else if (channel.kind === 'email' && channel.enabled) {
        await store.updateChannel(channel.id, {
          error:
            'Unsupported: email has no direct transport in this build. Route it through a gateway that posts to a local webhook channel.'
        })
      }
    }
  }

  async restart(): Promise<ChannelState> {
    await this.start()
    return this.getState()
  }

  async upsert(input: ChannelInput): Promise<ChannelState> {
    if (input.kind === 'telegram') {
      if (input.token?.trim() && !isPlausibleTelegramBotToken(input.token)) {
        throw new Error(
          'That does not look like a Telegram bot token (expected "<bot id>:<token>" from BotFather, with no spaces). Copy the token from BotFather exactly and paste it again.'
        )
      }
      const isNew = !input.id
      const existingToken = input.id ? store.getChannelToken(input.id) : undefined
      if (isNew && !input.token?.trim()) {
        throw new Error('A Telegram bot token is required to create the channel (BotFather order: /newbot first, then paste its token here).')
      }
      if (!isNew && !input.token?.trim() && !existingToken) {
        throw new Error('This Telegram channel has no sealed bot token; supply one to enable it.')
      }
    } else if (input.kind === 'whatsapp') {
      /* Cloud API credentials: phone number id + webhook verify token live
         on the record; the sealed token carries appSecret\naccessToken. */
      const existing = input.id ? store.getChannel(input.id) : undefined
      const phoneNumberId = (input.whatsappPhoneId ?? existing?.whatsappPhoneId ?? '').trim()
      const verifyToken = (input.whatsappVerifyToken ?? existing?.whatsappVerifyToken ?? '').trim()
      const sealed = input.token?.trim() || (input.id ? store.getChannelToken(input.id) : undefined)
      const { appSecret, accessToken } = splitWhatsAppSecret(sealed)
      if (!phoneNumberId) {
        throw new Error('A WhatsApp phone number ID is required (WhatsApp → API Setup).')
      }
      if (!verifyToken) {
        throw new Error('A webhook verify token is required — invent one, paste the same value into Meta\'s webhook configuration, and the handshake will echo Meta\'s challenge.')
      }
      if (!appSecret || !accessToken) {
        throw new Error('Both the WhatsApp app secret (verifies inbound signatures) and a WhatsApp access token (sends outbound) are required.')
      }
    } else if (input.kind !== 'webhook') {
      throw new Error(
        'Email has no direct transport in this build — it can only arrive through a gateway that translates it into the local webhook JSON shape. Telegram, WhatsApp, and webhook channels can be created here.'
      )
    }
    await store.upsertChannel(input)
    await this.start()
    return this.getState()
  }

  async remove(id: string): Promise<ChannelState> {
    await store.removeChannel(id)
    // Drop this channel's session tasks and durable poll offset with it, so a
    // later channel can never inherit the removed one's conversations/state.
    const sessionPrefix = `channel:${normalizeSessionPart(id)}:`
    for (const key of [...this.conversationTasks.keys()]) {
      if (key.startsWith(sessionPrefix)) this.conversationTasks.delete(key)
    }
    if (this.offsets) await this.offsets.forget(id)
    await this.start()
    return this.getState()
  }

  /** Pending pairing requests for an operator surface (codes are never included). */
  pairingRequests(channelId?: string): ChannelPairingRequestView[] {
    return this.sessions.pairing.pendingRequests(channelId)
  }

  /** Redeem a pairing code out of band. No inbound message can reach this path. */
  approvePairing(
    channelId: string,
    code: string
  ): Promise<{ ok: boolean; reason?: string; senderKey?: string }> {
    return this.sessions.approvePairing({ channelId, code })
  }

  /** Dismiss a pending pairing request without approving it. */
  rejectPairing(channelId: string, senderKey: string): Promise<{ ok: boolean }> {
    return this.sessions.rejectPairing({ channelId, senderKey })
  }

  /**
   * Operator-initiated test send. Only the transports with a real outbound
   * path send; the rest answer with the reason instead of pretending.
   */
  async sendTestMessage(input: {
    channelId: string
    text: string
    to?: string
  }): Promise<{ ok: boolean; to?: string; reason?: string }> {
    const channel = store.getChannel(input.channelId)
    if (!channel) return { ok: false, reason: 'That channel no longer exists.' }
    const text = input.text.trim().slice(0, 4_000)
    if (!text) return { ok: false, reason: 'Write the message to send.' }
    if (!channel.enabled) return { ok: false, reason: 'Enable the channel first.' }
    if (channel.kind === 'telegram') {
      const token = store.getChannelToken(channel.id)
      if (!token) {
        return { ok: false, reason: 'No sealed bot token on this channel; re-add the token.' }
      }
      const target = (input.to ?? channel.allowedChatIds[0] ?? '').trim()
      const chatId = Number(target)
      if (!target || !Number.isFinite(chatId)) {
        return {
          ok: false,
          reason: 'No paired chat to send to yet. Approve a pairing or add an allowed chat id.'
        }
      }
      if (!telegramChatAuthorized(channel.allowedChatIds, chatId)) {
        return { ok: false, reason: 'That chat id is not on this channel’s allowed senders list.' }
      }
      await this.sendTelegram(channel.id, token, chatId, text)
      return { ok: true, to: String(chatId) }
    }
    if (channel.kind === 'whatsapp') {
      const to = input.to?.trim()
      if (!to) return { ok: false, reason: 'A recipient number is required for WhatsApp.' }
      // Same outbound DLP posture as an agent reply: a test message is still
      // an outbound message.
      const protectedText = protectChannelReply(text, store.getGovernanceSettings().dlp)
      if (protectedText.text === null) {
        return { ok: false, reason: 'Blocked by the enterprise DLP policy.' }
      }
      await this.sendWhatsApp(channel.id, to, protectedText.text)
      return { ok: true, to }
    }
    return {
      ok: false,
      reason:
        'This transport has no outbound send in this build; only Telegram and WhatsApp can send a test message.'
    }
  }

  /** Bounded in-memory audit tail; the signed ledger holds the durable copy. */
  auditTrail(): ChannelAuditEntry[] {
    return this.sessions.auditTrail()
  }

  dispose(): void {
    this.stop()
  }

  private stop(): void {
    if (this.server) {
      this.server.close()
      this.server = null
    }
    this.port = null
    for (const controller of this.pollers.values()) controller.abort()
    this.pollers.clear()
  }

  private async startServer(webhooks: ChannelRecord[]): Promise<void> {
    const server = createServer((request, response) => {
      void this.handleHttp(request, response).catch((error) => {
        this.respond(response, 500, {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        })
      })
    })
    await new Promise<void>((resolve) => {
      server.once('error', () => resolve())
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      for (const channel of webhooks) {
        await store.updateChannel(channel.id, {
          error: 'The local webhook could not bind to a port.'
        })
      }
      return
    }
    this.server = server
    this.port = address.port
    for (const channel of webhooks) {
      await store.updateChannel(channel.id, { port: address.port, error: undefined })
    }
    console.log(`[channels] local webhook listening on 127.0.0.1:${address.port}`)
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${this.port ?? 0}`)
    const match = /^\/inbound\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
    if (!match) {
      this.respond(response, 404, { ok: false, error: 'Unknown channel endpoint.' })
      return
    }
    const channel = store.getChannel(match[1])
    /* WhatsApp subscribe handshake (GET): WhatsApp proves ownership of the
       callback URL by asking us to echo hub.challenge when our verify
       token matches. Anything else on GET is not this server's business. */
    if (request.method === 'GET') {
      if (channel?.kind === 'whatsapp' && channel.enabled) {
        const challenge = whatsappVerifyChallenge(
          {
            mode: url.searchParams.get('hub.mode'),
            token: url.searchParams.get('hub.verify_token'),
            challenge: url.searchParams.get('hub.challenge')
          },
          channel.whatsappVerifyToken
        )
        if (challenge) {
          response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
          response.end(challenge)
          return
        }
        this.respond(response, 403, { ok: false, error: 'Verification failed.' })
        return
      }
      this.respond(response, 405, { ok: false, error: 'Use POST for inbound messages.' })
      return
    }
    if (request.method !== 'POST') {
      this.respond(response, 405, { ok: false, error: 'Use POST for inbound messages.' })
      return
    }
    if (!channel || !channel.enabled || (channel.kind !== 'webhook' && channel.kind !== 'whatsapp')) {
      this.respond(response, 404, { ok: false, error: 'That channel is not running.' })
      return
    }
    if (channel.kind === 'whatsapp') {
      await this.handleWhatsApp(request, response, channel)
      return
    }
    const secret = store.getChannelToken(channel.id)
    if (!this.authorized(request, secret)) {
      this.respond(response, 401, { ok: false, error: 'Invalid channel token.' })
      return
    }

    let body = ''
    let bodyBytes = 0
    for await (const chunk of request) {
      // Count bytes, not decoded characters: multibyte UTF-8 must not let a
      // payload past the cap merely because its char count stayed small.
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      bodyBytes += buffer.length
      if (bodyBytes > MAX_BODY) {
        this.respond(response, 413, { ok: false, error: 'Message too large.' })
        return
      }
      body += buffer.toString()
    }
    let parsed: {
      text?: unknown
      conversationId?: unknown
      from?: unknown
      messageId?: unknown
      workspaceId?: unknown
      accountId?: unknown
      attachments?: unknown
    }
    try {
      parsed = JSON.parse(body || '{}') as typeof parsed
    } catch {
      this.respond(response, 400, { ok: false, error: 'Send a JSON body.' })
      return
    }
    const text = typeof parsed.text === 'string' ? parsed.text.trim().slice(0, MAX_TEXT) : ''
    if (!text) {
      this.respond(response, 400, { ok: false, error: 'Include a text field.' })
      return
    }
    const conversation =
      (typeof parsed.conversationId === 'string' && parsed.conversationId.slice(0, 120)) ||
      (typeof parsed.from === 'string' && parsed.from.slice(0, 120)) ||
      'default'
    const headerMessageId = request.headers['x-message-id']
    const messageId =
      (typeof parsed.messageId === 'string' && parsed.messageId) ||
      (Array.isArray(headerMessageId) ? headerMessageId[0] : headerMessageId) ||
      randomUUID()

    const result = await this.sessions.admit({
      envelope: normalizeChannelEnvelope({
        channelId: channel.id,
        channelKind: 'webhook',
        workspaceId: typeof parsed.workspaceId === 'string' ? parsed.workspaceId : 'default',
        accountId: typeof parsed.accountId === 'string' ? parsed.accountId : channel.id,
        chatId: conversation,
        chatType: 'direct',
        senderId: typeof parsed.from === 'string' ? parsed.from : 'webhook',
        messageId,
        text,
        attachments: readAttachments(parsed.attachments),
        receivedAt: nowIso(),
        trust: 'untrusted'
      }),
      policy: WEBHOOK_POLICY,
      timeoutMs: WEBHOOK_TIMEOUT
    })

    if (result.status === 'delivered') {
      this.respond(response, 200, {
        ok: true,
        taskId: result.taskId,
        pending: false,
        reply: replyForChannel(result.reply ?? null)
      })
      return
    }
    if (result.status === 'pending') {
      this.respond(response, 202, { ok: true, taskId: result.taskId, pending: true, reply: null })
      return
    }
    if (result.status === 'duplicate') {
      this.respond(response, 200, { ok: true, duplicate: true })
      return
    }
    if (result.status === 'queue-full') {
      this.respond(response, 429, {
        ok: false,
        error: 'This conversation is busy. Try again shortly.'
      })
      return
    }
    if (result.status === 'failed') {
      this.respond(response, 500, {
        ok: false,
        error: result.detail ?? 'The channel turn failed.'
      })
      return
    }
    this.respond(response, 403, {
      ok: false,
      error: 'This sender is not authorized for that channel.'
    })
  }

  /**
   * WhatsApp Cloud API inbound: verify the HMAC signature over the raw
   * body with the app secret, normalize text messages, and admit each
   * through the same session router the webhook plane uses (authenticated
   * transport trust — the signature is the credential). Agent replies go
   * back out through sendWhatsApp; delivery statuses and non-text payloads
   * are acknowledged 200 so WhatsApp does not retry them as failures.
   */
  private async handleWhatsApp(
    request: IncomingMessage,
    response: ServerResponse,
    channel: NonNullable<ReturnType<typeof store.getChannel>>
  ): Promise<void> {
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      total += buffer.length
      if (total > MAX_BODY) {
        this.respond(response, 413, { ok: false, error: 'Message too large.' })
        return
      }
      chunks.push(buffer)
    }
    const rawBody = Buffer.concat(chunks)
    const { appSecret } = splitWhatsAppSecret(store.getChannelToken(channel.id))
    if (!whatsappSignatureValid(rawBody, request.headers['x-hub-signature-256'], appSecret)) {
      this.respond(response, 401, { ok: false, error: 'Invalid WhatsApp signature.' })
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody.toString('utf8') || '{}')
    } catch {
      this.respond(response, 400, { ok: false, error: 'Send a JSON body.' })
      return
    }
    const messages = parseWhatsAppInbound(parsed)
    if (messages.length === 0) {
      this.respond(response, 200, { ok: true, ignored: true })
      return
    }
    let queueFull = false
    for (const message of messages) {
      const result = await this.sessions.admit({
        envelope: normalizeChannelEnvelope({
          channelId: channel.id,
          channelKind: 'whatsapp',
          workspaceId: 'default',
          accountId: channel.id,
          chatId: message.from,
          chatType: 'direct',
          senderId: message.from,
          messageId: message.messageId || randomUUID(),
          text: message.text,
          receivedAt: nowIso(),
          trust: 'untrusted'
        }),
        policy: WEBHOOK_POLICY,
        timeoutMs: WEBHOOK_TIMEOUT
      })
      if (result.status === 'queue-full') queueFull = true
      if (result.status === 'delivered' && result.reply) {
        const replyText = replyForChannel(result.reply ?? null)
        if (replyText) {
          await this.sendWhatsApp(channel.id, message.from, replyText).catch(() => undefined)
        }
      }
    }
    if (queueFull) {
      this.respond(response, 429, { ok: false, error: 'This conversation is busy. Try again shortly.' })
      return
    }
    this.respond(response, 200, { ok: true, handled: messages.length })
  }

  /**
   * Send a WhatsApp text message through the Cloud API. The access token
   * is the second half of the channel's sealed secret; errors are scrubbed
   * of both credentials before they can reach logs or the renderer.
   */
  async sendWhatsApp(channelId: string, to: string, text: string): Promise<boolean> {
    const channel = store.getChannel(channelId)
    if (!channel || channel.kind !== 'whatsapp' || !channel.enabled) return false
    const phoneNumberId = channel.whatsappPhoneId?.trim()
    const sealed = store.getChannelToken(channel.id)
    const { accessToken } = splitWhatsAppSecret(sealed)
    if (!phoneNumberId || !accessToken) return false
    try {
      const response = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(buildWhatsAppTextMessage(to, text)),
          signal: AbortSignal.timeout(15_000)
        }
      )
      const body = await response.text().catch(() => '')
      if (!response.ok) {
        throw new Error(
          scrubChannelToken(
            `WhatsApp send failed (HTTP ${response.status}): ${body.slice(0, 300)}`,
            sealed
          )
        )
      }
      return true
    } catch (error) {
      throw new Error(
        scrubChannelToken(
          error instanceof Error ? error.message : String(error),
          sealed
        ),
        { cause: error }
      )
    }
  }

  private authorized(request: IncomingMessage, secret: string | undefined): boolean {
    if (!secret) return false
    const header = request.headers['x-selfimpulse-token'] ?? request.headers['x-knight-token']
    const authorization = request.headers.authorization
    const provided = Array.isArray(header)
      ? header[0]
      : header ||
        (typeof authorization === 'string' && authorization.startsWith('Bearer ')
          ? authorization.slice(7)
          : '')
    if (!provided) return false
    const left = Buffer.from(String(provided))
    const right = Buffer.from(secret)
    return left.length === right.length && timingSafeEqual(left, right)
  }

  private respond(response: ServerResponse, status: number, body: unknown): void {
    if (response.writableEnded) return
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    })
    response.end(JSON.stringify(body))
  }

  /**
   * The agent-runtime side of the channel pipeline. Sessions are keyed by the
   * router's isolated session key, so two chats never share a task.
   */
  private createSessionPort(): ChannelSessionPort {
    return {
      createOrGetSession: async ({ sessionKey, envelope }) => {
        const existingId = this.conversationTasks.get(sessionKey)
        const existing = existingId ? store.getTask(existingId) : undefined
        let taskId: string
        if (existing) {
          taskId = existing.id
        } else {
          const settings = store.getPublicSettings()
          const task = await store.createTask({
            title: truncate(envelope.text.split(/\r?\n/)[0] ?? 'Channel message', 70),
            objective: envelope.text,
            mode: 'chat',
            permissionMode: settings.defaultPermissionMode,
            providerId: settings.defaultProviderId,
            model: settings.defaultModel
          })
          this.conversationTasks.set(sessionKey, task.id)
          taskId = task.id
        }
        const channel = store.getChannel(envelope.channelId)
        if (channel) {
          await store.updateChannel(channel.id, {
            messagesIn: channel.messagesIn + 1,
            lastMessageAt: nowIso(),
            error: undefined
          })
        }
        return { taskId }
      },
      deliverText: async ({ taskId, channelId, text, timeoutMs }) => {
        const waiter = this.waitForReply(taskId, timeoutMs ?? WEBHOOK_TIMEOUT)
        try {
          await agentRuntime.sendMessage({ taskId, text })
        } catch (error) {
          /* The turn never started, so nothing will ever produce a reply:
             release the waiter instead of leaving its subscription, interval
             and deadline running until the timeout. */
          waiter.cancel()
          throw error
        }
        const reply = await waiter.promise
        if (reply === null) return { reply: null, pending: true }
        const channel = store.getChannel(channelId)
        if (channel) await store.updateChannel(channelId, { messagesOut: channel.messagesOut + 1 })
        return { reply }
      }
    }
  }

  /** Channel decisions go to the signed runtime ledger; entries carry no text or secrets. */
  private recordChannelAudit(entry: ChannelAuditEntry): void {
    const denied =
      entry.event === 'refused' ||
      entry.event === 'queue-full' ||
      entry.event === 'delivery-failed' ||
      entry.event === 'pairing-rejected'
    void runtimeAudit.record({
      actor: 'system',
      actorId: 'channel-gateway',
      action: `channel.${entry.event}`,
      outcome: denied ? 'denied' : 'ok',
      target: entry.channelId,
      detail: entry.detail,
      metadata: {
        sessionKey: entry.sessionKey,
        chatId: entry.chatId,
        senderId: entry.senderId,
        messageId: entry.messageId,
        taskId: entry.taskId,
        trust: entry.trust
      }
    }).catch((error: unknown) => {
      console.error(
        '[audit] channel audit write failed:',
        error instanceof Error ? error.message : String(error)
      )
    })
  }

  private waitForReply(
    taskId: string,
    timeoutMs: number
  ): { promise: Promise<string | null>; cancel: () => void } {
    let cancel = (): void => undefined
    const promise = new Promise<string | null>((resolve) => {
      let settled = false
      let waitingSince = 0
      const finish = (value: string | null): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }
      const check = (): void => {
        const task = store.getTask(taskId)
        if (!task) return finish(`This conversation ended before ${agentLabel()} replied.`)
        if (task.status === 'done') {
          return finish(lastAssistant(task) || `${agentLabel()} finished without a written reply.`)
        }
        if (task.status === 'error') {
          return finish(`The task failed: ${task.error ?? 'unknown error'}`)
        }
        if (task.status === 'paused') {
          return finish(lastAssistant(task) || 'The task was paused before a reply was written.')
        }
        if (task.status === 'waiting') {
          if (!waitingSince) waitingSince = Date.now()
          if (Date.now() - waitingSince > 45_000) {
            return finish(
              'This task is waiting for your approval in SelfImpulse. Open the task to approve or deny the action, then send your message again.'
            )
          }
        } else {
          waitingSince = 0
        }
      }
      const unsubscribe = subscribeTaskEvents((event) => {
        if (event.type === 'task' && event.task.id === taskId) check()
      })
      const interval = setInterval(check, 800)
      const deadline = setTimeout(() => finish(null), timeoutMs)
      const cleanup = (): void => {
        unsubscribe()
        clearInterval(interval)
        clearTimeout(deadline)
      }
      cancel = () => finish(null)
    })
    return { promise, cancel }
  }

  /** Shared durable Telegram offsets; memory-only if the profile path is unavailable. */
  private telegramOffsetStore(): TelegramOffsetStore {
    if (!this.offsets) {
      let filePath: string | null
      try {
        filePath = join(getPaths().root, 'channels', 'telegram-offsets.json')
      } catch {
        filePath = null
      }
      this.offsets = new TelegramOffsetStore(filePath)
    }
    return this.offsets
  }

  private startTelegram(channel: ChannelRecord, token: string): void {
    // Defensive: never leave two loops alive for one channel id even if a
    // caller reaches here without going through start()'s stop-first pass.
    this.pollers.get(channel.id)?.abort()
    const controller = new AbortController()
    this.pollers.set(channel.id, controller)
    void this.pollTelegram(channel, token, controller.signal).catch((error: unknown) => {
      console.warn(
        `[channels] Telegram polling stopped unexpectedly for channel ${channel.id}:`,
        error instanceof Error ? error.message : String(error)
      )
    })
  }

  /**
   * A bot token has exactly one update source: while a webhook is registered
   * the API rejects getUpdates (409). Clearing any webhook — without dropping
   * pending updates — keeps long polling authoritative for this channel.
   * Best-effort: failures are swallowed by callers and surface via polling.
   */
  private async deleteTelegramWebhook(token: string, signal?: AbortSignal): Promise<void> {
    const url = new URL(`https://api.telegram.org/bot${token}/deleteWebhook`)
    url.searchParams.set('drop_pending_updates', 'false')
    const fetchSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      : AbortSignal.timeout(15_000)
    const response = await fetch(url, { signal: fetchSignal })
    const json = (await response.json().catch(() => null)) as { ok?: boolean } | null
    if (!response.ok || !json?.ok) throw new Error('Telegram deleteWebhook was not acknowledged.')
  }

  private async pollTelegram(
    channel: ChannelRecord,
    token: string,
    signal: AbortSignal
  ): Promise<void> {
    const offsets = this.telegramOffsetStore()
    const fingerprint = telegramTokenFingerprint(token)
    await offsets.load()
    // Resume from the last confirmed offset for this exact bot token: a
    // restart must not replay (and re-answer) already-handled updates.
    let offset = offsets.offsetFor(channel.id, fingerprint)
    let failures = 0
    try {
      await this.deleteTelegramWebhook(token, signal).catch(() => undefined)
      while (!signal.aborted) {
        try {
          const url = new URL(`https://api.telegram.org/bot${token}/getUpdates`)
          url.searchParams.set('timeout', String(TELEGRAM_LONG_POLL_TIMEOUT_SECONDS))
          url.searchParams.set('offset', String(offset))
          url.searchParams.set('allowed_updates', '["message"]')
          // The 25s server hold needs headroom, but a stalled connection must
          // still be recycled instead of pinning this poller forever.
          const response = await fetch(url, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)])
          })
          const json = (await response.json().catch(() => null)) as {
            ok?: boolean
            description?: string
            error_code?: number
            parameters?: { retry_after?: number }
            result?: Array<{
              update_id: number
              message?: {
                message_id?: number
                text?: string
                chat?: { id?: number; type?: string }
                from?: { id?: number; is_bot?: boolean; username?: string }
              }
            }>
          } | null
          if (!json?.ok) {
            const failure = classifyTelegramPollFailure({
              status: response.status,
              errorCode: json?.error_code,
              description: json?.description,
              retryAfterSeconds: json?.parameters?.retry_after
            })
            throw new TelegramPollError(
              json?.description || `Telegram returned ${response.status}.`,
              failure
            )
          }
          failures = 0
          for (const update of json.result ?? []) {
            if (signal.aborted) break
            const message = update.message
            const text = message?.text?.trim()
            const chatId = message?.chat?.id
            let reply: TelegramReply | null = null
            if (text && chatId !== undefined && !message?.from?.is_bot) {
              const chatType =
                message?.chat?.type === 'group' || message?.chat?.type === 'supergroup'
                  ? 'group'
                  : message?.chat?.type === 'channel'
                    ? 'channel'
                    : chatId < 0
                      ? 'group'
                      : 'direct'
              // Authorization is the router's job: unknown chats get a pairing
              // request instead of being silently dropped. Awaited on purpose:
              // the offset below is only confirmed after handling succeeds,
              // so a failure leaves the update for redelivery.
              reply = await this.handleTelegram(
                channel.id,
                normalizeChannelEnvelope({
                  channelId: channel.id,
                  channelKind: 'telegram',
                  accountId: channel.id,
                  chatId: String(chatId),
                  chatType,
                  senderId: String(message?.from?.id ?? chatId),
                  messageId: String(message?.message_id ?? update.update_id),
                  text,
                  receivedAt: nowIso()
                })
              )
            }
            /* Confirm and PERSIST the offset before the reply is sent. The
               reply is the side effect a replay would duplicate; once the
               offset is durable a crash during or after the send can never
               re-answer the same update. If handling above threw, this line
               is never reached and Telegram redelivers (at-least-once). */
            offset = nextTelegramOffset(offset, update.update_id)
            await offsets.advance(channel.id, fingerprint, offset)
            if (reply !== null) {
              try {
                await this.sendTelegram(channel.id, token, reply.chatId, reply.text, {
                  requireAuthorized: reply.requireAuthorized
                })
              } catch (error) {
                // The update is confirmed: a failed send is reported on the
                // channel, not retried by replaying the whole turn.
                const detail = truncate(
                  scrubChannelToken(error instanceof Error ? error.message : String(error), token),
                  300
                )
                const stored = store.getChannel(channel.id)
                if (stored && stored.error !== detail) {
                  await store.updateChannel(channel.id, { error: detail })
                }
              }
            }
          }
          const stored = store.getChannel(channel.id)
          if (stored?.error) await store.updateChannel(channel.id, { error: undefined })
        } catch (error) {
          if (signal.aborted) return
          const failure: TelegramPollFailure =
            error instanceof TelegramPollError ? error.failure : { kind: 'transient' }
          // The token rides in this API's URLs; never let it reach the
          // persisted channel error (and therefore any settings surface).
          const message = truncate(
            scrubChannelToken(error instanceof Error ? error.message : String(error), token),
            300
          )
          if (failure.kind === 'fatal') {
            // The API rejected the token itself. Stop polling this channel
            // instead of retrying a revoked/invalid token once a minute.
            await store.updateChannel(channel.id, {
              error:
                'Telegram rejected this bot token (unauthorized). Re-add a valid token from BotFather to restart polling.'
            })
            return
          }
          if (failure.kind === 'conflict') {
            // 409: a webhook (or another live poller) owns this token. Clear
            // any webhook, then wait out the conflict backoff below.
            await this.deleteTelegramWebhook(token, signal).catch(() => undefined)
            if (signal.aborted) return
          }
          const stored = store.getChannel(channel.id)
          if (stored && stored.error !== message) {
            await store.updateChannel(channel.id, { error: message })
          }
          await sleep(telegramPollBackoffMs(failures, failure), signal)
          failures += 1
        }
      }
    } finally {
      if (this.pollers.get(channel.id)?.signal === signal) this.pollers.delete(channel.id)
    }
  }

  /**
   * The handling half of a Telegram update: admits the envelope through the
   * channel session router and decides the one outbound reply it owes (if
   * any). The caller persists the offset and only then sends - a reply is
   * the side effect a replay would duplicate.
   */
  private async handleTelegram(
    channelId: string,
    envelope: ChannelInboundEnvelope
  ): Promise<TelegramReply | null> {
    const chatId = Number(envelope.chatId)
    if (!Number.isFinite(chatId)) return null
    const result = await this.sessions.admit({
      envelope,
      policy: TELEGRAM_POLICY,
      timeoutMs: TELEGRAM_TIMEOUT
    })

    if (result.status === 'pairing-required') {
      // Only a freshly issued code is sent; while one is pending the sender
      // stays quiet instead of receiving a code on every retry.
      if (result.pairing?.status === 'issued' && result.pairing.code) {
        return {
          chatId,
          requireAuthorized: false,
          text: `This chat is not paired with SelfImpulse yet. Ask the owner to approve pairing code ${result.pairing.code}. It expires shortly.`
        }
      }
      return null
    }
    if (
      result.status === 'duplicate' ||
      result.status === 'queue-full' ||
      result.status === 'refused'
    ) {
      return null
    }

    let reply: string | null
    if (result.status === 'delivered') {
      reply = result.reply ?? null
    } else if (result.status === 'pending') {
      reply =
        'The task is still running. Open SelfImpulse to follow it; I will not send a partial answer here.'
    } else {
      reply = `SelfImpulse could not complete that: ${result.detail ?? 'unknown error'}`
      const channel = store.getChannel(channelId)
      if (channel) {
        await store.updateChannel(channelId, {
          error: truncate(result.detail ?? 'Channel turn failed', 300)
        })
      }
    }
    if (reply === null) return null
    const protectedReply = replyForChannel(reply)
    if (protectedReply === null) return null
    return { chatId, text: protectedReply }
  }

  private async sendTelegram(
    channelId: string,
    token: string,
    chatId: number,
    text: string,
    options: { requireAuthorized?: boolean } = {}
  ): Promise<void> {
    const channel = store.listChannels().find((item) => item.id === channelId)
    if (!channel || !channel.enabled) return
    if (
      options.requireAuthorized !== false &&
      !telegramChatAuthorized(channel.allowedChatIds, chatId)
    ) {
      return
    }
    const protectedReply = protectChannelReply(text, store.getGovernanceSettings().dlp)
    const approvedText =
      protectedReply.text ?? 'SelfImpulse blocked this response under the enterprise DLP policy.'
    const chunks = approvedText.match(/[\s\S]{1,3900}/g) ?? [approvedText]
    for (const chunk of chunks) {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: chunk }),
        signal: AbortSignal.timeout(20000)
      })
      if (!response.ok) throw new Error(`Telegram send failed (${response.status}).`)
    }
  }

  async broadcastNotification(
    title: string,
    body: string
  ): Promise<{ sent: number; errors: string[] }> {
    const channels = store.listChannels().filter((c) => c.enabled)
    let sent = 0
    const errors: string[] = []
    const messageText = `[${title}]\n${body}`

    for (const channel of channels) {
      try {
        if (channel.kind === 'telegram') {
          const token = store.getChannelToken(channel.id)
          if (token && channel.allowedChatIds) {
            for (const rawId of channel.allowedChatIds) {
              const numericId = Number(rawId)
              if (!Number.isNaN(numericId)) {
                await this.sendTelegram(channel.id, token, numericId, messageText)
                sent++
              }
            }
          }
        }
      } catch (err) {
        errors.push(`Channel ${channel.name || channel.id} error: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return { sent, errors }
  }
}

export const channelService = new ChannelService()
