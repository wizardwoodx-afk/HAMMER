import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import type { McpServerConfig } from '@shared/types'
import { getPaths } from '../../paths'
import { appResourcePath } from '../../resources'
import { atomicWriteFile } from '../../atomic'
import { quarantineFile } from '../../util'

/** Encrypt for storage, or refuse: plugin credentials are never persisted as
 *  plaintext next to the profile they protect. */
function seal(value: string): string {
  let available: boolean
  try { available = safeStorage.isEncryptionAvailable() } catch { available = false }
  if (!available) {
    throw new Error('Secure storage is unavailable, so the plugin secret was not saved. Unlock the OS keychain and try again.')
  }
  return `enc:${safeStorage.encryptString(value).toString('base64')}`
}

function unseal(stored: string): string {
  const [kind, payload] = stored.split(':', 2)
  if (!payload) return stored
  if (kind === 'enc') {
    try {
      const buffer = Buffer.from(payload, 'base64')
      if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(buffer)
    } catch {
      throw new Error('Failed to decrypt stored plugin secret. Re-install the plugin and re-enter it.')
    }
  }
  // Legacy plaintext entries (pre-seal): read them once so the file can be
  // migrated on the next save.
  return Buffer.from(payload, 'base64').toString('utf8')
}

export interface MarketplacePlugin {
  slug: string
  name: string
  tagline: string
  description: string
  category: string
  creatorName: string
  iconUrl?: string
  version: string
  prompts?: Array<{ id: string; text: string }>
  apps?: Array<{
    id: string
    name: string
    description: string
    server?: {
      name: string
      transport: string
      url?: string
      auth?: Array<{
        id: string
        kind: string
        label: string
        fields?: Array<{
          id: string
          label: string
          placeholder?: string
          hint?: string
          /** When set, the value is sent as this HTTP header. */
          header?: string
          /** When true, the value replaces the manifest endpoint URL. */
          url?: boolean
        }>
      }>
    }
  }>
  installed?: boolean
  installedAt?: string
  /** Marked featured by the catalog metadata the marketplace ships. */
  featured?: boolean
}

export interface MarketplaceCatalog {
  schemaVersion: number
  catalogVersion: string
  updatedAt: string
  order: string[]
  featured: string[]
}

export function validatePluginConfig(config: unknown): Record<string, string> {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error('Plugin configuration must be a valid key-value object')
  }
  const sanitized: Record<string, string> = {}
  for (const [key, val] of Object.entries(config)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new Error(`Prototype pollution attempt detected in config key "${key}"`)
    }
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(key)) {
      throw new Error(`Invalid configuration key "${key}": must be 1-64 alphanumeric/hyphen/underscore characters`)
    }
    if (typeof val !== 'string') {
      throw new Error(`Invalid configuration value for key "${key}": expected string`)
    }
    if (val.length > 4096) {
      throw new Error(`Configuration value for "${key}" exceeds maximum permitted length of 4096 characters`)
    }
    sanitized[key] = val
  }
  return sanitized
}

/**
 * The MCP servers one plugin app declares, as concrete server configs, for
 * every app whose credentials are all supplied. An app carrying an auth entry
 * is only installable once the caller passes each field id in `config`: the
 * field's `header` maps it onto an HTTP header and a `url` field replaces the
 * manifest endpoint. Apps with no auth need no config. The plugin schema
 * carries no command for a stdio server, so only remote servers are derived.
 */
export function pluginServerConfigs(
  plugin: MarketplacePlugin,
  config: Record<string, string> = {}
): McpServerConfig[] {
  const out: McpServerConfig[] = []
  for (const appEntry of plugin.apps ?? []) {
    const server = appEntry.server
    if (!server) continue
    const fields = (server.auth ?? []).flatMap((entry) => entry.fields ?? [])
    if (fields.some((field) => !config[field.id])) continue
    let url = server.url ?? ''
    const headers: Record<string, string> = {}
    for (const field of fields) {
      const value = config[field.id]
      if (!value) continue
      if (field.url) url = value
      else if (field.header) headers[field.header] = value
    }
    if (!url) continue
    out.push({
      id: `plugin-${plugin.slug}-${server.name || appEntry.id}`
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-'),
      name: server.name || appEntry.name || plugin.name,
      transport: server.transport === 'sse' ? 'sse' : 'http',
      command: '',
      args: [],
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      enabled: true,
      source: 'manual'
    })
  }
  return out
}

export class MarketplaceService {
  private cache: Map<string, MarketplacePlugin> = new Map()
  private installed: Map<string, { installedAt: string; config: Record<string, string> }> = new Map()
  private catalogMetadata: MarketplaceCatalog | null = null

  private getResourceDir(): string {
    return app?.isPackaged
      ? join(process.resourcesPath, 'marketplace')
      : appResourcePath('resources', 'marketplace')
  }

  private getInstalledFilePath(): string {
    return join(getPaths().root, 'installed-plugins.json')
  }

