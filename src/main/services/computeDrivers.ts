/**
 * Compute Drivers — operator-declared remote/local execution environments
 * (Kubernetes clusters, SSH hosts, the local container runtime) as
 * validated descriptors with probe-gated readiness.
 *
 * This registry replaces a blanket "remote compute is fail-closed by
 * declaration" posture with configured fail-closed: a driver can be used
 * only when it exists, is enabled, and its last probe succeeded recently.
 * Probing is real — SSH reachability, cluster-info, and runtime version
 * checks through the same bounded exec the rest of the app uses — but the
 * probe transport is injectable so tests never touch a network or a shell.
 * The registry itself never deploys anything: execution stays with the
 * governed dispatch paths that consume a ready driver.
 *
 * Persisted as plain JSON at `<root>/compute-drivers/store.json`, written
 * atomically (see ../atomic) and loaded lazily on first use — the
 * constructor never touches getPaths(), so tests can pass a root dir. A
 * corrupt store is never silently overwritten: reads and mutations refuse
 * with ComputeDriverError. Construct exactly one instance and share it
 * (the wiring layer owns the singleton).
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFileSync } from '../atomic'
import { nowIso } from '../util'

/* ── Public shapes ───────────────────────────────────────────────────────── */

export type ComputeDriverKind = 'kubernetes' | 'ssh' | 'docker-local'

export const COMPUTE_DRIVER_KINDS: readonly ComputeDriverKind[] = [
  'kubernetes',
  'ssh',
  'docker-local'
]

export type ComputeProbeState = 'unknown' | 'ok' | 'failed'

export interface ComputeDriverDescriptor {
  id: string
  label: string
  kind: ComputeDriverKind
  enabled: boolean
  /** Cluster API URL (kubernetes) or `user@host` / `host` (ssh). Never credentials. */
  endpoint?: string
  namespace?: string
  contextName?: string
  capabilities: string[]
  probeState: ComputeProbeState
  lastProbeAt: string | null
  lastProbeDetail: string | null
  createdAt: string
  updatedAt: string
}

export interface RegisterComputeDriverInput {
  id: string
  label: string
  kind: ComputeDriverKind
  enabled?: boolean
  endpoint?: string
  namespace?: string
  contextName?: string
  capabilities?: string[]
}

export interface ComputeProbeResult {
  id: string
  ok: boolean
  detail: string
  checkedAt: string
}

/** Bounded process execution for probes; injectable for tests. */
export type ComputeExec = (
  file: string,
  args: string[],
  opts: { timeoutMs: number }
) => Promise<{ exitCode: number; stdout: string; stderr: string }>

/** Names-only probe facts handed to a transport. No credentials exist here. */
export interface ComputeProbeRequest {
  descriptor: ComputeDriverDescriptor
}

export type ComputeProbeTransport = (
  req: ComputeProbeRequest
) => Promise<{ ok: boolean; detail: string }>

/** Default freshness window for assertReady: a probe older than this no longer counts. */
export const COMPUTE_PROBE_FRESH_MS = 24 * 3_600_000
const PROBE_TIMEOUT_MS = 15_000

export class ComputeDriverError extends Error {
  override readonly name = 'ComputeDriverError'
}

/* ── Validation ──────────────────────────────────────────────────────────── */

const ID_RE = /^[a-z0-9][a-z0-9-_]{1,63}$/
const CAPABILITY_RE = /^[a-z][a-z0-9_-]{0,63}$/i
const NAMESPACE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const SSH_TARGET_RE = /^[A-Za-z0-9._-]+(@[A-Za-z0-9._-]+)?$/

const DEFAULT_CAPABILITIES: Record<ComputeDriverKind, string[]> = {
  kubernetes: ['deploy', 'scale'],
  ssh: ['deploy', 'shell'],
  'docker-local': ['deploy', 'shell']
}

