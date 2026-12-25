/**
 * The durable home of the person's permission rules: one JSON file under the
 * app data root (`permissions/rules.json`), written atomically, read back
 * forgivingly (a corrupt file quarantines to `.corrupt-<ts>` and the store
 * starts empty rather than trusting a half-written list — the same law the
 * other durable stores keep). Loaded once into memory; the governed path
 * reads the cache synchronously on every tool call.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { atomicWriteJson, readJson } from '../../util'
import {
  evaluatePermissionRules,
  type PermissionRule,
  type PermissionRuleAction
} from './permissionRules'

const RULES_FILE = 'rules.json'

function isRuleAction(value: unknown): value is PermissionRuleAction {
  return value === 'allow' || value === 'ask' || value === 'deny'
}

function reviveRule(row: unknown): PermissionRule | null {
  if (!row || typeof row !== 'object') return null
  const r = row as Partial<PermissionRule>
  if (
    typeof r.id !== 'string' || !r.id ||
    typeof r.tool !== 'string' || !r.tool.trim() ||
    typeof r.pattern !== 'string' || !r.pattern.trim() ||
    !isRuleAction(r.action)
  ) {
    return null
  }
  return {
    id: r.id,
    tool: r.tool.trim().slice(0, 80),
    pattern: r.pattern.trim().slice(0, 300),
    action: r.action,
    createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : new Date(0).toISOString()
  }
}

export class PermissionRulesStore {
  private cache: PermissionRule[] | null = null
  private loadPromise: Promise<void> | null = null

  constructor(private readonly dir: () => string = () => join(getPaths().root, 'permissions')) {}

  private file(): string {
    return join(this.dir(), RULES_FILE)
  }

  /** Idempotent lazy load; sync readers call `evaluate` which kicks this. */
  ensureLoaded(): Promise<void> {
    if (this.cache) return Promise.resolve()
    this.loadPromise ??= (async () => {
      try {
        const rows = await readJson<unknown[]>(this.file(), [])
        this.cache = Array.isArray(rows)
          ? rows.map(reviveRule).filter((r): r is PermissionRule => r !== null)
          : []
      } catch {
        this.cache = []
      }
    })()
    return this.loadPromise
  }

  /** The current rules (sync cache; kicks the lazy load on first read). */
  list(): PermissionRule[] {
    void this.ensureLoaded()
    return [...(this.cache ?? [])]
  }

  evaluate(tool: string, subject: string): PermissionRule | null {
    void this.ensureLoaded()
    return evaluatePermissionRules(this.cache ?? [], tool, subject)
  }

  async add(input: { tool: string; pattern: string; action: PermissionRuleAction }): Promise<PermissionRule> {
    const tool = typeof input?.tool === 'string' ? input.tool.trim().slice(0, 80) : ''
    const pattern = typeof input?.pattern === 'string' ? input.pattern.trim().slice(0, 300) : ''
    if (!tool) throw new Error('A rule needs a tool name (or * for every tool).')
    if (!pattern) throw new Error('A rule needs a pattern.')
    if (!isRuleAction(input?.action)) throw new Error('A rule action must be allow, ask, or deny.')
    await this.ensureLoaded()
    const rule: PermissionRule = {
      id: `rule_${randomUUID().slice(0, 8)}`,
      tool,
      pattern,
      action: input.action,
      createdAt: new Date().toISOString()
    }
    this.cache = [...(this.cache ?? []), rule]
    this.loadPromise = null
    await atomicWriteJson(this.file(), this.cache)
    return rule
  }

  async remove(id: string): Promise<boolean> {
    await this.ensureLoaded()
    const before = this.cache?.length ?? 0
    this.cache = (this.cache ?? []).filter((r) => r.id !== id)
    if ((this.cache?.length ?? 0) === before) return false
    this.loadPromise = null
    await atomicWriteJson(this.file(), this.cache ?? [])
    return true
  }
}

export const permissionRulesStore = new PermissionRulesStore()