  private async loadInstalled(): Promise<void> {
    const file = this.getInstalledFilePath()
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        await quarantineFile(file, error)
      }
      this.installed = new Map()
      return
    }
    try {
      const json = JSON.parse(raw) as unknown
      if (typeof json !== 'object' || json === null || Array.isArray(json)) {
        throw new Error('the installed-plugin store is not a JSON object')
      }
      const loaded = new Map<string, { installedAt: string; config: Record<string, string> }>()
      for (const [slug, record] of Object.entries(json as Record<string, unknown>)) {
        if (typeof record !== 'object' || record === null || Array.isArray(record)) {
          throw new Error(`installed plugin "${slug}" is not a record`)
        }
        const stored = record as { installedAt?: unknown; config?: unknown }
        if (stored.config !== undefined && (typeof stored.config !== 'object' || stored.config === null)) {
          throw new Error(`installed plugin "${slug}" has a malformed config`)
        }
        const config: Record<string, string> = {}
        for (const [k, v] of Object.entries((stored.config ?? {}) as Record<string, unknown>)) {
          config[k] = typeof v === 'string' && v.startsWith('enc:') ? unseal(v) : String(v)
        }
        loaded.set(slug, { installedAt: stored.installedAt as string, config })
      }
      this.installed = loaded
    } catch (error) {
      // Preserve the bytes: the next save would otherwise replace the only
      // copy of the sealed plugin configs.
      await quarantineFile(file, error)
      this.installed = new Map()
    }
  }

  private async saveInstalled(): Promise<void> {
    const obj: Record<string, { installedAt: string; config: Record<string, string> }> = {}
    for (const [slug, record] of this.installed) {
      const config: Record<string, string> = {}
      for (const [k, v] of Object.entries(record.config)) {
        config[k] = seal(String(v))
      }
      obj[slug] = { installedAt: record.installedAt, config }
    }
    // Atomic temp+rename: a crash mid-write can never truncate the store that
    // holds the sealed plugin credentials. 0600 because it holds ciphertext of
    // secrets (and legacy plaintext entries).
    await atomicWriteFile(this.getInstalledFilePath(), JSON.stringify(obj, null, 2), {
      mode: 0o600
    })
  }

  async loadCatalog(): Promise<MarketplacePlugin[]> {
    await this.loadInstalled()
    const dir = this.getResourceDir()
    const pluginsDir = join(dir, 'plugins')
    const results: MarketplacePlugin[] = []

    try {
      const catRaw = await fs.readFile(join(dir, 'catalog.json'), 'utf8')
      this.catalogMetadata = JSON.parse(catRaw)
    } catch {
      this.catalogMetadata = {
        schemaVersion: 1,
        catalogVersion: 'v1',
        updatedAt: new Date().toISOString(),
        order: [],
        featured: []
      }
    }

    try {
      const entries = await fs.readdir(pluginsDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const pluginFile = join(pluginsDir, entry.name, 'plugin.json')
        try {
          const raw = await fs.readFile(pluginFile, 'utf8')
          const plugin: MarketplacePlugin = JSON.parse(raw)
          plugin.installed = this.installed.has(plugin.slug)
          if (plugin.installed) {
            plugin.installedAt = this.installed.get(plugin.slug)?.installedAt
          }
          /* the catalog's own featured list, so the UI's Featured filter
             reflects the metadata instead of always reading empty */
          plugin.featured = this.catalogMetadata?.featured?.includes(plugin.slug) === true
          this.cache.set(plugin.slug, plugin)
          results.push(plugin)
        } catch {
          // skip malformed
        }
      }
    } catch {
      // dir not found
    }

    // Sort according to catalog order if present
    if (this.catalogMetadata?.order?.length) {
      const orderMap = new Map(this.catalogMetadata.order.map((s, idx) => [s, idx]))
      results.sort((a, b) => {
        const orderA = orderMap.get(a.slug) ?? 999
        const orderB = orderMap.get(b.slug) ?? 999
        return orderA - orderB
      })
    }

    return results
  }

  async getPlugin(slug: string): Promise<MarketplacePlugin | null> {
    if (this.cache.size === 0) {
      await this.loadCatalog()
    }
    return this.cache.get(slug) || null
  }

  async installPlugin(slug: string, config: Record<string, string> = {}): Promise<boolean> {
    const plugin = await this.getPlugin(slug)
    if (!plugin) throw new Error(`Plugin "${slug}" not found in catalog`)

    const validatedConfig = validatePluginConfig(config)
    const now = new Date().toISOString()
    this.installed.set(slug, { installedAt: now, config: validatedConfig })
    await this.saveInstalled()

    plugin.installed = true
    plugin.installedAt = now
    return true
  }

  async uninstallPlugin(slug: string): Promise<boolean> {
    const deleted = this.installed.delete(slug)
    if (deleted) {
      await this.saveInstalled()
      const plugin = this.cache.get(slug)
      if (plugin) {
        plugin.installed = false
        plugin.installedAt = undefined
      }
      return true
    }
    return false
  }

  getInstalledList(): Array<{ slug: string; installedAt: string }> {
    return Array.from(this.installed.entries()).map(([slug, data]) => ({
      slug,
      installedAt: data.installedAt
    }))
  }
}

export const marketplaceService = new MarketplaceService()
