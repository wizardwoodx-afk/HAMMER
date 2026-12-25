import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MarketplaceService, pluginServerConfigs, type MarketplacePlugin } from './marketplaceService'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => 'D:/selfimpulse/source'
  },
  // safeStorage mock: in-memory sealed round-trip (enc: prefix)
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (v: string) => Buffer.from(v, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8')
  }
}))

const paths = vi.hoisted(() => ({ root: '' }))
vi.mock('../../paths', () => ({
  getPaths: () => paths
}))

describe('MarketplaceService', () => {
  let service: MarketplaceService

  beforeEach(() => {
    paths.root = mkdtempSync(join(tmpdir(), 'si-marketplace-'))
    service = new MarketplaceService()
  })

  afterEach(() => {
    rmSync(paths.root, { recursive: true, force: true })
  })

  it('loads production catalog containing Composio, Linear, Notion, Figma', async () => {
    const catalog = await service.loadCatalog()
    expect(catalog.length).toBeGreaterThan(15)

    const composio = catalog.find((p) => p.slug === 'composio')
    expect(composio).toBeDefined()
    expect(composio?.name).toBe('Composio')

    const linear = catalog.find((p) => p.slug === 'linear')
    expect(linear).toBeDefined()

    const notion = catalog.find((p) => p.slug === 'notion')
    expect(notion).toBeDefined()
  })

  it("carries the catalog metadata's featured flags onto the rows", async () => {
    const catalog = await service.loadCatalog()
    /* resources/marketplace/catalog.json marks these featured */
    for (const slug of ['aave', 'canva', 'notion', 'figma']) {
      expect(catalog.find((p) => p.slug === slug)?.featured).toBe(true)
    }
    expect(catalog.find((p) => p.slug === 'composio')?.featured).toBe(false)
  })

  it('can install and uninstall a plugin', async () => {
    await service.loadCatalog()
    const installed = await service.installPlugin('composio', { 'api-key': 'test_key_123' })
    expect(installed).toBe(true)

    const plugin = await service.getPlugin('composio')
    expect(plugin?.installed).toBe(true)

    const uninstalled = await service.uninstallPlugin('composio')
    expect(uninstalled).toBe(true)
    expect(plugin?.installed).toBe(false)
  })

  it('rejects prototype pollution attempts in plugin config', async () => {
    await service.loadCatalog()
    const maliciousConfig = JSON.parse('{"__proto__": "polluted", "api_key": "val"}')
    await expect(service.installPlugin('composio', maliciousConfig)).rejects.toThrow(
      /Prototype pollution attempt/i
    )
  })

  it('rejects non-string values in plugin config', async () => {
    await service.loadCatalog()
    const invalidConfig = { api_key: 12345 as unknown as string }
    await expect(service.installPlugin('composio', invalidConfig)).rejects.toThrow(
      /expected string/i
    )
  })

  it('rejects oversized config values exceeding bound', async () => {
    await service.loadCatalog()
    const oversizedConfig = { api_key: 'A'.repeat(5000) }
    await expect(service.installPlugin('composio', oversizedConfig)).rejects.toThrow(
      /exceeds maximum permitted length/i
    )
  })

  it('quarantines a corrupt installed store instead of discarding the sealed configs', async () => {
    const file = join(paths.root, 'installed-plugins.json')
    const corrupt = '{"composio":{"installedAt":"x","config":{"api-key":"enc:AAAA"'
    writeFileSync(file, corrupt, 'utf8')

    await service.loadCatalog()

    const aside = readdirSync(paths.root).find((name) =>
      name.startsWith('installed-plugins.json.corrupt-')
    )
    expect(aside).toBeTruthy()
    expect(readFileSync(join(paths.root, aside!), 'utf8')).toBe(corrupt)
    expect(existsSync(file)).toBe(false)

    /* A later install writes a fresh store; the quarantined bytes stay put. */
    await service.installPlugin('composio', { 'api-key': 'test_key_123' })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveProperty('composio')
    expect(existsSync(join(paths.root, aside!))).toBe(true)
  })

  it('round-trips a valid installed store across instances', async () => {
    await service.loadCatalog()
    await service.installPlugin('composio', { 'api-key': 'test_key_123' })

    const reopened = new MarketplaceService()
    await reopened.loadCatalog()
    expect(reopened.getInstalledList().map((entry) => entry.slug)).toEqual(['composio'])
  })
})

describe('pluginServerConfigs', () => {
  const plugin: MarketplacePlugin = {
    slug: 'demo',
    name: 'Demo',
    tagline: 'demo plugin',
    description: 'demo',
    category: 'developer',
    creatorName: 'Demo Co',
    version: '1.0.0',
    apps: [
      {
        id: 'app-open',
        name: 'Open app',
        description: 'needs no key',
        server: { name: 'Demo MCP', transport: 'http', url: 'https://mcp.demo.test/mcp' }
      },
      {
        id: 'app-keyed',
        name: 'Keyed app',
        description: 'needs a key',
        server: {
          name: 'Keyed MCP',
          transport: 'sse',
          url: 'https://placeholder.demo.test',
          auth: [
            {
              id: 'key',
              kind: 'key',
              label: 'API key',
              fields: [
                { id: 'url', label: 'MCP URL', url: true },
                { id: 'api-key', label: 'API key', header: 'x-api-key' }
              ]
            }
          ]
        }
      }
    ]
  }

  it('derives a server for a no-auth app with a slug-namespaced id', () => {
    expect(pluginServerConfigs(plugin)).toEqual([
      {
        id: 'plugin-demo-demo-mcp',
        name: 'Demo MCP',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://mcp.demo.test/mcp',
        enabled: true,
        source: 'manual'
      }
    ])
  })

  it('skips an app until every declared credential is supplied', () => {
    expect(pluginServerConfigs(plugin, { 'api-key': 'secret' })).toHaveLength(1)
    const derived = pluginServerConfigs(plugin, {
      'api-key': 'secret',
      url: 'https://real.demo.test/mcp'
    })
    expect(derived).toHaveLength(2)
    expect(derived[1]).toMatchObject({
      id: 'plugin-demo-keyed-mcp',
      transport: 'sse',
      url: 'https://real.demo.test/mcp',
      headers: { 'x-api-key': 'secret' }
    })
  })

  it('derives nothing from a plugin with no apps', () => {
    expect(pluginServerConfigs({ ...plugin, apps: undefined })).toEqual([])
  })
})
