/**
 * Where each browser channel lives on disk, and the one guard that keeps them
 * apart. Everything hangs off the portable data root (`getPaths().root`, which
 * is `D:\SELFIMPULSE\data` in the shipped layout), so a channel's profile moves
 * with the app instead of leaking into `%APPDATA%`.
 *
 * `SELFIMPULSE_BROWSERS_DIR` overrides the root for tests and for a person who
 * keeps their data on another volume.
 */

import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { oppositeChannel, type BrowserChannel } from '@shared/browserChannels'

export function browsersRoot(): string {
  const override = process.env.SELFIMPULSE_BROWSERS_DIR?.trim()
  const root = override || join(getPaths().root, 'browsers')
  mkdirSync(root, { recursive: true })
  return root
}

/**
 * The search channel's folder under a name, with legacy fallback: installs
 * that already hold profiles/runtimes under the previous folder name keep
 * using them until the new folder exists — nothing is orphaned or copied.
 */
function resolveSearchDir(suffix: string): string {
  const fresh = join(browsersRoot(), 'search', suffix)
  const legacy = join(browsersRoot(), 'camofox', suffix)
  if (!existsSync(fresh) && existsSync(legacy)) return legacy
  return fresh
}

/** The profile a channel owns. No other channel may be pointed at it. */
export function channelProfileDir(channel: BrowserChannel): string {
  const dir = channel === 'search' ? resolveSearchDir('profile') : join(browsersRoot(), 'ego-lite', 'profile')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** The browser keeps its cache separate from the profile. */
export function searchBrowserRuntimeDir(): string {
  const override = process.env.CAMOUFOX_INSTALL_DIR?.trim()
  const dir = override || resolveSearchDir('runtime')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** The ego lite installer, when we fetch it for the person to run once. */
export function egoLiteDownloadDir(): string {
  const dir = join(browsersRoot(), 'ego-lite')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Scratch space for captures a channel produces outside a task workspace. */
export function channelScratchDir(channel: BrowserChannel): string {
  const dir = channel === 'search' ? resolveSearchDir('captures') : join(browsersRoot(), 'ego-lite', 'captures')
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * Hard separation, asserted rather than trusted. A caller that hands the same
 * directory to both channels is one refactor away from running a search inside
 * the profile that holds the person's logins, so the seam refuses here instead
 * of quietly letting the paths overlap.
 */
export function assertChannelSeparation(channel: BrowserChannel, profileDir: string): void {
  const own = channelProfileDir(channel)
  const forbidden = channelProfileDir(oppositeChannel(channel))
  const normalise = (value: string): string => value.replace(/[\\/]+$/, '').toLowerCase()
  if (normalise(profileDir) === normalise(forbidden)) {
    throw new Error(
      `The ${channel} browser cannot start on the other channel's profile. Refused ${profileDir}.`
    )
  }
  if (!profileDir.toLowerCase().startsWith(normalise(browsersRoot()))) {
    throw new Error(
      `The ${channel} browser only starts inside ${join(browsersRoot())}. Refused ${profileDir}.`
    )
  }
  if (!existsSync(own)) mkdirSync(own, { recursive: true })
}
