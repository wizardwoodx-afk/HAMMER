/**
 * External Agent Adapters — a registry of operator-declared external agent
 * runtimes, turned into tool specs for the governed dispatch path.
 *
 * A descriptor declares ONE external runtime in our own terms: a stable id,
 * a label, a protocol kind (`cli` | `http` | `mcp`), exactly one launch
 * template (a command template for `cli`, a URL template for `http`, either
 * for `mcp`), declared capabilities, an optional default model, and the
 * NAMES of environment variables the runtime may need. Values are never
 * stored here: a name in `envBindings` is resolved by the wiring layer at
 * run time (the Credential Proxy's per-principal injection is the intended
 * door), so a descriptor — and anything derived from it — can be shown to a
 * model without leaking a secret.
 *
 * v1 executes nothing. This module registers descriptors, builds
 * AgentTool-shaped specs from them, and probes them only through an injected
 * transport function supplied by the caller. Actually running an external
 * runtime goes through the existing governed dispatch (policy, approval,
 * journal) when the wiring layer registers an executor; without one, a
 * built tool refuses honestly instead of faking a run.
 *
 * Per-principal scoping (mirrors the Credential Proxy's fail-closed scope
 * rule): `usableBy` empty means owner-only (the owner principal, by default
 * EXTERNAL_ADAPTER_OWNER_PRINCIPAL). A non-empty list is exhaustive — the
 * owner is included only when listed. A missing/blank principal can use
 * nothing. Specs and tools for a principal exclude every adapter it cannot
 * use, and every disabled adapter.
 *
 * Persisted as plain JSON at `<root>/external-adapters/store.json`, written
 * atomically (see ../atomic) and loaded lazily on first use — the
 * constructor never touches `getPaths()`, so tests can pass a root dir. A
 * corrupt store is never silently overwritten: reads and mutations refuse
 * with ExternalAdapterError. Construct exactly one instance and share it
 * (the wiring layer owns the singleton); a second instance would cache a
 * stale view of the same file.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFileSync } from '../atomic'
import { nowIso, truncate } from '../util'
import type { AgentTool } from '../agent/tools/types'

/* ── Public shapes ───────────────────────────────────────────────────────── */

export type ExternalAdapterKind = 'cli' | 'http' | 'mcp'

export const EXTERNAL_ADAPTER_KINDS: readonly ExternalAdapterKind[] = ['cli', 'http', 'mcp']

/** The principal an adapter with an empty `usableBy` list belongs to. */
export const EXTERNAL_ADAPTER_OWNER_PRINCIPAL = 'owner'

export interface ExternalAdapterDescriptor {
  id: string
  label: string
  kind: ExternalAdapterKind
  /** Launch command template (cli, or stdio-style mcp). Stored, never run here. */
  commandTemplate?: string
  /** Endpoint URL template (http, or URL-style mcp). Credentials in URLs are refused. */
  urlTemplate?: string
  description?: string
  capabilities: string[]
  defaultModel?: string
  /** Environment variable NAMES the runtime may need. Never values. */
  envBindings: string[]
  /** Principals allowed to use this adapter. Empty = owner-only (see header). */
  usableBy: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface RegisterExternalAdapterInput {
  id: string
  label: string
  kind: ExternalAdapterKind
  commandTemplate?: string
  urlTemplate?: string
  description?: string
  capabilities: string[]
  defaultModel?: string
  envBindings?: string[]
  usableBy?: string[]
  enabled?: boolean
}

/** A model-facing tool spec derived from a descriptor. No execute function. */
export interface ExternalAdapterToolSpec {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  sideEffect: 'execute' | 'network'
  risk: 'medium'
  approval: 'policy'
}

export interface ExternalAdapterRunRequest {
  descriptor: ExternalAdapterDescriptor
  prompt: string
  model?: string
  tool?: string
  principalId?: string
}

/**
 * The wiring layer's run path for an external runtime. Injected by whoever
 * registers the tools with the governed dispatch; this module never spawns
 * a process or fetches a URL itself.
 */
export type ExternalAdapterExecutor = (
  req: ExternalAdapterRunRequest
) => Promise<{ content: string; isError?: boolean } | string>

/** Names-only facts handed to a probe transport. No values, no scopes. */
export interface ExternalAdapterProbeRequest {
  adapterId: string
  kind: ExternalAdapterKind
  commandTemplate?: string
  urlTemplate?: string
  capabilities: string[]
  defaultModel?: string
  envBindingNames: string[]
}

export type ExternalAdapterProbeTransport = (
  req: ExternalAdapterProbeRequest
) => Promise<{ ok: boolean; detail?: string }>

export interface ExternalAdapterProbeResult {
  adapterId: string
  ok: boolean
  detail: string
  checkedAt: string
}

export class ExternalAdapterError extends Error {
  override readonly name: string = 'ExternalAdapterError'
}

/* ── Validation ──────────────────────────────────────────────────────────── */

const ID_RE = /^[a-z0-9][a-z0-9-_]{1,63}$/
const CAPABILITY_RE = /^[a-z][a-z0-9_-]{0,63}$/i
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const MAX_TEMPLATE_CHARS = 2000
const MAX_URL_CHARS = 2000
const MAX_LABEL_CHARS = 120
const MAX_DESCRIPTION_CHARS = 500
const MAX_MODEL_CHARS = 128
const MAX_PRINCIPAL_CHARS = 128

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value)
}

