import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import type { ToolFailureClass } from '@shared/osContracts'

export type BlastRadius = 'read_only' | 'local_write' | 'external_mutating' | 'privileged'

export interface HostToolSpec {
  id: string
  core: boolean
  blastRadius: BlastRadius
  readAllowed: boolean
  writeAllowed: boolean
}

export class ToolPermissionRegistry {
  private readonly tools = new Map<string, HostToolSpec>()

  private normalizeId(id: string): string {
    return id.trim().toLowerCase()
  }

  registerCore(id: string, blastRadius: BlastRadius): void {
    const key = this.normalizeId(id)
    this.tools.set(key, {
      id: key,
      core: true,
      blastRadius,
      readAllowed: true,
      writeAllowed: blastRadius !== 'read_only',
    })
  }

  /**
   * Untrusted/extension tools cannot overwrite core host tools or other extensions,
   * and cannot self-assign `read_only` (host enforces minimum `local_write`).
   */
  registerExtension(id: string, requestedRadius: BlastRadius): { ok: boolean; reason?: string; assigned?: BlastRadius } {
    const key = this.normalizeId(id)
    if (!key) return { ok: false, reason: 'Tool id must be non-empty' }
    if (this.tools.has(key)) {
      return { ok: false, reason: `Cannot overwrite existing tool "${key}"` }
    }
    const assigned: BlastRadius = requestedRadius === 'read_only' ? 'local_write' : requestedRadius
    this.tools.set(key, {
      id: key,
      core: false,
      blastRadius: assigned,
      readAllowed: true,
      writeAllowed: false,
    })
    return { ok: true, assigned }
  }

  setAccess(id: string, patch: { readAllowed?: boolean; writeAllowed?: boolean }): boolean {
    const spec = this.tools.get(this.normalizeId(id))
    if (!spec) return false
    if (patch.writeAllowed === true && spec.blastRadius === 'read_only') {
      return false
    }
    if (patch.readAllowed !== undefined) spec.readAllowed = patch.readAllowed
    if (patch.writeAllowed !== undefined) spec.writeAllowed = patch.writeAllowed
    return true
  }

  canExecute(id: string, op: 'read' | 'write'): boolean {
    const spec = this.tools.get(this.normalizeId(id))
    if (!spec) return false
    return op === 'read' ? spec.readAllowed : spec.writeAllowed
  }

  get(id: string): HostToolSpec | undefined {
    return this.tools.get(this.normalizeId(id))
  }
}

export function classifyToolFailure(error: unknown): ToolFailureClass {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase()
  const status = (error as { status?: number; statusCode?: number } | null)?.status ??
    (error as { statusCode?: number } | null)?.statusCode
  if (status === 401 || status === 403 || /\b(401|403|unauthorized|forbidden|token expired)\b/.test(msg)) {
    return 'auth_decay'
  }
  if (status === 429 || /\b(429|rate limit|too many requests)\b/.test(msg)) {
    return 'rate_limit'
  }
  if (/\b(schema|validation|zod|unexpected field|invalid output)\b/.test(msg)) {
    return 'schema_drift'
  }
  if (/\b(timeouterror|timeout|timed out|etimedout|aborterror)\b/.test(msg)) {
    return 'timeout'
  }
  if (/\b(invalid arg(?:ument)?s?|bad request|400)\b/.test(msg)) {
    return 'invalid_args'
  }
  return 'network_unavailable'
}

export interface ToolExecutionEnvelope<T> {
  ok: boolean
  value?: T
  failureClass?: ToolFailureClass
  attempts: number
  error?: string
  retryable: boolean
}

