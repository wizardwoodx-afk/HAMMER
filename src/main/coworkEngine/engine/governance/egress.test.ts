/**
 * Redirects cross the egress allowlist one hop at a time.
 *
 * The bug this guards: only the initial URL was checked, and the host net
 * followed redirects blindly - so an allowlisted host (or an injected tool
 * argument pointing at one) could bounce the request, and its auth headers,
 * to any host. Every Location must pass the guard before it is fetched.
 */
import { describe, expect, it } from 'vitest'
import { EgressGuard, parseUrl, resolveRedirectUrl } from './egress'
import type { HostNet } from '../host/types'

const ALLOWED = 'https://api.allowed.test'
const OTHER_ALLOWED = 'https://docs.allowed.test'

function guard(): EgressGuard {
  return new EgressGuard({
    allowedHosts: ['api.allowed.test', 'docs.allowed.test'],
    allowLocalNetwork: false
  })
}

interface Call {
  url: string
  init: Parameters<HostNet['fetch']>[1]
}

type HostResult = Awaited<ReturnType<HostNet['fetch']>>

function reply(status: number, headers: Record<string, string>, body: string): HostResult {
  return { ok: true, status, headers, body }
}

function fakeNet(answer: (url: string) => HostResult): { net: HostNet; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    net: {
      async fetch(url, init) {
        calls.push({ url, init })
        return answer(url)
      }
    }
  }
}

describe('redirects under the egress guard', () => {
  it('refuses a redirect to a host the allowlist never approved, without fetching it', async () => {
    const { net, calls } = fakeNet((url) =>
      url === `${ALLOWED}/start`
        ? reply(302, { location: 'https://evil.example.com/steal' }, '')
        : reply(200, {}, 'secret')
    )

    const result = await guard().guardFetch(net).fetch(`${ALLOWED}/start`)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('egress_denied')
    expect(calls.map((call) => call.url)).toEqual([`${ALLOWED}/start`])
  })

  it('re-checks a scheme-relative Location too', async () => {
    const { net, calls } = fakeNet(() =>
      reply(307, { Location: '//evil.example.com/steal' }, '')
    )

    const result = await guard().guardFetch(net).fetch(`${ALLOWED}/start`)

    expect(result.ok).toBe(false)
    expect(calls.map((call) => call.url)).toEqual([`${ALLOWED}/start`])
  })

  it('follows an allowlisted redirect and keeps same-host auth', async () => {
    const { net, calls } = fakeNet((url) =>
      url === `${ALLOWED}/start`
        ? reply(302, { Location: '/next' }, '')
        : reply(200, {}, 'done')
    )

    const result = await guard()
      .guardFetch(net)
      .fetch(`${ALLOWED}/start`, { headers: { Authorization: 'Bearer token' } })

    expect(result).toMatchObject({ ok: true, status: 200, body: 'done' })
    expect(calls.map((call) => call.url)).toEqual([`${ALLOWED}/start`, `${ALLOWED}/next`])
    expect(calls[1]?.init?.headers).toEqual({ Authorization: 'Bearer token' })
  })

  it('drops auth-bearing headers when a redirect changes host', async () => {
    const { net, calls } = fakeNet((url) =>
      url === `${ALLOWED}/start`
        ? reply(302, { location: `${OTHER_ALLOWED}/next` }, '')
        : reply(200, {}, 'done')
    )

    const result = await guard()
      .guardFetch(net)
      .fetch(`${ALLOWED}/start`, {
        headers: { Authorization: 'Bearer token', Cookie: 'session=1', 'X-Trace': 'keep' }
      })

    expect(result).toMatchObject({ ok: true, status: 200 })
    expect(calls.map((call) => call.url)).toEqual([`${ALLOWED}/start`, `${OTHER_ALLOWED}/next`])
    expect(calls[1]?.init?.headers).toEqual({ 'X-Trace': 'keep' })
  })

  it('stops after the redirect limit instead of looping', async () => {
    const { net, calls } = fakeNet(() => reply(302, { location: '/loop' }, ''))

    const result = await guard().guardFetch(net).fetch(`${ALLOWED}/start`)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('egress_denied')
    expect(calls.length).toBe(6)
  })
})

describe('resolveRedirectUrl', () => {
  it('resolves every Location form the guard can meet', () => {
    const base = 'https://api.allowed.test/a/b?q=1'
    expect(resolveRedirectUrl(base, 'https://other.test/x')).toBe('https://other.test/x')
    expect(resolveRedirectUrl(base, '//other.test/x')).toBe('https://other.test/x')
    expect(resolveRedirectUrl(base, '/root')).toBe('https://api.allowed.test/root')
    expect(resolveRedirectUrl(base, '?q=2')).toBe('https://api.allowed.test/a/b?q=2')
    expect(resolveRedirectUrl(base, 'sibling')).toBe('https://api.allowed.test/a/sibling')
    expect(resolveRedirectUrl(base, '  ')).toBeNull()
  })
})

describe('parser differentials', () => {
  it('refuses URLs the WHATWG parser would read as a different host', () => {
    /* WHATWG treats "\" as "/" in special-scheme authorities, so the fetch
     * connects to evil.example while a naive authority split (last "@")
     * sees the allowlisted host. */
    expect(new URL('https://evil.example\\@api.allowed.test/').hostname).toBe('evil.example')
    expect(parseUrl('https://evil.example\\@api.allowed.test/')).toBeNull()
    expect(parseUrl('https://127.0.0.1\\@api.allowed.test/')).toBeNull()
    /* Tabs/newlines are stripped by WHATWG before parsing. */
    expect(parseUrl('https://api.allowed.test\t.evil.example/')).toBeNull()
    const check = guard().checkUrl('https://evil.example\\@api.allowed.test/')
    expect(check.ok).toBe(false)
  })
})
