import { afterEach, describe, expect, it } from 'vitest'
import { assertPublicUrl, clearSsrfCache } from './ssrf'

afterEach(() => {
  clearSsrfCache()
})

/** Runs the guard and returns the SelfImpulseError code, or null when it passed. */
async function verdict(url: string, opts?: Parameters<typeof assertPublicUrl>[1]): Promise<string | null> {
  try {
    await assertPublicUrl(url, opts)
    return null
  } catch (error) {
    const code = (error as { code?: unknown })?.code
    return typeof code === 'string' ? code : `unexpected: ${String(error)}`
  }
}

describe('assertPublicUrl', () => {
  it('allows public IPv4 and IPv6 literals', async () => {
    expect(await verdict('https://93.184.216.34/')).toBeNull()
    expect(await verdict('https://[2606:4700::1111]/')).toBeNull()
  })

  it('blocks loopback and private IPv4 literals, including inet_aton notations', async () => {
    for (const url of [
      'http://127.0.0.1/',
      'http://127.1/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://0177.0.0.1/',
      'http://10.0.0.5/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data'
    ]) {
      expect(await verdict(url), url).toBe('SSRF_BLOCKED')
    }
  })

  it('blocks IPv6 forms that embed a blocked IPv4 address', async () => {
    for (const url of [
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[64:ff9b::7f00:1]/',
      'http://[2002:7f00:1::]/',
      'http://[2002:a9fe:a9fe::]/',
      'http://[::7f00:1]/',
      'http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/'
    ]) {
      expect(await verdict(url), url).toBe('SSRF_BLOCKED')
    }
  })

  it('allows a 6to4 address whose embedded IPv4 is public', async () => {
    expect(await verdict('http://[2002:808:808::]/')).toBeNull()
  })

  it('blocks a hostname that resolves to loopback', async () => {
    expect(await verdict('http://localhost/')).toBe('SSRF_BLOCKED')
  })

  it('rejects non-http(s) schemes and unparseable URLs', async () => {
    expect(await verdict('file:///etc/passwd')).toBe('SSRF_BLOCKED')
    expect(await verdict('not a url')).toBe('SSRF_BLOCKED')
    expect(await verdict('')).toBe('SSRF_BLOCKED')
  })

  it('honours an explicit host allowlist', async () => {
    expect(await verdict('http://127.0.0.1/', { allowHosts: ['127.0.0.1'] })).toBeNull()
    expect(await verdict('file:///etc/passwd', { allowHosts: ['127.0.0.1'] })).toBe('SSRF_BLOCKED')
  })

  it('honours the explicit private-range escape hatch without waiving scheme checks', async () => {
    expect(await verdict('http://127.0.0.1/', { allowPrivateRanges: true })).toBeNull()
    expect(await verdict('file:///etc/passwd', { allowPrivateRanges: true })).toBe('SSRF_BLOCKED')
  })
})
