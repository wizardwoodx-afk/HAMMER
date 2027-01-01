/**
 * The local backend API — the app's own loopback service.
 *
 * One contract file, so the main-process server, the (parked) IPC doors and any
 * future surface all speak from the same page. The API version lives here; the
 * server mounts every route under `/v1`.
 *
 * Every request must carry the per-session bearer token. The token is minted
 * when the app starts, lives only in memory, and is handed out through the
 * `backend-api.json` file in the data folder (written 0600, deleted at
 * shutdown) so local tooling can reach the API; the renderer gets it through
 * IPC instead (the door diff is parked in tools/redesign-inbox/backend-ipc.md).
 */
import type {
  BackendMemoryNote,
  BackendThemeStyle,
  PermissionMode,
  ProactiveInsight,
  SkillSummary,
  TaskMode,
  TaskStatus,
  TaskSummary
} from './types'

export const BACKEND_API_VERSION = 'v1'

/** The response body for every request is one of these two shapes. */
export interface BackendApiOk<T> {
  ok: true
  data: T
}

export type BackendApiErrorCode =
  | 'unauthorized'
  | 'forbidden_host'
  | 'invalid_request'
  | 'too_large'
  | 'not_found'
  | 'method_not_allowed'
  | 'rate_limited'
  | 'internal'

export interface BackendApiFailure {
  ok: false
  error: {
    code: BackendApiErrorCode
    /** Plain English, vendor-free, safe to show. Never echoes input back. */
    message: string
    /** For invalid_request: the field that failed and why. */
    fields?: Record<string, string>
  }
}

export type BackendApiResponse<T> = BackendApiOk<T> | BackendApiFailure

/** Where the server is listening once it has started. */
export interface LocalApiAddress {
  url: string
  port: number
  version: 'v1'
}

/** What the status door answers: address or nothing, never the token. */
export interface LocalApiStatus {
  running: boolean
  url: string | null
  port: number | null
  version: 'v1'
}

/* ── tasks ─────────────────────────────────────────────────────────────── */

/** POST /v1/tasks body. `run` (default true) starts the work through the
 *  app's normal task pipeline; false only files the task away. */
export interface ApiTaskCreateInput {
  objective: string
  title?: string
  mode?: TaskMode
  permissionMode?: PermissionMode
  folders?: string[]
  run?: boolean
}

/** POST /v1/tasks/:id/messages body. */
export interface ApiTaskMessageInput {
  text: string
}

/** A task as the API shows it: the summary plus what a driver needs to steer. */
export interface ApiTaskDetail {
  id: string
  title: string
  objective: string
  status: TaskStatus
  mode: TaskMode
  createdAt: string
  updatedAt: string
  error?: string
  stopReason?: string
  plan: { done: number; total: number }
}

export interface ApiTaskList {
  tasks: TaskSummary[]
}

/* ── skills ────────────────────────────────────────────────────────────── */

/** POST /v1/skills/:id/invoke body. `instruction` is what to do with the
 *  skill; without it the skill itself is the whole job. */
export interface ApiSkillInvokeInput {
  instruction?: string
}

export interface ApiSkillList {
  skills: SkillSummary[]
}

/* ── memory ────────────────────────────────────────────────────────────── */

export interface ApiMemorySearchResult {
  query: string
  notes: BackendMemoryNote[]
}

/* ── proactive findings ────────────────────────────────────────────────── */

export type ApiInsightDismissReason = 'not_useful' | 'noisy' | 'wrong' | 'later'

export interface ApiInsightDismissInput {
  reason?: ApiInsightDismissReason
}

export interface ApiInsightList {
  insights: ProactiveInsight[]
}

/* ── engine + appearance ───────────────────────────────────────────────── */

/** Engine readiness straight from the bridge facade. Nothing is fabricated: no key means `wired: false` with the reason, in words. */
export interface ApiEngineStatus {
  wired: boolean
  providerId: string | null
  model: string | null
  tools: string[]
  reason: string | null
}

export interface ApiThemeList {
  themes: BackendThemeStyle[]
}

/** GET /v1 — the surface index, so a driver can discover routes without docs. */
export interface ApiSurfaceIndex {
  version: 'v1'
  routes: string[]
}
