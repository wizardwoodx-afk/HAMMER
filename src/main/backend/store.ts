import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'

/**
 * Move a corrupt collection file aside instead of letting the next save
 * overwrite it with the fallback. The bytes stay recoverable next to the
 * live file as `<file>.corrupt-<timestamp>`; the console error is the
 * operator-visible signal. Best effort: if the rename itself fails we
 * still return the fallback in memory but never silently pretend the
 * on-disk data was fine.
 */
function quarantineCorruptFile(file: string, cause: unknown): boolean {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const aside = `${file}.corrupt-${stamp}`
  console.error(
    `[backend-store] corrupt collection file ${file} — quarantined to ${aside}; ` +
      `continuing with an empty collection. Cause:`,
    cause instanceof Error ? cause.message : String(cause)
  )
  try {
    renameSync(file, aside)
    return true
  } catch {
    console.error(
      `[backend-store] could not quarantine ${file}; writes are paused to avoid overwriting it.`
    )
    return false
  }
}

function uniqueTmpPath(file: string): string {
  /* Per-writer temp name: a fixed `${file}.tmp` lets two processes sharing
   * a dir race on the same temp path (last rename wins, stale snapshot). */
  return `${file}.tmp-${process.pid}-${randomUUID()}`
}

/**
 * Atomic write of one collection. A failed write must never take the app
 * down: the in-memory collection is still authoritative and the next save
 * retries, so the error is logged (the operator-visible signal) and the
 * collection keeps its data. The temp file is ours, so it is cleaned up
 * instead of accumulating beside the live file.
 */
function writeCollection(file: string, data: unknown): void {
  const tmp = uniqueTmpPath(file)
  let fd: number | null = null
  try {
    mkdirSync(dirname(file), { recursive: true })
    fd = openSync(tmp, 'w', 0o600)
    writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    renameSync(tmp, file)
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore close failure during rollback */
      }
    }
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* best effort: a leftover temp file is harmless, a crash is not */
    }
    console.error(
      `[backend-store] could not save ${file}; keeping the in-memory collection. Cause:`,
      err instanceof Error ? err.message : String(err)
    )
  }
}

/**
 * Tiny atomic JSON collection. One file per collection under the backend root.
 */
export class Collection<T extends { id: string }> {
  readonly file: string
  private data: T[]
  private readonly fallback: T[]
  private writeTimer: NodeJS.Timeout | null = null
  private quarantineFailed = false

  constructor(file: string, fallback: T[]) {
    this.file = file
    this.fallback = fallback
    this.data = this.read()
  }

  private read(): T[] {
    let raw: string
    try {
      raw = readFileSync(this.file, 'utf8')
    } catch (err) {
      /* Missing file = fresh collection. Any other read failure (locked,
       * permissions) is NOT an empty collection — pause writes if quarantine
       * fails so the original file is never silently overwritten. */
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return structuredClone(this.fallback)
      }
      this.quarantineFailed = !quarantineCorruptFile(this.file, err)
      return structuredClone(this.fallback)
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) throw new Error('collection file is not a JSON array')
      return parsed as T[]
    } catch (err) {
      /* Corrupt JSON must never be silently replaced by the fallback and
       * then overwritten on the next debounced save (total data loss). */
      this.quarantineFailed = !quarantineCorruptFile(this.file, err)
      return structuredClone(this.fallback)
    }
  }

  private flush(): void {
    if (this.quarantineFailed) {
      console.error(
        `[backend-store] refusing to overwrite ${this.file} because quarantining the unreadable original failed.`
      )
      return
    }
    writeCollection(this.file, this.data)
  }

  save(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer)
    this.writeTimer = setTimeout(() => this.flush(), 120)
  }

  flushNow(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer)
    this.writeTimer = null
    this.flush()
  }

  all(): T[] {
    return this.data
  }

  find(predicate: (item: T) => boolean): T | undefined {
    return this.data.find(predicate)
  }

  findById(id: string): T | undefined {
    return this.data.find((item) => item.id === id)
  }

  insert(item: T): T {
    this.data.push(item)
    this.save()
    return item
  }

  update(id: string, patch: Partial<T>): T | null {
    const item = this.data.find((entry) => entry.id === id)
    if (!item) return null
    Object.assign(item, patch)
    this.save()
    return item
  }

  remove(id: string): boolean {
    const index = this.data.findIndex((entry) => entry.id === id)
    if (index === -1) return false
    this.data.splice(index, 1)
    this.save()
    return true
  }

  replace(items: T[]): void {
    this.data = items
    this.save()
  }
}

