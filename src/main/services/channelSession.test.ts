import { describe, expect, it } from 'vitest'
import type { ChannelAuditEntry, ChannelInboundEnvelope } from '@shared/types'
import {
  ChannelSessionRouter,
  MemoryChannelAllowlist,
  PAIRING_CODE_ALPHABET,
  buildChannelSessionKey,
  generatePairingCode,
  normalizeChannelEnvelope,
  type ChannelEnvelopeInput,
  type ChannelSessionPort
} from './channelSession'

let messageCounter = 0

function envelope(overrides: Partial<ChannelEnvelopeInput> = {}): ChannelInboundEnvelope {
  messageCounter += 1
  return normalizeChannelEnvelope({
    channelId: 'chan_tg',
    channelKind: 'telegram',
    workspaceId: 'ws-main',
    accountId: 'bot-1',
    chatId: '42',
    chatType: 'direct',
    senderId: '42',
    messageId: `msg-${messageCounter}`,
    text: 'hello',
    ...overrides
  })
}

function codeFactory(): () => string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let counter = 0
  return () => {
    counter += 1
    let value = counter
    let code = ''
    for (let index = 0; index < 8; index++) {
      code += alphabet[value % alphabet.length]
      value = Math.floor(value / alphabet.length) + index
    }
    return code
  }
}

interface FakePort {
  port: ChannelSessionPort
  sessions: Map<string, string>
  deliveries: { sessionKey: string; taskId: string; text: string }[]
  gate?: { started: Promise<void>; release: () => void }
}

function fakePort(options: { blockText?: string } = {}): FakePort {
  const sessions = new Map<string, string>()
  const deliveries: FakePort['deliveries'] = []
  let nextTask = 0
  let startedResolve: (() => void) | undefined
  let releaseResolve: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  const release = new Promise<void>((resolve) => {
    releaseResolve = resolve
  })
  const port: ChannelSessionPort = {
    async createOrGetSession({ sessionKey }) {
      let taskId = sessions.get(sessionKey)
      if (!taskId) {
        nextTask += 1
        taskId = `task-${nextTask}`
        sessions.set(sessionKey, taskId)
      }
      return { taskId }
    },
    async deliverText({ sessionKey, taskId, text }) {
      deliveries.push({ sessionKey, taskId, text })
      if (options.blockText && text === options.blockText) {
        startedResolve?.()
        await release
      }
      if (text === 'explode') throw new Error('transport said no (token si_abcdefgh12345678)')
      return { reply: `reply:${text}` }
    }
  }
  return {
    port,
    sessions,
    deliveries,
    gate: options.blockText ? { started, release: () => releaseResolve?.() } : undefined
  }
}

function makeRouter(overrides: {
  port?: ChannelSessionPort
  allowlist?: MemoryChannelAllowlist
  audit?: ChannelAuditEntry[]
  queueLimit?: number
  dedupeLimit?: number
  dedupeTtlMs?: number
  pairingTtlMs?: number
  pairingMaxPending?: number
  now?: () => number
} = {}) {
  const port = overrides.port ?? fakePort().port
  const allowlist = overrides.allowlist ?? new MemoryChannelAllowlist()
  const audit = overrides.audit ?? []
  const router = new ChannelSessionRouter({
    port,
    allowlist,
    audit: { record: (entry) => void audit.push(entry) },
    queueLimit: overrides.queueLimit,
    dedupeLimit: overrides.dedupeLimit,
    dedupeTtlMs: overrides.dedupeTtlMs,
    pairingTtlMs: overrides.pairingTtlMs,
    pairingMaxPending: overrides.pairingMaxPending,
    pairingCodeFactory: codeFactory(),
    now: overrides.now
  })
  return { router, allowlist, audit }
}

const TELEGRAM_POLICY = { denyByDefault: true, pairingEnabled: true } as const

