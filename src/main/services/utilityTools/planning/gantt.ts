import { z } from 'zod'
import { defineTool, toolResultError } from '../../../agent/tools/types'

const MIN_WIDTH = 20
const MAX_WIDTH = 160
const NAME_COLUMN_MAX = 28
const MAX_TASKS = 40

export interface GanttTask {
  readonly name: string
  readonly startDays: number
  readonly durationDays: number
  readonly progress: number
}

export interface GanttLayout {
  readonly nameWidth: number
  readonly chartWidth: number
  readonly firstDay: number
  readonly totalDays: number
  readonly tickEvery: number
}

export function parseGanttTasks(value: unknown): GanttTask[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('tasks must be a non-empty array of {name, startDays, durationDays, progress?}')
  }
  if (value.length > MAX_TASKS) throw new Error(`tasks is capped at ${MAX_TASKS} rows`)
  const out: GanttTask[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error('every task must be an object')
    }
    const rec = item as Record<string, unknown>
    const name = rec.name
    const start = rec.startDays
    const duration = rec.durationDays
    if (typeof name !== 'string' || name.trim() === '') throw new Error('every task needs a non-empty name')
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
      throw new Error(`task "${name}": startDays must be a number at least 0`)
    }
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) {
      throw new Error(`task "${name}": durationDays must be a number at least 0`)
    }
    let progress = 0
    if (rec.progress !== undefined) {
      if (typeof rec.progress !== 'number' || !Number.isFinite(rec.progress) || rec.progress < 0 || rec.progress > 100) {
        throw new Error(`task "${name}": progress must be between 0 and 100`)
      }
      progress = rec.progress
    }
    out.push({
      name: name.trim().slice(0, NAME_COLUMN_MAX),
      startDays: Math.round(start),
      durationDays: Math.round(duration),
      progress
    })
  }
  return out
}

export function computeLayout(tasks: readonly GanttTask[], totalWidth: number): GanttLayout {
  const firstDay = tasks.reduce((min, t) => Math.min(min, t.startDays), Number.POSITIVE_INFINITY)
  const endDay = tasks.reduce((max, t) => Math.max(max, t.startDays + Math.max(t.durationDays, 0)), 0)
  const nameWidth = Math.min(
    NAME_COLUMN_MAX + 2,
    Math.max(12, tasks.reduce((max, t) => Math.max(max, t.name.length), 0) + 2)
  )
  const chartWidth = Math.max(10, totalWidth - nameWidth - 2)
  const totalDays = Math.max(1, endDay - firstDay)
  const rawTick = totalDays / Math.max(1, Math.floor(chartWidth / 12))
  const tickEvery = Math.max(1, Math.ceil(rawTick / 5) * 5)
  return { nameWidth, chartWidth, firstDay, totalDays, tickEvery }
}

export function renderBar(task: GanttTask, layout: GanttLayout): string {
  const relStart = task.startDays - layout.firstDay
  if (task.durationDays === 0) {
    const col = Math.min(layout.chartWidth - 1, Math.round((relStart / layout.totalDays) * (layout.chartWidth - 1)))
    return ' '.repeat(col) + '◆'
  }
  const startCol = Math.round((relStart / layout.totalDays) * layout.chartWidth)
  const endCol = Math.max(startCol + 1, Math.round(((relStart + task.durationDays) / layout.totalDays) * layout.chartWidth))
  const width = Math.min(layout.chartWidth - startCol, endCol - startCol)
  const done = Math.round((task.progress / 100) * width)
  return ' '.repeat(startCol) + '█'.repeat(Math.max(0, done)) + '░'.repeat(Math.max(0, width - done))
}

function renderAxis(layout: GanttLayout): string {
  const cols: string[] = []
  const labels: string[] = new Array<string>(layout.chartWidth).fill(' ')
  for (let c = 0; c < layout.chartWidth; c++) {
    const day = Math.round((c / layout.chartWidth) * layout.totalDays)
    if (day % layout.tickEvery === 0) {
      cols.push('┼')
      const text = String(day)
      for (let k = 0; k < text.length && c + k < layout.chartWidth; k++) labels[c + k] = text.charAt(k)
    } else {
      cols.push(day % (layout.tickEvery / 2 || 1) === 0 ? '·' : ' ')
    }
  }
  return `${labels.join('')}\n${cols.join('')}`
}

export function renderGantt(tasks: readonly GanttTask[], width = 60, title?: string): string {
  const totalWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(width)))
  const layout = computeLayout(tasks, totalWidth)
  const lines: string[] = []
  if (title !== undefined && title.trim() !== '') lines.push(title.trim().slice(0, 80), '')

  const axis = renderAxis(layout)
  for (const axisLine of axis.split('\n')) lines.push(' '.repeat(layout.nameWidth) + axisLine)
  lines.push('-'.repeat(layout.nameWidth + layout.chartWidth))

  for (const task of tasks) {
    const name = task.name.length > NAME_COLUMN_MAX ? `${task.name.slice(0, NAME_COLUMN_MAX - 1)}…` : task.name
    const bar = renderBar(task, layout)
    const suffix = task.durationDays === 0
      ? ` day ${task.startDays}`
      : ` ${task.durationDays}d${task.progress > 0 ? ` ${task.progress}%` : ''}`
    lines.push(`${name.padEnd(layout.nameWidth)}|${bar}${suffix}`)
  }

  lines.push('-'.repeat(layout.nameWidth + layout.chartWidth))
  lines.push('█ done   ░ pending   ◆ milestone   (day scale relative to the earliest start)')
  const endDay = layout.firstDay + layout.totalDays
  lines.push(
    `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}, span ${layout.totalDays} day(s) ` +
    `[day ${layout.firstDay} → ${endDay}], chart width ${layout.chartWidth} columns`
  )
  return lines.join('\n')
}

export const ganttTool = defineTool({
  name: 'utility_gantt',
  title: 'Gantt chart',
  description:
    'Render an ASCII gantt chart: day columns scaled to a fixed width, progress-filled bars and milestones, ' +
    'a day axis, legend, and span summary. Pure layout with no stored state.',
  schema: z.object({
    tasks: z.array(z.object({
      name: z.string().min(1),
      startDays: z.number().finite().min(0),
      durationDays: z.number().finite().min(0),
      progress: z.number().min(0).max(100).optional()
    })).min(1).max(MAX_TASKS).describe('Tasks with a name, start day, duration in days, and optional progress 0-100.'),
    width: z.number().finite().optional().describe('Total chart width in characters, 20-160. Defaults to 60.'),
    title: z.string().optional().describe('Optional chart title.')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const tasks = parseGanttTasks(args.tasks)
      const width = typeof args.width === 'number' ? args.width : 60
      return { content: renderGantt(tasks, width, args.title) }
    } catch (error) {
      return toolResultError(error)
    }
  }
})
