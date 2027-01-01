import { execFile } from 'node:child_process'
import { rmSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { atomicWriteFile } from '../../atomic'
import { getPaths } from '../../paths'
import { truncate } from '../../util'
import { store } from '../../store'
import { agentRuntime } from '../../agent/runtime'
import { skillService } from '../../services/skills'
import { proactiveService } from '../../services/proactiveService'
import { selfImpulseEngineStatus } from '../../selfimpulse/bridge/facade'
import { styles } from '../themes'
import { getBackend } from '../index'
import type {
  ApiEngineStatus,
  ApiSkillInvokeInput,
  ApiTaskCreateInput,
  ApiTaskDetail,
  LocalApiAddress
} from '@shared/backendApi'
import { BACKEND_API_VERSION } from '@shared/backendApi'
import type { BackendMemoryNote, BackendThemeStyle, Task } from '@shared/types'
import { createLocalApiServer, type LocalApiHost, type LocalApiServer } from './server'
import { SessionToken } from './sessionToken'
import { fileLogger } from './log'

/**
 * The local API, wired to the app's real facades.
 *
 * This is the only file in the module that touches singletons; the server is
 * pure dependency injection. The token is minted here per process, and the
 * discovery file (`backend-api.json` in the data folder, mode 0600) is written
 * at start and removed at stop — a stale file pointing at a dead port is the
 * kind of seam that makes an app feel like merged pieces, so it never survives.
 */

/** Skill bodies reach the task instruction capped, not whole: a 400-page
 *  procedure pasted into an objective would bury the actual ask. */
const SKILL_PROMPT_CAP = 8_000

export function discoveryFile(): string {
  return join(getPaths().root, 'backend-api.json')
}

export interface WindowsAclOptions {
  platform?: NodeJS.Platform
  username?: string
  run?: (command: string, args: string[]) => Promise<void>
}

function icaclsPath(): string {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  return join(systemRoot, 'System32', 'icacls.exe')
}

function runIcacls(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 10_000 }, (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

/**
 * Restrict the discovery file to the current Windows user. POSIX modes are
 * ignored by NTFS, so inherited ACEs are stripped and only the current account
 * receives access. Best effort: a failure is not worth leaving the API down,
 * and arguments are passed directly (never through a shell).
 */
export async function hardenDiscoveryFile(
  file: string,
  options: WindowsAclOptions = {}
): Promise<boolean> {
  if ((options.platform ?? process.platform) !== 'win32') return false
  let username = options.username
  if (username === undefined) {
    try {
      username = userInfo().username
    } catch {
      return false
    }
  }
  if (!username || /[\0\r\n]/.test(username)) return false
  const run = options.run ?? runIcacls
  try {
    await run(icaclsPath(), [file, '/inheritance:r', '/grant:r', `${username}:F`])
    return true
  } catch {
    return false
  }
}

function taskDetail(task: Task): ApiTaskDetail {
  const detail: ApiTaskDetail = {
    id: task.id,
    title: task.title,
    objective: task.objective,
    status: task.status,
    mode: task.mode,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    plan: {
      total: task.plan?.length ?? 0,
      done: (task.plan ?? []).filter((item) => item.status === 'done').length
    }
  }
  if (task.error) detail.error = task.error
  if (task.stop?.reason) detail.stopReason = task.stop.reason
  return detail
}

function buildHost(): LocalApiHost {
  return {
    engineStatus(): ApiEngineStatus {
      const status = selfImpulseEngineStatus()
      // The machine-local workspace path stays out of the response; nothing
      // outside this app needs it, and a driver that has it gains nothing.
      return {
        wired: status.wired,
        providerId: status.providerId,
        model: status.model,
        tools: status.tools,
        reason: status.reason
      }
    },
    listTasks() {
      return store.listTasks()
    },
    getTask(id) {
      const task = store.getTask(id)
      return task ? taskDetail(task) : null
    },
    async createTask(input: ApiTaskCreateInput) {
      const task = await store.createTask({
        objective: input.objective,
        title: input.title,
        mode: input.mode ?? 'cowork',
        permissionMode: input.permissionMode ?? store.getPublicSettings().defaultPermissionMode,
        folders: input.folders ?? []
      })
      // `run` defaults on: creating and leaving the work unstarted is the
      // half-done seam. Through the app's own runtime, with its gates.
      if (input.run !== false) {
        await agentRuntime.sendMessage({ taskId: task.id, text: input.objective })
      }
      const fresh = store.getTask(task.id) ?? task
      return taskDetail(fresh)
    },
    async sendTaskMessage(id, text) {
      await agentRuntime.sendMessage({ taskId: id, text })
    },
    async stopTask(id) {
      await agentRuntime.stop(id)
    },
    async resumeTask(id) {
      await agentRuntime.resume(id)
    },
    listSkills() {
      return skillService.list()
    },
    getSkill(id) {
      return skillService.read(id)
    },
    async invokeSkill(id: string, input: ApiSkillInvokeInput) {
      const skill = await skillService.read(id)
      if (!skill) return null
      const instruction = input.instruction?.trim() || `Put this skill to work: ${skill.name}.`
      const objective = [
        instruction,
        '',
        `The skill to follow (${skill.name}): ${skill.description}`,
        '',
        truncate(skill.content, SKILL_PROMPT_CAP)
      ].join('\n')
      const task = await store.createTask({
        title: skill.name,
        objective,
        mode: 'cowork',
        permissionMode: store.getPublicSettings().defaultPermissionMode,
        folders: []
      })
      await agentRuntime.sendMessage({ taskId: task.id, text: objective })
      return taskDetail(store.getTask(task.id) ?? task)
    },
    searchMemory(query, limit) {
      return getBackend().memory
        .search(query, limit)
        .map((note): BackendMemoryNote => ({
          id: note.id,
          text: note.text,
          scope: note.scope,
          tags: note.tags ?? [],
          source: note.source ?? 'agent',
          createdAt: note.createdAt
        }))
    },
    listInsights() {
      return proactiveService.getPendingInsights()
    },
    async actOnInsight(id) {
      // The service throws for an unknown id; the API's contract is a 404,
      // so existence is checked against the inbox first. `actNow` answers with
      // the finding as it now stands — acted on, with the task it started.
      const known = proactiveService.getPendingInsights().some((insight) => insight.id === id)
      if (!known) return null
      return proactiveService.actNow(id)
    },
    async dismissInsight(id, reason) {
      return proactiveService.dismiss(id, reason)
    },
    themes() {
      return styles().map(
        (style): BackendThemeStyle => ({
          id: style.id,
          label: style.label,
          builtin: style.builtin,
          note: style.note,
          accent: style.accent,
          swatches: style.swatches.map((swatch) => ({ name: swatch.name, hex: swatch.hex })),
          modes: style.modes.map((mode) => String(mode))
        })
      )
    }
  }
}

let server: LocalApiServer | null = null
let address: LocalApiAddress | null = null

function requestedPort(): number {
  const raw = Number(process.env.SELFIMPULSE_LOCAL_API_PORT ?? '')
  return Number.isInteger(raw) && raw > 0 && raw < 65_536 ? raw : 0
}

/** Start the local API. Idempotent; returns the bound address. */
export async function startLocalApi(): Promise<LocalApiAddress> {
  if (server && address) return address
  if (server && !address) {
    // Defensive: a previous partial start left a server without an address.
    const stale = server
    server = null
    await stale.stop().catch(() => undefined)
  }
  const api = createLocalApiServer({
    host: buildHost(),
    token: new SessionToken(),
    logger: fileLogger(join(getPaths().logs, 'backend-api.log')),
    port: requestedPort()
  })
  try {
    const started = await api.start()
    const file = discoveryFile()
    await atomicWriteFile(
      file,
      JSON.stringify(
        {
          version: BACKEND_API_VERSION,
          url: started.url,
          port: started.port,
          token: api.token.value,
          pid: process.pid
        },
        null,
        2
      ),
      { mode: 0o600 }
    )
    await hardenDiscoveryFile(file)
    server = api
    address = started
    return started
  } catch (error) {
    server = null
    address = null
    await api.stop().catch(() => undefined)
    try {
      rmSync(discoveryFile(), { force: true })
    } catch {
      // A failed start must not leave a stale discovery file behind.
    }
    throw error
  }
}

/** Stop the local API and take the discovery file with it. Idempotent. */
export async function stopLocalApi(): Promise<void> {
  const api = server
  server = null
  address = null
  try {
    if (api) await api.stop()
  } finally {
    try {
      rmSync(discoveryFile(), { force: true })
    } catch {
      // A file that will not delete on a quitting app is not worth a crash.
    }
  }
}

export function localApiAddress(): LocalApiAddress | null {
  return address
}

/** The token for in-process consumers (the parked IPC door reads this). */
export function localApiToken(): string | null {
  return server ? server.token.value : null
}
