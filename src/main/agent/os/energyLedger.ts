/* ============================================================================
   CIRCARDIAN COMPANIONS (round twenty-six) — honest energy, real signals.

   Every competitor pitches agents that never sleep. Ours keep hours, and
   the face never lies (the Zylos honesty law: every visual state needs a
   machine-checkable backing condition). Energy here is derived only from
   real signals: how many of the person's tasks are running right now,
   whether anything is waiting on them, and the local hour. Quiet hours
   (default 22:00–08:00) let an idle companion actually sleep — and it
   wakes the moment real work arrives. Nothing is faked for cuteness.
   ============================================================================ */

export type EnergyState = 'buzzing' | 'steady' | 'dim' | 'sleeping'

export interface EnergyInput {
  /** Tasks currently running for this companion's owner. */
  runningTasks: number
  /** Items blocked waiting on the person (approvals/questions). */
  waiting: number
  now: Date
  /** Quiet-hours window; defaults 22 → 8. */
  quietStartHour?: number
  quietEndHour?: number
}

export interface EnergyReading {
  /** 0–100, derived — never decorative. */
  level: number
  state: EnergyState
  /** Plain words for the UI and the postcard. */
  reason: string
  quietHours: boolean
}

export function isQuietHour(date: Date, quietStartHour = 22, quietEndHour = 8): boolean {
  const h = date.getHours()
  if (quietStartHour <= quietEndHour) return h >= quietStartHour && h < quietEndHour
  return h >= quietStartHour || h < quietEndHour
}

export function energyFor(input: EnergyInput): EnergyReading {
  const quietStart = input.quietStartHour ?? 22
  const quietEnd = input.quietEndHour ?? 8
  const quiet = isQuietHour(input.now, quietStart, quietEnd)
  const { runningTasks, waiting } = input

  if (quiet && runningTasks === 0 && waiting === 0) {
    return {
      level: 8,
      state: 'sleeping',
      reason: `Quiet hours — resting until ${quietEnd}:00. It wakes the moment real work arrives.`,
      quietHours: true,
    }
  }
  if (runningTasks >= 2) {
    return { level: 92, state: 'buzzing', reason: `${runningTasks} tasks running right now.`, quietHours: quiet }
  }
  if (runningTasks === 1) {
    return {
      level: waiting > 0 ? 78 : 68,
      state: 'steady',
      reason: waiting > 0 ? `Working, with ${waiting} item(s) waiting on you.` : 'Working on your task.',
      quietHours: quiet,
    }
  }
  if (waiting > 0) {
    return { level: 55, state: 'dim', reason: `${waiting} item(s) waiting on you.`, quietHours: quiet }
  }
  return {
    level: quiet ? 30 : 52,
    state: 'dim',
    reason: quiet ? 'Quiet hours, nothing running — staying dim until morning.' : 'Idle and ready.',
    quietHours: quiet,
  }
}