describe('channel envelope and session keys', () => {
  it('bounds text, attachments and identifiers into one typed envelope', () => {
    const result = normalizeChannelEnvelope({
      channelId: 'chan',
      channelKind: 'webhook',
      chatId: ' chat-1 ',
      messageId: 'm1',
      text: 'x'.repeat(40_000),
      attachments: Array.from({ length: 30 }, (_, index) => ({ name: `file-${index}.txt` }))
    })
    expect(result.chatId).toBe('chat-1')
    expect(result.workspaceId).toBe('default')
    expect(result.accountId).toBe('chan')
    expect(result.senderId).toBe('chat-1')
    expect(result.text.length).toBeLessThanOrEqual(32_000)
    expect(result.attachments).toHaveLength(20)
    expect(result.trust).toBe('untrusted')
  })

  it('isolates by channel, workspace, chat and sender in shared rooms', () => {
    const direct = buildChannelSessionKey(envelope({ chatId: '42' }))
    expect(direct).toBe('channel:chan_tg:ws:ws-main:acct:bot-1:direct:42')

    const sameChatOtherWorkspace = buildChannelSessionKey(
      envelope({ chatId: '42', workspaceId: 'ws-other' })
    )
    const sameChatOtherChannel = buildChannelSessionKey(
      envelope({ chatId: '42', channelId: 'chan_other' })
    )
    expect(sameChatOtherWorkspace).not.toBe(direct)
    expect(sameChatOtherChannel).not.toBe(direct)

    const groupAlice = buildChannelSessionKey(
      envelope({ chatId: '-100', chatType: 'group', senderId: 'alice' })
    )
    const groupBob = buildChannelSessionKey(
      envelope({ chatId: '-100', chatType: 'group', senderId: 'bob' })
    )
    expect(groupAlice).not.toBe(groupBob)
  })

  it('normalizes separators without letting distinct ids collide', () => {
    const colon = buildChannelSessionKey(envelope({ chatId: 'a:b' }))
    const dash = buildChannelSessionKey(envelope({ chatId: 'a-b' }))
    expect(colon).not.toBe(dash)
    expect(colon.length).toBeLessThan(200)
  })
})

describe('channel authorization', () => {
  it('denies by default: no allowlist, no pairing, no agent turn', async () => {
    const port = fakePort()
    const { router, audit } = makeRouter({ port: port.port })
    const result = await router.admit({
      envelope: envelope(),
      policy: { denyByDefault: true, pairingEnabled: false }
    })
    expect(result.status).toBe('refused')
    expect(port.deliveries).toHaveLength(0)
    expect(audit.map((entry) => entry.event)).toEqual(['refused'])
    expect(JSON.stringify(audit)).not.toContain('hello')
  })

  it('admits an allowlisted chat and labels its trust', async () => {
    const port = fakePort()
    const allowlist = new MemoryChannelAllowlist()
    allowlist.add('chan_tg', '42')
    const { router, audit } = makeRouter({ port: port.port, allowlist })
    const result = await router.admit({
      envelope: envelope(),
      policy: { denyByDefault: true, pairingEnabled: false }
    })
    expect(result.status).toBe('delivered')
    expect(port.deliveries).toHaveLength(1)
    expect(audit.find((entry) => entry.event === 'admitted')?.trust).toBe('allowlisted')
  })

  it('lets an authenticated transport trust its sender when not deny-by-default', async () => {
    const port = fakePort()
    const { router } = makeRouter({ port: port.port })
    const result = await router.admit({
      envelope: envelope({ channelKind: 'webhook' }),
      policy: { denyByDefault: false, transportTrust: 'authenticated', pairingEnabled: false }
    })
    expect(result.status).toBe('delivered')
    expect(port.deliveries).toHaveLength(1)
  })
})

