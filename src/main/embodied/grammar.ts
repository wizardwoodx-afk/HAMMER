/**
 * grammar.ts - the strict plain-text command grammar of the embodied module.
 *
 * PURPOSE: a hand-written, character-level parser for the screen agent's
 * line DSL. The planner model replies with command LINES (never tool-call
 * JSON); every line is re-validated here BEFORE the safety gate sees it.
 * Invalid lines never reach the screen - they fail with EMBODIED_LINE_INVALID
 * carrying the exact 1-based position of the offending character.
 *
 * GRAMMAR (one command per line; quotes escape as \" and backslash as \\):
 *
 *   click #N            click element ref N (ref = latest screen table)
 *   click X Y           click absolute screen coordinates
 *   type #N "text"      type text into element ref N
 *   type "text"         type text into the current focus
 *   press key[+key...]  press a key chord (cmd+t, shift+alt+a, f5, ...)
 *   focus #N            move focus to element ref N
 *   move X Y            move the mouse pointer
 *   scroll amount       scroll by signed lines (negative = up)
 *   wait ms             wait for the screen to settle (0..60000)
 *   open "app"          open a named application or site
 *   say "text"          speak the text aloud (voice output)
 *   note "text"         attach an annotation note (shown, not spoken)
 *   task "title"        declare a sub-task the agent is starting
 *   done "summary"      declare the goal achieved with a summary
 *   point "desc"        annotation: point at the area being discussed
 *   circle "desc"       annotation: circle the area being discussed
 *   highlight "desc"    annotation: highlight the area being discussed
 *   answer "text"       answer a question the agent was asked (voice)
 *
 * THREAT MODEL (why this file is strict):
 *  - Untrusted model output: anything that is not EXACTLY one of the forms
 *    above is rejected - no lenient parsing, no best-effort recovery, no
 *    positional ambiguity. A rejected line stops the remainder of the turn.
 *  - ReDoS: parsing is a single left-to-right scan with NO regular
 *    expressions over unbounded input; every loop advances the cursor.
 *  - Resource limits: 2048 chars/line, 64 lines/batch, 4-key chords,
 *    bounded integers (coordinates, scroll, wait) - no unbounded numbers.
 *
 * Imports only ./contracts - zero external dependencies.
 */

import {
  MAX_BATCH_LINES,
  MAX_LINE_CHARS,
  embodiedError,
  type ParsedCommandLine,
} from './contracts'

export { MAX_LINE_CHARS } from './contracts'

/** The complete command-name set of the DSL. */
export const COMMAND_NAMES: readonly string[] = [
  'click', 'type', 'press', 'focus', 'move', 'scroll', 'wait', 'open',
  'say', 'note', 'task', 'done', 'point', 'circle', 'highlight', 'answer',
]

/** Quoted-string commands (a final quoted argument is expected). */
const QUOTED_ARG_COMMANDS = new Set([
  'type', 'open', 'say', 'note', 'task', 'done', 'point', 'circle',
  'highlight', 'answer',
])

/**
 * Legal `press` keys (stored lowercase). Chord keys are case-normalized at
 * parse time ("press ENTER" -> ["enter"], "CMD+Q" -> ["cmd","q"]) - a model
 * emitting mixed case must not lose the whole turn to a case-only mismatch.
 */
const PRESS_KEYS: ReadonlySet<string> = new Set<string>(
  [
    // modifiers
    'shift', 'ctrl', 'control', 'alt', 'option', 'cmd', 'command', 'meta', 'fn',
    // whitespace / control
    'enter', 'return', 'tab', 'esc', 'escape', 'space', 'delete', 'backspace',
    'capslock', 'insert', 'help', 'home', 'end', 'pageup', 'pagedown',
    // arrows
    'up', 'down', 'left', 'right',
    // punctuation
    'minus', 'plus', 'equal', 'comma', 'period', 'slash', 'backslash',
    'semicolon', 'quote', 'bracketleft', 'bracketright', 'grave',
  ].concat(
    // letters a-z and digits 0-9
    Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i)),
    Array.from({ length: 10 }, (_, i) => String.fromCharCode(48 + i)),
    // function keys f1-f24
    Array.from({ length: 24 }, (_, i) => 'f' + (i + 1)),
  ),
)

/** Max keys in one chord. */
export const MAX_CHORD_KEYS = 4
/** Max coordinate magnitude (fits any real screen). */
const MAX_COORD = 1_000_000
/** Max wait in milliseconds. */
const MAX_WAIT_MS = 60_000
/** Max scroll magnitude. */
const MAX_SCROLL = 1_000_000
/** Max element reference number. */
const MAX_ELEMENT_REF = 999_999

/**
 * One-line grammar summary used in the planner system prompt - the model
 * sees exactly what the parser accepts.
 */
export const GRAMMAR_PROMPT_LINES: readonly string[] = [
  'click #N | click X Y | type #N "text" | type "text" | press key[+key...] | focus #N',
  'move X Y | scroll amount | wait ms | open "app"',
  'say "text" | note "text" | task "title" | done "summary"',
  'point "desc" | circle "desc" | highlight "desc" | answer "text"',
]