/** A collection whose records carry arbitrary keys rather than an `id`. */
export class KeyedCollection<T extends Record<string, unknown>> {
  readonly file: string
  private data: Record<string, T>
  private readonly fallback: Record<string, T>
  private writeTimer: NodeJS.Timeout | null = null

  constructor(file: string, fallback: Record<string, T>) {
    this.file = file
    this.fallback = fallback
    this.data = this.read()
  }

  private read(): Record<string, T> {
    let raw: string
    try {
      raw = readFileSync(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return structuredClone(this.fallback)
      }
      quarantineCorruptFile(this.file, err)
      return structuredClone(this.fallback)
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('keyed collection file is not a JSON object')
      }
      return parsed as Record<string, T>
    } catch (err) {
      quarantineCorruptFile(this.file, err)
      return structuredClone(this.fallback)
    }
  }

  private flush(): void {
    writeCollection(this.file, this.data)
  }

  save(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer)
    this.writeTimer = setTimeout(() => this.flush(), 120)
  }

  flushNow(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer)
    this.writeTimer = null
    this.flush()
  }

  all(): Record<string, T> {
    return this.data
  }

  get(key: string): T | undefined {
    return this.data[key]
  }

  set(key: string, value: T): T {
    this.data[key] = value
    this.save()
    return value
  }

  update(key: string, patch: Partial<T>): T | null {
    const current = this.data[key]
    if (!current) return null
    Object.assign(current, patch)
    this.save()
    return current
  }

  remove(key: string): boolean {
    if (!(key in this.data)) return false
    delete this.data[key]
    this.save()
    return true
  }
}

export interface BackendSession {
  id: string
  title: string
  agentId: string
  createdAt: number
  updatedAt: number
  usage: number
  [key: string]: unknown
}

export interface BackendMessage {
  id: string
  sessionId: string
  role: string
  content: string
  createdAt: number
  agentId?: string
  usage?: { prompt?: number; completion?: number; total?: number }
  [key: string]: unknown
}

export interface BackendAgent {
  id: string
  name: string
  role: string
  description: string
  prompt: string
  tools: string[]
  color: string
  [key: string]: unknown
}

export interface BackendTeam {
  id: string
  name: string
  leader: string
  members: string[]
  description: string
  [key: string]: unknown
}

export interface BackendMemory {
  id: string
  text: string
  scope: string
  tags: string[]
  source: string
  createdAt: number
  [key: string]: unknown
}

export interface BackendUsageBucket {
  id: string
  day: string
  agentId: string
  prompt: number
  completion: number
  total: number
  calls: number
  [key: string]: unknown
}

export interface BackendMcpServer {
  id: string
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  enabled: boolean
  [key: string]: unknown
}

/** The backend's own collection store. */
export class BackendStore {
  readonly dir: string
  readonly sessions: Collection<BackendSession>
  readonly messages: Collection<BackendMessage>
  readonly agents: Collection<BackendAgent>
  readonly teams: Collection<BackendTeam>
  readonly memories: Collection<BackendMemory>
  readonly usage: Collection<BackendUsageBucket>
  readonly settings: KeyedCollection<Record<string, unknown>>
  readonly mcpServers: Collection<BackendMcpServer>

  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
    const file = (name: string): string => join(dir, `${name}.json`)

    this.sessions = new Collection<BackendSession>(file('sessions'), [])
    this.messages = new Collection<BackendMessage>(file('messages'), [])
    this.agents = new Collection<BackendAgent>(file('agents'), [])
    this.teams = new Collection<BackendTeam>(file('teams'), [])
    this.memories = new Collection<BackendMemory>(file('memories'), [])
    this.usage = new Collection<BackendUsageBucket>(file('usage'), [])
    this.settings = new KeyedCollection<Record<string, unknown>>(file('settings'), {})
    this.mcpServers = new Collection<BackendMcpServer>(file('mcp-servers'), [])
  }

  flush(): void {
    const collections = [
      this.sessions,
      this.messages,
      this.agents,
      this.teams,
      this.memories,
      this.usage,
      this.settings,
      this.mcpServers
    ]
    for (const collection of collections) collection.flushNow()
  }

  hasFile(name: string): boolean {
    return existsSync(join(this.dir, `${name}.json`))
  }
}
