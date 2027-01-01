import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* ============================================================================
   MIND ROUTINES (round twenty-one) — the visible, per-mind layer over the
   autonomous routine engine.
   ----------------------------------------------------------------------------
   The engine already schedules, fires on events, and runs routines under
   the person's permission settings (executeRoutine reads
   defaultPermissionMode; tool gating applies inside the run). What it never
   had was a mind: a routine belonged to no Home/Work, and the Automations
   page could not tell whose routine was whose.

   This module adds exactly that, and nothing else:
     · a sidecar record (mind-routines.json next to the engine's own file)
       stamping each routine with its mind, its last run, and its last
       outcome — the engine's file format is untouched;
     · cadence presets the UI can offer (the engine thinks in minutes);
     · list/create/toggle/remove/run-now scoped to one mind at a time.

   A routine with no sidecar stamp falls back to its engineId (routines
   created before this layer carry one), and anything unrecognised reads
   as Work — never as Home, because Home is the stricter house.
   ============================================================================ */

export type MindId = 'personal' | 'work'

export interface RoutineLike {
  id: string
  name: string
  cronOrInterval: string
  intervalMinutes: number
  taskObjective: string
  engineId?: string
  enabled: boolean
  nextRun: string
  createdAt: string
}

export interface RoutineEnginePort {
  listRoutines(): Promise<RoutineLike[]>
  scheduleRoutine(input: {
    name: string
    intervalMinutes?: number
    cronOrInterval?: string
    taskObjective: string
    engineId?: string
  }): Promise<RoutineLike>
  cancelRoutine(id: string): Promise<boolean>
  setRoutineEnabled(id: string, enabled: boolean): Promise<boolean>
  runRoutineNow(id: string): Promise<{ ok: boolean; taskId?: string; error?: string }>
}

export interface RoutineCadence {
  id: string
  label: string
  minutes: number
  cronLabel: string
}

/** Cadence presets for the Automations form. The engine stores minutes;
    the label is what a person picks. */
export const ROUTINE_CADENCES: readonly RoutineCadence[] = [
  { id: 'hourly', label: 'Every hour', minutes: 60, cronLabel: 'every 60m' },
  { id: 'few-hours', label: 'Every 3 hours', minutes: 180, cronLabel: 'every 180m' },
  { id: 'daily', label: 'Once a day', minutes: 1440, cronLabel: 'every 1440m' },
  { id: 'weekday-mornings', label: 'Weekday mornings (daily check)', minutes: 1440, cronLabel: 'weekday mornings' },
  { id: 'weekly', label: 'Once a week', minutes: 10080, cronLabel: 'every 10080m' },
]

export function cadenceById(id: string): RoutineCadence {
  return ROUTINE_CADENCES.find((c) => c.id === id) ?? ROUTINE_CADENCES[0]!
}

export interface MindRoutine extends RoutineLike {
  mind: MindId
  lastRunAt: string | null
  lastStatus: 'started' | 'failed' | null
  lastTaskId: string | null
}

interface SidecarEntry {
  mind: MindId
  lastRunAt?: string
  lastStatus?: 'started' | 'failed'
  lastTaskId?: string
}

function isMindId(v: unknown): v is MindId {
  return v === 'personal' || v === 'work'
}

export class MindRoutines {
  constructor(
    private readonly engine: RoutineEnginePort,
    private readonly rootDir: string,
  ) {}

  private sidecarPath(): string {
    return join(this.rootDir, 'mind-routines.json')
  }

  private readSidecar(): Record<string, SidecarEntry> {
    try {
      const raw = readFileSync(this.sidecarPath(), 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const out: Record<string, SidecarEntry> = {}
      for (const [key, value] of Object.entries(parsed ?? {})) {
        if (value && typeof value === 'object') {
          const e = value as SidecarEntry
          if (isMindId(e.mind)) out[key] = e
        }
      }
      return out
    } catch {
      return {}
    }
  }

  private writeSidecar(map: Record<string, SidecarEntry>): void {
    try {
      mkdirSync(this.rootDir, { recursive: true })
      writeFileSync(this.sidecarPath(), JSON.stringify(map, null, 2), 'utf8')
    } catch {
      /* the sidecar is bookkeeping, never a reason to fail the operation */
    }
  }

  private mindOf(routine: RoutineLike, sidecar: Record<string, SidecarEntry>): MindId {
    const stamped = sidecar[routine.id]?.mind
    if (stamped) return stamped
    /* Pre-layer routines carry an engineId; anything else reads as Work. */
    return routine.engineId === 'personal' ? 'personal' : 'work'
  }

  async list(mind: MindId): Promise<MindRoutine[]> {
    const sidecar = this.readSidecar()
    const all = await this.engine.listRoutines()
    return all
      .filter((r) => this.mindOf(r, sidecar) === mind)
      .map((r) => {
        const entry = sidecar[r.id]
        return {
          ...r,
          mind,
          lastRunAt: entry?.lastRunAt ?? null,
          lastStatus: entry?.lastStatus ?? null,
          lastTaskId: entry?.lastTaskId ?? null,
        }
      })
      .sort((a, b) => a.nextRun.localeCompare(b.nextRun))
  }

  async create(
    mind: MindId,
    input: { name: string; taskObjective: string; cadenceId: string },
  ): Promise<MindRoutine> {
    const name = input.name.trim()
    const objective = input.taskObjective.trim()
    if (!name) throw new Error('Give the routine a name.')
    if (!objective) throw new Error('Tell the routine what to do.')
    const cadence = cadenceById(input.cadenceId)
    const routine = await this.engine.scheduleRoutine({
      name,
      taskObjective: objective,
      intervalMinutes: cadence.minutes,
      cronOrInterval: cadence.cronLabel,
      engineId: mind,
    })
    const sidecar = this.readSidecar()
    sidecar[routine.id] = { mind }
    this.writeSidecar(sidecar)
    return {
      ...routine,
      mind,
      lastRunAt: null,
      lastStatus: null,
      lastTaskId: null,
    }
  }

  async setEnabled(id: string, enabled: boolean): Promise<boolean> {
    return this.engine.setRoutineEnabled(id, enabled)
  }

  async remove(id: string): Promise<boolean> {
    const removed = await this.engine.cancelRoutine(id)
    if (removed) {
      const sidecar = this.readSidecar()
      delete sidecar[id]
      this.writeSidecar(sidecar)
    }
    return removed
  }

  async runNow(id: string): Promise<{ ok: boolean; taskId?: string; error?: string }> {
    const result = await this.engine.runRoutineNow(id)
    const sidecar = this.readSidecar()
    const entry: SidecarEntry = sidecar[id] ?? { mind: 'work' }
    entry.lastRunAt = new Date().toISOString()
    entry.lastStatus = result.ok ? 'started' : 'failed'
    if (result.taskId) entry.lastTaskId = result.taskId
    sidecar[id] = entry
    this.writeSidecar(sidecar)
    return result
  }

  /** Whether the sidecar file exists yet — for the UI's first-run hint. */
  hasSidecar(): boolean {
    return existsSync(this.sidecarPath())
  }
}
