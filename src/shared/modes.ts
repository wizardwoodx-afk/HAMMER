import type { TaskMode } from './types'
import { engineCapabilities, engineDisplayName, engineForMode } from './engines'

/**
 * The two modes are meant to read as two different machines, not one app with
 * a different paint job. Everything that makes them differ — the name the
 * person sees, what the composer offers, which surfaces exist, how much the
 * agent is allowed to do unattended — lives here so the renderer and the main
 * process cannot drift apart.
 */
export interface ModePresentation {
  /** The word the person sees. */
  label: string
  /** Role badge shown beside the mode. */
  role: string
  /** One line, shown where the mode needs to explain itself. */
  purpose: string
  /** Key capabilities surfaced in the mode strip. */
  pillars: string[]
  /** Distinguishes the mode without relying on colour alone. */
  glyph: 'moon' | 'chevron'
}

export interface ModeCapabilities {
  /** Whether the agent may run a task to completion without asking again. */
  handsOff: boolean
  /** Whether the task works against a real folder on disk. */
  workspace: boolean
  /** Whether files may be produced as deliverables. */
  artifacts: boolean
  /** Whether the browser and the terminal are reachable. */
  browser: boolean
  shell: boolean
  /** Whether repo-aware coding tools and project checks are reachable. Plan mode still refuses every write; manual mode still asks per action. The capability opens the door; the approval system decides each step. */
  coding: boolean
  /**
   * The proactive watcher's attention budget in this mode: maximum
   * unprompted wakes per day. The personal engine earns fewer interruptions;
   * the work engine, which runs hands-off, earns the full watch budget.
   */
  proactiveDailyWakes: number
  /** Local quiet window (hours, may wrap midnight) where only urgent wakes break through; null = no quiet hours. */
  quietHours: { start: number; end: number } | null
  /** Event wakes whose best signal score sits below this line batch into the daily brief instead of interrupting. */
  digestBelowScore: number
  /**
   * Active interruptions per day (toasts) this mode may spend when the person
   * has not set an explicit surface budget of their own. Deliberately much
   * smaller than the wake (looks) budget: a quiet look costs the person
   * nothing, an interruption spends attention. Overflow queues into the
   * durable inbox/digest instead of interrupting — demoted, never dropped.
   * The personal mode starts quiet (3); the enterprise mode, which is asked
   * to run hands-off, earns 5.
   */
  surfaceDailyBudget: number
  /** Local hour the daily brief becomes due in this mode (0-23). */
  briefHour: number
}

export const MODE_PRESENTATION: Record<TaskMode, ModePresentation> = {
  chat: {
    label: engineDisplayName('personal'),
    role: 'Private mind',
    purpose:
      "A private mind for one person's life — memory you can see and erase, careful questions, and no reach beyond what you grant.",
    pillars: ['Inspectable Memory', 'Asks Before It Acts', 'Local-First & Private'],
    glyph: 'moon'
  },
  cowork: {
    label: engineDisplayName('work'),
    role: 'Professional bench',
    purpose:
      'A professional bench for real work — evidence-first execution, receipts for what was verified, and hard stops on anything irreversible.',
    pillars: ['Receipts for Every Run', 'Checks Its Own Work', 'Gated by Risk'],
    glyph: 'chevron'
  }
}

/**
 * How much the watcher may interrupt in each legacy mode. These are attention
 * budgets, not capability truth: they shape the proactive loop's volume, not
 * what a task is allowed to reach. Reach comes from the engine
 * (`EngineDefinition.runtime`); `modeCapabilities` merges the two so old
 * callers keep one object.
 */
type AttentionBudget = Pick<
  ModeCapabilities,
  'proactiveDailyWakes' | 'quietHours' | 'digestBelowScore' | 'surfaceDailyBudget' | 'briefHour'
>

const MODE_ATTENTION: Record<TaskMode, AttentionBudget> = {
  chat: {
    proactiveDailyWakes: 12,
    quietHours: { start: 22, end: 7 },
    digestBelowScore: 40,
    surfaceDailyBudget: 3,
    briefHour: 9
  },
  cowork: {
    proactiveDailyWakes: 24,
    quietHours: { start: 22, end: 6 },
    digestBelowScore: 25,
    surfaceDailyBudget: 5,
    briefHour: 8
  }
}

/**
 * The compatibility view of the old capability table. It is computed from the
 * engines, never hand-maintained: the reach facts come from the resolved
 * engine and only the attention budgets stay mode-keyed.
 */
export const MODE_CAPABILITIES: Record<TaskMode, ModeCapabilities> = {
  chat: modeCapabilities('chat'),
  cowork: modeCapabilities('cowork')
}

export function modePresentation(mode: TaskMode): ModePresentation {
  return MODE_PRESENTATION[mode] ?? MODE_PRESENTATION.chat
}

/**
 * Everything the old mode table answered, with the reach facts resolved from
 * the engine that owns them. A mode is only a compatibility spelling for an
 * engine here: `chat` is the personal engine, `cowork` the work engine.
 */
export function modeCapabilities(mode: TaskMode): ModeCapabilities {
  const normalized: TaskMode = MODE_ATTENTION[mode] ? mode : 'chat'
  return { ...MODE_ATTENTION[normalized], ...engineCapabilities(engineForMode(normalized)) }
}