function singleLine(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

export function normalizeComputeDriverInput(
  input: RegisterComputeDriverInput
): Omit<ComputeDriverDescriptor, 'probeState' | 'lastProbeAt' | 'lastProbeDetail' | 'createdAt' | 'updatedAt'> {
  if (!input || typeof input !== 'object') {
    throw new ComputeDriverError('A compute driver registration needs an object.')
  }
  const id = singleLine(input.id, 200).toLowerCase()
  if (!ID_RE.test(id)) {
    throw new ComputeDriverError(
      `Compute driver id "${singleLine(input.id, 200)}" is invalid: use 2-64 lowercase letters, digits, hyphens or underscores, starting with a letter or digit.`
    )
  }
  const label = singleLine(input.label, 200)
  if (!label) throw new ComputeDriverError('A compute driver needs a label.')
  const kind = input.kind
  if (!COMPUTE_DRIVER_KINDS.includes(kind)) {
    throw new ComputeDriverError(
      `Unknown compute driver kind "${String(kind)}": expected one of ${COMPUTE_DRIVER_KINDS.join(', ')}.`
    )
  }
  const endpoint = singleLine(input.endpoint, 1000)
  const namespace = singleLine(input.namespace, 100)
  const contextName = singleLine(input.contextName, 200)
  if (namespace && !NAMESPACE_RE.test(namespace)) {
    throw new ComputeDriverError(`Invalid namespace "${namespace}".`)
  }
  if (contextName && /\s/.test(contextName)) {
    throw new ComputeDriverError('A kubectl context name cannot contain spaces.')
  }
  if (kind === 'ssh') {
    if (!endpoint) {
      throw new ComputeDriverError('An ssh compute driver needs an endpoint (`user@host` or `host`).')
    }
    if (!SSH_TARGET_RE.test(endpoint) || endpoint.includes('://')) {
      throw new ComputeDriverError(
        `Invalid ssh endpoint "${endpoint}": expected \`user@host\` or \`host\` — no scheme, no credentials, no spaces.`
      )
    }
  }
  if (kind === 'kubernetes' && endpoint) {
    let parsed: URL
    try {
      parsed = new URL(endpoint)
    } catch {
      throw new ComputeDriverError(`Invalid kubernetes endpoint "${endpoint}": not a URL.`)
    }
    if (parsed.protocol !== 'https:') {
      throw new ComputeDriverError('A kubernetes endpoint must be an https URL.')
    }
    if (parsed.username || parsed.password) {
      throw new ComputeDriverError('A kubernetes endpoint must not embed credentials — use a kubeconfig context instead.')
    }
  }
  if (kind === 'docker-local' && endpoint) {
    throw new ComputeDriverError('A docker-local driver runs on this machine and takes no endpoint.')
  }
  if (kind !== 'kubernetes' && contextName) {
    throw new ComputeDriverError('A contextName only applies to kubernetes drivers.')
  }
  const rawCapabilities = input.capabilities ?? DEFAULT_CAPABILITIES[kind]
  if (!Array.isArray(rawCapabilities) || rawCapabilities.length === 0) {
    throw new ComputeDriverError('A compute driver needs at least one capability.')
  }
  const capabilities: string[] = []
  for (const capability of rawCapabilities) {
    const cleaned = singleLine(capability, 100)
    if (!CAPABILITY_RE.test(cleaned)) {
      throw new ComputeDriverError(`Invalid capability "${cleaned}".`)
    }
    if (!capabilities.includes(cleaned)) capabilities.push(cleaned)
  }
  return {
    id,
    label,
    kind,
    enabled: input.enabled !== false,
    ...(endpoint ? { endpoint } : {}),
    ...(namespace ? { namespace } : {}),
    ...(contextName ? { contextName } : {}),
    capabilities
  }
}

/* ── Default probe transport (real checks, bounded exec) ─────────────────── */

export const defaultComputeExec: ComputeExec = (file, args, opts) =>
  new Promise((resolveRun) => {
    execFile(
      file,
      args,
      { timeout: opts.timeoutMs, maxBuffer: 256 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) {
          resolveRun({ exitCode: 0, stdout: String(stdout), stderr: String(stderr) })
          return
        }
        const code = typeof error.code === 'number' ? error.code : 1
        resolveRun({
          exitCode: code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || error.message
        })
      }
    )
  })

function firstDetailLine(text: string): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean)
  return line ? line.slice(0, 300) : 'no output'
}

