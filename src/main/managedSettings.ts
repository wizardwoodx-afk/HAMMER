/**
 * Device-managed configuration, the local equivalent of an MDM profile: an
 * administrator drops a JSON file in an OS-standard location and the values in
 * it override user settings, lock the matching controls in the UI, and cannot
 * be changed from inside the app. Absent file means no policy — everything
 * behaves as before.
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { ManagedPolicy, McpServerConfig, PermissionMode, PublicSettings } from '@shared/types'

type LockableKey = 'allowShell' | 'dailyTokenCap' | 'defaultPermissionMode' | 'mcpAllowlist'

const PERMISSION_MODES: PermissionMode[] = ['plan', 'manual', 'auto', 'skip']

function defaultPolicyPath(): string {
  /* The env override selects a policy file: dev only, never in a packaged
   * build (a polluted launch env must not redirect the enterprise policy). */
  if (!app.isPackaged && process.env['SELFIMPULSE_MANAGED_SETTINGS']) {
    return process.env['SELFIMPULSE_MANAGED_SETTINGS']
  }
  switch (process.platform) {
    case 'win32':
      return join(process.env['ProgramData'] ?? 'C:\\ProgramData', 'SelfImpulse', 'managed-settings.json')
    case 'darwin':
      return '/Library/Application Support/SelfImpulse/managed-settings.json'
    default:
      return '/etc/selfimpulse/managed-settings.json'
  }
}

function parsePolicy(raw: string, source: string): ManagedPolicy | null {
  let value: Record<string, unknown>
  try {
    const parsed = JSON.parse(raw)
    value = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return null
  }

  const lockedKeys: LockableKey[] = []
  const policy: ManagedPolicy = { source, lockedKeys }

  if (typeof value.allowShell === 'boolean') {
    policy.allowShell = value.allowShell
    lockedKeys.push('allowShell')
  }
  if (typeof value.dailyTokenCap === 'number' && Number.isFinite(value.dailyTokenCap) && value.dailyTokenCap > 0) {
    policy.dailyTokenCap = Math.floor(value.dailyTokenCap)
    lockedKeys.push('dailyTokenCap')
  }
  if (typeof value.defaultPermissionMode === 'string' && PERMISSION_MODES.includes(value.defaultPermissionMode as PermissionMode)) {
    policy.defaultPermissionMode = value.defaultPermissionMode as PermissionMode
    lockedKeys.push('defaultPermissionMode')
  }
  if (Array.isArray(value.mcpAllowlist) && value.mcpAllowlist.every((entry) => typeof entry === 'string')) {
    policy.mcpAllowlist = (value.mcpAllowlist as string[]).map((entry) => entry.trim()).filter(Boolean)
    lockedKeys.push('mcpAllowlist')
  }

  return lockedKeys.length ? policy : null
}

let cache: { path: string; mtimeMs: number; policy: ManagedPolicy | null } | null = null

/**
 * The fail-closed policy for a policy file that exists but cannot be read:
 * no shell and no MCP servers until the file is readable again. Dropping to
 * "unmanaged" there would silently lift every enterprise restriction.
 */
function denyPolicy(source: string): ManagedPolicy {
  return {
    source,
    lockedKeys: ['allowShell', 'mcpAllowlist'],
    allowShell: false,
    mcpAllowlist: []
  }
}

export function loadManagedPolicy(): ManagedPolicy | null {
  const path = defaultPolicyPath()
  let mtimeMs: number
  try {
    mtimeMs = statSync(path).mtimeMs
  } catch {
    // Absent file means no policy at all.
    cache = { path, mtimeMs: -1, policy: null }
    return null
  }
  if (cache && cache.path === path && cache.mtimeMs === mtimeMs) return cache.policy
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    /* The file exists but cannot be read (permissions, a scanner holding
     * it). Keep the last policy loaded for this path; with nothing to keep,
     * deny. Not cached, so a later readable call retries. */
    const kept = cache && cache.path === path ? cache.policy : null
    return kept ?? denyPolicy(path)
  }
  const policy = parsePolicy(raw, path)
  cache = { path, mtimeMs, policy }
  return policy
}

export function isMcpServerAllowed(server: McpServerConfig, policy?: ManagedPolicy | null): boolean {
  const p = policy ?? loadManagedPolicy()
  if (!p?.mcpAllowlist) return true
  const allowed = new Set(p.mcpAllowlist.map((entry) => entry.toLowerCase()))
  return (
    allowed.has(server.name.toLowerCase()) ||
    allowed.has(server.id.toLowerCase()) ||
    (server.command ? allowed.has(server.command.toLowerCase()) : false) ||
    (server.url ? allowed.has(server.url.toLowerCase()) : false)
  )
}

export function applyManagedPolicy(settings: PublicSettings): PublicSettings {
  const policy = loadManagedPolicy()
  if (!policy) return { ...settings, managed: undefined }

  const next: PublicSettings = { ...settings, managed: policy }
  if (policy.allowShell !== undefined) next.allowShell = policy.allowShell
  if (policy.dailyTokenCap !== undefined) next.dailyTokenCap = policy.dailyTokenCap
  if (policy.defaultPermissionMode !== undefined) next.defaultPermissionMode = policy.defaultPermissionMode
  if (policy.mcpAllowlist) {
    next.mcpServers = settings.mcpServers.filter((server) => isMcpServerAllowed(server, policy))
  }
  return next
}
