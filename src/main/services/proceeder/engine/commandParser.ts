/**
 * CommandParser — incremental parser for the planner line protocol.
 *
 * The planner streams raw text; `push()` buffers partial lines across chunk
 * boundaries and emits only completed lines. Call `flush()` at stream end to
 * emit a final unterminated-by-newline line (it throws on an unterminated
 * quoted string). Blank lines and `#` comment lines are ignored. Every
 * invalid line throws `ProceedError('parse', ...)` carrying the raw line.
 *
 * Grammar (verb is case-insensitive):
 *   CLICK x y [left|right] [n]     n in 1..3, coords in 0..20000
 *   CLICK_REF e<n>                 n in 0..9999, ref matches /^e\d{1,4}$/
 *   FILL_REF e<n> "text"           same ref rule; \" and \\ escapes (also \n \t \r)
 *   TYPE "text"                    \" and \\ escapes (also \n \t \r)
 *   PRESS ctrl+c                   keys split on '+'
 *   SCROLL up|down|left|right n    n in 0..100
 *   DRAG x1 y1 x2 y2               coords in 0..20000
 *   MOVE x y                       coords in 0..20000
 *   FOCUS "title" | ASK "q" | DONE "summary"
 *   SCREENSHOT
 */
import { ProceedError, type ProceedCommand } from '@shared/proceeder/core'

export interface ParsedCommandLine {
  command: ProceedCommand
  raw: string
}

export const MAX_COORD = 20000
export const MAX_CLICK_COUNT = 3
export const MAX_SCROLL = 100

/** Element-ref grammar for CLICK_REF / FILL_REF (refs assigned by elements()). */
export const ELEMENT_REF_RE = /^e\d{1,4}$/
export const REF_RE = ELEMENT_REF_RE

function parseElementRef(token: string | undefined, raw: string, verb: string): string {
  if (token === undefined || token === '' || !ELEMENT_REF_RE.test(token)) {
    throw parseError(
      raw,
      `${verb} requires an element ref matching /^e\\d{1,4}$/ (e.g. e7), got "${token ?? ''}"`,
    )
  }
  return token
}

function parseError(raw: string, detail: string): ProceedError {
  return new ProceedError('parse', `Invalid command line "${raw}": ${detail}`)
}

function parseCoordinate(token: string | undefined, raw: string, field: string): number {
  if (token === undefined || !/^-?\d+$/.test(token)) {
    throw parseError(raw, `${field} must be an integer, got "${token ?? ''}"`)
  }
  const value = Number(token)
  if (value < 0 || value > MAX_COORD) {
    throw parseError(raw, `${field} ${value} is out of bounds 0..${MAX_COORD}`)
  }
  return value
}

function parseBoundedInt(
  token: string | undefined,
  raw: string,
  field: string,
  min: number,
  max: number,
): number {
  if (token === undefined || !/^-?\d+$/.test(token)) {
    throw parseError(raw, `${field} must be an integer, got "${token ?? ''}"`)
  }
  const value = Number(token)
  if (value < min || value > max) {
    throw parseError(raw, `${field} ${value} is out of bounds ${min}..${max}`)
  }
  return value
}

function parseQuoted(rest: string, raw: string, verb: string): string {
  const s = rest.trimStart()
  if (!s.startsWith('"')) {
    throw parseError(raw, `${verb} requires a double-quoted string argument`)
  }
  let out = ''
  for (let i = 1; i < s.length; i++) {
    const ch = s[i] as string
    if (ch === '\\') {
      const next = s[i + 1]
      if (next === undefined) {
        throw parseError(raw, `unterminated quoted string for ${verb}`)
      }
      if (next === 'n') out += '\n'
      else if (next === 't') out += '\t'
      else if (next === 'r') out += '\r'
      else out += next // covers \" and \\; other escapes keep the escaped char
      i++
      continue
    }
    if (ch === '"') {
      const trailing = s.slice(i + 1).trim()
      if (trailing !== '') {
        throw parseError(raw, `unexpected trailing text after quoted string: "${trailing}"`)
      }
      return out
    }
    out += ch
  }
  throw parseError(raw, `unterminated quoted string for ${verb}`)
}

