import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_QUICK_REACTIONS, DEFAULT_REACTION_SET } from '@shared/reactionSet'
import { ReactionSetStore } from './reactionSet'

/* The reaction library and quick row are one profile-local preference
   document. What matters: it round-trips in order, it refuses junk instead of
   storing it, the quick row is always a subset capped at five, and an
   unreadable or unknown-version file is quarantined - never overwritten. */

let root: string
let store: ReactionSetStore

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'reaction-set-'))
  store = new ReactionSetStore(root)
})

function statePath(): string {
  return join(root, 'reaction-set', 'state.json')
}

function writeState(content: string): void {
  mkdirSync(join(root, 'reaction-set'), { recursive: true })
  writeFileSync(statePath(), content, 'utf8')
}

function corruptFiles(): string[] {
  return readdirSync(join(root, 'reaction-set')).filter((name) => name.includes('.corrupt-'))
}

describe('reaction set store', () => {
  it('starts from the owner defaults: 13 library entries and the first 5 in the quick row', async () => {
    const view = await store.get()
    expect(view.reactions).toEqual([...DEFAULT_REACTION_SET])
    expect(view.reactions).toHaveLength(13)
    expect(view.quick).toEqual([...DEFAULT_QUICK_REACTIONS])
    expect(view.quick).toEqual(['👍', '👎', '❤️', '😂', '🎉'])
  })

  it('persists the library and the quick row in order and reads them back', async () => {
    const saved = await store.save({
      reactions: ['🚀', '✅', '🦄'],
      quick: ['✅', '🚀']
    })
    expect(saved).toEqual({ reactions: ['🚀', '✅', '🦄'], quick: ['✅', '🚀'] })
    const reopened = new ReactionSetStore(root)
    expect(await reopened.get()).toEqual({ reactions: ['🚀', '✅', '🦄'], quick: ['✅', '🚀'] })
  })

  it('sanitizes on write: junk dropped, duplicates collapsed, quick capped to the library', async () => {
    const view = await store.save({
      reactions: ['👍', 'plain text', '👍', '🎉', '🚀'],
      quick: ['🚀', '🦄', '🚀', '👍', '🎉', '🔥']
    })
    expect(view.reactions).toEqual(['👍', '🎉', '🚀'])
    /* 🦄 is not in the library and the duplicate is dropped; the sixth is cut */
    expect(view.quick).toEqual(['🚀', '👍', '🎉'])
  })

  it('fills the quick row from the library when it is empty, and defaults the library when empty', async () => {
    expect(await store.save({ reactions: ['🦄', '🔥', '👍', '🎉', '❤️', '😂'], quick: [] })).toEqual({
      reactions: ['🦄', '🔥', '👍', '🎉', '❤️', '😂'],
      quick: ['🦄', '🔥', '👍', '🎉', '❤️']
    })
    expect(await store.save({})).toEqual({
      reactions: [...DEFAULT_REACTION_SET],
      quick: [...DEFAULT_QUICK_REACTIONS]
    })
  })

  it('reads an old document with no quick row as the library head', async () => {
    writeState(JSON.stringify({ version: 1, reactions: ['🔥', '🙌', '🎉'] }))
    expect(await store.get()).toEqual({ reactions: ['🔥', '🙌', '🎉'], quick: ['🔥', '🙌', '🎉'] })
  })

  it('quarantines corrupt JSON and falls back to defaults', async () => {
    writeState('{ not json')
    expect(await store.get()).toEqual({
      reactions: [...DEFAULT_REACTION_SET],
      quick: [...DEFAULT_QUICK_REACTIONS]
    })
    expect(corruptFiles()).toHaveLength(1)
    /* a later save writes a fresh document instead of replacing the only copy */
    await store.save({ reactions: ['🔥'], quick: ['🔥'] })
    expect(await new ReactionSetStore(root).get()).toEqual({
      reactions: ['🔥'],
      quick: ['🔥']
    })
  })

  it('quarantines an unknown version instead of downgrading it', async () => {
    writeState(JSON.stringify({ version: 99, reactions: ['🔥'], quick: ['🔥'] }))
    expect((await store.get()).reactions).toEqual([...DEFAULT_REACTION_SET])
    expect(corruptFiles()).toHaveLength(1)
    expect(await new ReactionSetStore(root).get()).toEqual({
      reactions: [...DEFAULT_REACTION_SET],
      quick: [...DEFAULT_QUICK_REACTIONS]
    })
  })

  it('keeps only valid emoji from a stored library and falls back when none survive', async () => {
    writeState(JSON.stringify({ version: 1, reactions: ['🎉', 'nope', '🎉', '🙌'], quick: ['🙌'] }))
    expect(await store.get()).toEqual({ reactions: ['🎉', '🙌'], quick: ['🙌'] })

    writeState(JSON.stringify({ version: 1, reactions: ['nope'], quick: ['nope'] }))
    expect(await new ReactionSetStore(root).get()).toEqual({
      reactions: [...DEFAULT_REACTION_SET],
      quick: [...DEFAULT_QUICK_REACTIONS]
    })
  })
})
