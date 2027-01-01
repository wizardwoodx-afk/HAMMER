import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const kept = vi.hoisted(() => ({ config: {} as Record<string, unknown> }))
vi.mock('../store', () => ({
  store: {
    getConnectorsConfig: () => kept.config,
    saveConnectors: async (next: Record<string, unknown>) => void Object.assign(kept.config, next)
  }
}))

import { connectorsManager, isSignInPage, outgoingFields } from './connectors'

type Reply = Record<string, unknown>
let calls: Array<{ method: string; path: string; body: Reply }>
let answer: (method: string, path: string) => Reply

beforeEach(() => {
  kept.config = { enabled: true, apiKey: 'k', userId: 'selfimpulse-local', toolkits: ['gmail'] }
  connectorsManager.invalidate()
  calls = []
  answer = (_method, path) => {
    if (path.startsWith('/connected_accounts/link')) return { redirect_url: 'https://connect.composio.dev/link/x', connected_account_id: 'ca_1' }
    if (path.startsWith('/connected_accounts')) return { items: [{ id: 'ca_1', status: 'ACTIVE', toolkit: { slug: 'gmail' } }] }
    if (path.startsWith('/auth_configs')) return { items: [{ id: 'ac_1', toolkit: { slug: 'gmail' } }] }
    if (path.startsWith('/tools/execute')) return { successful: true, data: { ok: 1 }, log_id: 'log_9' }
    if (path.startsWith('/tools')) return { items: [
      { slug: 'GMAIL_FETCH_EMAILS', name: 'Fetch emails', description: 'Search mail', toolkit: { slug: 'gmail' }, input_parameters: {}, tags: ['readOnlyHint'] },
      { slug: 'GMAIL_SEND_EMAIL', name: 'Send email', description: 'Send mail', toolkit: { slug: 'gmail' }, input_parameters: {}, tags: [] }
    ] }
    return { items: [{ slug: 'gmail', name: 'Gmail', meta: { description: 'Mail' }, composio_managed_auth_schemes: ['OAUTH2'] }] }
  }
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const path = String(url).replace('https://backend.composio.dev/api/v3.1', '')
    calls.push({ method: init.method ?? 'GET', path, body: init.body ? (JSON.parse(String(init.body)) as Reply) : {} })
    return new Response(JSON.stringify(answer(init.method ?? 'GET', path)), { status: 200, headers: { 'content-type': 'application/json' } })
  })
})
afterEach(() => vi.unstubAllGlobals())

const tool = async (name: string) => {
  const found = (await connectorsManager.getAgentTools()).find((item) => item.name === name)
  if (!found) throw new Error(`no ${name}`)
  return found
}
const ctx = {} as never

describe('what an agent gets', () => {
  it('is three tools, and none without a key', async () => {
    expect((await connectorsManager.getAgentTools()).map((item) => item.name)).toEqual(['apps_find', 'apps_read', 'apps_run'])
    kept.config.apiKey = ''
    expect(await connectorsManager.getAgentTools()).toEqual([])
  })
  it('says which actions only look', async () => {
    const found = await (await tool('apps_find')).execute({ task: 'mail' }, ctx)
    expect(found.content).toContain('GMAIL_FETCH_EMAILS (only looks')
    expect(found.content).toContain('GMAIL_SEND_EMAIL (can change something')
  })
  it('will not send through the tool that never asks', async () => {
    const refused = await (await tool('apps_read')).execute({ action: 'GMAIL_SEND_EMAIL', arguments: {} }, ctx)
    expect(refused.isError).toBe(true)
    expect(calls.some((call) => call.path.startsWith('/tools/execute'))).toBe(false)
  })
  it('asks every time before it acts, showing what goes out', async () => {
    const run = await tool('apps_run')
    expect(run).toMatchObject({ approval: 'always', allowAlways: false, risk: 'high' })
    const review = await run.approvalReview?.({ action: 'GMAIL_SEND_EMAIL', arguments: { body: 'Hi', recipient_email: 'a@b.c' } }, ctx)
    expect(review).toMatchObject({ kind: 'outgoing', action: 'Send email', fields: [{ value: 'a@b.c' }, { value: 'Hi' }] })
    const done = await run.execute({ action: 'GMAIL_SEND_EMAIL', arguments: { body: 'Hi' } }, ctx)
    expect(done.content).toContain('log_9')
    expect(calls.at(-1)?.body).toMatchObject({ connected_account_id: 'ca_1', arguments: { body: 'Hi' } })
  })
  it('passes on the reason an app gives', async () => {
    const before = answer
    answer = (method, path) => (path.startsWith('/tools/execute') ? { successful: false, error: 'Invalid address' } : before(method, path))
    const failed = await (await tool('apps_run')).execute({ action: 'GMAIL_SEND_EMAIL', arguments: {} }, ctx)
    expect(failed).toMatchObject({ isError: true })
    expect(failed.content).toContain('Invalid address')
  })
  it('forgets an app that was switched off', async () => {
    kept.config.toolkits = ['notion']
    const failed = await (await tool('apps_read')).execute({ action: 'GMAIL_FETCH_EMAILS', arguments: {} }, ctx)
    expect(failed.isError).toBe(true)
  })
})

describe('connecting', () => {
  it('asks for a sign-in page under a name of its own', async () => {
    const before = answer
    answer = (method, path) => (path.startsWith('/connected_accounts?') ? { items: [] } : before(method, path))
    const result = await connectorsManager.connect('gmail')
    expect(result.redirectUrl).toBe('https://connect.composio.dev/link/x')
    const link = calls.find((call) => call.path === '/connected_accounts/link')
    expect(link?.body.auth_config_id).toBe('ac_1')
    expect(link?.body.user_id).toMatch(/^selfimpulse-[0-9a-f-]{36}$/)
  })
  it('keeps the old name while connections are filed under it', async () => {
    await connectorsManager.connect('gmail')
    expect(kept.config.userId).toBe('selfimpulse-local')
  })
  it('refuses any other page', async () => {
    const before = answer
    answer = (method, path) => (path.endsWith('/link') ? { redirect_url: 'https://composio.dev.evil.example/' } : before(method, path))
    await expect(connectorsManager.connect('gmail')).rejects.toThrow('sign-in page')
    expect(isSignInPage('http://connect.composio.dev/')).toBe(false)
    expect(isSignInPage('javascript:alert(1)')).toBe(false)
  })
})

describe('what is shown before it goes out', () => {
  it('leaves nothing out and puts who first', () => {
    const rows = outgoingFields({ body: 'Hello', items: [{ name: 'Bolt', qty: 2 }], to: ['a@b.c', 'd@e.f'], note: '' })
    expect(rows[0]).toEqual({ label: 'To', value: 'a@b.c, d@e.f' })
    expect(rows.map((row) => row.value).join('|')).toMatch(/Hello.*Bolt.*2/)
  })
})
