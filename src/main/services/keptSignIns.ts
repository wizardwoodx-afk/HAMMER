import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { taskEngineId } from '../engines/taskEngine'
import { getPaths } from '../paths'
import { store } from '../store'
import type { BrowserChannel } from '@shared/browserChannels'

/**
 * Sign in once, stay signed in.
 *
 * Every chat used to have its own browser storage, so a site had to be signed
 * in to again in each new chat. Chats of one space now share theirs. Personal
 * and Work never share: a work agent must not find itself inside a private
 * mailbox. A browser that belongs to no chat (a helper agent's) stays on its
 * own, signed in to nothing.
 */
export type SignInSpace = 'personal' | 'work'

const file = (): string => join(getPaths().root, 'browser-signins', 'keep.json')
let keep: boolean | null = null

export function keepsSignIns(): boolean {
  if (keep === null) {
    try {
      keep = (JSON.parse(readFileSync(file(), 'utf8')) as { keep?: unknown }).keep !== false
    } catch {
      keep = true
    }
  }
  return keep
}

export function setKeepsSignIns(next: boolean): void {
  mkdirSync(join(getPaths().root, 'browser-signins'), { recursive: true })
  const draft = `${file()}.${process.pid}.tmp`
  writeFileSync(draft, JSON.stringify({ keep: next }))
  renameSync(draft, file())
  keep = next
}

export function spaceOfScope(scope: string): SignInSpace | null {
  const task = store.getTask(scope)
  return task ? (taskEngineId(task) === 'personal' ? 'personal' : 'work') : null
}

export const signInDir = (space: SignInSpace, channel: BrowserChannel): string =>
  join(getPaths().root, 'browser-signins', space, channel)

/** Where this browser keeps its sign-ins, or null for storage of its own. */
export function sharedSignInDir(scope: string, channel: BrowserChannel): string | null {
  try {
    const space = keepsSignIns() ? spaceOfScope(scope) : null
    return space ? signInDir(space, channel) : null
  } catch {
    /* no store yet: storage of its own is the smaller promise */
    return null
  }
}