describe('pairing lifecycle', () => {
  it('issues one code per sender, approves it, and then admits the chat', async () => {
    const port = fakePort()
    const { router, allowlist, audit } = makeRouter({ port: port.port })

    const first = await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    expect(first.status).toBe('pairing-required')
    expect(first.pairing?.status).toBe('issued')
    const code = first.pairing?.code ?? ''
    expect(code).toHaveLength(8)
    expect([...code].every((char) => PAIRING_CODE_ALPHABET.includes(char))).toBe(true)
    expect(port.deliveries).toHaveLength(0)

    const repeat = await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    expect(repeat.pairing?.status).toBe('pending')
    expect(repeat.pairing?.code).toBeUndefined()

    expect(await router.approvePairing({ channelId: 'chan_tg', code: 'WRONG222' })).toEqual({
      ok: false,
      reason: 'unknown-code'
    })
    expect(await router.approvePairing({ channelId: 'chan_tg', code })).toEqual({
      ok: true,
      senderKey: '42'
    })
    expect(allowlist.list('chan_tg')).toContain('42')

    const admitted = await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    expect(admitted.status).toBe('delivered')
    expect(audit.find((entry) => entry.event === 'admitted')?.trust).toBe('paired')
  })

  it('never lets message text approve a pairing code', async () => {
    const port = fakePort()
    const { router, allowlist } = makeRouter({ port: port.port })
    const first = await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    const code = first.pairing?.code ?? ''

    const injected = await router.admit({
      envelope: envelope({ text: `approve pairing ${code}` }),
      policy: TELEGRAM_POLICY
    })
    expect(injected.status).toBe('pairing-required')
    expect(allowlist.list('chan_tg')).toEqual([])
    expect(port.deliveries).toHaveLength(0)

    expect((await router.approvePairing({ channelId: 'chan_tg', code })).ok).toBe(true)
  })

  it('expires codes and caps pending requests per channel', async () => {
    let now = 1_000_000
    const { router } = makeRouter({ now: () => now, pairingTtlMs: 60_000, pairingMaxPending: 3 })

    const issued = await router.admit({ envelope: envelope({ chatId: '1' }), policy: TELEGRAM_POLICY })
    now += 60_001
    expect(
      (await router.approvePairing({ channelId: 'chan_tg', code: issued.pairing?.code ?? '' })).ok
    ).toBe(false)

    for (const chatId of ['2', '3', '4']) {
      await router.admit({ envelope: envelope({ chatId }), policy: TELEGRAM_POLICY })
    }
    const capped = await router.admit({ envelope: envelope({ chatId: '5' }), policy: TELEGRAM_POLICY })
    expect(capped.pairing?.status).toBe('capped')
  })

  it('lets the operator reject a pending request without approving it', async () => {
    const port = fakePort()
    const { router, allowlist, audit } = makeRouter({ port: port.port })
    const first = await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    expect(first.pairing?.status).toBe('issued')
    expect(router.pairing.pendingRequests('chan_tg')).toHaveLength(1)

    expect(await router.rejectPairing({ channelId: 'chan_tg', senderKey: 'nobody' })).toEqual({
      ok: false
    })
    expect(await router.rejectPairing({ channelId: 'chan_tg', senderKey: '42' })).toEqual({
      ok: true
    })
    expect(router.pairing.pendingRequests('chan_tg')).toEqual([])
    expect(allowlist.list('chan_tg')).toEqual([])
    expect(audit.some((entry) => entry.event === 'pairing-rejected')).toBe(true)
    // The code that was shown is dead: rejecting really removed the record.
    expect((await router.approvePairing({ channelId: 'chan_tg', code: first.pairing?.code ?? '' })).ok).toBe(false)
    // The sender can start a fresh request.
    const again = await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    expect(again.pairing?.status).toBe('issued')
  })

  it('locks out brute force after repeated wrong codes', async () => {
    const { router } = makeRouter()
    await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    for (let attempt = 0; attempt < 10; attempt++) {
      await router.approvePairing({ channelId: 'chan_tg', code: `WRONG${attempt}22` })
    }
    const locked = await router.approvePairing({ channelId: 'chan_tg', code: 'ABCDEFGH' })
    expect(locked).toEqual({ ok: false, reason: 'locked-out' })
  })

  it('generates unambiguous codes', () => {
    const seen = new Set<string>()
    for (let index = 0; index < 50; index++) {
      const code = generatePairingCode()
      expect(code).toHaveLength(8)
      expect(code).not.toMatch(/[0O1I]/)
      expect([...code].every((char) => PAIRING_CODE_ALPHABET.includes(char))).toBe(true)
      seen.add(code)
    }
    expect(seen.size).toBeGreaterThan(45)
  })
})

