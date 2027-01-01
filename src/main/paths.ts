import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { portableDataDir } from './portable'
import { protectProfileRoot } from './security'

// Resolve portable profile at module scope before anything can call getPaths()
try {
  if (typeof app?.setName === 'function') {
    app.setName('SelfImpulse')
  }
  const explicitUserData =
    process.argv.find((arg) => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length) ||
    process.env.SELFIMPULSE_DATA_DIR
  if (explicitUserData && typeof app?.setPath === 'function') {
    mkdirSync(explicitUserData, { recursive: true })
    app.setPath('userData', explicitUserData)
  } else {
    const portable = portableDataDir(process.execPath)
    if (portable && typeof app?.setPath === 'function') {
      mkdirSync(portable, { recursive: true })
      app.setPath('userData', portable)
    }
  }
  // Reserve the Chromium disk cache directory under the resolved profile so
  // the renderer never hits "Access is denied" when moving the cache.
  try {
    const cacheDir = join(app.getPath('userData'), 'cache')
    mkdirSync(cacheDir, { recursive: true })
    app.setPath('cache', cacheDir)
  } catch {
    // Cache is a performance hint, not a hard requirement.
  }
  // The profile holds the kill switch, passports, receipts and sealed keys.
  // Registering it here keeps resolution owned by this module and makes the
  // agent's own controls unreachable from any granted folder. Task workspaces
  // are the one writable part of the profile: deliverables belong there.
  // Separate try-block, loud on failure: profile protection is a security
  // control, not a cache hint — it must never fail silently inside the
  // cache's catch.
  try {
    const profileRoot = app.getPath('userData')
    protectProfileRoot(profileRoot, [join(profileRoot, 'workspaces'), join(profileRoot, 'coworkers')])
  } catch (error) {
    console.error(
      '[paths] FAILED to register profile-root protection — the agent deny-list may not cover this profile:',
      error instanceof Error ? error.message : error
    )
  }
} catch (error) {
  /* Silence here costs the whole profile: the app would reopen in
   * `%APPDATA%` with none of the person's providers, tasks or vault. */
  console.error(
    '[paths] portable profile resolution failed, falling back to the default profile:',
    error instanceof Error ? error.message : error
  )
}

export interface AppPaths {
  root: string
  tasks: string
  workspaces: string
  coworkers: string
  settingsFile: string
  schedulesFile: string
  libraryFile: string
  logs: string
  skills: string
  studio: string
  memoriesFile: string
  usageFile: string
  durable: string
  snapshots: string
  cowork: string
  downloads: string
  browserHistoryFile: string
  browserTabsFile: string
}

let cached: AppPaths | null = null

export function getPaths(): AppPaths {
  const root = app.getPath('userData')
  /* `AppPaths.root` is typed as a string, and every field below is built by
   * joining onto it. If the platform hands back nothing, a bare `join()` lets
   * `undefined/tasks` escape and the failure only shows up as an
   * ERR_INVALID_ARG_TYPE at whatever call site happens to read a file — far
   * from the reason. Refuse here, where the reason is nameable. */
  if (typeof root !== 'string' || !root) {
    throw new Error(
      'SelfImpulse cannot locate its data folder. The profile path came back empty, so no task, setting or vault file can be read until Electron reports a usable userData directory.'
    )
  }
  if (cached && cached.root === root) return cached
  const paths: AppPaths = {
    root,
    tasks: join(root, 'tasks'),
    workspaces: join(root, 'workspaces'),
    coworkers: join(root, 'coworkers'),
    settingsFile: join(root, 'settings.json'),
    schedulesFile: join(root, 'schedules.json'),
    libraryFile: join(root, 'library.json'),
    logs: join(root, 'logs'),
    skills: join(root, 'skills'),
    studio: join(root, 'studio'),
    memoriesFile: join(root, 'memories.json'),
    usageFile: join(root, 'usage.json'),
    durable: join(root, 'durable'),
    snapshots: join(root, 'snapshots'),
    cowork: join(root, 'cowork'),
    downloads: join(root, 'downloads'),
    browserHistoryFile: join(root, 'browser-history.json'),
    browserTabsFile: join(root, 'browser-tabs.json')
  }
  for (const dir of [
    paths.root,
    paths.tasks,
    paths.workspaces,
    paths.coworkers,
    paths.logs,
    paths.skills,
    paths.studio,
    paths.durable,
    paths.cowork,
    paths.snapshots,
    paths.downloads
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  cached = paths
  return paths
}

/** One segment, no traversal. Mirrors TaskIdSchema in ipcValidate.ts (strict) but stays lenient for legacy single-segment ids: reject separators and dot segments. */
export function isValidTaskId(id: string): boolean {
  if (!id || id.length > 200) return false
  if (id === '.' || id === '..') return false
  if (id.includes('/') || id.includes('\\') || id.includes('\0')) return false
  return true
}

export function taskWorkspace(id: string): string {
  if (!isValidTaskId(id)) throw new Error(`Invalid task id "${id}" — workspace access refused.`)
  return join(getPaths().workspaces, id)
}

export function ensureTaskWorkspace(id: string): string {
  const dir = taskWorkspace(id)
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(dir, 'attachments'), { recursive: true })
  return dir
}
