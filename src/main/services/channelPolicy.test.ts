import { createHmac } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  TelegramOffsetStore,
  buildWhatsAppTextMessage,
  classifyTelegramPollFailure,
  isPlausibleTelegramBotToken,
  joinWhatsAppSecret,
  nextTelegramOffset,
  parseWhatsAppInbound,
  protectChannelReply,
  scrubChannelToken,
  splitWhatsAppSecret,
  telegramChatAuthorized,
  telegramPollBackoffMs,
  telegramTokenFingerprint,
  whatsappSignatureValid,
  whatsappVerifyChallenge
} from './channelPolicy'

describe('Telegram channel policy', () => {
  it('denies every chat by default and permits only exact configured IDs', () => {
    expect(telegramChatAuthorized([], 42)).toBe(false)
    expect(telegramChatAuthorized(['42', '-100123'], 42)).toBe(true)
    expect(telegramChatAuthorized(['42', '-100123'], -100123)).toBe(true)
    expect(telegramChatAuthorized(['42'], 43)).toBe(false)
  })

  it('redacts or blocks outgoing secrets according to enterprise DLP', () => {
    const reply = 'Contact person@example.com'
    expect(protectChannelReply(reply, { mode: 'redact', categories: ['email'] })).toEqual({
      text: 'Contact [redacted:email]',
      blocked: false,
      findings: 1
    })
    expect(protectChannelReply(reply, { mode: 'block', categories: ['email'] })).toEqual({
      text: null,
      blocked: true,
      findings: 1
    })
    expect(protectChannelReply(reply, { mode: 'off', categories: ['email'] }).text).toBe(reply)
  })
})

describe('Telegram long-poll policy', () => {
  it('accepts BotFather-shaped tokens and rejects paste mistakes', () => {
    expect(isPlausibleTelegramBotToken('110201543:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw')).toBe(true)
    expect(isPlausibleTelegramBotToken(' 110201543:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw ')).toBe(true)
    expect(isPlausibleTelegramBotToken('tg-secret')).toBe(false)
    expect(isPlausibleTelegramBotToken('110201543:')).toBe(false)
    expect(isPlausibleTelegramBotToken(':AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw')).toBe(false)
    expect(isPlausibleTelegramBotToken('110201543:AAH dqTcvCH1vGWJxfSeofSAs0K5PALDsaw')).toBe(false)
    expect(isPlausibleTelegramBotToken('https://t.me/MyBot')).toBe(false)
    expect(isPlausibleTelegramBotToken(undefined)).toBe(false)
    expect(isPlausibleTelegramBotToken(12345)).toBe(false)
  })

  it('fingerprints tokens stably without containing the token, and scrubs it from text', () => {
    const token = '110201543:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'
    const fingerprint = telegramTokenFingerprint(token)
    expect(fingerprint).toBe(telegramTokenFingerprint(token))
    expect(fingerprint).not.toContain(token)
    expect(fingerprint).not.toBe(telegramTokenFingerprint('110201543:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsax'))
    const scrubbed = scrubChannelToken(`fetch failed for bot${token}/getUpdates (${token})`, token)
    expect(scrubbed).not.toContain(token)
    expect(scrubChannelToken('unchanged', undefined)).toBe('unchanged')
  })

  it('advances offsets monotonically and ignores non-finite ids', () => {
    expect(nextTelegramOffset(0, 41)).toBe(42)
    expect(nextTelegramOffset(42, 41)).toBe(42)
    expect(nextTelegramOffset(7, Number.NaN)).toBe(7)
    expect(nextTelegramOffset(7, Number.POSITIVE_INFINITY)).toBe(7)
  })

  it('classifies poll failures: fatal token, conflict, rate limit, transient', () => {
    expect(classifyTelegramPollFailure({ status: 401 }).kind).toBe('fatal')
    expect(classifyTelegramPollFailure({ errorCode: 404 }).kind).toBe('fatal')
    expect(classifyTelegramPollFailure({ description: 'Unauthorized' }).kind).toBe('fatal')
    expect(classifyTelegramPollFailure({ status: 409 }).kind).toBe('conflict')
    expect(classifyTelegramPollFailure({ status: 429, retryAfterSeconds: 17 })).toEqual({
      kind: 'rate-limited',
      retryAfterMs: 17_000
    })
    expect(classifyTelegramPollFailure({ status: 429 }).kind).toBe('rate-limited')
    expect(classifyTelegramPollFailure({ status: 502 }).kind).toBe('transient')
    expect(classifyTelegramPollFailure({}).kind).toBe('transient')
  })

  it('backs off exponentially with a cap, a conflict floor, and retry_after honouring', () => {
    expect(telegramPollBackoffMs(0)).toBe(2000)
    expect(telegramPollBackoffMs(1)).toBe(4000)
    expect(telegramPollBackoffMs(2)).toBe(8000)
    expect(telegramPollBackoffMs(20)).toBe(60_000)
    expect(telegramPollBackoffMs(0, { kind: 'conflict' })).toBe(15_000)
    expect(telegramPollBackoffMs(6, { kind: 'conflict' })).toBe(60_000)
    expect(telegramPollBackoffMs(0, { kind: 'rate-limited', retryAfterMs: 17_000 })).toBe(17_000)
    expect(telegramPollBackoffMs(0, { kind: 'rate-limited', retryAfterMs: 999_999 })).toBe(300_000)
    expect(telegramPollBackoffMs(0, { kind: 'rate-limited', retryAfterMs: 5 })).toBe(1000)
  })
})

