/**
 * Deterministic offline demo planner (`demo:<model>`).
 *
 * No network, no key. Produces a small scripted protocol plan derived from
 * task keywords so the engine, journal and renderer can be exercised
 * end-to-end offline. This is a test/demo driver, not a model.
 */
import {
  type PlannerProvider,
  type PlannerRequest
} from '@shared/proceeder/core'

function quote(text: string): string {
  const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s*\n\s*/g, ' ')
  return `"${escaped}"`
}

function firstQuoted(task: string): string | null {
  const double = task.match(/"([^"\n]{1,200})"/)
  if (double?.[1]) return double[1]
  const single = task.match(/'([^'\n]{1,200})'/)
  return single?.[1] ?? null
}

function extractEmail(task: string): string | null {
  const match = task.match(/[\w.+-]+@[\w-]+\.[\w.]+/)
  return match?.[0] ?? null
}

function extractSearchPhrase(task: string): string | null {
  const patterns = [
    /search(?:\s+for|\s+the)?\s+(.+)$/i,
    /look\s*up\s+(.+)$/i,
    /google\s+(.+)$/i
  ]
  for (const pattern of patterns) {
    const match = task.match(pattern)
    if (match?.[1]) {
      return match[1].replace(/[.\s]+$/, '').trim()
    }
  }
  return null
}

/** Pure scripted-plan derivation (exported for tests and wiring checks). */
export function demoPlanLines(task: string): string[] {
  const text = task ?? ''
  const lower = text.toLowerCase()
  const quoted = firstQuoted(text)
  const email = extractEmail(text)

  if (/\b(e-?mail|inbox|outlook|gmail)\b/.test(lower)) {
    const toType = email ?? extractSearchPhrase(text) ?? quoted ?? 'search for meeting notes'
    return [
      'SCREENSHOT',
      `FOCUS ${quote('Mail')}`,
      'CLICK 640 360 left 1',
      `TYPE ${quote(toType)}`,
      `DONE ${quote('Demo plan complete: opened Mail')}`
    ]
  }

  if (/\b(browser|chrome|edge|firefox|google|web|search|lookup|look up)\b/.test(lower)) {
    const phrase = extractSearchPhrase(text) ?? quoted ?? 'meeting notes'
    return [
      'SCREENSHOT',
      `FOCUS ${quote('Chrome')}`,
      'CLICK 800 200 left 1',
      `TYPE ${quote(phrase)}`,
      'PRESS Enter',
      `DONE ${quote(`Demo plan complete: searched for ${phrase}`)}`
    ]
  }

  if (/\b(calendar|meeting|schedule)\b/.test(lower)) {
    return [
      'SCREENSHOT',
      `FOCUS ${quote('Calendar')}`,
      'CLICK 520 320 left 1',
      `TYPE ${quote(quoted ?? 'meeting notes')}`,
      `DONE ${quote('Demo plan complete: opened Calendar')}`
    ]
  }

  if (/\btype\b/.test(lower)) {
    const toType = quoted ?? extractSearchPhrase(text) ?? 'meeting notes'
    return [
      'SCREENSHOT',
      `TYPE ${quote(toType)}`,
      `DONE ${quote('Demo plan complete')}`
    ]
  }

  if (/\b(click|open)\b/.test(lower)) {
    const target = quoted
    return [
      'SCREENSHOT',
      ...(target ? [`FOCUS ${quote(target)}`] : []),
      'CLICK 640 360 left 1',
      `DONE ${quote('Demo plan complete')}`
    ]
  }

  if (/\b(screenshot|screen|see|look|observe)\b/.test(lower)) {
    return ['SCREENSHOT', `DONE ${quote('Demo plan complete')}`]
  }

  return ['SCREENSHOT', `DONE ${quote('Demo plan complete')}`]
}

export const getDemoPlanLines = demoPlanLines

export class DemoPlanner implements PlannerProvider {
  readonly id: string

  constructor(ref: string = 'demo:scripted') {
    this.id = ref || 'demo:scripted'
  }

  async *plan(req: PlannerRequest): AsyncIterable<string> {
    const allLines = demoPlanLines(req.task)
    // The engine is multi-turn: SCREENSHOT ends a turn and the next turn
    // carries step history. A stateless replay of the full script would
    // loop on SCREENSHOT forever, so later turns continue from history:
    // after any effectful step, the script is done; after only a
    // screenshot, continue with the rest of the script (no re-screenshot).
    const history = req.history ?? []
    const hasEffect = history.some((h) => /\b(CLICK|TYPE|PRESS|SCROLL|DRAG|MOVE|FOCUS)\b/.test(h))
    const doneLine = [...allLines].reverse().find((l) => l.startsWith('DONE')) ?? 'DONE "Demo plan complete"'
    const lines = hasEffect
      ? [doneLine]
      : history.length > 0
        ? allLines.filter((l) => l !== 'SCREENSHOT')
        : allLines
    for (const line of lines) {
      if (req.signal.aborted) {
        const err = new Error('demo planner aborted')
        err.name = 'AbortError'
        throw err
      }
      // Stream chunks must be newline-terminated protocol lines: the engine
      // CommandParser only executes a line once its "\n" arrives, so bare
      // unterminated lines would concatenate into one unparseable line.
      yield `${line}\n`
    }
  }
}

export function createDemoPlanner(ref: string = 'demo:scripted'): DemoPlanner {
  return new DemoPlanner(ref)
}

export const createDemoProvider = createDemoPlanner
