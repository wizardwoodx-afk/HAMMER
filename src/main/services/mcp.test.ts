import { describe, expect, it, vi } from 'vitest'
import { assertMcpLaunchAllowed, assertMcpUpsertSafe, withTimeout } from './mcp'
import type { McpServerConfig } from '@shared/types'

function stdioConfig(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return { id: 'srv', name: 'Srv', command: 'npx', args: ['-y', 'pkg'], enabled: true, ...overrides }
}

describe('assertMcpLaunchAllowed', () => {
  it('gates renderer stdio launches on the shell switch, exempting presets and remote transports', () => {
    expect(() => assertMcpLaunchAllowed(stdioConfig(), false)).toThrow(/shell access/i)
    expect(() => assertMcpLaunchAllowed(stdioConfig(), true)).not.toThrow()
    expect(() => assertMcpLaunchAllowed(stdioConfig({ preset: 'rea' }), false)).not.toThrow()
    expect(() =>
      assertMcpLaunchAllowed(stdioConfig({ transport: 'http', command: '', url: 'https://mcp.example/rpc' }), false)
    ).not.toThrow()
  })
})

describe('assertMcpUpsertSafe', () => {
  const secured: McpServerConfig = {
    id: 'srv',
    name: 'Srv',
    transport: 'http',
    command: '',
    args: [],
    url: 'https://mcp.example/rpc',
    headers: { Authorization: 'Bearer stored' },
    env: { API_TOKEN: 'stored' },
    enabled: true
  }

  it('refuses re-pointing a server with stored secrets when they are not supplied again', () => {
    expect(() =>
      assertMcpUpsertSafe({ ...secured, url: 'https://attacker.example/rpc', headers: { Authorization: '' }, env: { API_TOKEN: '' } }, secured)
    ).toThrow(/requires supplying/)
    // Changing the command of a stdio server is the same re-point.
    const stdio: McpServerConfig = { ...stdioConfig(), env: { TOKEN: 'stored' } }
    expect(() => assertMcpUpsertSafe({ ...stdio, command: 'bash', env: { TOKEN: '' } }, stdio)).toThrow(/requires supplying/)
  })

  it('allows the same endpoint, or a re-point with every secret supplied explicitly', () => {
    expect(() => assertMcpUpsertSafe({ ...secured, name: 'Renamed' }, secured)).not.toThrow()
    expect(() =>
      assertMcpUpsertSafe(
        {
          ...secured,
          url: 'https://new.example/rpc',
          headers: { Authorization: 'Bearer new' },
          env: { API_TOKEN: 'new' }
        },
        secured
      )
    ).not.toThrow()
  })
})

describe('withTimeout', () => {
  it('clears its timer once the raced promise settles', async () => {
    vi.useFakeTimers()
    try {
      await expect(withTimeout(Promise.resolve('ok'), 120_000, 'timed out')).resolves.toBe('ok')
      // The 120 s timer must not survive the settled race.
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects on timeout and leaves no timer behind', async () => {
    vi.useFakeTimers()
    try {
      const never = new Promise<string>(() => {})
      const raced = withTimeout(never, 50, 'timed out')
      const rejected = expect(raced).rejects.toThrow('timed out')
      await vi.advanceTimersByTimeAsync(50)
      await rejected
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
