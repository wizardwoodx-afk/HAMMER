import { app } from 'electron'
import { existsSync, readFileSync, readdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import type { CoThinkHandoff, CreateTaskInput } from '@shared/types'

/**
 * Home handoff capsules.
 *
 * The two apps share a plain JSON folder, not a database handle. A capsule
 * carries the outcome and the chosen position; it carries no permissions.
 * SelfImpulse must still create its own task under its own permission mode.
 */

const SURFACES = new Set(['home', 'conversation', 'plan', 'activity', 'controls'])

export function handoffDirectory(): string {
  if (process.env.SELFIMPULSE_COTHINK_HANDOFFS) {
    return process.env.SELFIMPULSE_COTHINK_HANDOFFS
  }
  return join(app.getPath('appData'), '@co-think', 'desktop', 'handoffs')
}

export function readHandoffs(directory: string = handoffDirectory(), now: Date = new Date()): CoThinkHandoff[] {
  if (!existsSync(directory)) {
    return []
  }
  const handoffs: CoThinkHandoff[] = []
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json')) continue
    const path = join(directory, name)
    try {
      const stat = statSync(path)
      if (!stat.isFile() || stat.size > 2_000_000) continue
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      const handoff = validateHandoff(parsed)
      if (handoff === null) continue
      if (handoff.expiresAt !== null && Date.parse(handoff.expiresAt) < now.getTime()) continue
      handoffs.push(handoff)
    } catch {
      // A damaged capsule must not break the whole inbox.
    }
  }
  return handoffs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50)
}

interface ParsedHandoff extends CoThinkHandoff {
  readonly expiresAt: string | null
}

function validateHandoff(value: Record<string, unknown>): ParsedHandoff | null {
  const id = typeof value.id === 'string' ? value.id : ''
  const title = typeof value.title === 'string' ? value.title : ''
  const summary = typeof value.summary === 'string' ? value.summary : ''
  const surface = typeof value.surface === 'string' && SURFACES.has(value.surface) ? value.surface : 'conversation'
  if (id.length === 0 || title.length === 0 || summary.length === 0) {
    return null
  }
  const positions = Array.isArray(value.positions)
    ? value.positions.filter((entry): entry is string => typeof entry === 'string').slice(0, 50)
    : []
  const openQuestions = Array.isArray(value.openQuestions)
    ? value.openQuestions.filter((entry): entry is string => typeof entry === 'string').slice(0, 50)
    : []
  const artifactIds = Array.isArray(value.artifactIds)
    ? value.artifactIds.filter((entry): entry is string => typeof entry === 'string').slice(0, 500)
    : []
  return {
    id,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString(),
    title: title.slice(0, 300),
    summary: summary.slice(0, 8000),
    surface: surface as CoThinkHandoff['surface'],
    selfimpulseMode: value.selfimpulseMode === 'cowork' ? 'cowork' : 'chat',
    positions,
    openQuestions,
    runId: typeof value.runId === 'string' ? value.runId : null,
    artifactIds,
    expiresAt: typeof value.expiresAt === 'string' ? value.expiresAt : null
  }
}

/**
 * Mark one capsule as consumed so it stops appearing in the inbox. The file is
 * renamed, not deleted: the capsule remains on disk as a record of what was
 * handed over, but the `.consumed` suffix takes it out of `readHandoffs`.
 */
export function consumeHandoff(id: string, directory: string = handoffDirectory()): boolean {
  if (!existsSync(directory)) return false
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json') && !name.endsWith('.json.consumed')) continue
    const path = join(directory, name)
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      if (parsed.id !== id) continue
      if (name.endsWith('.consumed')) return true
      statSync(path)
      renameSync(path, join(directory, `${name}.consumed`))
      return true
    } catch {
      // A damaged capsule is not the one we are looking for.
    }
  }
  return false
}

export function taskInputForHandoff(handoff: CoThinkHandoff): CreateTaskInput {
  const questions =
    handoff.openQuestions.length > 0
      ? `\n\nOpen questions from the Home handoff:\n${handoff.openQuestions.map((question) => `- ${question}`).join('\n')}`
      : ''
  const artifacts =
    handoff.artifactIds.length > 0
      ? `\n\nArtifacts referenced: ${handoff.artifactIds.join(', ')}`
      : ''
  return {
    title: handoff.title.slice(0, 120),
    objective: `${handoff.summary}${questions}${artifacts}\n\nThis task continues a Home handoff from the ${handoff.surface} surface. SelfImpulse permissions apply; the handoff grants nothing.`,
    mode: 'chat',
    permissionMode: 'manual',
    folders: []
  }
}

/** Launch the Co-THINK desktop app only on an explicit user action. */
export function launchCoThink(): { launched: boolean; error: string | null } {
  const override = process.env.SELFIMPULSE_COTHINK_EXE
  const appDir = process.env.SELFIMPULSE_COTHINK_APP ?? 'D:\\selfimpulse\\co-think\\co-think\\apps\\desktop'
  const electron =
    override ??
    (existsSync(join(process.cwd(), 'node_modules', 'electron', 'dist', 'electron.exe'))
      ? join(process.cwd(), 'node_modules', 'electron', 'dist', 'electron.exe')
      : 'electron')
  // A missing executable fails asynchronously on Windows (spawn emits `error`
  // instead of throwing), so the existence check is what makes the sync
  // verdict honest — and the error listener keeps a race from crashing the
  // main process if the file vanishes between the check and the spawn.
  if (!existsSync(electron)) {
    return { launched: false, error: `Home executable not found: ${electron}`.slice(0, 500) }
  }
  try {
    const child = spawn(electron, [appDir], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {
      // The launch verdict was already returned; never let this escape.
    })
    child.unref()
    return { launched: true, error: null }
  } catch (error) {
    return { launched: false, error: (error as Error).message.slice(0, 500) }
  }
}
