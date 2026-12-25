/**
 * The packaging step that runs after the app is unpacked, before it is
 * installer-ed.
 *
 * One job: flip the Electron fuses on the shipped binary.
 *
 * Fuses are compile-time bits in the Electron executable, not runtime
 * settings, so nothing here can be changed by a user, an env var, or a
 * compromised dependency once the app is built.
 *
 * `RunAsNode` is deliberately DISABLED. No shipped spawn depends on
 * `ELECTRON_RUN_AS_NODE` any more: the ones that once did (the skill sandbox
 * `selfimpulse/rsirals/kavyra.ts`, the engine bridge `engine/index.ts`, and the
 * browser-channel launchers `services/browserChannels/engines/*`) resolve a real
 * Node runtime instead (`src/main/nodeRuntime.ts`). Keeping the fuse on would
 * only re-open `ELECTRON_RUN_AS_NODE` as a privilege/persistence vector.
 *
 * `EnableEmbeddedAsarIntegrityValidation` is set for completeness but is only
 * enforced by Electron on macOS; this build ships Windows, so the protection
 * that actually applies here is `OnlyLoadAppFromAsar`.
 *
 * `GrantFileProtocolExtraPrivileges` is deliberately DISABLED. It exists to
 * widen what a `file:` document may do, and this app has none: the window
 * serves the renderer over the custom `app://selfimpulse` protocol
 * (`win.loadURL('app://selfimpulse/index.html')`; the scheme is registered in
 * `src/main/index.ts` and served by `protocol.handle('app', ...)` in
 * `src/main/window.ts`). Nothing loads via `loadFile()`, so none of the extra
 * `file:` privileges are needed, and leaving the fuse on would only widen what
 * a compromised renderer can read from disk.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { flipFuses, FuseVersion, FuseV1Options, getCurrentFuseWire } from '@electron/fuses'

/** The fuse table this app ships with, as one object so the report and the
 *  flip can never disagree about what was intended. */
export const FUSE_POLICY = {
  /* Disabled in packaged builds to close ELECTRON_RUN_AS_NODE privilege/persistence vector (audit M1). */
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false
}

/** The fuse wire is a run of ASCII `0` / `1` bytes indexed by fuse number,
 *  alongside a `version` key. This reads only the slots the policy names, so
 *  a longer wire from a newer Electron is not mis-parsed. */
const FUSE_ON = 49 // '1'

function wireState(wire, fuseIndex) {
  return Number(wire[fuseIndex]) === FUSE_ON
}

export function fuseWireSummary(wire) {
  return Object.keys(FUSE_POLICY)
    .map(Number)
    .reduce((acc, index) => {
      acc[FuseV1Options[index]] = wireState(wire, index)
      return acc
    }, {})
}

/** Both summaries are keyed by fuse NAME; the policy table is keyed by fuse
 *  INDEX. Comparing through the policy's numeric keys silently returns an
 *  all-zero change list on every build, so the diff runs over the summaries. */
export function changedFuses(before, after) {
  return Object.keys(after).filter((fuse) => before[fuse] !== after[fuse])
}

function packagedBinary(context) {
  const name = context.packager.executableName || context.packager.appInfo.productFilename
  const candidate = join(context.appOutDir, `${name}.exe`)
  return existsSync(candidate) ? candidate : null
}

export async function afterPack(context) {
  const binary = packagedBinary(context)
  if (!binary) {
    throw new Error(
      `Cannot flip fuses: no Electron executable found in ${context.appOutDir}. ` +
        'A build that ships without a hardened binary is not a build worth shipping.'
    )
  }

  const before = fuseWireSummary(await getCurrentFuseWire(binary))

  await flipFuses(binary, {
    version: FuseVersion.V1,
    ...FUSE_POLICY
  })

  const after = fuseWireSummary(await getCurrentFuseWire(binary))

  // FUSE_POLICY is keyed by fuse INDEX; the summaries are keyed by fuse NAME.
  for (const [rawIndex, expected] of Object.entries(FUSE_POLICY)) {
    const fuse = FuseV1Options[Number(rawIndex)]
    if (after[fuse] !== expected) {
      throw new Error(
        `Fuse flip did not stick: ${fuse} expected ${String(expected)}, read back ${String(after[fuse])}`
      )
    }
  }

  const changed = changedFuses(before, after)
  console.log(
    `[pack] fuses set on ${binary.split(/[\\/]/).pop()}: ` +
      Object.entries(after)
        .map(([fuse, on]) => `${fuse}=${on ? 'on' : 'off'}`)
        .join(' ') +
      ` (${changed.length} changed)`
  )
}

export default afterPack
