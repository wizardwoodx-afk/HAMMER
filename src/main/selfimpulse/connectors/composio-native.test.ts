import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

/* The module's MCP client and secret store only matter at connect time;
   the heavy imports are stubbed with controllable fakes so this suite stays
   offline and Electron-free while still exercising the connect contract. */
const harness = vi.hoisted(() => ({
  clients: [] as Array<{
    closed: boolean
    connect: (transport: unknown) => Promise<void>
    close: () => Promise<void>
    callTool: (req: { name: string; arguments: Record<string, unknown> }) => Promise<unknown>
  }>,
  transports: [] as Array<{ url: string; headers: Record<string, string> | undefined }>,
  failConnect: false,
  failTools: false,
  toolResult: undefined as unknown
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    closed = false
    constructor() {
      harness.clients.push(this as never)
    }
    async connect(): Promise<void> {
      if (harness.failConnect) throw new Error('network down (Bearer secret-key)')
    }
    async close(): Promise<void> {
      this.closed = true
    }
    async callTool(): Promise<unknown> {
      if (harness.failTools) throw new Error('meta-tool exploded')
      return harness.toolResult
    }
  }
}))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: class {
    constructor(url: URL, options?: { requestInit?: { headers?: Record<string, string> } }) {
      harness.transports.push({ url: String(url), headers: options?.requestInit?.headers })
    }
  }
}))
vi.mock('../../backend/security', () => ({ SecretStore: class {} }))

import {
  COMPOSIO_API_BASE,
  COMPOSIO_SESSION_PATH,
  ComposioMCPClient,
  ComposioService,
  createComposioSession,
  parseComposioSession
} from './composio-native'

class FakeSecretStore {
  readonly data = new Map<string, string>()
  async put(key: string, value: string): Promise<boolean> {
    this.data.set(key, value)
    return true
  }
  async get(key: string): Promise<string | null> {
    return this.data.get(key) ?? null
  }
  remove(key: string): void {
    this.data.delete(key)
  }
}

function jsonToolResult(value: unknown): unknown {
  return { content: [{ text: JSON.stringify(value) }] }
}

beforeEach(() => {
  harness.clients.length = 0
  harness.transports.length = 0
  harness.failConnect = false
  harness.failTools = false
  harness.toolResult = jsonToolResult({ toolkits: [] })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseComposioSession', () => {
  it('reads the documented nested session.mcp surface', () => {
    const surface = parseComposioSession({
      session: {
        mcp: {
          url: 'https://mcp.example.dev/u/1',
          headers: { 'x-api-key': 'k-1', 'X-User': 'u1' }
        }
      }
    })
    expect(surface).toEqual({
      url: 'https://mcp.example.dev/u/1',
      headers: { 'x-api-key': 'k-1', 'X-User': 'u1' }
    })
  })

  it('reads a flat mcp_url/mcp_headers payload', () => {
    expect(
      parseComposioSession({
        mcp_url: 'https://mcp.example.dev/u/2',
        mcp_headers: { 'x-api-key': 'k-2' }
      })
    ).toEqual({ url: 'https://mcp.example.dev/u/2', headers: { 'x-api-key': 'k-2' } })
  })

  it('drops non-string header values instead of trusting them', () => {
    const surface = parseComposioSession({
      mcp: { url: 'https://mcp.example.dev/u/3', headers: { ok: 'yes', bad: 42 } }
    })
    expect(surface?.headers).toEqual({ ok: 'yes' })
  })

  it('returns null when no MCP surface is present', () => {
    expect(parseComposioSession({ ok: true })).toBeNull()
    expect(parseComposioSession({ mcp: { url: 'not-a-url' } })).toBeNull()
    expect(parseComposioSession(null)).toBeNull()
  })
})

describe('createComposioSession', () => {
  it('posts the session request with the api key and merges a missing key header', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ mcp: { url: 'https://mcp.example.dev/u/4', headers: { 'X-User': 'u4' } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
    )
    const surface = await createComposioSession(
      'secret-key',
      'entity_1',
      fetchImpl as unknown as typeof fetch
    )
    expect(surface).toEqual({
      url: 'https://mcp.example.dev/u/4',
      headers: { 'X-User': 'u4', 'x-api-key': 'secret-key' }
    })
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe(`${COMPOSIO_API_BASE}${COMPOSIO_SESSION_PATH}`)
    expect((init as RequestInit).method).toBe('POST')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      user_id: 'entity_1',
      mcp: true
    })
    expect(((init as RequestInit).headers as Record<string, string>)['x-api-key']).toBe('secret-key')
  })

  it('keeps the session-provided key and fails loudly on non-ok responses', async () => {
    const ok = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ mcp: { url: 'https://mcp.example.dev/u/5', headers: { 'x-api-key': 'session-key' } } }),
          { status: 200 }
        )
    )
    const surface = await createComposioSession('input-key', 'e', ok as unknown as typeof fetch)
    expect(surface.headers['x-api-key']).toBe('session-key')

    const failing = vi.fn(async () => new Response('nope', { status: 401 }))
    await expect(
      createComposioSession('k', 'e', failing as unknown as typeof fetch)
    ).rejects.toThrow(/HTTP 401/)
  })
})