/** The real reachability checks per kind, through the injected exec. */
export function buildDefaultProbeTransport(exec: ComputeExec): ComputeProbeTransport {
  return async ({ descriptor }) => {
    try {
      if (descriptor.kind === 'ssh') {
        const target = descriptor.endpoint ?? ''
        const result = await exec(
          'ssh',
          ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', target, 'true'],
          { timeoutMs: PROBE_TIMEOUT_MS }
        )
        return result.exitCode === 0
          ? { ok: true, detail: `ssh ${target} answered (batch mode, exit 0).` }
          : { ok: false, detail: `ssh ${target} failed (exit ${result.exitCode}): ${firstDetailLine(result.stderr || result.stdout)}` }
      }
      if (descriptor.kind === 'kubernetes') {
        const args: string[] = []
        if (descriptor.contextName) args.push('--context', descriptor.contextName)
        if (descriptor.endpoint) args.push('--server', descriptor.endpoint)
        args.push('cluster-info', '--request-timeout=5s')
        const result = await exec('kubectl', args, { timeoutMs: PROBE_TIMEOUT_MS })
        return result.exitCode === 0
          ? { ok: true, detail: `cluster-info succeeded${descriptor.contextName ? ` for context ${descriptor.contextName}` : ''}.` }
          : { ok: false, detail: `kubectl cluster-info failed (exit ${result.exitCode}): ${firstDetailLine(result.stderr || result.stdout)}` }
      }
      const result = await exec('docker', ['version', '--format', '{{.Server.Version}}'], {
        timeoutMs: PROBE_TIMEOUT_MS
      })
      const version = result.stdout.trim()
      return result.exitCode === 0 && version
        ? { ok: true, detail: `container runtime answering (server ${version}).` }
        : { ok: false, detail: `container runtime check failed (exit ${result.exitCode}): ${firstDetailLine(result.stderr || result.stdout)}` }
    } catch (error) {
      return {
        ok: false,
        detail: `Probe could not run: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
}

/* ── Registry ────────────────────────────────────────────────────────────── */

interface ComputeDriverStore {
  version: 1
  drivers: ComputeDriverDescriptor[]
}

function parseStore(raw: string): ComputeDriverStore {
  const parsed = JSON.parse(raw) as Partial<ComputeDriverStore>
  if (parsed.version !== 1 || !Array.isArray(parsed.drivers)) {
    throw new ComputeDriverError('Compute driver store has an unexpected shape.')
  }
  const drivers: ComputeDriverDescriptor[] = []
  for (const entry of parsed.drivers) {
    if (!entry || typeof entry !== 'object') throw new ComputeDriverError('Compute driver store contains a malformed entry.')
    const normalized = normalizeComputeDriverInput(entry as unknown as RegisterComputeDriverInput)
    const probeState = entry.probeState === 'ok' || entry.probeState === 'failed' ? entry.probeState : 'unknown'
    drivers.push({
      ...normalized,
      enabled: entry.enabled !== false,
      probeState,
      lastProbeAt: typeof entry.lastProbeAt === 'string' ? entry.lastProbeAt : null,
      lastProbeDetail: typeof entry.lastProbeDetail === 'string' ? entry.lastProbeDetail : null,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : '',
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : ''
    })
  }
  return { version: 1, drivers }
}

export class ComputeDriverRegistry {
  private readonly rootDirOverride?: string
  private readonly now: () => string
  private readonly nowMs: () => number
  private readonly exec: ComputeExec
  private loaded = false
  private corrupt = false
  private store: ComputeDriverDescriptor[] = []

  /**
   * @param opts.rootDir Data root for tests; the store lives at
   *   `<root>/compute-drivers/store.json`. Omit in production to resolve
   *   through getPaths() lazily on first use.
   * @param opts.exec Process executor for probes (tests inject a fake).
   */
  constructor(opts?: { rootDir?: string; now?: () => string; nowMs?: () => number; exec?: ComputeExec }) {
    this.rootDirOverride = opts?.rootDir?.trim() ? opts.rootDir.trim() : undefined
    this.now = opts?.now ?? nowIso
    this.nowMs = opts?.nowMs ?? (() => Date.now())
    this.exec = opts?.exec ?? defaultComputeExec
  }

  private storePath(): string {
    const root = this.rootDirOverride ?? getPaths().root
    return join(root, 'compute-drivers', 'store.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    let raw: string
    try {
      const file = this.storePath()
      if (!existsSync(file)) return
      raw = readFileSync(file, 'utf8')
    } catch {
      this.corrupt = true
      return
    }
    try {
      this.store = parseStore(raw).drivers
    } catch {
      this.corrupt = true
    }
  }

  private assertReadable(): void {
    this.ensureLoaded()
    if (this.corrupt) {
      throw new ComputeDriverError(
        'Compute drivers cannot be opened: the store file is corrupt or unreadable. ' +
          'It was left unchanged — nothing was deleted or overwritten.'
      )
    }
  }

  /** Persist first, swap the cache only on success. */
  private commit(next: ComputeDriverDescriptor[]): void {
    const store: ComputeDriverStore = { version: 1, drivers: next }
    atomicWriteFileSync(this.storePath(), JSON.stringify(store, null, 2))
    this.store = next
  }

  register(input: RegisterComputeDriverInput): ComputeDriverDescriptor {
    const normalized = normalizeComputeDriverInput(input)
    this.assertReadable()
    if (this.store.some((driver) => driver.id === normalized.id)) {
      throw new ComputeDriverError(
        `Compute driver "${normalized.id}" is already registered (duplicate id). Registration never overwrites — remove that id first if it should be replaced.`
      )
    }
    const at = this.now()
    const descriptor: ComputeDriverDescriptor = {
      ...normalized,
      probeState: 'unknown',
      lastProbeAt: null,
      lastProbeDetail: null,
      createdAt: at,
      updatedAt: at
    }
    this.commit([...this.store, descriptor])
    return { ...descriptor, capabilities: [...descriptor.capabilities] }
  }

  list(): ComputeDriverDescriptor[] {
    this.assertReadable()
    return this.store.map((d) => ({ ...d, capabilities: [...d.capabilities] }))
  }

  get(id: string): ComputeDriverDescriptor | undefined {
    this.assertReadable()
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    const found = this.store.find((d) => d.id === key)
    return found ? { ...found, capabilities: [...found.capabilities] } : undefined
  }

  remove(id: string): boolean {
    this.assertReadable()
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    if (!this.store.some((d) => d.id === key)) return false
    this.commit(this.store.filter((d) => d.id !== key))
    return true
  }

  /**
   * Probe one driver (real transport by default; injectable for tests).
   * The outcome is persisted on the descriptor either way — a failed probe
   * is recorded honestly, never hidden.
   */
  async probe(id: string, transport?: ComputeProbeTransport): Promise<ComputeProbeResult> {
    this.assertReadable()
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    const found = this.store.find((d) => d.id === key)
    if (!found) {
      throw new ComputeDriverError(`Compute driver registry has no driver registered as "${String(id ?? '')}".`)
    }
    const run = transport ?? buildDefaultProbeTransport(this.exec)
    const checkedAt = this.now()
    let outcome: { ok: boolean; detail: string }
    try {
      outcome = await run({ descriptor: { ...found, capabilities: [...found.capabilities] } })
    } catch (error) {
      outcome = {
        ok: false,
        detail: `Probe transport threw: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    const updated: ComputeDriverDescriptor = {
      ...found,
      probeState: outcome.ok ? 'ok' : 'failed',
      lastProbeAt: checkedAt,
      lastProbeDetail: outcome.detail,
      updatedAt: checkedAt
    }
    this.commit(this.store.map((d) => (d.id === key ? updated : d)))
    return { id: key, ok: outcome.ok, detail: outcome.detail, checkedAt }
  }

  /**
   * The readiness gate execution paths call: the driver must exist, be
   * enabled, and have a successful probe within the freshness window.
   * Anything else refuses with a typed reason — configured fail-closed.
   */
  assertReady(id: string, opts?: { maxProbeAgeMs?: number }): ComputeDriverDescriptor {
    this.assertReadable()
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    const found = this.store.find((d) => d.id === key)
    if (!found) {
      throw new ComputeDriverError(`Compute driver "${String(id ?? '')}" is not registered.`)
    }
    if (!found.enabled) {
      throw new ComputeDriverError(`Compute driver "${key}" is disabled.`)
    }
    if (found.probeState !== 'ok' || !found.lastProbeAt) {
      throw new ComputeDriverError(
        `Compute driver "${key}" has no successful probe on record (state: ${found.probeState}). Probe it before use.`
      )
    }
    const maxAge = opts?.maxProbeAgeMs ?? COMPUTE_PROBE_FRESH_MS
    const probedMs = Date.parse(found.lastProbeAt)
    if (!Number.isFinite(probedMs) || this.nowMs() - probedMs > maxAge) {
      throw new ComputeDriverError(
        `Compute driver "${key}" was last probed at ${found.lastProbeAt}, outside the ${Math.round(maxAge / 3_600_000)}h freshness window. Re-probe before use.`
      )
    }
    return { ...found, capabilities: [...found.capabilities] }
  }
}
