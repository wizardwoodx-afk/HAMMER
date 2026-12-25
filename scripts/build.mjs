/**
 * Build the app in two processes.
 *
 * `electron-vite build` normally builds main, preload and renderer in one
 * process. That peaks above this machine's commit limit once the first-party
 * graph runtime is part of the main bundle, and the renderer fails with a
 * native out-of-memory instead of a useful error. Two processes release the
 * first target's memory before the second starts.
 *
 * The split is a resource decision only — the output is the same three
 * targets, in the same `out/` layout electron-vite produces.
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const cli = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')

/* Bundled third-party binaries are build inputs: refuse to package a
 * tree whose Craft CLI files drift from their pinned SHA-256 manifest
 * (resources/craft-apps/SHA256SUMS.txt). Regenerate intentionally with
 * `node scripts/verify-craft-apps.mjs --write` after a reviewed update. */
{
  const verify = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'verify-craft-apps.mjs')],
    { cwd: root, stdio: 'inherit' }
  )
  if (verify.error) {
    console.error(verify.error.message)
    process.exit(1)
  }
  if (verify.status !== 0) process.exit(verify.status ?? 1)
}

function build(target) {
  const result = spawnSync(process.execPath, [cli, 'build'], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      SI_BUILD_ONLY: target,
      // Rolldown's thread pool is the allocation that fails first on a full
      // page file. Two workers keep the peak inside the available commit.
      RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS ?? '2'
    }
  })
  if (result.error) {
    console.error(result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

build('main')
build('renderer')
