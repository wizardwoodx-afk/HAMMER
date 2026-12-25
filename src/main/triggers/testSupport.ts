/**
 * Test-only harness for the trigger slice: a real temp workspace, a real
 * manifest file and a deterministic clock/id factory. Production code never
 * imports this file.
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TriggerManifestLoader, type TriggerManifestRevision } from './manifest'
import { TriggerStore } from './store'
import { TriggerEngine } from './triggerEngine'

export async function tempDir(prefix = 'si-triggers-'): Promise<string> {
  return fs.mkdtemp(join(tmpdir(), prefix))
}

export const BASE_MANIFEST = `version: 1
workspace:
  id: workspace-a
  tenant: tenant-a
  name: Acme Support
agents:
  - id: support
    name: Support Agent
    instructions: Help customers.
    model:
      provider: anthropic
      name: claude-sonnet
    skills: [triage]
    connectors: [gmail]
    triggers: [mail, daily, app-ping, merge, hook]
skills:
  - id: triage
    name: Triage
connectors:
  - id: gmail
    provider: google
    secretEnv: GMAIL_TOKEN
    defaultAction: ask
    operations:
      - match: search
        action: allow
      - match: "send*"
        action: ask
triggers:
  - id: mail
    type: connector_event
    agent: support
    connector: gmail
    event: message.received
    filter:
      from: { not: [noreply@acme.test] }
  - id: daily
    type: schedule
    agent: support
    cron: "0 0 9 * * *"
  - id: app-ping
    type: app_event
    agent: support
    app: slack
    event: "message.*"
  - id: merge
    type: change_request
    agent: support
    base: main
  - id: hook
    type: webhook
    agent: support
    secretEnv: HOOK_SECRET
permissions:
  defaultAction: ask
  operations:
    - match: "gmail.delete*"
      action: block
`

export interface HarnessClock {
  now: number
}

export interface EngineHarness {
  dir: string
  rootDir: string
  manifestFile: string
  loader: TriggerManifestLoader
  engine: TriggerEngine
  clock: HarnessClock
  secrets: Record<string, string>
  store(): TriggerStore
  openEngine(): Promise<TriggerEngine>
  writeManifest(text: string): Promise<void>
  reloadManifest(): Promise<TriggerManifestRevision>
}

export interface EngineHarnessOptions {
  manifest?: string
  tenantId?: string
  workspaceId?: string
  secrets?: Record<string, string>
  now?: number
}

export const DEFAULT_NOW = Date.parse('2026-01-02T09:00:00.000Z')

export async function makeEngineHarness(options: EngineHarnessOptions = {}): Promise<EngineHarness> {
  const dir = await tempDir()
  const manifestFile = join(dir, 'company.yaml')
  await fs.writeFile(manifestFile, options.manifest ?? BASE_MANIFEST, 'utf8')
  const clock: HarnessClock = { now: options.now ?? DEFAULT_NOW }
  const loader = new TriggerManifestLoader({
    file: manifestFile,
    clock: () => new Date(clock.now)
  })
  await loader.load()
  const tenantId = options.tenantId ?? 'tenant-a'
  const workspaceId = options.workspaceId ?? 'workspace-a'
  const secrets = options.secrets ?? { HOOK_SECRET: 'hook-secret', GMAIL_TOKEN: 'gmail-token' }
  const rootDir = join(dir, 'triggers')
  let counter = 0
  const idFactory = (prefix: string): string => `${prefix}_${++counter}`
  const openStore = (): TriggerStore =>
    new TriggerStore({ rootDir, tenantId, workspaceId, clock: () => clock.now, idFactory })
  const openEngine = async (): Promise<TriggerEngine> =>
    TriggerEngine.open({
      store: openStore(),
      manifest: () => {
        const revision = loader.revision()
        if (!revision) throw new Error('manifest was not loaded')
        return revision
      },
      secrets: (name) => secrets[name],
      clock: () => clock.now,
      idFactory
    })
  const engine = await openEngine()
  return {
    dir,
    rootDir,
    manifestFile,
    loader,
    engine,
    clock,
    secrets,
    store: openStore,
    openEngine,
    writeManifest: (text) => fs.writeFile(manifestFile, text, 'utf8'),
    reloadManifest: () => loader.reload()
  }
}

/** Remove a harness directory (call from afterEach). */
export async function removeDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true })
}