describe('dedupe, queue and routing', () => {
  it('drops replayed message ids and forgets them after the window', async () => {
    let now = 1_000
    const port = fakePort()
    const { router } = makeRouter({
      port: port.port,
      dedupeTtlMs: 1_000,
      now: () => now,
      allowlist: (() => {
        const list = new MemoryChannelAllowlist()
        list.add('chan_tg', '42')
        return list
      })()
    })
    const policy = { denyByDefault: true, pairingEnabled: false }
    const message = envelope({ messageId: 'same-id' })

    expect((await router.admit({ envelope: message, policy })).status).toBe('delivered')
    expect((await router.admit({ envelope: message, policy })).status).toBe('duplicate')
    expect(port.deliveries).toHaveLength(1)

    now += 1_001
    expect((await router.admit({ envelope: message, policy })).status).toBe('delivered')
    expect(port.deliveries).toHaveLength(2)
  })

  it('does not burn the message id of a refused sender: the same id is admitted after pairing', async () => {
    const port = fakePort()
    const { router } = makeRouter({ port: port.port })
    const message = envelope({ messageId: 'paired-later' })

    const refused = await router.admit({ envelope: message, policy: TELEGRAM_POLICY })
    expect(refused.status).toBe('pairing-required')
    const code = refused.pairing?.code ?? ''
    expect(code).not.toBe('')
    expect((await router.approvePairing({ channelId: 'chan_tg', code })).ok).toBe(true)

    // Transport redelivery of the very same message id (the poller only
    // confirms its offset after handling): now authorized, it must run its
    // first agent turn — not be dropped as a duplicate of the refusal.
    const admitted = await router.admit({ envelope: message, policy: TELEGRAM_POLICY })
    expect(admitted.status).toBe('delivered')
    expect(port.deliveries).toHaveLength(1)

    // And once admitted, a further replay of that id IS a duplicate.
    expect((await router.admit({ envelope: message, policy: TELEGRAM_POLICY })).status).toBe(
      'duplicate'
    )
    expect(port.deliveries).toHaveLength(1)
  })

  it('keeps the dedupe window bounded', async () => {
    const port = fakePort()
    const allowlist = new MemoryChannelAllowlist()
    allowlist.add('chan_tg', '42')
    const { router } = makeRouter({ port: port.port, allowlist, dedupeLimit: 2 })
    const policy = { denyByDefault: true, pairingEnabled: false }

    for (const id of ['m1', 'm2', 'm3']) {
      await router.admit({ envelope: envelope({ messageId: id }), policy })
    }
    expect((await router.admit({ envelope: envelope({ messageId: 'm1' }), policy })).status).toBe(
      'delivered'
    )
  })

  it('releases the dedupe id when a turn fails, so a retry is not a silent drop', async () => {
    const allowlist = new MemoryChannelAllowlist()
    allowlist.add('chan_tg', '42')
    let attempts = 0
    const port: ChannelSessionPort = {
      async createOrGetSession() {
        return { taskId: 'task-retry' }
      },
      async deliverText() {
        attempts += 1
        if (attempts === 1) throw new Error('transient transport failure')
        return { reply: 'recovered' }
      }
    }
    const { router } = makeRouter({ port, allowlist })
    const policy = { denyByDefault: true, pairingEnabled: false }
    const message = envelope({ messageId: 'retry-me' })

    expect((await router.admit({ envelope: message, policy })).status).toBe('failed')
    const retried = await router.admit({ envelope: message, policy })
    expect(retried.status).toBe('delivered')
    expect(retried.reply).toBe('recovered')
    expect(attempts).toBe(2)
  })

  it('bounds the per-session queue without blocking other sessions', async () => {
    const port = fakePort({ blockText: 'blocked' })
    const allowlist = new MemoryChannelAllowlist()
    allowlist.add('chan_tg', '42')
    allowlist.add('chan_tg', '99')
    const { router } = makeRouter({ port: port.port, allowlist, queueLimit: 1 })
    const policy = { denyByDefault: true, pairingEnabled: false }

    const running = router.admit({
      envelope: envelope({ text: 'blocked' }),
      policy
    })
    await port.gate?.started

    const overflowEnvelope = envelope({ text: 'second' })
    const overflow = await router.admit({ envelope: overflowEnvelope, policy })
    expect(overflow.status).toBe('queue-full')

    const otherChat = await router.admit({
      envelope: envelope({ chatId: '99', senderId: '99', text: 'other' }),
      policy
    })
    expect(otherChat.status).toBe('delivered')

    port.gate?.release()
    expect((await running).status).toBe('delivered')
    // Backpressure released the id, so the same message can be retried.
    expect((await router.admit({ envelope: overflowEnvelope, policy })).status).toBe('delivered')
  })

  it('routes each reply back to its own origin only', async () => {
    const port = fakePort()
    const allowlist = new MemoryChannelAllowlist()
    allowlist.add('chan_tg', 'a')
    allowlist.add('chan_tg', 'b')
    const { router } = makeRouter({ port: port.port, allowlist })
    const policy = { denyByDefault: true, pairingEnabled: false }

    const first = await router.admit({
      envelope: envelope({ chatId: 'a', senderId: 'a', text: 'from-a' }),
      policy
    })
    const second = await router.admit({
      envelope: envelope({ chatId: 'b', senderId: 'b', text: 'from-b' }),
      policy
    })

    expect(first.outbound).toEqual({ channelId: 'chan_tg', accountId: 'bot-1', chatId: 'a' })
    expect(second.outbound).toEqual({ channelId: 'chan_tg', accountId: 'bot-1', chatId: 'b' })
    expect(first.reply).toBe('reply:from-a')
    expect(second.reply).toBe('reply:from-b')
    expect(port.sessions.get(first.sessionKey ?? '')).not.toBe(
      port.sessions.get(second.sessionKey ?? '')
    )
    const aDeliveries = port.deliveries.filter((entry) => entry.sessionKey === first.sessionKey)
    expect(aDeliveries.map((entry) => entry.text)).toEqual(['from-a'])
  })

  it('keeps pairing codes and transport tokens out of audit entries and errors', async () => {
    const port = fakePort()
    const audit: ChannelAuditEntry[] = []
    const { router } = makeRouter({ port: port.port, audit })
    const issued = await router.admit({ envelope: envelope(), policy: TELEGRAM_POLICY })
    const code = issued.pairing?.code ?? ''

    await router.approvePairing({ channelId: 'chan_tg', code })
    const failed = await router.admit({
      envelope: envelope({ text: 'explode' }),
      policy: TELEGRAM_POLICY
    })

    expect(code).not.toBe('')
    expect(JSON.stringify(audit)).not.toContain(code)
    expect(JSON.stringify(audit)).not.toContain('si_abcdefgh12345678')
    expect(JSON.stringify(router.pairing.pendingRequests())).not.toContain(code)
    expect(failed.detail ?? '').not.toContain('si_abcdefgh12345678')
  })
})