describe('ComposioMCPClient.connect', () => {
  function stubSessionFetch(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              mcp: { url: 'https://mcp.example.dev/session/1', headers: { 'x-api-key': 'secret-key' } }
            }),
            { status: 200 }
          )
      )
    )
  }

  function stubDeadFetch(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      })
    )
  }

  it('connects session-first, seals the key, and stays live when the probe fails', async () => {
    stubSessionFetch()
    harness.failTools = true
    const secrets = new FakeSecretStore()
    const client = new ComposioMCPClient(secrets as never)

    await expect(client.connect('secret-key', 'entity_1')).resolves.toEqual({})
    expect(client.isConnected()).toBe(true)
    expect(client.getSessionMode()).toBe('session')
    expect(harness.transports[0]?.url).toBe('https://mcp.example.dev/session/1')
    expect(secrets.data.get('composio:api_key')).toBe('secret-key')
    expect(secrets.data.get('composio:entity_id')).toBe('entity_1')
  })

  it('falls back to the static endpoint when session creation is unavailable', async () => {
    stubDeadFetch()
    const secrets = new FakeSecretStore()
    const client = new ComposioMCPClient(secrets as never)

    await client.connect('secret-key', 'entity_1')
    expect(client.getSessionMode()).toBe('static')
    expect(harness.transports[0]?.url).toContain('connect.composio.dev/mcp')
    expect(harness.transports[0]?.headers?.Authorization).toBe('Bearer secret-key')
    expect(secrets.data.get('composio:api_key')).toBe('secret-key')
  })

  it('fails secret-free and cleans up when the network is down', async () => {
    stubDeadFetch()
    harness.failConnect = true
    const secrets = new FakeSecretStore()
    const client = new ComposioMCPClient(secrets as never)

    const failure = await client.connect('secret-key', 'entity_1').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toMatch(/Composio connection failed/)
    expect((failure as Error).message).not.toContain('secret-key')
    expect(client.isConnected()).toBe(false)
    expect(client.getSessionMode()).toBeNull()
    expect(client.getApiKey()).toBeNull()
    expect(secrets.data.has('composio:api_key')).toBe(false)
    expect(harness.clients[0]?.closed).toBe(true)
  })

  it('returns plain-text and structured tool results without a raw parse crash', async () => {
    stubSessionFetch()
    const client = new ComposioMCPClient(new FakeSecretStore() as never)
    await client.connect('secret-key', 'entity_1')

    harness.toolResult = { content: [{ text: 'plain-ok' }] }
    await expect(client.callTool('composio.list_toolkits', {})).resolves.toBe('plain-ok')

    harness.toolResult = { structuredContent: { toolkits: ['github'] }, content: [{ text: '{}' }] }
    await expect(client.callTool('composio.list_toolkits', {})).resolves.toEqual({
      toolkits: ['github']
    })
  })

  it('disconnect clears connection state, the retained key, and the sealed copy', async () => {
    stubSessionFetch()
    const secrets = new FakeSecretStore()
    const client = new ComposioMCPClient(secrets as never)
    await client.connect('secret-key', 'entity_1')
    expect(secrets.data.has('composio:api_key')).toBe(true)
    await client.disconnect()
    expect(client.isConnected()).toBe(false)
    expect(client.getSessionMode()).toBeNull()
    expect(client.getApiKey()).toBeNull()
    expect(secrets.data.has('composio:api_key')).toBe(false)
    expect(secrets.data.has('composio:entity_id')).toBe(false)
    expect(harness.clients[0]?.closed).toBe(true)
  })
})

describe('ComposioService status', () => {
  it('reports a secret-free status and survives an accounts-refresh failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ mcp: { url: 'https://mcp.example.dev/session/2', headers: {} } }),
            { status: 200 }
          )
      )
    )
    harness.failTools = true
    const service = new ComposioService(new FakeSecretStore() as never)

    await expect(service.connect('secret-key', 'entity_1')).resolves.toEqual({})
    const status = service.getStatus()
    expect(status).toEqual({
      connected: true,
      hasApiKey: true,
      entityId: 'entity_1',
      accounts: 0,
      sessionMode: 'session'
    })
    expect(JSON.stringify(status)).not.toContain('secret-key')
  })
})