// ---------------------------------------------------------------------------
// Cursor primitives (single left-to-right scan, zero regexes over content)
// ---------------------------------------------------------------------------

interface Cursor {
  readonly s: string
  i: number
}

function atEnd(c: Cursor): boolean {
  return c.i >= c.s.length
}

function peek(c: Cursor): string {
  return c.i < c.s.length ? c.s.charAt(c.i) : ''
}

function skipSpaces(c: Cursor): void {
  while (c.i < c.s.length && (c.s.charAt(c.i) === ' ' || c.s.charAt(c.i) === '\t')) c.i++
}

function fail(line: string, position: number, message: string): never {
  throw embodiedError('EMBODIED_LINE_INVALID', `${message} at position ${position}`, {
    line,
    position,
  })
}

/** Read an ASCII letter-run (the command word). */
function readWord(c: Cursor, line: string): string {
  const start = c.i
  while (c.i < c.s.length) {
    const ch = c.s.charAt(c.i)
    if (ch >= 'a' && ch <= 'z') c.i++
    else break
  }
  if (c.i === start) fail(line, start + 1, 'expected a command word')
  return c.s.slice(start, c.i)
}

/** Read a nonnegative decimal integer within [min, max]. */
function readInt(c: Cursor, line: string, opts: { min: number; max: number }): number {
  const start = c.i
  while (c.i < c.s.length && c.s.charAt(c.i) >= '0' && c.s.charAt(c.i) <= '9') c.i++
  if (c.i === start) fail(line, start + 1, 'expected an integer')
  const value = Number.parseInt(c.s.slice(start, c.i), 10)
  if (!Number.isFinite(value) || value < opts.min || value > opts.max) {
    fail(line, start + 1, `integer out of range [${opts.min}, ${opts.max}]`)
  }
  return value
}

/** Read a signed integer (a leading '-' is only legal here, not after '#'). */
function readSignedInt(c: Cursor, line: string, opts: { min: number; max: number }): number {
  const negative = peek(c) === '-'
  if (negative) c.i++
  const magnitude = readInt(c, line, opts)
  return negative ? -magnitude : magnitude
}

/** Read an element reference `#N`. */
function readElementRef(c: Cursor, line: string): number {
  const hashPos = c.i + 1
  if (peek(c) !== '#') fail(line, hashPos, "expected '#N' element reference")
  c.i++
  return readInt(c, line, { min: 0, max: MAX_ELEMENT_REF })
}

/**
 * Read a double-quoted string starting at the cursor. Escapes: `\"` -> '"',
 * `\\` -> '\'. Any other escape, a control character or end-of-line is an
 * error at its exact position.
 */
function readQuoted(c: Cursor, line: string): string {
  const quotePos = c.i + 1
  if (peek(c) !== '"') fail(line, quotePos, 'expected a double-quoted string')
  c.i++
  let out = ''
  while (true) {
    if (atEnd(c)) fail(line, c.s.length, 'unterminated string (missing closing quote)')
    const ch = c.s.charAt(c.i)
    if (ch === '"') {
      c.i++
      return out
    }
    if (ch === '\\') {
      const escPos = c.i + 1
      if (c.i + 1 >= c.s.length) fail(line, escPos, 'dangling escape at end of line')
      const next = c.s.charAt(c.i + 1)
      if (next === '"') out += '"'
      else if (next === '\\') out += '\\'
      else fail(line, escPos, `unsupported escape '\\${next}' - only \\" and \\\\ are allowed`)
      c.i += 2
      continue
    }
    const code = ch.charCodeAt(0)
    if (code < 0x20) fail(line, c.i + 1, 'control characters are not allowed in strings')
    out += ch
    c.i++
  }
}

/** Require the line to be fully consumed after the command. */
function requireEnd(c: Cursor, line: string): void {
  skipSpaces(c)
  if (!atEnd(c)) fail(line, c.i + 1, `unexpected trailing input '${c.s.charAt(c.i)}'`)
}

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------

/**
 * Parse one strict command line into the typed command shape.
 * Throws EmbodiedError(EMBODIED_LINE_INVALID) with {line, position} details.
 */