function normalizeId(raw: unknown): string {
  const id = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!ID_RE.test(id)) {
    throw new ExternalAdapterError(
      `External adapter id "${String(raw ?? '')}" is not valid: an id must match ${ID_RE.source} (2-64 characters, starting with a letter or digit).`
    )
  }
  return id
}

function normalizeLabel(raw: unknown): string {
  const label = typeof raw === 'string' ? raw.trim() : ''
  if (!label || label.length > MAX_LABEL_CHARS || hasControlChars(label)) {
    throw new ExternalAdapterError(
      'An external adapter needs a label (1-120 printable characters).'
    )
  }
  return label
}

function normalizeKind(raw: unknown): ExternalAdapterKind {
  if (typeof raw === 'string' && (EXTERNAL_ADAPTER_KINDS as readonly string[]).includes(raw)) {
    return raw as ExternalAdapterKind
  }
  throw new ExternalAdapterError(
    `External adapter kind "${String(raw ?? '')}" is unknown: expected one of ${EXTERNAL_ADAPTER_KINDS.join(', ')}.`
  )
}

function optionalTemplate(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new ExternalAdapterError(`External adapter ${field} must be text when it is given.`)
  }
  const trimmed = raw.trim()
  return trimmed ? trimmed : undefined
}

function normalizeCommandTemplate(raw: string, id: string): string {
  if (raw.length > MAX_TEMPLATE_CHARS || hasControlChars(raw)) {
    throw new ExternalAdapterError(
      `External adapter "${id}" command template is too long or carries control characters.`
    )
  }
  return raw
}

function normalizeUrlTemplate(raw: string, id: string): string {
  if (raw.length > MAX_URL_CHARS || hasControlChars(raw)) {
    throw new ExternalAdapterError(
      `External adapter "${id}" URL template is too long or carries control characters.`
    )
  }
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([\s\S]*)$/i.exec(raw)
  if (!match) {
    throw new ExternalAdapterError(
      `External adapter "${id}" URL template must be an absolute http(s) URL.`
    )
  }
  const protocol = `${match[1]!.toLowerCase()}:`
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new ExternalAdapterError(
      `External adapter "${id}" URL template must use http or https (got "${protocol}").`
    )
  }
  const authority = match[2]!
  if (authority.includes('{') || authority.includes('}')) {
    throw new ExternalAdapterError(
      `External adapter "${id}" URL template carries a placeholder in the host: placeholders belong in the path or query, never in the authority.`
    )
  }
  let url: URL
  try {
    url = new URL(raw.replace(/\{[^{}]*\}/g, 'x'))
  } catch {
    throw new ExternalAdapterError(`External adapter "${id}" URL template does not parse as a URL.`)
  }
  if (url!.username || url!.password) {
    throw new ExternalAdapterError(
      `External adapter "${id}" URL template carries embedded credentials in the authority: name the credential in envBindings and let the wiring layer inject it instead.`
    )
  }
  return raw
}