describe('TelegramOffsetStore', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function tempFile(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'si-tg-offsets-'))
    tempDirs.push(dir)
    return join(dir, 'nested', 'telegram-offsets.json')
  }

  it('persists confirmed offsets across instances and never moves backwards', async () => {
    const file = await tempFile()
    const first = new TelegramOffsetStore(file)
    const fingerprint = telegramTokenFingerprint('bot-a-token')
    await first.load()
    expect(first.offsetFor('chan-1', fingerprint)).toBe(0)
    await expect(first.advance('chan-1', fingerprint, 101)).resolves.toBe(101)
    await expect(first.advance('chan-1', fingerprint, 50)).resolves.toBe(101)

    const reopened = new TelegramOffsetStore(file)
    // Concurrent callers share one disk read; none observes an empty map.
    await Promise.all([reopened.load(), reopened.load(), reopened.load()])
    expect(reopened.offsetFor('chan-1', fingerprint)).toBe(101)
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as {
      offsets: Record<string, { offset: number; tokenFingerprint: string }>
    }
    expect(onDisk.offsets['chan-1']).toEqual({ offset: 101, tokenFingerprint: fingerprint })
    expect(JSON.stringify(onDisk)).not.toContain('bot-a-token')
  })

  it('resets to 0 when the bot token rotated (update ids are per-bot)', async () => {
    const file = await tempFile()
    const store = new TelegramOffsetStore(file)
    await store.advance('chan-1', telegramTokenFingerprint('old-token'), 900)
    expect(store.offsetFor('chan-1', telegramTokenFingerprint('new-token'))).toBe(0)
    await store.advance('chan-1', telegramTokenFingerprint('new-token'), 3)
    expect(store.offsetFor('chan-1', telegramTokenFingerprint('new-token'))).toBe(3)
  })

  it('forgets removed channels and tolerates a missing/corrupt file', async () => {
    const file = await tempFile()
    const store = new TelegramOffsetStore(file)
    const fingerprint = telegramTokenFingerprint('bot-a-token')
    await store.load()
    await store.advance('chan-1', fingerprint, 10)
    await store.forget('chan-1')
    expect(store.offsetFor('chan-1', fingerprint)).toBe(0)

    const corrupt = new TelegramOffsetStore(file)
    await corrupt.load()
    expect(corrupt.offsetFor('chan-1', fingerprint)).toBe(0)
  })

  it('works memory-only when no file path is configured', async () => {
    const store = new TelegramOffsetStore(null)
    const fingerprint = telegramTokenFingerprint('bot-a-token')
    await store.advance('chan-1', fingerprint, 5)
    expect(store.offsetFor('chan-1', fingerprint)).toBe(5)
    await expect(store.load()).resolves.toBeUndefined()
  })

  it('reports a persistence failure, keeps the in-memory offset, and heals on the next write', async () => {
    const file = await tempFile()
    const fingerprint = telegramTokenFingerprint('bot-a-token')
    // The parent exists but the target path is a DIRECTORY: the rename fails.
    const { mkdir } = await import('node:fs/promises')
    await mkdir(file, { recursive: true })
    const store = new TelegramOffsetStore(file)
    // The caller still gets its offset: delivery is not blocked by a disk error.
    await expect(store.advance('chan-1', fingerprint, 10)).resolves.toBe(10)
    expect(store.offsetFor('chan-1', fingerprint)).toBe(10)
    expect(store.persistError()).not.toBeNull()

    // Once the path is writable again the next advance rewrites the whole file.
    const { rm } = await import('node:fs/promises')
    await rm(file, { recursive: true, force: true })
    await expect(store.advance('chan-1', fingerprint, 11)).resolves.toBe(11)
    expect(store.persistError()).toBeNull()
    const reopened = new TelegramOffsetStore(file)
    await reopened.load()
    expect(reopened.offsetFor('chan-1', fingerprint)).toBe(11)
  })
})