export function parseCommandLine(raw: string): ParsedCommandLine {
  if (raw.length > MAX_LINE_CHARS) {
    throw embodiedError(
      'EMBODIED_LINE_INVALID',
      `line exceeds ${MAX_LINE_CHARS} characters at position ${MAX_LINE_CHARS + 1}`,
      { line: raw.slice(0, 64) + '...', position: MAX_LINE_CHARS + 1 },
    )
  }
  const line = raw
  const c: Cursor = { s: line, i: 0 }
  skipSpaces(c)
  if (atEnd(c)) fail(line, 1, 'empty command line')
  const name = readWord(c, line)
  skipSpaces(c)

  switch (name) {
    case 'click': {
      if (peek(c) === '#') {
        const ref = readElementRef(c, line)
        requireEnd(c, line)
        return { line, name, args: [ref], elementRef: ref }
      }
      const x = readInt(c, line, { min: 0, max: MAX_COORD })
      skipSpaces(c)
      const y = readInt(c, line, { min: 0, max: MAX_COORD })
      requireEnd(c, line)
      return { line, name, args: [x, y], elementRef: null }
    }
    case 'type': {
      let ref: number | null = null
      if (peek(c) === '#') {
        ref = readElementRef(c, line)
        skipSpaces(c)
      }
      const text = readQuoted(c, line)
      requireEnd(c, line)
      // type #N "..." -> [ref, text]; bare type "..." -> [text]
      // (an empty string is legal: it clears the field).
      return ref === null
        ? { line, name, args: [text], elementRef: null }
        : { line, name, args: [ref, text], elementRef: ref }
    }
    case 'press': {
      const keysStart = c.i + 1
      if (atEnd(c)) fail(line, keysStart, 'press requires at least one key')
      const keys: string[] = []
      while (true) {
        const keyStart = c.i
        while (c.i < c.s.length) {
          const ch = c.s.charAt(c.i)
          if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')) {
            c.i++
          } else {
            break
          }
        }
        if (c.i === keyStart) fail(line, keyStart + 1, 'expected a key name')
        const key = c.s.slice(keyStart, c.i).toLowerCase()
        if (!PRESS_KEYS.has(key)) fail(line, keyStart + 1, `unknown key '${key}'`)
        keys.push(key)
        if (peek(c) === '+') {
          c.i++
          if (keys.length >= MAX_CHORD_KEYS) fail(line, c.i, `chord exceeds ${MAX_CHORD_KEYS} keys`)
          continue
        }
        break
      }
      requireEnd(c, line)
      return { line, name, args: keys, elementRef: null }
    }
    case 'focus': {
      const ref = readElementRef(c, line)
      requireEnd(c, line)
      return { line, name, args: [ref], elementRef: ref }
    }
    case 'move': {
      const x = readInt(c, line, { min: 0, max: MAX_COORD })
      skipSpaces(c)
      const y = readInt(c, line, { min: 0, max: MAX_COORD })
      requireEnd(c, line)
      return { line, name, args: [x, y], elementRef: null }
    }
    case 'scroll': {
      const amount = readSignedInt(c, line, { min: 0, max: MAX_SCROLL })
      requireEnd(c, line)
      return { line, name, args: [amount], elementRef: null }
    }
    case 'wait': {
      const ms = readInt(c, line, { min: 0, max: MAX_WAIT_MS })
      requireEnd(c, line)
      return { line, name, args: [ms], elementRef: null }
    }
    default: {
      if (!QUOTED_ARG_COMMANDS.has(name)) {
        fail(line, 1, `unknown command '${name}'`)
      }
      const text = readQuoted(c, line)
      if (text.length === 0 && name !== 'type') {
        fail(line, c.i, `command '${name}' requires a non-empty string`)
      }
      requireEnd(c, line)
      return { line, name, args: [text], elementRef: null }
    }
  }
}

/**
 * Parse a multi-line reply into ParsedCommandLine[] (the batch form: at most
 * MAX_BATCH_LINES lines). Blank lines are skipped; \r is tolerated at line
 * ends (CRLF streams). The first invalid line aborts the batch with its
 * 1-based line number attached.
 */
export function parseCommandBatch(text: string): ParsedCommandLine[] {
  const rawLines = text.split('\n')
  if (rawLines.length > MAX_BATCH_LINES) {
    throw embodiedError('EMBODIED_LINE_INVALID', `batch exceeds ${MAX_BATCH_LINES} lines`, {
      line: `batch of ${rawLines.length} lines`,
      position: 1,
    })
  }
  const out: ParsedCommandLine[] = []
  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = (rawLines[idx] ?? '').replace(/\r$/, '')
    if (raw.trim().length === 0) continue
    try {
      out.push(parseCommandLine(raw))
    } catch (e) {
      if (e instanceof Error && e.name === 'EmbodiedError') {
        const details = (e as { details?: Record<string, unknown> }).details
        throw embodiedError('EMBODIED_LINE_INVALID', `${e.message} (line ${idx + 1})`, {
          ...details,
          lineNumber: idx + 1,
        })
      }
      throw e
    }
  }
  if (out.length === 0) {
    throw embodiedError('EMBODIED_LINE_INVALID', 'batch contains no command lines', {
      line: '',
      position: 1,
    })
  }
  return out
}

/**
 * Cheap pre-check used by the loop before the strict parse - never a
 * substitute for it.
 */
export function isLikelyCommandLine(raw: string): boolean {
  const trimmed = raw.trimStart()
  const space = trimmed.indexOf(' ')
  const word = space === -1 ? trimmed : trimmed.slice(0, space)
  return (COMMAND_NAMES as readonly string[]).includes(word)
}