function tokensOf(rest: string): string[] {
  const trimmed = rest.trim()
  return trimmed === '' ? [] : trimmed.split(/\s+/)
}

/** Parse one complete line. Returns null for blank/comment lines. */
export function parseCommandLine(line: string): ParsedCommandLine | null {
  const raw = line.endsWith('\r') ? line.slice(0, -1) : line
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.startsWith('#')) return null

  const match = /^([A-Za-z_]+)(?:\s+(.*))?$/s.exec(trimmed)
  if (!match) throw parseError(raw, 'expected a command verb')
  const verb = (match[1] as string).toUpperCase()
  const rest = match[2] ?? ''

  switch (verb) {
    case 'CLICK': {
      const tokens = tokensOf(rest)
      if (tokens.length < 2) throw parseError(raw, 'CLICK requires x and y coordinates')
      const x = parseCoordinate(tokens[0], raw, 'x')
      const y = parseCoordinate(tokens[1], raw, 'y')
      let button: 'left' | 'right' = 'left'
      let count = 1
      let seenButton = false
      let seenCount = false
      for (const token of tokens.slice(2)) {
        const lower = token.toLowerCase()
        if (lower === 'left' || lower === 'right') {
          if (seenButton) throw parseError(raw, 'CLICK button specified more than once')
          seenButton = true
          button = lower
        } else if (/^-?\d+$/.test(token)) {
          if (seenCount) throw parseError(raw, 'CLICK count specified more than once')
          seenCount = true
          count = parseBoundedInt(token, raw, 'count', 1, MAX_CLICK_COUNT)
        } else {
          throw parseError(raw, `unexpected CLICK argument "${token}"`)
        }
      }
      return { command: { kind: 'click', x, y, button, count }, raw }
    }
    case 'CLICK_REF': {
      const tokens = tokensOf(rest)
      if (tokens.length !== 1) throw parseError(raw, 'CLICK_REF requires exactly one element ref (e.g. e7)')
      const ref = parseElementRef(tokens[0], raw, verb)
      return { command: { kind: 'clickRef', ref }, raw }
    }
    case 'FILL_REF': {
      const trimmedRest = rest.trim()
      const split = /^(\S+)(?:\s+(.*))?$/s.exec(trimmedRest)
      if (!split) throw parseError(raw, 'FILL_REF requires an element ref and a double-quoted string (e.g. FILL_REF e3 "text")')
      const ref = parseElementRef(split[1], raw, verb)
      const quoted = split[2] ?? ''
      if (quoted.trim() === '') {
        throw parseError(raw, 'FILL_REF requires a double-quoted string argument')
      }
      return { command: { kind: 'fillRef', ref, text: parseQuoted(quoted, raw, verb) }, raw }
    }
    case 'TYPE':
      return { command: { kind: 'type', text: parseQuoted(rest, raw, verb) }, raw }
    case 'FOCUS':
      return { command: { kind: 'focus', title: parseQuoted(rest, raw, verb) }, raw }
    case 'ASK':
      return { command: { kind: 'ask', question: parseQuoted(rest, raw, verb) }, raw }
    case 'DONE':
      return { command: { kind: 'done', summary: parseQuoted(rest, raw, verb) }, raw }
    case 'PRESS': {
      const trimmedRest = rest.trim()
      if (trimmedRest === '') throw parseError(raw, 'PRESS requires at least one key')
      const normalized = trimmedRest.replace(/\s*\+\s*/g, '+').replace(/\s+/g, '+')
      const keys = normalized.split('+').map((k) => k.trim().toLowerCase())
      if (keys.length === 0 || keys.some((k) => k === '')) {
        throw parseError(raw, `malformed key combination "${trimmedRest}"`)
      }
      for (const key of keys) {
        if (!/^[a-z0-9_]+$/.test(key)) {
          throw parseError(raw, `invalid key "${key}" in PRESS combination`)
        }
      }
      return { command: { kind: 'hotkey', keys }, raw }
    }
    case 'SCROLL': {
      const tokens = tokensOf(rest)
      if (tokens.length !== 2) throw parseError(raw, 'SCROLL requires a direction and an amount')
      const direction = (tokens[0] as string).toLowerCase()
      if (direction !== 'up' && direction !== 'down' && direction !== 'left' && direction !== 'right') {
        throw parseError(raw, `invalid SCROLL direction "${tokens[0]}"`)
      }
      const amount = parseBoundedInt(tokens[1], raw, 'scroll amount', 0, MAX_SCROLL)
      return { command: { kind: 'scroll', direction, amount }, raw }
    }
    case 'DRAG': {
      const tokens = tokensOf(rest)
      if (tokens.length !== 4) throw parseError(raw, 'DRAG requires x1 y1 x2 y2 coordinates')
      return {
        command: {
          kind: 'drag',
          x1: parseCoordinate(tokens[0], raw, 'x1'),
          y1: parseCoordinate(tokens[1], raw, 'y1'),
          x2: parseCoordinate(tokens[2], raw, 'x2'),
          y2: parseCoordinate(tokens[3], raw, 'y2'),
        },
        raw,
      }
    }
    case 'MOVE': {
      const tokens = tokensOf(rest)
      if (tokens.length !== 2) throw parseError(raw, 'MOVE requires x and y coordinates')
      return {
        command: {
          kind: 'move',
          x: parseCoordinate(tokens[0], raw, 'x'),
          y: parseCoordinate(tokens[1], raw, 'y'),
        },
        raw,
      }
    }
    case 'SCREENSHOT': {
      if (rest.trim() !== '') throw parseError(raw, 'SCREENSHOT takes no arguments')
      return { command: { kind: 'screenshot' }, raw }
    }
    default:
      throw parseError(raw, `unknown command "${verb}"`)
  }
}