describe('WhatsApp Cloud API transport', () => {
  const appSecret = 'test-app-secret'
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] })

  function signatureFor(raw: string, secret = appSecret): string {
    return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
  }

  it('verifies HMAC signatures over the raw body and rejects tampering', () => {
    expect(whatsappSignatureValid(body, signatureFor(body), appSecret)).toBe(true)
    expect(whatsappSignatureValid(`${body} `, signatureFor(body), appSecret)).toBe(false)
    expect(whatsappSignatureValid(body, signatureFor(body, 'wrong-secret'), appSecret)).toBe(false)
    expect(whatsappSignatureValid(body, undefined, appSecret)).toBe(false)
    expect(whatsappSignatureValid(body, 'sha256=nothex', appSecret)).toBe(false)
    expect(whatsappSignatureValid(body, signatureFor(body), '')).toBe(false)
  })

  it('answers the subscribe handshake only on an exact verify-token match', () => {
    expect(
      whatsappVerifyChallenge(
        { mode: 'subscribe', token: 'verify-me', challenge: 'CHALLENGE-1' },
        'verify-me'
      )
    ).toBe('CHALLENGE-1')
    expect(
      whatsappVerifyChallenge(
        { mode: 'subscribe', token: 'wrong', challenge: 'CHALLENGE-1' },
        'verify-me'
      )
    ).toBeNull()
    expect(
      whatsappVerifyChallenge({ mode: 'unsubscribe', token: 'verify-me', challenge: 'C' }, 'verify-me')
    ).toBeNull()
    expect(whatsappVerifyChallenge({ mode: 'subscribe', token: 'verify-me', challenge: 'C' }, '')).toBeNull()
  })

  it('normalizes inbound text messages and ignores statuses and non-text', () => {
    const parsed = parseWhatsAppInbound({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [
                  {
                    from: '15551234567',
                    id: 'wamid.1',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: '  hello there  ' }
                  },
                  { from: '15551234567', id: 'wamid.2', type: 'image', image: { id: 'x' } }
                ],
                statuses: [{ id: 'wamid.0', status: 'read' }]
              }
            }
          ]
        }
      ]
    })
    expect(parsed).toEqual([
      { from: '15551234567', text: 'hello there', messageId: 'wamid.1', timestamp: '1700000000' }
    ])
    expect(parseWhatsAppInbound(null)).toEqual([])
    expect(parseWhatsAppInbound({})).toEqual([])
  })

  it('joins and splits the sealed two-credential secret', () => {
    const sealed = joinWhatsAppSecret(' app-secret ', ' access-token ')
    expect(sealed).toBe('app-secret\naccess-token')
    expect(splitWhatsAppSecret(sealed)).toEqual({ appSecret: 'app-secret', accessToken: 'access-token' })
    expect(splitWhatsAppSecret('only-access')).toEqual({ appSecret: '', accessToken: 'only-access' })
    expect(splitWhatsAppSecret(undefined)).toEqual({ appSecret: '', accessToken: '' })
  })

  it('builds the outbound text message shape', () => {
    expect(buildWhatsAppTextMessage('15551234567', 'hi')).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15551234567',
      type: 'text',
      text: { body: 'hi' }
    })
  })
})