function normalizeCapabilities(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new ExternalAdapterError(
      'An external adapter needs capabilities: an array of capability names it declares.'
    )
  }
  const out: string[] = []
  for (const entry of raw) {
    const capability = typeof entry === 'string' ? entry.trim().toLowerCase() : ''
    if (!CAPABILITY_RE.test(capability)) {
      throw new ExternalAdapterError(
        `External adapter capability "${String(entry ?? '')}" is not valid: capabilities are lowercase words such as "code" or "shell".`
      )
    }
    if (!out.includes(capability)) out.push(capability)
  }
  if (!out.length) {
    throw new ExternalAdapterError(
      'An external adapter needs at least one capability: declare what the runtime can do, or register nothing.'
    )
  }
  return out
}

function normalizeEnvBindings(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new ExternalAdapterError('External adapter envBindings must be an array of variable names.')
  }
  const out: string[] = []
  for (const entry of raw) {
    const name = typeof entry === 'string' ? entry.trim() : ''
    if (!ENV_NAME_RE.test(name) || name.length > 128) {
      throw new ExternalAdapterError(
        `External adapter envBindings entry "${String(entry ?? '')}" is not an environment variable name: bindings carry names only, never values — resolve a value through the credential injection door at run time.`
      )
    }
    if (!out.includes(name)) out.push(name)
  }
  return out
}

function normalizeUsableBy(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new ExternalAdapterError('External adapter usableBy must be an array of principal ids.')
  }
  const out: string[] = []
  for (const entry of raw) {
    const principal = typeof entry === 'string' ? entry.trim() : ''
    if (!principal || principal.length > MAX_PRINCIPAL_CHARS || /\s/.test(principal)) {
      throw new ExternalAdapterError(
        `External adapter usableBy entry "${String(entry ?? '')}" is not a principal id.`
      )
    }
    if (!out.includes(principal)) out.push(principal)
  }
  return out
}

function normalizeDefaultModel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new ExternalAdapterError('External adapter defaultModel must be text when it is given.')
  }
  const model = raw.trim()
  if (!model) return undefined
  if (model.length > MAX_MODEL_CHARS || /\s/.test(model) || hasControlChars(model)) {
    throw new ExternalAdapterError(
      'External adapter defaultModel must be one short name with no spaces.'
    )
  }
  return model
}

function normalizeDescription(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new ExternalAdapterError('External adapter description must be text when it is given.')
  }
  const description = raw.trim()
  if (!description) return undefined
  if (description.length > MAX_DESCRIPTION_CHARS || hasControlChars(description)) {
    throw new ExternalAdapterError('External adapter description is too long or carries control characters.')
  }
  return description
}

/**
 * Validate and normalize a registration input (also used to re-validate
 * records read back from the store, so a tampered file cannot smuggle an
 * invalid descriptor past the door). Throws ExternalAdapterError.
 */
