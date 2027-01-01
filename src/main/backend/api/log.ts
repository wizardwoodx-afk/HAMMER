import { appendFile, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Structured logging for the local API.
 *
 * One JSON object per line: a timestamp, a level, a machine-readable event,
 * and whitelisted fields only. Values are primitives by type, so a token or a
 * stack can never ride into a line by accident. Writes are fire-and-forget —
 * a log line is never worth failing a request over.
 */

export type ApiLogValue = string | number | boolean | null

export interface ApiLogger {
  info(event: string, fields?: Record<string, ApiLogValue>): void
  warn(event: string, fields?: Record<string, ApiLogValue>): void
  error(event: string, fields?: Record<string, ApiLogValue>): void
}

interface LogRecord {
  ts: string
  level: 'info' | 'warn' | 'error'
  event: string
  [key: string]: ApiLogValue
}

/** Drops fields whose name invites a secret; belt to the primitives-only type. */
function safeFields(fields: Record<string, ApiLogValue> | undefined): Record<string, ApiLogValue> {
  const out: Record<string, ApiLogValue> = {}
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (/token|secret|key|authorization/i.test(key)) continue
    out[key] = value
  }
  return out
}

/** Writes nothing anywhere; the server's default, and the quiet test sink. */
export function silentLogger(): ApiLogger {
  return { info: () => {}, warn: () => {}, error: () => {} }
}

/** Appends JSON lines to `file`, creating the folder on first use. */
export function fileLogger(file: string): ApiLogger {
  let dirReady = false
  const line = (record: LogRecord): void => {
    try {
      if (!dirReady) {
        mkdirSync(dirname(file), { recursive: true })
        dirReady = true
      }
      appendFile(file, `${JSON.stringify(record)}\n`, 'utf8', () => {})
    } catch {
      // A filesystem that refuses the log is not worth an exception.
    }
  }
  const make =
    (level: LogRecord['level']) =>
    (event: string, fields?: Record<string, ApiLogValue>): void => {
      line({ ts: new Date().toISOString(), level, event, ...safeFields(fields) })
    }
  return { info: make('info'), warn: make('warn'), error: make('error') }
}

/** Keeps every line in memory — for tests that want to assert on the log. */
export function collectingLogger(): ApiLogger & { lines: LogRecord[] } {
  const lines: LogRecord[] = []
  const make =
    (level: LogRecord['level']) =>
    (event: string, fields?: Record<string, ApiLogValue>): void => {
      lines.push({ ts: new Date().toISOString(), level, event, ...safeFields(fields) })
    }
  return { info: make('info'), warn: make('warn'), error: make('error'), lines }
}
