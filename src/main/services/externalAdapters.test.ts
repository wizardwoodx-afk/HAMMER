/**
 * External agent adapters: a registry of operator-declared external agent
 * runtimes (command / URL templates), turned into tool specs without ever
 * executing anything, probed only through an injected transport, and scoped
 * per principal — an empty allowlist means owner-only, a non-empty one is
 * exhaustive (the owner is not silently included).
 *
 * The last describe block pins the MCP surface gap found while auditing:
 * `callTool` must enforce the server's current tool list and allowlist
 * itself, not rely on the agent-tool list having filtered earlier.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  ExternalAdapterRegistry,
  ExternalAdapterError,
  EXTERNAL_ADAPTER_OWNER_PRINCIPAL,
  buildExternalAdapterTools,
  isExternalAdapterUsableBy,
  probeExternalAdapter,
  specForExternalAdapter,
  type ExternalAdapterDescriptor,
  type ExternalAdapterProbeRequest,
  type RegisterExternalAdapterInput
} from './externalAdapters'
import { mcpManager } from './mcp'

function makeRegistry(): { registry: ExternalAdapterRegistry; dir: string; storeFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'si-ext-adapters-'))
  return {
    registry: new ExternalAdapterRegistry({ rootDir: dir, now: () => 'stamp-1' }),
    dir,
    storeFile: join(dir, 'external-adapters', 'store.json')
  }
}

function cliInput(overrides: Partial<RegisterExternalAdapterInput> = {}): RegisterExternalAdapterInput {
  return {
    id: 'runner-1',
    label: 'Local CLI runner',
    kind: 'cli',
    commandTemplate: 'runner-one --model {model} --prompt-file {promptFile}',
    description: 'Runs a local coding agent as a subprocess.',
    capabilities: ['code', 'shell'],
    defaultModel: 'model-a',
    envBindings: ['RUNNER_API_KEY'],
    ...overrides
  }
}

describe('external adapter registry', () => {
  it('registers, persists across instances, and refuses a duplicate id', () => {
    const { registry, dir } = makeRegistry()
    const created = registry.register(cliInput())
    expect(created).toMatchObject({
      id: 'runner-1',
      label: 'Local CLI runner',
      kind: 'cli',
      defaultModel: 'model-a',
      envBindings: ['RUNNER_API_KEY'],
      usableBy: [],
      enabled: true,
      createdAt: 'stamp-1',
      updatedAt: 'stamp-1'
    })

    expect(() => registry.register(cliInput())).toThrow(ExternalAdapterError)
    expect(() => registry.register(cliInput())).toThrow(/already|duplicate/i)

    const reopened = new ExternalAdapterRegistry({ rootDir: dir })
    expect(reopened.get('runner-1')?.label).toBe('Local CLI runner')
    expect(reopened.list()).toHaveLength(1)
    expect(reopened.get('missing')).toBeUndefined()
  })

  it('remove is honest: true once, false for an unknown id, and persisted', () => {
    const { registry, dir } = makeRegistry()
    registry.register(cliInput())
    expect(registry.remove('runner-1')).toBe(true)
    expect(registry.remove('runner-1')).toBe(false)
    expect(new ExternalAdapterRegistry({ rootDir: dir }).list()).toEqual([])
  })

  it('returns copies — mutating a returned descriptor cannot rewrite the store', () => {
    const { registry } = makeRegistry()
    const created = registry.register(cliInput())
    created.capabilities.push('injected-capability')
    created.usableBy.push('agent-intruder')
    const again = registry.get('runner-1')
    expect(again?.capabilities).toEqual(['code', 'shell'])
    expect(again?.usableBy).toEqual([])
  })

  it('refuses a corrupt store and never overwrites it', () => {
    const { registry, storeFile } = makeRegistry()
    mkdirSync(join(storeFile, '..'), { recursive: true })
    writeFileSync(storeFile, '{not json', 'utf8')
    expect(() => registry.list()).toThrow(ExternalAdapterError)
    expect(() => registry.register(cliInput())).toThrow(ExternalAdapterError)
    expect(readFileSync(storeFile, 'utf8')).toBe('{not json')
    expect(existsSync(storeFile)).toBe(true)
  })
})

describe('external adapter validation', () => {
  it('refuses an unknown kind', () => {
    const { registry } = makeRegistry()
    expect(() =>
      registry.register({ ...cliInput(), kind: 'carrier-pigeon' } as unknown as RegisterExternalAdapterInput)
    ).toThrow(/kind/)
  })

  it('requires the template its kind needs, and exactly one template', () => {
    const { registry } = makeRegistry()
    expect(() => registry.register(cliInput({ commandTemplate: undefined }))).toThrow(/command/i)
    expect(() =>
      registry.register({ id: 'web-1', label: 'Web runner', kind: 'http', capabilities: ['code'] })
    ).toThrow(/url/i)
    expect(() =>
      registry.register({ id: 'tool-1', label: 'Tool server', kind: 'mcp', capabilities: ['code'] })
    ).toThrow(/command|url/i)
    expect(() =>
      registry.register(
        cliInput({ urlTemplate: 'https://runner.example.com/run', id: 'both-1' })
      )
    ).toThrow(/both|exactly one|only/i)
  })

  it('refuses embedded credentials and non-http(s) URLs', () => {
    const { registry } = makeRegistry()
    expect(() =>
      registry.register({
        id: 'web-1',
        label: 'Web runner',
        kind: 'http',
        urlTemplate: 'https://user:pass@runner.example.com/run',
        capabilities: ['code']
      })
    ).toThrow(/credential|user.?info|embedded/i)
    expect(() =>
      registry.register({
        id: 'web-2',
        label: 'Web runner',
        kind: 'http',
        urlTemplate: 'file:///etc/passwd',
        capabilities: ['code']
      })
    ).toThrow(/http/i)
    expect(() =>
      registry.register({
        id: 'web-3',
        label: 'Web runner',
        kind: 'http',
        urlTemplate: 'https://{host}/run',
        capabilities: ['code']
      })
    ).toThrow(/host|placeholder/i)
  })

  it('accepts a placeholder URL path/query for http and mcp kinds', () => {
    const { registry } = makeRegistry()
    const http = registry.register({
      id: 'web-1',
      label: 'Web runner',
      kind: 'http',
      urlTemplate: 'https://runner.example.com/v1/run?model={model}',
      capabilities: ['code']
    })
    expect(http.urlTemplate).toContain('{model}')
    const mcp = registry.register({
      id: 'tool-1',
      label: 'Tool server',
      kind: 'mcp',
      commandTemplate: 'tool-server --stdio',
      capabilities: ['tools']
    })
    expect(mcp.kind).toBe('mcp')
  })

  it('envBindings are names only — a value-shaped entry is refused', () => {
    const { registry } = makeRegistry()
    expect(() => registry.register(cliInput({ envBindings: ['RUNNER_API_KEY=supersecret'] }))).toThrow(
      /env/i
    )
    expect(() => registry.register(cliInput({ envBindings: ['not a name'] }))).toThrow(/env/i)
    expect(registry.register(cliInput({ envBindings: ['RUNNER_API_KEY', 'RUNNER_API_KEY'] })).envBindings).toEqual([
      'RUNNER_API_KEY'
    ])
  })

  it('requires at least one capability and dedupes them', () => {
    const { registry } = makeRegistry()
    expect(() => registry.register(cliInput({ capabilities: [] }))).toThrow(/capabilit/i)
    expect(registry.register(cliInput({ capabilities: ['code', 'code', ' shell '] })).capabilities).toEqual([
      'code',
      'shell'
    ])
  })

  it('normalizes the id to lowercase so duplicates cannot differ only by case', () => {
    const { registry } = makeRegistry()
    expect(registry.register(cliInput({ id: 'Runner-1' })).id).toBe('runner-1')
    expect(() => registry.register(cliInput({ id: 'RUNNER-1' }))).toThrow(ExternalAdapterError)
  })
})

describe('per-principal scoping', () => {
  it('empty usableBy means owner-only; a named list is exhaustive', () => {
    const { registry } = makeRegistry()
    const ownerOnly = registry.register(cliInput())
    const shared = registry.register(
      cliInput({
        id: 'runner-2',
        commandTemplate: 'runner-two --prompt-file {promptFile}',
        usableBy: ['agent-1']
      })
    )
    expect(isExternalAdapterUsableBy(ownerOnly, EXTERNAL_ADAPTER_OWNER_PRINCIPAL)).toBe(true)
    expect(isExternalAdapterUsableBy(ownerOnly, 'agent-1')).toBe(false)
    expect(isExternalAdapterUsableBy(ownerOnly, undefined)).toBe(false)
    expect(isExternalAdapterUsableBy(ownerOnly, '')).toBe(false)
    expect(isExternalAdapterUsableBy(shared, 'agent-1')).toBe(true)
    // The owner is not silently included once a list exists.
    expect(isExternalAdapterUsableBy(shared, EXTERNAL_ADAPTER_OWNER_PRINCIPAL)).toBe(false)

    expect(registry.listForPrincipal('agent-1').map((d) => d.id)).toEqual(['runner-2'])
    expect(
      registry
        .listForPrincipal(EXTERNAL_ADAPTER_OWNER_PRINCIPAL)
        .map((d) => d.id)
        .sort()
    ).toEqual(['runner-1'])
  })

  it('spec and tool generation exclude adapters the principal cannot use, and disabled ones', () => {
    const { registry } = makeRegistry()
    registry.register(cliInput())
    registry.register(
      cliInput({ id: 'runner-2', commandTemplate: 'runner-two', usableBy: ['agent-1'] })
    )
    registry.register(
      cliInput({
        id: 'runner-3',
        commandTemplate: 'runner-three',
        usableBy: ['agent-1'],
        enabled: false
      })
    )

    expect(registry.specsForPrincipal('agent-1').map((s) => s.name)).toEqual([
      'external_agent_runner_2'
    ])
    expect(registry.toolsForPrincipal('agent-1').map((t) => t.name)).toEqual([
      'external_agent_runner_2'
    ])
    expect(registry.specsForPrincipal(EXTERNAL_ADAPTER_OWNER_PRINCIPAL).map((s) => s.name)).toEqual([
      'external_agent_runner_1'
    ])
    // The registry view still shows the disabled adapter for management.
    expect(registry.list().map((d) => d.id).sort()).toEqual(['runner-1', 'runner-2', 'runner-3'])
  })
})

describe('descriptor to tool bridge', () => {
  it('builds a spec with no execution and no template leakage', () => {
    const { registry } = makeRegistry()
    const descriptor = registry.register(cliInput())
    const spec = specForExternalAdapter(descriptor)
    expect(spec).toMatchObject({
      name: 'external_agent_runner_1',
      title: 'External agent · Local CLI runner',
      sideEffect: 'execute',
      risk: 'medium',
      approval: 'policy'
    })
    expect(spec.description).toContain('cli')
    expect(spec.description).toContain('model-a')
    const schema = spec.inputSchema as {
      type: string
      required: string[]
      properties: Record<string, unknown>
    }
    expect(schema.type).toBe('object')
    expect(schema.required).toEqual(['prompt'])
    expect(schema.properties.prompt).toBeDefined()
    expect(schema.properties.model).toBeDefined()
    // The command template is launch plumbing, not model-facing text.
    expect(JSON.stringify(spec)).not.toContain('--prompt-file')
    expect(JSON.stringify(spec)).not.toContain('RUNNER_API_KEY=topsecret')
  })

  it('an mcp-kind spec offers an optional tool name; a disabled adapter still describes itself honestly', () => {
    const descriptor: ExternalAdapterDescriptor = {
      id: 'tool-1',
      label: 'Tool server',
      kind: 'mcp',
      urlTemplate: 'https://tools.example.com/mcp',
      capabilities: ['tools'],
      envBindings: [],
      usableBy: [],
      enabled: false,
      createdAt: 'stamp-1',
      updatedAt: 'stamp-1'
    }
    const spec = specForExternalAdapter(descriptor)
    expect(spec.sideEffect).toBe('network')
    expect(
      (spec.inputSchema as { properties: Record<string, unknown> }).properties.tool
    ).toBeDefined()
  })

  it('tool execute delegates to the injected executor and never fakes success without one', async () => {
    const { registry } = makeRegistry()
    registry.register(cliInput({ usableBy: ['agent-1'] }))
    const descriptor = registry.get('runner-1')!

    const seen: string[] = []
    const tools = buildExternalAdapterTools([descriptor], {
      principalId: 'agent-1',
      executor: async (req) => {
        seen.push(`${req.descriptor.id}:${req.prompt}:${req.model ?? ''}:${req.principalId ?? ''}`)
        return { content: 'executor ran' }
      }
    })
    expect(tools).toHaveLength(1)
    const ctx = {} as Parameters<(typeof tools)[number]['execute']>[1]
    const ran = await tools[0]!.execute({ prompt: 'do it', model: 'model-b' }, ctx)
    expect(ran.content).toBe('executor ran')
    expect(seen).toEqual(['runner-1:do it:model-b:agent-1'])

    const missingPrompt = await tools[0]!.execute({}, ctx)
    expect(missingPrompt.isError).toBe(true)
    expect(seen).toHaveLength(1)

    const unwired = buildExternalAdapterTools([descriptor], { principalId: 'agent-1' })
    const refused = await unwired[0]!.execute({ prompt: 'do it' }, ctx)
    expect(refused.isError).toBe(true)
    expect(refused.content).toMatch(/not wired|no executor/i)
  })

  it('an executor failure becomes an error result, not a thrown fake success', async () => {
    const { registry } = makeRegistry()
    const descriptor = registry.register(cliInput({ usableBy: ['agent-1'] }))
    const tools = buildExternalAdapterTools([descriptor], {
      principalId: 'agent-1',
      executor: async () => {
        throw new Error('runner exploded')
      }
    })
    const ctx = {} as Parameters<(typeof tools)[number]['execute']>[1]
    const result = await tools[0]!.execute({ prompt: 'go' }, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('runner exploded')
  })
})

describe('probeAdapter (injected transport only)', () => {
  it('hands the transport names-only facts and reports its verdict', async () => {
    const { registry } = makeRegistry()
    const descriptor = registry.register(cliInput())
    const requests: ExternalAdapterProbeRequest[] = []
    const result = await registry.probeAdapter(
      'runner-1',
      async (req) => {
        requests.push(req)
        return { ok: true, detail: 'version 1.2 ready' }
      },
      { principalId: EXTERNAL_ADAPTER_OWNER_PRINCIPAL }
    )
    expect(result).toMatchObject({ adapterId: 'runner-1', ok: true, detail: 'version 1.2 ready' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      adapterId: 'runner-1',
      kind: 'cli',
      commandTemplate: descriptor.commandTemplate,
      envBindingNames: ['RUNNER_API_KEY']
    })
    expect(requests[0]).not.toHaveProperty('env')
    expect(requests[0]).not.toHaveProperty('usableBy')
  })

  it('a denied principal never reaches the transport', async () => {
    const { registry } = makeRegistry()
    registry.register(cliInput())
    const transport = vi.fn(async () => ({ ok: true }))
    const result = await registry.probeAdapter('runner-1', transport, { principalId: 'agent-1' })
    expect(result.ok).toBe(false)
    expect(result.detail).toMatch(/may not|not.*use|denied/i)
    expect(transport).not.toHaveBeenCalled()
  })

  it('transport failure and timeout become ok:false, and a missing transport is refused', async () => {
    const { registry } = makeRegistry()
    const descriptor = registry.register(cliInput())

    const failed = await probeExternalAdapter(descriptor, async () => {
      throw new Error('connection refused')
    })
    expect(failed).toMatchObject({ ok: false })
    expect(failed.detail).toContain('connection refused')

    const timedOut = await probeExternalAdapter(
      descriptor,
      () => new Promise(() => undefined),
      { timeoutMs: 10 }
    )
    expect(timedOut.ok).toBe(false)
    expect(timedOut.detail).toMatch(/timed out/i)

    await expect(
      probeExternalAdapter(descriptor, undefined as unknown as never)
    ).rejects.toThrow(ExternalAdapterError)

    await expect(registry.probeAdapter('missing', async () => ({ ok: true }))).rejects.toThrow(
      ExternalAdapterError
    )
  })
})

describe('MCP surface: callTool enforces the current tool list and allowlist', () => {
  type FakeConnection = {
    config: Record<string, unknown>
    client: { callTool: ReturnType<typeof vi.fn> }
    tools: { name: string; description: string; inputSchema: Record<string, unknown> }[]
    status: 'ready'
  }

  function installConnection(connection: FakeConnection): void {
    const mgr = mcpManager as unknown as { connections: Map<string, FakeConnection> }
    mgr.connections.set('srv-gap', connection)
  }

  function removeConnection(): void {
    const mgr = mcpManager as unknown as { connections: Map<string, FakeConnection> }
    mgr.connections.delete('srv-gap')
  }

  const tool = { name: 'allowed_tool', description: 'Allowed', inputSchema: { type: 'object' } }

  it('dispatches a tool that is both listed and allowlisted', async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'ran' }] }))
    installConnection({
      config: {
        id: 'srv-gap',
        name: 'Gap server',
        enabled: true,
        transport: 'http',
        url: 'https://example.com/mcp',
        toolAllowlist: ['allowed_tool']
      },
      client: { callTool },
      tools: [tool],
      status: 'ready'
    })
    try {
      const result = await mcpManager.callTool('srv-gap', 'allowed_tool', {})
      expect(result.isError).toBe(false)
      expect(result.text).toBe('ran')
      expect(callTool).toHaveBeenCalledTimes(1)
    } finally {
      removeConnection()
    }
  })

  it('refuses a tool the server no longer lists, without calling it', async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'ran' }] }))
    installConnection({
      config: {
        id: 'srv-gap',
        name: 'Gap server',
        enabled: true,
        transport: 'http',
        url: 'https://example.com/mcp',
        toolAllowlist: ['ghost_tool']
      },
      client: { callTool },
      tools: [tool],
      status: 'ready'
    })
    try {
      const result = await mcpManager.callTool('srv-gap', 'ghost_tool', {})
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/not offered|no longer|not.*listed/i)
      expect(callTool).not.toHaveBeenCalled()
    } finally {
      removeConnection()
    }
  })

  it('refuses a listed tool that is outside the allowlist, without calling it', async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'ran' }] }))
    installConnection({
      config: {
        id: 'srv-gap',
        name: 'Gap server',
        enabled: true,
        transport: 'http',
        url: 'https://example.com/mcp',
        toolAllowlist: ['some_other_tool']
      },
      client: { callTool },
      tools: [tool],
      status: 'ready'
    })
    try {
      const result = await mcpManager.callTool('srv-gap', 'allowed_tool', {})
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/allowlist|not allowed/i)
      expect(callTool).not.toHaveBeenCalled()
    } finally {
      removeConnection()
    }
  })
})