export function normalizeExternalAdapterInput(
  input: unknown
): Omit<ExternalAdapterDescriptor, 'createdAt' | 'updatedAt'> {
  if (!isRecord(input)) {
    throw new ExternalAdapterError('An external adapter descriptor must be an object.')
  }
  const id = normalizeId(input.id)
  const label = normalizeLabel(input.label)
  const kind = normalizeKind(input.kind)
  const commandTemplate = optionalTemplate(input.commandTemplate, 'commandTemplate')
  const urlTemplate = optionalTemplate(input.urlTemplate, 'urlTemplate')
  if (commandTemplate && urlTemplate) {
    throw new ExternalAdapterError(
      `External adapter "${id}" gives both a command template and a URL template: declare exactly one endpoint per adapter.`
    )
  }
  if (kind === 'cli' && !commandTemplate) {
    throw new ExternalAdapterError(
      `External adapter "${id}" is a cli adapter and needs a commandTemplate to launch.`
    )
  }
  if (kind === 'http' && !urlTemplate) {
    throw new ExternalAdapterError(
      `External adapter "${id}" is an http adapter and needs a urlTemplate endpoint.`
    )
  }
  if (kind === 'mcp' && !commandTemplate && !urlTemplate) {
    throw new ExternalAdapterError(
      `External adapter "${id}" is an mcp adapter and needs a commandTemplate or a urlTemplate endpoint.`
    )
  }
  const enabled =
    input.enabled === undefined ? true : input.enabled
  if (typeof enabled !== 'boolean') {
    throw new ExternalAdapterError(`External adapter "${id}" enabled must be true or false.`)
  }
  const defaultModel = normalizeDefaultModel(input.defaultModel)
  const description = normalizeDescription(input.description)
  return {
    id,
    label,
    kind,
    ...(commandTemplate ? { commandTemplate: normalizeCommandTemplate(commandTemplate, id) } : {}),
    ...(urlTemplate ? { urlTemplate: normalizeUrlTemplate(urlTemplate, id) } : {}),
    ...(description ? { description } : {}),
    capabilities: normalizeCapabilities(input.capabilities),
    ...(defaultModel ? { defaultModel } : {}),
    envBindings: normalizeEnvBindings(input.envBindings),
    usableBy: normalizeUsableBy(input.usableBy),
    enabled
  }
}

/* ── Principal scoping ───────────────────────────────────────────────────── */

/**
 * May `principalId` use this adapter? Empty `usableBy` = owner-only;
 * non-empty = exhaustive list. A blank principal may use nothing.
 */
export function isExternalAdapterUsableBy(
  descriptor: Pick<ExternalAdapterDescriptor, 'usableBy'>,
  principalId: string | undefined | null,
  ownerPrincipalId: string = EXTERNAL_ADAPTER_OWNER_PRINCIPAL
): boolean {
  const principal = typeof principalId === 'string' ? principalId.trim() : ''
  if (!principal) return false
  const usableBy = descriptor.usableBy ?? []
  if (!usableBy.length) return principal === ownerPrincipalId
  return usableBy.includes(principal)
}

/* ── Descriptor → spec / tool bridge (executes nothing) ──────────────────── */

function toolNameFor(descriptor: Pick<ExternalAdapterDescriptor, 'id'>): string {
  const part =
    descriptor.id.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'adapter'
  return `external_agent_${part}`
}

export function specForExternalAdapter(descriptor: ExternalAdapterDescriptor): ExternalAdapterToolSpec {
  const capabilities = descriptor.capabilities?.length ? descriptor.capabilities.join(', ') : 'general'
  const description = descriptor.description?.trim()
  const properties: Record<string, unknown> = {
    prompt: { type: 'string', description: 'Task to hand to the external agent.' },
    model: {
      type: 'string',
      description: descriptor.defaultModel
        ? `Model override (default ${descriptor.defaultModel}).`
        : 'Model override.'
    }
  }
  if (descriptor.kind === 'mcp') {
    properties.tool = {
      type: 'string',
      description: 'Optional name of the tool to invoke on the external tool server.'
    }
  }
  return {
    name: toolNameFor(descriptor),
    title: `External agent · ${descriptor.label}`,
    description: `[external agent · ${descriptor.kind}] ${descriptor.label}${
      description ? ` — ${description}` : ''
    } Capabilities: ${capabilities}.${
      descriptor.defaultModel ? ` Default model: ${descriptor.defaultModel}.` : ''
    }`,
    inputSchema: {
      type: 'object',
      properties,
      required: ['prompt'],
      additionalProperties: false
    },
    sideEffect: descriptor.kind === 'cli' ? 'execute' : 'network',
    risk: 'medium',
    approval: 'policy'
  }
}