export class CommandParser {
  private buffer = ''
  private deferredError: ProceedError | null = null

  /** Text currently buffered without a terminating newline. */
  get bufferedText(): string {
    return this.buffer
  }

  reset(): void {
    this.buffer = ''
    this.deferredError = null
  }

  /**
   * Feed a streamed chunk; returns the commands completed by it.
   * If a chunk contains valid lines followed by an invalid line, the valid
   * commands are returned and the parse error is deferred: the next `push()`
   * or `flush()` throws it, so already-completed commands are never lost.
   */
  push(chunk: string): ParsedCommandLine[] {
    if (this.deferredError) {
      const error = this.deferredError
      this.deferredError = null
      throw error
    }
    if (typeof chunk !== 'string') {
      throw new ProceedError('parse', `CommandParser.push expects a string chunk, got ${typeof chunk}`)
    }
    this.buffer += chunk
    const out: ParsedCommandLine[] = []
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      let parsed: ParsedCommandLine | null
      try {
        parsed = parseCommandLine(line)
      } catch (error) {
        if (out.length > 0) {
          this.deferredError = error as ProceedError
          return out
        }
        throw error
      }
      if (parsed) out.push(parsed)
      newline = this.buffer.indexOf('\n')
    }
    return out
  }

  /**
   * End-of-stream: emit the buffered remainder as one final line.
   * Throws `ProceedError('parse', ...)` on an unterminated quoted string.
   */
  flush(): ParsedCommandLine[] {
    if (this.deferredError) {
      const error = this.deferredError
      this.deferredError = null
      this.buffer = ''
      throw error
    }
    const line = this.buffer
    this.buffer = ''
    if (line.trim() === '' || line.trimStart().startsWith('#')) return []
    const parsed = parseCommandLine(line)
    return parsed ? [parsed] : []
  }

  /** Parse a single complete line (null for blank/comment). */
  parseLine(line: string): ParsedCommandLine | null {
    return parseCommandLine(line)
  }
}
