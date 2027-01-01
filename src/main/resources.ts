/**
 * Paths to resources that ship inside the app.
 *
 * Kept apart from `paths.ts` on purpose: that module resolves the user profile
 * and is mocked (correctly) by suites that need a fake profile, while this one
 * only answers "where is the installed app?" and must keep working when the
 * profile is faked.
 *
 * The working directory is never the base. A desktop shortcut, a Run dialog or
 * a scheduled task can start the executable in `C:\Windows\System32`; anything
 * that reads bundled skills, marketplace entries or a dependency's `node_modules`
 * from the launch directory reads the wrong tree, or nothing at all.
 */
import { app } from 'electron'
import { join } from 'node:path'

export function appResourcePath(...segments: string[]): string {
  const base = typeof app?.getAppPath === 'function' ? app.getAppPath() : process.cwd()
  return join(base, ...segments)
}