function usableDescriptors(
  descriptors: readonly ExternalAdapterDescriptor[],
  opts?: { principalId?: string | null; ownerPrincipalId?: string }
): ExternalAdapterDescriptor[] {
  const owner = opts?.ownerPrincipalId?.trim() || EXTERNAL_ADAPTER_OWNER_PRINCIPAL
  return (descriptors ?? []).filter(
    (descriptor) =>
      descriptor.enabled !== false &&
      isExternalAdapterUsableBy(descriptor, opts?.principalId, owner)
  )
}

/**
 * Specs for one principal. Fail-closed: an omitted or blank principal gets
 * no specs at all — pass the owner principal explicitly for owner views.
 */
export function specsForExternalAdapters(
  descriptors: readonly ExternalAdapterDescriptor[],
  opts?: { principalId?: string | null; ownerPrincipalId?: string }
): ExternalAdapterToolSpec[] {
  return usableDescriptors(descriptors, opts).map(specForExternalAdapter)
}

function copyDescriptor(descriptor: ExternalAdapterDescriptor): ExternalAdapterDescriptor {
  return {
    ...descriptor,
    capabilities: [...descriptor.capabilities],
    envBindings: [...descriptor.envBindings],
    usableBy: [...descriptor.usableBy]
  }
}

/**
 * AgentTool-shaped adapters for one principal. Execution is delegated to the
 * injected executor (the wiring layer's governed run path); with no executor
 * the tool refuses honestly — it never spawns, fetches, or fakes a result.
 */
export function buildExternalAdapterTools(
  descriptors: readonly ExternalAdapterDescriptor[],
  opts?: {
    principalId?: string | null
    ownerPrincipalId?: string
    executor?: ExternalAdapterExecutor
  }
): AgentTool[] {
  const principalId =
    typeof opts?.principalId === 'string' && opts.principalId.trim()
      ? opts.principalId.trim()
      : undefined
  return usableDescriptors(descriptors, opts).map((descriptor) => {
    const spec = specForExternalAdapter(descriptor)
    return {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: spec.inputSchema,
      sideEffect: spec.sideEffect,
      risk: spec.risk,
      approval: spec.approval,
      summarize: (args: Record<string, unknown>) =>
        `${spec.name} ${truncate(JSON.stringify(args ?? {}), 160)}`,
      execute: async (args: Record<string, unknown>) => {
        const prompt = typeof args?.prompt === 'string' ? args.prompt.trim() : ''
        if (!prompt) {
          return { content: 'External agent tool needs a non-empty "prompt" argument.', isError: true }
        }
        const model =
          typeof args?.model === 'string' && args.model.trim() ? args.model.trim() : undefined
        const tool =
          typeof args?.tool === 'string' && args.tool.trim() ? args.tool.trim() : undefined
        if (!opts?.executor) {
          return {
            content:
              `External agent "${descriptor.label}" (${descriptor.id}) is not wired: ` +
              'no executor has been registered for it, so nothing was run. ' +
              'Wire an executor through the governed dispatch path before use.',
            isError: true
          }
        }
        try {
          const result = await opts.executor({
            descriptor: copyDescriptor(descriptor),
            prompt,
            ...(model ? { model } : {}),
            ...(tool ? { tool } : {}),
            ...(principalId ? { principalId } : {})
          })
          if (typeof result === 'string') return { content: truncate(result, 30000) }
          return {
            content: truncate(String(result?.content ?? ''), 30000),
            isError: Boolean(result?.isError)
          }
        } catch (error) {
          return {
            content: `External agent "${descriptor.label}" failed: ${truncate(
              error instanceof Error ? error.message : String(error),
              500
            )}`,
            isError: true
          }
        }
      }
    }
  })
}

/* ── Probe (injected transport only) ─────────────────────────────────────── */

function sanitizeDetail(raw: unknown, ok: boolean): string {
  const text =
    typeof raw === 'string' && raw.trim()
      ? raw.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ')
      : ok
        ? 'reachable'
        : 'unreachable'
  return truncate(text, 500)
}

/**
 * Probe one adapter through a caller-supplied transport. This module never
 * spawns or fetches: a missing transport is refused. When a principal is
 * supplied it is enforced before the transport runs; with no principal the
 * probe is an owner diagnostic. The transport sees names only — no env
 * values (none are stored) and no scope list.
 */