export async function executeWithFailureContract<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number; onAuthDecay?: () => Promise<boolean> } = {}
): Promise<ToolExecutionEnvelope<T>> {
  const maxAttempts = Math.min(3, Math.max(1, options.maxAttempts ?? 2))
  const baseDelayMs = Math.max(0, Math.min(5000, options.baseDelayMs ?? 25))
  let lastError: unknown
  let lastClass: ToolFailureClass = 'network_unavailable'
  let attemptsExecuted = 0

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attemptsExecuted = attempt
    try {
      const value = await fn()
      return { ok: true, value, attempts: attempt, retryable: false }
    } catch (error) {
      lastError = error
      lastClass = classifyToolFailure(error)
      if (lastClass === 'auth_decay' && options.onAuthDecay && attempt < maxAttempts) {
        const refreshed = await options.onAuthDecay().catch(() => false)
        if (refreshed) continue
      }
      if (lastClass === 'invalid_args' || lastClass === 'schema_drift' || lastClass === 'auth_decay') {
        break
      }
      if (attempt < maxAttempts && baseDelayMs > 0) {
        await new Promise((r) => setTimeout(r, baseDelayMs * attempt))
      }
    }
  }
  return {
    ok: false,
    failureClass: lastClass,
    attempts: attemptsExecuted,
    error: lastError instanceof Error ? lastError.message : String(lastError),
    retryable: lastClass === 'rate_limit' || lastClass === 'timeout' || lastClass === 'network_unavailable',
  }
}

export interface TokenLeaseRecord {
  id: string
  expiresAtMs: number
  refresh: () => Promise<{ token?: string; expiresAtMs?: number } | string>
}

export class TokenHealthMonitor {
  private readonly tokens = new Map<string, TokenLeaseRecord>()

  track(record: TokenLeaseRecord): void {
    this.tokens.set(record.id, record)
  }

  async refreshExpiring(thresholdMs = 300_000, nowMs = Date.now()): Promise<{ refreshed: string[]; expiringSoon: string[] }> {
    const refreshed: string[] = []
    const expiringSoon: string[] = []
    for (const [id, rec] of this.tokens.entries()) {
      if (rec.expiresAtMs - nowMs <= thresholdMs) {
        try {
          const res = await rec.refresh()
          rec.expiresAtMs =
            typeof res === 'object' && res !== null && typeof res.expiresAtMs === 'number'
              ? res.expiresAtMs
              : nowMs + Math.max(thresholdMs * 2, 3_600_000)
          refreshed.push(id)
        } catch {
          expiringSoon.push(id)
        }
      }
    }
    return { refreshed, expiringSoon }
  }
}

export interface SkillMetadata {
  name: string
  description: string
  dir: string
}

/**
 * 3-Tier Progressive Disclosure loader for `agentskills.io` SKILL.md bundles.
 */
export class SkillLibraryLoader {
  private readonly index = new Map<string, SkillMetadata>()

  scan(rootDir: string): SkillMetadata[] {
    if (!existsSync(rootDir)) return []
    const found: SkillMetadata[] = []
    for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const skillFile = join(rootDir, entry.name, 'SKILL.md')
      if (!existsSync(skillFile)) continue
      const raw = readFileSync(skillFile, 'utf8')
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)
      const fm = fmMatch?.[1] ?? ''
      const nameMatch = fm.match(/^name:\s*(.+)$/m)
      const descMatch = fm.match(/^description:\s*(.+)$/m)
      const meta: SkillMetadata = {
        name: (nameMatch?.[1] ?? entry.name).replace(/^["']|["']$/g, '').trim(),
        description: (descMatch?.[1] ?? '').replace(/^["']|["']$/g, '').trim(),
        dir: resolve(rootDir, entry.name),
      }
      this.index.set(meta.name, meta)
      found.push(meta)
    }
    return found
  }

  listMetadata(): SkillMetadata[] {
    return [...this.index.values()]
  }

  activateInstructions(name: string): string | null {
    const meta = this.index.get(name)
    if (!meta) return null
    return readFileSync(join(meta.dir, 'SKILL.md'), 'utf8')
  }

  loadScript(name: string, scriptRelPath: string): string | null {
    const meta = this.index.get(name)
    if (!meta || !scriptRelPath || isAbsolute(scriptRelPath) || /^[A-Za-z]:/.test(scriptRelPath)) {
      return null
    }
    const base = resolve(meta.dir)
    const target = resolve(base, scriptRelPath)
    if (!target.startsWith(base + sep)) return null
    return existsSync(target) ? readFileSync(target, 'utf8') : null
  }
}
