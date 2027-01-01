import { describe, expect, it, vi } from 'vitest'
import { stealthSearchRouter } from '../../services/stealthBrowser'
import { safeEgressFetch } from '../../selfimpulse/security/egressNet'
import { isBlockedHost, webFetchTool, webSearchTool } from './web'

vi.mock('../../selfimpulse/security/egressNet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../selfimpulse/security/egressNet')>()
  return { ...actual, safeEgressFetch: vi.fn() }
})

describe('web_search tool (keyless by default)', () => {
  it('truthfully says search works without API keys by default', () => {
    expect(webSearchTool.description).toMatch(/NO API key/)
    expect(webSearchTool.description).toMatch(/no browser install/)
  })

  it('formats whatever carrier the router used, keyless first', async () => {
    const searchSpy = vi.spyOn(stealthSearchRouter, 'search').mockResolvedValue({
      query: 'cats',
      results: [
        {
          title: 'Cats',
          url: 'https://example.com/cats',
          snippet: 'All about cats',
          engine: 'DuckDuckGo',
          verifiedSource: true
        }
      ],
      sourceEngine: 'DuckDuckGo HTML (keyless, plain guarded request)',
      durationMs: 12,
      stealthEvaded: false
    })
    try {
      const result = await webSearchTool.execute({ query: 'cats' }, {} as never)
      expect(searchSpy).toHaveBeenCalledWith('cats', 10)
      expect(result.isError).toBeUndefined()
      expect(result.content).toContain('1. Cats')
      expect(result.content).toContain('https://example.com/cats')
      expect(result.content).toContain('keyless')
    } finally {
      searchSpy.mockRestore()
    }
  })
})

describe('web_fetch tool', () => {
  it('extracts readable text, title, description and absolute http links from HTML', async () => {
    const html = `<!DOCTYPE html>
      <html>
        <head>
          <title>Test Page</title>
          <meta name="description" content="A page">
        </head>
        <body>
          <script>bad()</script>
          <h1>Hello</h1>
          <p>world.</p>
          <a href="/more">Read more</a>
          <a href="javascript:alert(1)">bad link</a>
        </body>
      </html>`
    vi.mocked(safeEgressFetch).mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    )

    const result = await webFetchTool.execute({ url: 'https://example.com/page' }, {} as never)

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('Title: Test Page')
    expect(result.content).toContain('URL: https://example.com/page')
    expect(result.content).toContain('Description: A page')
    expect(result.content).toContain('Hello')
    expect(result.content).toContain('world.')
    expect(result.content).toContain('Read more → https://example.com/more')
    expect(result.content).not.toContain('bad()')
    expect(result.content).not.toContain('javascript:')
  })
})

describe('isBlockedHost', () => {
  it('blocks loopback addresses and localhost', () => {
    expect(isBlockedHost('127.0.0.1')).toBe(true)
    expect(isBlockedHost('127.9.9.9')).toBe(true)
    expect(isBlockedHost('localhost')).toBe(true)
    expect(isBlockedHost('LOCALHOST')).toBe(true)
    expect(isBlockedHost('api.localhost')).toBe(true)
  })

  it('blocks RFC1918 private ranges', () => {
    expect(isBlockedHost('10.1.2.3')).toBe(true)
    expect(isBlockedHost('192.168.1.1')).toBe(true)
    expect(isBlockedHost('172.16.0.1')).toBe(true)
    expect(isBlockedHost('172.31.255.255')).toBe(true)
  })

  it('blocks link-local and cloud metadata addresses', () => {
    expect(isBlockedHost('169.254.169.254')).toBe(true)
    expect(isBlockedHost('169.254.0.1')).toBe(true)
  })

  it('blocks IPv6 loopback, unspecified and unique-local addresses', () => {
    expect(isBlockedHost('::1')).toBe(true)
    expect(isBlockedHost('[::1]')).toBe(true)
    expect(isBlockedHost('::')).toBe(true)
    expect(isBlockedHost('fc00::1')).toBe(true)
    expect(isBlockedHost('fd12:3456:789a::1')).toBe(true)
    expect(isBlockedHost('fe80::1')).toBe(true)
  })

  it('blocks IPv4-mapped IPv6 loopback', () => {
    expect(isBlockedHost('::ffff:127.0.0.1')).toBe(true)
  })

  it('allows public hosts', () => {
    expect(isBlockedHost('example.com')).toBe(false)
    expect(isBlockedHost('8.8.8.8')).toBe(false)
    // 172.32.0.1 sits just outside 172.16.0.0/12.
    expect(isBlockedHost('172.32.0.1')).toBe(false)
    expect(isBlockedHost('172.15.0.1')).toBe(false)
    expect(isBlockedHost('2606:4700:4700::1111')).toBe(false)
  })
})
