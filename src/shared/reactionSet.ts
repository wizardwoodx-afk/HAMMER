import { MESSAGE_REACTIONS, REACTION_QUICK_SLOTS } from './types'

/**
 * The one reaction vocabulary, shared by the renderer picker, the IPC bridge
 * and the agent's react tool.
 *
 * A profile starts from the owner's 13 and may reshape its own set (add any
 * single emoji, remove, reorder, reset). The backend refuses anything outside
 * the configured set, so there is exactly one answer to "may this emoji be
 * used" and every surface asks it.
 */

/** The default set every profile starts with. */
export const DEFAULT_REACTION_SET: readonly string[] = MESSAGE_REACTIONS

/** The quick row a fresh profile shows: the first five of the default set. */
export const DEFAULT_QUICK_REACTIONS: readonly string[] = MESSAGE_REACTIONS.slice(
  0,
  REACTION_QUICK_SLOTS
)

/** A personal set is a set, not a dump: the cap the store enforces. */
export const REACTION_SET_LIMIT = 24

/** Longest accepted emoji cluster in UTF-16 units (a ZWJ family fits). */
export const REACTION_EMOJI_MAX_LENGTH = 32

let cachedSegmenter: Intl.Segmenter | null = null
function graphemes(value: string): string[] {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    cachedSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    return [...cachedSegmenter.segment(value)].map((part) => part.segment)
  }
  /* no segmenter: code points still refuse anything that is plainly text */
  return [...value]
}

/**
 * One reaction emoji, exactly: a single grapheme cluster that is an emoji -
 * no surrounding text, no second emoji, no control characters. Flags, skin
 * tones, keycaps and ZWJ sequences are one cluster each and pass; "a", "1",
 * "👍a" and "" do not.
 */
export function isReactionEmoji(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text || text.length > REACTION_EMOJI_MAX_LENGTH) return false
  if (/\p{Cc}/u.test(text)) return false
  /* format characters are refused except the joiner that builds one emoji */
  if (/\p{Cf}/u.test(text.replace(/\u200D/g, ''))) return false
  const clusters = graphemes(text)
  if (clusters.length !== 1) return false
  const cluster = clusters[0]!
  if (!/\p{Emoji}/u.test(cluster)) return false
  /* plain ASCII text ("a", "1", "#") matches \p{Emoji} too: refuse it */
  if (!/[^\u0000-\u00FF]/.test(cluster)) return false
  return true
}

/**
 * A stored set made safe: only single emoji, no duplicates, capped, in the
 * order the profile arranged. An empty or wholly invalid set is the default -
 * a picker with nothing in it can never be recovered from.
 */
export function sanitizeReactionSet(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_REACTION_SET]
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const emoji = entry.trim()
    if (!isReactionEmoji(emoji)) continue
    if (out.includes(emoji)) continue
    out.push(emoji)
    if (out.length >= REACTION_SET_LIMIT) break
  }
  return out.length > 0 ? out : [...DEFAULT_REACTION_SET]
}

/**
 * The quick row over a library: ordered, unique, at most five, every entry one
 * the library actually holds. An empty or wholly invalid row is the library's
 * first five - a picked row with nothing in it could never be recovered from.
 */
export function sanitizeQuickReactions(raw: unknown, library: string[]): string[] {
  const fallback = library.slice(0, REACTION_QUICK_SLOTS)
  if (!Array.isArray(raw)) return fallback
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const emoji = entry.trim()
    if (!library.includes(emoji)) continue
    if (out.includes(emoji)) continue
    out.push(emoji)
    if (out.length >= REACTION_QUICK_SLOTS) break
  }
  return out.length > 0 ? out : fallback
}