export async function probeExternalAdapter(
  descriptor: ExternalAdapterDescriptor,
  transport: ExternalAdapterProbeTransport,
  opts?: {
    principalId?: string
    ownerPrincipalId?: string
    timeoutMs?: number
    now?: () => string
  }
): Promise<ExternalAdapterProbeResult> {
  const checkedAt = (opts?.now ?? nowIso)()
  if (typeof transport !== 'function') {
    throw new ExternalAdapterError(
      `Probing external adapter "${descriptor.id}" needs an injected transport function: this module never spawns a process or fetches a URL itself.`
    )
  }
  if (
    opts?.principalId !== undefined &&
    !isExternalAdapterUsableBy(descriptor, opts.principalId, opts.ownerPrincipalId)
  ) {
    return {
      adapterId: descriptor.id,
      ok: false,
      detail: `Principal "${String(opts.principalId ?? '')}" may not use external adapter "${descriptor.id}".`,
      checkedAt
    }
  }
  const timeoutMs =
    opts?.timeoutMs !== undefined &&
    Number.isFinite(opts.timeoutMs) &&
    opts.timeoutMs > 0
      ? Math.min(opts.timeoutMs, 120_000)
      : 10_000
  const request: ExternalAdapterProbeRequest = {
    adapterId: descriptor.id,
    kind: descriptor.kind,
    ...(descriptor.commandTemplate ? { commandTemplate: descriptor.commandTemplate } : {}),
    ...(descriptor.urlTemplate ? { urlTemplate: descriptor.urlTemplate } : {}),
    capabilities: [...descriptor.capabilities],
    ...(descriptor.defaultModel ? { defaultModel: descriptor.defaultModel } : {}),
    envBindingNames: [...descriptor.envBindings]
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      transport(request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `Probe of external adapter "${descriptor.id}" timed out after ${timeoutMs}ms.`
              )
            ),
          timeoutMs
        )
      })
    ])
    const ok = Boolean(result?.ok)
    return {
      adapterId: descriptor.id,
      ok,
      detail: sanitizeDetail(result?.detail, ok),
      checkedAt
    }
  } catch (error) {
    return {
      adapterId: descriptor.id,
      ok: false,
      detail: sanitizeDetail(error instanceof Error ? error.message : String(error), false),
      checkedAt
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/* ── Registry ────────────────────────────────────────────────────────────── */

interface ExternalAdapterStore {
  version: 1
  adapters: ExternalAdapterDescriptor[]
}

function parseStore(raw: string): ExternalAdapterStore | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.adapters)) return null
  const adapters: ExternalAdapterDescriptor[] = []
  const seen = new Set<string>()
  for (const entry of parsed.adapters as unknown[]) {
    let normalized: Omit<ExternalAdapterDescriptor, 'createdAt' | 'updatedAt'>
    try {
      normalized = normalizeExternalAdapterInput(entry)
    } catch {
      continue
    }
    if (seen.has(normalized.id)) continue
    const record = entry as Record<string, unknown>
    const createdAt =
      typeof record.createdAt === 'string' && record.createdAt.trim() ? record.createdAt : null
    const updatedAt =
      typeof record.updatedAt === 'string' && record.updatedAt.trim() ? record.updatedAt : null
    if (!createdAt || !updatedAt) continue
    seen.add(normalized.id)
    adapters.push({ ...normalized, createdAt, updatedAt })
  }
  return { version: 1, adapters }
}

export class ExternalAdapterRegistry {
  private readonly rootDirOverride?: string
  private readonly now: () => string
  private readonly ownerPrincipalId: string
  private loaded = false
  private corrupt = false
  private store: ExternalAdapterDescriptor[] = []

