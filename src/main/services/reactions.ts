import {
  MESSAGE_REACTIONS,
  type ChatMessage,
  type ReactionAuthor,
  type Task
} from '@shared/types'

/**
 * Toggle one local-profile reaction without inventing multi-user counts.
 *
 * `author` records who set it (the person or the agent); a message keeps one
 * entry per emoji, so toggling the same emoji again removes it for everyone.
 * `allowed` is the profile's configured reaction set - the caller owns where
 * it comes from (the reaction-set store over IPC, or the same store in main) -
 * and defaults to the shipped set for tests and legacy callers. A reaction
 * stored before authorship existed reads as the local profile.
 */
export function toggleMessageReaction(
  task: Task,
  messageId: string,
  emoji: string,
  author: ReactionAuthor = 'user',
  allowed: Iterable<string> = MESSAGE_REACTIONS
): boolean {
  const allowList = new Set<string>(allowed)
  if (!allowList.has(emoji)) throw new Error('Unsupported reaction.')
  const message = task.messages.find((item) => item.id === messageId && !item.hidden)
  if (!message) throw new Error('Message not found.')
  const current = (message.reactions ?? []).filter((item) => allowList.has(item))
  const removing = current.includes(emoji)
  message.reactions = removing
    ? current.filter((item) => item !== emoji)
    : [...current, emoji]

  const authors: Record<string, ReactionAuthor> = { ...(message.reactionAuthors ?? {}) }
  if (removing) delete authors[emoji]
  else authors[emoji] = author
  /* stale entries (an emoji no longer on the message) never linger */
  for (const key of Object.keys(authors)) {
    if (!message.reactions.includes(key)) delete authors[key]
  }
  if (Object.keys(authors).length > 0) message.reactionAuthors = authors
  else delete message.reactionAuthors

  if (!message.reactions.length) delete message.reactions
  return true
}

/** Who set a reaction; absent means the local profile (the legacy author). */
export function reactionAuthor(message: ChatMessage, emoji: string): ReactionAuthor {
  return message.reactionAuthors?.[emoji] ?? 'user'
}
