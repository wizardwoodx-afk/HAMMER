/**
 * Composer trigger tokens: the pure text arithmetic behind both the slash
 * (`/`) vocabulary and the mention (`@`) picker, shared by every composer
 * so the two fields can never disagree about when a menu is answering.
 *
 * A trigger fires at a word boundary — the start of the field or right
 * after whitespace — and runs to the caret. That is the whole law:
 * `hello /th` offers commands, `a@b` (an email shape) offers nothing, and
 * the first space after the token retires the menu. Completion replaces
 * only the token span, so surrounding text the operator already wrote
 * survives a pick.
 */

export interface TriggerToken {
  kind: '/' | '@'
  /** Index of the trigger glyph in the text. */
  start: number
  /** Caret index the token runs to (exclusive). */
  end: number
  /** Text after the glyph, up to the caret. */
  query: string
}

/** Clamp a caret position into [0, text.length]; NaN reads as the end. */
export function clampCaret(text: string, caret: number): number {
  if (!Number.isFinite(caret)) return text.length
  return Math.min(text.length, Math.max(0, Math.floor(caret)))
}

/**
 * The trigger token ending at `caret` (defaults to the end of the text),
 * or null when the caret is not inside a `/` or `@` word. The nearest
 * trigger glyph wins; a glyph mid-word (prev char is not whitespace) is
 * not a boundary and the scan continues past it.
 */
export function findTriggerToken(text: string, caret?: number): TriggerToken | null {
  const end = clampCaret(text, caret ?? text.length)
  for (let i = end - 1; i >= 0; i -= 1) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') return null
    if (ch === '/' || ch === '@') {
      const boundary = i === 0 || /\s/.test(text[i - 1])
      if (boundary) {
        return { kind: ch, start: i, end, query: text.slice(i + 1, end) }
      }
    }
  }
  return null
}

/** Replace exactly the token span with `insert`, keeping everything else. */
export function replaceTriggerToken(text: string, token: TriggerToken, insert: string): string {
  return `${text.slice(0, token.start)}${insert}${text.slice(token.end)}`
}

/**
 * Whether a slash command answers `query`: the command name by prefix is
 * the primary read, but the blurb counts too — `/co` finds the Work
 * switch by its blurb, not by a prefix no command carries.
 */
export function slashQueryMatches(cmd: string, blurb: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const name = cmd.replace(/^\//, '').toLowerCase()
  return name.startsWith(q) || name.includes(q) || blurb.toLowerCase().includes(q)
}