  /**
   * @param opts.rootDir Data root for tests (the analogue of
   *   `getPaths().root`); the store lives at
   *   `<root>/external-adapters/store.json`. Omit in production to resolve
   *   through getPaths() lazily on first use.
   */
  constructor(opts?: { rootDir?: string; now?: () => string; ownerPrincipalId?: string }) {
    this.rootDirOverride = opts?.rootDir?.trim() ? opts.rootDir.trim() : undefined
    this.now = opts?.now ?? nowIso
    this.ownerPrincipalId =
      opts?.ownerPrincipalId?.trim() || EXTERNAL_ADAPTER_OWNER_PRINCIPAL
  }

  private storePath(): string {
    const root = this.rootDirOverride ?? getPaths().root
    return join(root, 'external-adapters', 'store.json')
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
    const parsed = parseStore(raw)
    if (parsed === null) {
      this.corrupt = true
      return
    }
    this.store = parsed.adapters
  }

  private assertReadable(): void {
    this.ensureLoaded()
    if (this.corrupt) {
      throw new ExternalAdapterError(
        'External adapters cannot be opened: the store file is corrupt or unreadable. ' +
          'It was left unchanged — nothing was deleted or overwritten.'
      )
    }
  }

  /** Persist first, swap the cache only on success. */
  private commit(next: ExternalAdapterDescriptor[]): void {
    const store: ExternalAdapterStore = { version: 1, adapters: next }
    atomicWriteFileSync(this.storePath(), JSON.stringify(store, null, 2))
    this.store = next
  }

  register(input: RegisterExternalAdapterInput): ExternalAdapterDescriptor {
    const normalized = normalizeExternalAdapterInput(input)
    this.assertReadable()
    if (this.store.some((descriptor) => descriptor.id === normalized.id)) {
      throw new ExternalAdapterError(
        `External adapter "${normalized.id}" is already registered (duplicate id). Registration never overwrites — remove that id first if it should be replaced.`
      )
    }
    const stamp = this.now()
    const descriptor: ExternalAdapterDescriptor = {
      ...normalized,
      createdAt: stamp,
      updatedAt: stamp
    }
    this.commit([...this.store, descriptor])
    return copyDescriptor(descriptor)
  }

  list(): ExternalAdapterDescriptor[] {
    this.assertReadable()
    return this.store.map(copyDescriptor)
  }

  get(id: string): ExternalAdapterDescriptor | undefined {
    this.assertReadable()
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    const found = this.store.find((descriptor) => descriptor.id === key)
    return found ? copyDescriptor(found) : undefined
  }

  remove(id: string): boolean {
    this.assertReadable()
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    if (!this.store.some((descriptor) => descriptor.id === key)) return false
    this.commit(this.store.filter((descriptor) => descriptor.id !== key))
    return true
  }

  /** Adapters the principal may use (enabled or not) — the management view. */
  listForPrincipal(principalId: string): ExternalAdapterDescriptor[] {
    return this.list().filter((descriptor) =>
      isExternalAdapterUsableBy(descriptor, principalId, this.ownerPrincipalId)
    )
  }

  /** Tool specs for the principal: usable and enabled only. */
  specsForPrincipal(principalId: string): ExternalAdapterToolSpec[] {
    return specsForExternalAdapters(this.list(), {
      principalId,
      ownerPrincipalId: this.ownerPrincipalId
    })
  }

  /** AgentTool-shaped adapters for the principal, via the injected executor. */
  toolsForPrincipal(
    principalId: string,
    executor?: ExternalAdapterExecutor
  ): AgentTool[] {
    return buildExternalAdapterTools(this.list(), {
      principalId,
      ownerPrincipalId: this.ownerPrincipalId,
      ...(executor ? { executor } : {})
    })
  }

  async probeAdapter(
    id: string,
    transport: ExternalAdapterProbeTransport,
    opts?: { principalId?: string; timeoutMs?: number }
  ): Promise<ExternalAdapterProbeResult> {
    this.assertReadable()
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    const found = this.store.find((descriptor) => descriptor.id === key)
    if (!found) {
      throw new ExternalAdapterError(
        `External adapter registry has no adapter registered as "${String(id ?? '')}".`
      )
    }
    return probeExternalAdapter(found, transport, {
      ...opts,
      ownerPrincipalId: this.ownerPrincipalId,
      now: this.now
    })
  }
}
