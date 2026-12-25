import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const host = {
    mode: {
      getActiveVault: vi.fn((): 'personal' | 'work' => 'personal'),
      isDomainAllowed: vi.fn((_vault: string, _host: string) => true),
    },
    egress: {
      evaluate: vi.fn((_verb: string, _url: string, _taints: string[]) => ({ allowed: true }) as { allowed: boolean; reason?: string }),
    },
    ledger: { append: vi.fn() },
    surrogates: { redeemAtBoundary: vi.fn(() => 'real-secret') },
  }
  return { host }
})

vi.mock('./hostOs', () => ({ getHostOs: () => mocks.host }))

import { guardedFetch } from './egressHttp'

describe('guardedFetch address-level egress', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('refuses a private address before any request is sent', async () => {
    await expect(guardedFetch('http://10.0.0.5/mcp')).rejects.toThrow(/egress refused/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a loopback address before any request is sent', async () => {
    await expect(guardedFetch('http://127.0.0.1:8080/mcp')).rejects.toThrow(/egress refused/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses the cloud metadata address', async () => {
    await expect(guardedFetch('http://169.254.169.254/latest/meta-data')).rejects.toThrow(/egress refused/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a redirect instead of fetching the next hop', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } })
    )

    await expect(guardedFetch('http://93.184.216.34/mcp')).rejects.toThrow(/redirect/i)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://93.184.216.34/mcp')
  })

  it('keeps the vault domain decision in front of the address check', async () => {
    mocks.host.mode.isDomainAllowed.mockReturnValueOnce(false)

    await expect(guardedFetch('http://93.184.216.34/mcp')).rejects.toThrow(/vault policy/)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.host.ledger.append).toHaveBeenCalled()
  })

  it('keeps the zero-trust egress decision in front of the address check', async () => {
    mocks.host.egress.evaluate.mockReturnValueOnce({ allowed: false, reason: 'deny-by-default' })

    await expect(guardedFetch('http://93.184.216.34/mcp')).rejects.toThrow(/Zero-Trust egress blocked/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('allows a public address and redeems surrogate headers at the boundary', async () => {
    const token = `SURROGATE_${'a'.repeat(32)}`

    const res = await guardedFetch('http://93.184.216.34/mcp', {
      headers: { authorization: `Bearer ${token}` },
    })

    expect(res.status).toBe(200)
    const sent = fetchMock.mock.calls[0][1] as RequestInit
    expect(new Headers(sent.headers).get('authorization')).toBe('Bearer real-secret')
  })
})
